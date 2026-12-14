import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig, resolvePreset } from "../src/config.js";
import { render } from "../src/render.js";
import { rewriteSource } from "../src/rewrite.js";

const cfg = loadConfig();

// Regression suite for the bounded-mint contract (2026-12-11 hang postmortem):
//   mint ALWAYS returns within a hard deadline (~60s) with
//   rewriteStatus ok | failed-fallback | skipped-oversize;
//   oversize source (>24000 chars) skips rewrite instead of hanging.
// No network: fetch is stubbed in every test that could reach the router.

const ENV_KEYS = [
	"AESTHETIK_MODEL",
	"AESTHETIK_MODELS",
	"AESTHETIK_REWRITE",
	"AESTHETIK_REWRITE_BACKOFF_MS",
	"AESTHETIK_REWRITE_HEDGE_MS",
	"AESTHETIK_REWRITE_DEADLINE_MS",
	"AESTHETIK_REWRITE_TIMEOUT_MS",
	"AESTHETIK_STATE_DIR",
	"PENS_ROUTER_API_KEY",
	"FREEINFERENCE_API_KEY",
	"AESTHETIK_ROUTER_API_KEY",
	"FLUXLING_ROUTER_URL",
	"AESTHETIK_MIMETITE_URL",
];
let saved: Record<string, string | undefined> = {};

const okJson = (content: string) => ({
	ok: true,
	status: 200,
	headers: new Headers({ "content-type": "application/json" }),
	json: async () => ({
		id: "x",
		object: "chat.completion",
		created: 0,
		model: "m",
		choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	}),
	text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
});

function stubFetch(handler: (url: string, init: any, call: number) => any) {
	const calls: Array<{ url: string; init: any }> = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: any, init: any) => {
			calls.push({ url: String(url), init });
			return handler(String(url), init, calls.length);
		}),
	);
	return calls;
}

function saveEnv() {
	saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
	// Isolated state dir + fake key: never the live router, never kryptos.
	process.env.AESTHETIK_STATE_DIR = "/tmp/aesthetik-test-bounds-state";
	process.env.PENS_ROUTER_API_KEY = "test-key";
	process.env.AESTHETIK_REWRITE_BACKOFF_MS = "0";
}

afterEach(() => {
	vi.unstubAllGlobals();
	for (const k of ENV_KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	saved = {};
});

const OVERSIZE_LIMIT = 24000;

describe("oversize source skips rewrite (no hang, no fetch)", () => {
	it("source over 24000 chars -> skipped-oversize, source unchanged, zero fetches", async () => {
		saveEnv();
		process.env.AESTHETIK_MODELS = "oversize-a";
		const calls = stubFetch(() => okJson("must not be called"));
		const source = "# Big\n\n" + "x".repeat(30000);
		const t0 = performance.now();
		const out: any = await rewriteSource({ source, format: "md", title: "Big", preset: "reddit" }, cfg);
		const elapsed = performance.now() - t0;
		expect(out.rewriteStatus).toBe("skipped-oversize");
		expect(out.source).toBe(source);
		expect(calls).toHaveLength(0);
		expect(elapsed).toBeLessThan(2000);
	});

	it("source at exactly 24000 chars still attempts rewrite (limit is exclusive)", async () => {
		saveEnv();
		process.env.AESTHETIK_MODELS = "bound-a";
		const calls = stubFetch(() => okJson("rewritten at boundary"));
		const source = "y".repeat(OVERSIZE_LIMIT);
		const out: any = await rewriteSource({ source, format: "md", title: "Edge", preset: "reddit" }, cfg);
		expect(out.rewriteStatus).toBe("ok");
		expect(out.source).toBe("rewritten at boundary");
		expect(calls.length).toBeGreaterThanOrEqual(1);
	});

	it("render() surfaces skipped-oversize and still produces a page", async () => {
		saveEnv();
		process.env.AESTHETIK_MODELS = "oversize-render-a";
		const calls = stubFetch(() => okJson("must not be called"));
		const cfg = loadConfig();
		const source = "# Big\n\n" + "word ".repeat(7000); // ~35k chars
		const out = await render({ source, format: "md", title: "Big", preset: "reddit" }, cfg);
		expect(out.rewriteStatus).toBe("skipped-oversize");
		expect(out.html).toContain("Big");
		expect(calls).toHaveLength(0);
	});
});

describe("rewrite deadline bounds a hanging router", () => {
	it("hanging fetch -> failed-fallback well within budget, source unchanged", async () => {
		saveEnv();
		process.env.AESTHETIK_MODELS = "deadline-a,deadline-b";
		process.env.AESTHETIK_REWRITE_HEDGE_MS = "50";
		// Deadline envs (both spellings set; implementation reads at least one).
		process.env.AESTHETIK_REWRITE_DEADLINE_MS = "400";
		process.env.AESTHETIK_REWRITE_TIMEOUT_MS = "400";
		// Fetch hangs until aborted; self-caps at 2.5s so a missing deadline
		// fails this test in bounded time instead of hanging the suite.
		const calls = stubFetch(
			(_url, init) =>
				new Promise((_resolve, reject) => {
					const t = setTimeout(() => reject(new Error("stub hang cap")), 2500);
					init?.signal?.addEventListener?.("abort", () => {
						clearTimeout(t);
						reject(new Error("aborted"));
					});
				}),
		);
		const source = "# T\n\nbody";
		const t0 = performance.now();
		const out: any = await rewriteSource({ source, format: "md", title: "T", preset: "reddit" }, cfg);
		const elapsed = performance.now() - t0;
		expect(out.rewriteStatus).toBe("failed-fallback");
		expect(out.source).toBe(source);
		expect(calls.length).toBeGreaterThanOrEqual(1);
		expect(elapsed).toBeLessThan(4000);
	}, 15000);
});

describe("AESTHETIK_REWRITE=0 disables rewrite without network", () => {
	it("rewriteSource -> skipped, no fetch", async () => {
		saveEnv();
		process.env.AESTHETIK_REWRITE = "0";
		const calls = stubFetch(() => okJson("must not be called"));
		const out: any = await rewriteSource({ source: "# T\n\nbody", format: "md", title: "T", preset: "reddit" }, cfg);
		expect(out.rewriteStatus).toBe("skipped");
		expect(out.source).toBe("# T\n\nbody");
		expect(calls).toHaveLength(0);
	});

	it("render() -> skipped status, page contains source, no fetch", async () => {
		saveEnv();
		process.env.AESTHETIK_REWRITE = "0";
		const calls = stubFetch(() => okJson("must not be called"));
		const cfg = loadConfig();
		const out = await render({ source: "# Hello\n\nworld", format: "md", title: "T", preset: "reddit" }, cfg);
		expect(out.rewriteStatus).toBe("skipped");
		expect(out.html).toContain("Hello");
		expect(calls).toHaveLength(0);
	});
});

describe("preset prompt resolution from config", () => {
	it("every config preset key has a non-trivial fluxling prompt (or explicit null = inert)", () => {
		for (const [key, preset] of Object.entries(cfg.presets)) {
			if (preset.prompt === null) continue; // dune-visual: explicitly inert
			expect(typeof preset.prompt, key).toBe("string");
			expect((preset.prompt as string).length, key).toBeGreaterThan(50);
		}
		expect(cfg.presets["dune-visual"]?.prompt).toBeNull();
	});

	it("display names resolve to canonical keys with matching prompts", () => {
		const cfg = loadConfig();
		for (const [key, preset] of Object.entries(cfg.presets)) {
			const resolved = resolvePreset(cfg, preset.name);
			expect(resolved?.key, preset.name).toBe(key);
			expect(typeof cfg.presets[resolved!.key]?.prompt === "string" || cfg.presets[resolved!.key]?.prompt === null, preset.name).toBe(true);
		}
		// The documented alias case:
		expect(resolvePreset(cfg, "wowhead-db")?.key).toBe("wowhead");
		expect(cfg.presets.wowhead?.prompt).toContain("Wowhead");
	});

	it("unknown preset resolves to undefined and rewriteSource skips without fetch", async () => {
		saveEnv();
		const cfg = loadConfig();
		expect(resolvePreset(cfg, "no-such-preset")).toBeUndefined();
		const calls = stubFetch(() => okJson("must not be called"));
		const out: any = await rewriteSource({ source: "# T\n\nbody", format: "md", title: "T", preset: "no-such-preset" }, cfg);
		expect(out.rewriteStatus).toBe("skipped");
		expect(calls).toHaveLength(0);
	});

	it("render() resolves display-name preset gwern.net to gwern styling offline", async () => {
		saveEnv();
		process.env.AESTHETIK_REWRITE = "0";
		const cfg = loadConfig();
		const out = await render({ source: "# T\n\nbody", format: "md", title: "T", preset: "gwern.net" }, cfg);
		expect(out.renderFallback).toBe(false);
		expect(out.html).toContain("#7a8bff"); // gwern accent from aesthetik.jsonc
	});
});
