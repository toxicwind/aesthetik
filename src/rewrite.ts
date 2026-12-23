/**
 * rewrite.ts — fluxling voice rewrite via the @flux/fluxling lib
 * (raceChat: hedged first-valid-wins over the mimetite router :25193).
 *
 * Presets are voices (reddit = default; unknown preset = identity rewrite +
 * reddit framing): substack / reddit / gwern / wowhead rewrite the source
 * through the router chat API before Lua rendering. Lua is only a feeder —
 * structure/voice comes from these completions prompts.
 *
 * The chat transport + race live in the fluxling lib (fluxling/rewrite.ts):
 * fetch-based, integer-ms timeouts (the OpenAI SDK's "timeout must be an
 * integer" validation on fractional EWMA values silently killed this path
 * for weeks — 75/81 attempts failed at 0ms). This module keeps aesthetik's
 * own telemetry: per-attempt latency EWMA (orders the chain, fast path
 * hot), circuit breakers, concurrency semaphore, and the winners log
 * replayed at boot to seed ordering across restarts.
 * Env:
 *   AESTHETIK_REWRITE=0            disable rewriting
 *   FLUXLING_ROUTER_URL            router base (lib; default http://127.0.0.1:25193/v1)
 *   AESTHETIK_MODEL                force single model id
 *   AESTHETIK_MODELS               comma-separated explicit chain
 *   AESTHETIK_REWRITE_HEDGE_MS     backup launch delay (default 300)
 *   AESTHETIK_STATE_DIR            winners log dir (default ~/.local/state/aesthetik)
 *   PENS_ROUTER_API_KEY / FREEINFERENCE_API_KEY / AESTHETIK_ROUTER_API_KEY
 *                                  router bearer key (else kryptos keyring, via lib)
 * Failures fall back to the original source with rewriteStatus=
 * "failed-fallback" (surfaced in mint responses), never block a mint.
 * Sources over MAX_REWRITE_SOURCE_CHARS return "skipped-oversize" without
 * touching the router; the total rewrite budget is a hard 60s across both
 * rounds (round 2 gets only the remaining deadlineMs).
 */
import { raceChat, getKey } from "@flux/fluxling";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolvePreset, type AesthetikConfig } from "./config.ts";

// Voice prompts live in aesthetik.jsonc (presets.<key>.prompt, single source;
// boot gate in index.ts makes a missing prompt fatal). `null` = explicitly
// inert preset (dune-visual): rewrite skipped. resolvePreset maps display
// names ("wowhead-db") to keys, so no alias table is needed here.

const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 30_000;
const BREAKER_MAX_COOLDOWN_MS = 300_000;
const PROBE_LEASE_MS = 50_000;
/** Total rewrite budget across both rounds; env AESTHETIK_REWRITE_DEADLINE_MS overrides (read per call). */
function rewriteDeadlineMs(): number {
	const env = Number(process.env.AESTHETIK_REWRITE_DEADLINE_MS);
	return Number.isFinite(env) && env > 0 ? Math.floor(env) : 60_000;
}
const MAX_CONCURRENT_REWRITES = 2;
/** Sources larger than this skip the rewrite entirely (skipped-oversize):
 *  a ~30KB multi-doc source hung the mint for >5min (2026-12-11). */
const MAX_REWRITE_SOURCE_CHARS = 24_000;
/** Max time a rewrite may wait for a concurrency slot before falling back. */
const SLOT_WAIT_MS = 10_000;

let pickedModel = "";
let warnedNoKey = false;
let winnersSeeded = false;
const metrics = { ok: 0, failed: 0, skipped: 0, breakerSkips: 0 };
type BreakerState = { failures: number; openedAt: number; cooldownMs: number; probeInFlight: boolean; probeUntil: number };
const breakers = new Map<string, BreakerState>();
const latency = new Map<string, { ewmaMs: number; samples: number; lastMs: number }>();
const successEwma = new Map<string, { ewmaMs: number; samples: number }>();
let inFlight = 0;
const waiters: Array<() => void> = [];

function baseUrl() {
	const raw = (process.env.FLUXLING_ROUTER_URL ?? process.env.AESTHETIK_MIMETITE_URL ?? "http://127.0.0.1:25193").replace(/\/+$/, "");
	return raw.endsWith("/v1") ? raw.slice(0, -3) : raw;
}
function rewriteEnabled() {
	return process.env.AESTHETIK_REWRITE !== "0";
}
/** Explicit ordered model chain (canonical rig.yml shape); never a first-N gamble over /v1/models. */
export function modelChain(): string[] {
	if (process.env.AESTHETIK_MODEL) return [process.env.AESTHETIK_MODEL];
	if (process.env.AESTHETIK_MODELS) return process.env.AESTHETIK_MODELS.split(",").map((s) => s.trim()).filter(Boolean);
	return ["openai/gpt-oss-120b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"];
}
/** Chain ordered by breaker readiness first, then proven success latency (fast path hot); unknown models keep config order. */
export function orderedChain(chain: string[] = modelChain()): string[] {
	return [...chain].sort((a, b) => {
		const oa = breakerOpen(a) ? 1 : 0;
		const ob = breakerOpen(b) ? 1 : 0;
		if (oa !== ob) return oa - ob;
		return (successEwma.get(a)?.ewmaMs ?? Infinity) - (successEwma.get(b)?.ewmaMs ?? Infinity);
	});
}
function envKey(): string | undefined {
	return process.env.PENS_ROUTER_API_KEY ?? process.env.FREEINFERENCE_API_KEY ?? process.env.AESTHETIK_ROUTER_API_KEY;
}
function breakerCooldownMs(failures: number): number {
	const exp = Math.max(0, failures - BREAKER_THRESHOLD);
	return Math.min(BREAKER_MAX_COOLDOWN_MS, BREAKER_COOLDOWN_MS * (2 ** exp));
}
function breakerOpen(model: string, now = Date.now()): boolean {
	const b = breakers.get(model);
	if (!b || b.failures < BREAKER_THRESHOLD) return false;
	if (b.probeInFlight && b.probeUntil <= now) {
		b.probeInFlight = false;
		b.probeUntil = 0;
	}
	if (now - b.openedAt < b.cooldownMs) return true;
	return b.probeInFlight && b.probeUntil > now;
}
function acquireProbe(model: string, now = Date.now()): boolean {
	const b = breakers.get(model);
	if (!b || b.failures < BREAKER_THRESHOLD) return true;
	if (b.probeInFlight && b.probeUntil <= now) {
		b.probeInFlight = false;
		b.probeUntil = 0;
	}
	if (now - b.openedAt < b.cooldownMs) return false;
	if (b.probeInFlight) return false;
	b.probeInFlight = true;
	b.probeUntil = now + PROBE_LEASE_MS;
	return true;
}
function recordSuccess(model: string) {
	breakers.delete(model);
}
function recordFailure(model: string) {
	const b = breakers.get(model) ?? { failures: 0, openedAt: 0, cooldownMs: BREAKER_COOLDOWN_MS, probeInFlight: false, probeUntil: 0 };
	b.failures++;
	b.probeInFlight = false;
	b.probeUntil = 0;
	if (b.failures >= BREAKER_THRESHOLD) {
		b.openedAt = Date.now();
		b.cooldownMs = breakerCooldownMs(b.failures);
	}
	breakers.set(model, b);
}
function stateDir() {
	return process.env.AESTHETIK_STATE_DIR ?? join(homedir(), ".local", "state", "aesthetik");
}
function winnersPath() {
	return join(stateDir(), "rewrite-winners.jsonl");
}
function recordLatency(model: string, ms: number, ok: boolean) {
	const l = latency.get(model) ?? { ewmaMs: ms, samples: 0, lastMs: ms };
	l.ewmaMs = l.samples === 0 ? ms : l.ewmaMs * 0.7 + ms * 0.3;
	l.samples++;
	l.lastMs = ms;
	latency.set(model, l);
	if (ok) {
		const s = successEwma.get(model) ?? { ewmaMs: ms, samples: 0 };
		s.ewmaMs = s.samples === 0 ? ms : s.ewmaMs * 0.7 + ms * 0.3;
		s.samples++;
		successEwma.set(model, s);
	}
	try {
		mkdirSync(stateDir(), { recursive: true });
		appendFileSync(winnersPath(), JSON.stringify({ ts: new Date().toISOString(), model, latencyMs: Math.round(ms), ok }) + "\n");
	} catch {
		// winners log is a cache, never a failure mode
	}
}
/** Replay the winners log once to seed fast-path ordering across restarts. */
function seedFromWinnersLog() {
	if (winnersSeeded) return;
	winnersSeeded = true;
	try {
		const path = winnersPath();
		if (!existsSync(path)) return;
		const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-200);
		for (const line of lines) {
			try {
				const e = JSON.parse(line);
				if (e.ok && typeof e.model === "string" && typeof e.latencyMs === "number") {
					const s = successEwma.get(e.model) ?? { ewmaMs: e.latencyMs, samples: 0 };
					s.ewmaMs = s.samples === 0 ? e.latencyMs : s.ewmaMs * 0.7 + e.latencyMs * 0.3;
					s.samples++;
					successEwma.set(e.model, s);
				}
			} catch {}
		}
	} catch {}
}
/** Adaptive fail-fast ceiling per attempt from measured latency. */
function attemptTimeoutMs(model: string): number {
	const base = successEwma.get(model)?.ewmaMs ?? latency.get(model)?.ewmaMs;
	if (base === undefined) return 40_000;
	// Integer ms: the lib enforces it, keep the contract explicit here too.
	return Math.round(Math.min(45_000, Math.max(2_000, base * 4)));
}
async function acquireSlot(timeoutMs: number = SLOT_WAIT_MS): Promise<boolean> {
	if (inFlight < MAX_CONCURRENT_REWRITES) {
		inFlight++;
		return true;
	}
	return await new Promise<boolean>((resolve) => {
		const waiter = () => {
			clearTimeout(timer);
			inFlight++;
			resolve(true);
		};
		const timer = setTimeout(() => {
			const idx = waiters.indexOf(waiter);
			if (idx >= 0) waiters.splice(idx, 1);
			resolve(false);
		}, timeoutMs);
		waiters.push(waiter);
	});
}
function releaseSlot() {
	inFlight--;
	const next = waiters.shift();
	if (next) next();
}
export function routerInfo() {
	seedFromWinnersLog();
	const chain = modelChain();
	return {
		baseUrl: baseUrl(),
		model: process.env.AESTHETIK_MODEL ?? (pickedModel || orderedChain(chain)[0]),
		models: orderedChain(chain),
		auth: envKey() ? "env" : "keyring-or-none",
		enabled: rewriteEnabled(),
		rewrite: { ...metrics, inFlight },
		breakers: Object.fromEntries(
			chain.map((m) => {
				const b = breakers.get(m);
				return [m, b ? { failures: b.failures, open: breakerOpen(m) } : { failures: 0, open: false }];
			}),
		),
		latency: Object.fromEntries(
			chain.map((m) => {
				const l = latency.get(m);
				const s = successEwma.get(m);
				return [m, { ewmaMs: l ? Math.round(l.ewmaMs) : null, samples: l?.samples ?? 0, lastMs: l ? Math.round(l.lastMs) : null, successEwmaMs: s ? Math.round(s.ewmaMs) : null }];
			}),
		),
	};
}
export async function rewriteSource(spec: any, cfg: AesthetikConfig) {
	const prompt = resolvePreset(cfg, spec.preset)?.preset.prompt;
	if (!rewriteEnabled() || !prompt || spec.format !== "md") {
		metrics.skipped++;
		return { ...spec, rewriteStatus: "skipped" };
	}
	if (typeof spec.source === "string" && spec.source.length > MAX_REWRITE_SOURCE_CHARS) {
		metrics.skipped++;
		console.error("[aesthetik] rewrite skipped-oversize preset=" + spec.preset + " chars=" + spec.source.length + " limit=" + MAX_REWRITE_SOURCE_CHARS);
		return { ...spec, rewriteStatus: "skipped-oversize" };
	}
	const acquired = await acquireSlot(SLOT_WAIT_MS);
	if (!acquired) {
		metrics.failed++;
		console.error("[aesthetik] rewrite slot wait timed out after " + SLOT_WAIT_MS + "ms, keeping source preset=" + spec.preset);
		return { ...spec, rewriteStatus: "failed-fallback" };
	}
	try {
		seedFromWinnersLog();
		const key = await getKey().catch(() => undefined);
		if (!key && !warnedNoKey) {
			warnedNoKey = true;
			console.error("[aesthetik] rewrite: no router key (env/kryptos), sending unauthenticated");
		}
		const chain = orderedChain().filter((m) => {
			if (breakerOpen(m) || !acquireProbe(m)) {
				metrics.breakerSkips++;
				console.error(`[aesthetik] rewrite breaker open/probe-in-flight, skipping model=${m}`);
				return false;
			}
			return true;
		});
		if (chain.length === 0) {
			metrics.failed++;
			console.error("[aesthetik] rewrite failed all candidates (all breakers open), keeping source");
			return { ...spec, rewriteStatus: "failed-fallback" };
		}
		const hedgeMs = Number(process.env.AESTHETIK_REWRITE_HEDGE_MS ?? 300);
		const backoffMs = Number(process.env.AESTHETIK_REWRITE_BACKOFF_MS ?? 500);
		try {
			let winner: { model: string; text: string; latencyMs: number } | undefined;
			let lastErr: any;
			// One hard budget across both rounds: round 2 only gets what is
			// left of REWRITE_DEADLINE_MS, so a mint can never hang past it.
			const rewriteDeadline = Date.now() + rewriteDeadlineMs();
			for (let round = 0; round < 2 && !winner; round++) {
				const remainingMs = rewriteDeadline - Date.now();
				if (remainingMs <= 0) {
					lastErr = lastErr ?? new Error("rewrite deadline exceeded");
					break;
				}
				try {
					winner = await raceChat({
						models: chain,
						messages: [
							{ role: "system", content: prompt },
							{ role: "user", content: spec.title + "\n\n" + spec.source },
						],
						key: key,
						timeoutFor: attemptTimeoutMs,
						maxTokens: 8000,
						temperature: 0.3,
						hedgeMs,
						deadlineMs: remainingMs,
						onAttemptOk: (model, ms) => recordLatency(model, ms, true),
						onAttemptFail: (model, err, ms) => {
							recordLatency(model, ms, false);
							recordFailure(model);
							console.error("[aesthetik] rewrite candidate failed model=" + model + ":", `chat model=${model} latencyMs=${Math.round(ms)}: ${String(err?.message ?? err).slice(0, 160)}`);
						},
					});
				} catch (e: any) {
					lastErr = e;
					if (round === 0) {
						console.error("[aesthetik] rewrite round 1 failed all candidates, retrying:", String(e?.message ?? e).slice(0, 160));
						const leftMs = rewriteDeadline - Date.now();
						if (leftMs <= 0) break;
						await Bun.sleep(Math.min(backoffMs, leftMs));
					}
				}
			}
			if (!winner) throw lastErr ?? new Error("rewrite failed");
			recordSuccess(winner.model);
			pickedModel = winner.model;
			metrics.ok++;
			console.error("[aesthetik] rewrite preset=" + spec.preset + " model=" + winner.model + " chars=" + winner.text.length + " latencyMs=" + Math.round(winner.latencyMs));
			return { ...spec, source: winner.text, rewriteModel: winner.model, rewriteStatus: "ok" };
		} catch (e: any) {
			metrics.failed++;
			console.error("[aesthetik] rewrite failed all candidates, keeping source:", String(e?.message ?? e).slice(0, 200));
			return { ...spec, rewriteStatus: "failed-fallback" };
		}
	} finally {
		releaseSlot();
	}
}
