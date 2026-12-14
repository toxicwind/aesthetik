import { afterEach, describe, expect, it, vi } from "vitest";
import { rewriteSource, routerInfo } from "../src/rewrite.js";
import { loadConfig } from "../src/config.js";

const cfg = loadConfig();

const ENV_KEYS = [
	"AESTHETIK_MODEL",
	"AESTHETIK_MODELS",
	"AESTHETIK_REWRITE",
	"AESTHETIK_REWRITE_BACKOFF_MS",
	"AESTHETIK_REWRITE_HEDGE_MS",
	"AESTHETIK_STATE_DIR",
	"PENS_ROUTER_API_KEY",
	"FREEINFERENCE_API_KEY",
	"AESTHETIK_ROUTER_API_KEY",
	"FLUXLING_ROUTER_URL",
	"AESTHETIK_MIMETITE_URL",
];
let saved: Record<string, string | undefined> = {};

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
const errJson = (status: number) => ({
	ok: false,
	status,
	headers: new Headers({ "content-type": "application/json" }),
	json: async () => ({ error: { message: "down", type: "server_error" } }),
	text: async () => JSON.stringify({ error: { message: "down" } }),
});
const spec = { source: "# T\n\nbody", format: "md", title: "T", preset: "reddit" };
const bodyModel = (init: any) => JSON.parse(init.body).model;

function saveEnv() {
	saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
	process.env.AESTHETIK_STATE_DIR = "/tmp/aesthetik-test-state";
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

describe("rewrite contract (canonical fluxling chain, hedged race)", () => {
	it("sends Bearer auth, races the explicit chain, first success wins", async () => {
		saveEnv();
		// Unique model names + hedge=0 + delayed winner: deterministic regardless
		// of EWMA/winners-log seeding from other test files sharing this process
		// (the canonical chain flaked in full-suite order: seeded gpt-oss EWMA
		// led the race, hedge never fired, only 1 call was made).
		process.env.AESTHETIK_MODELS = "race-a,race-b";
		process.env.AESTHETIK_REWRITE_HEDGE_MS = "0";
		const calls = stubFetch(async (_url, init) => {
			if (bodyModel(init) === "race-a") return errJson(503);
			await Bun.sleep(20);
			return okJson("rewritten body");
		});
		const out: any = await rewriteSource({ ...spec }, cfg);
		expect(out.rewriteStatus).toBe("ok");
		expect(out.source).toBe("rewritten body");
		expect(out.rewriteModel).toBe("race-b");
		expect(calls.length).toBeGreaterThanOrEqual(2);
		expect(calls[0].url.endsWith("/v1/chat/completions")).toBe(true);
		expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer test-key");
		expect(new Set(calls.map((c) => bodyModel(c.init)))).toEqual(new Set(["race-a", "race-b"]));
	});

	it("all chain failures fall back to source with failed-fallback status", async () => {
		saveEnv();
		const calls = stubFetch(() => errJson(503));
		const out: any = await rewriteSource({ ...spec }, cfg);
		expect(out.rewriteStatus).toBe("failed-fallback");
		expect(out.source).toBe(spec.source);
		expect(calls).toHaveLength(4);
	});

	it("unknown preset is identity: skipped status, no fetch", async () => {
		saveEnv();
		const calls = stubFetch(() => okJson("should not be called"));
		const out: any = await rewriteSource({ ...spec, preset: "plain" }, cfg);
		expect(out.rewriteStatus).toBe("skipped");
		expect(out.source).toBe(spec.source);
		expect(calls).toHaveLength(0);
	});

	it("hedged launch: healthy leader wins alone, backups never fire", async () => {
		saveEnv();
		process.env.AESTHETIK_MODELS = "hedge-a,hedge-b";
		const calls = stubFetch(() => okJson("leader wins"));
		const out: any = await rewriteSource({ ...spec }, cfg);
		expect(out.rewriteStatus).toBe("ok");
		expect(out.rewriteModel).toBe("hedge-a");
		expect(calls).toHaveLength(1);
	});

	it("fast path hot: proven winner leads the next race ordering", async () => {
		saveEnv();
		process.env.AESTHETIK_MODELS = "ewma-a,ewma-b";
		stubFetch((_url, init) => (bodyModel(init) === "ewma-a" ? errJson(503) : okJson("ewma-b wins")));
		const out: any = await rewriteSource({ ...spec }, cfg);
		expect(out.rewriteModel).toBe("ewma-b");
		expect(routerInfo().models[0]).toBe("ewma-b");
	});
});
