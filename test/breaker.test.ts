import { afterEach, describe, expect, it, vi } from "vitest";
import { rewriteSource } from "../src/rewrite.js";
import { loadConfig } from "../src/config.js";

const cfg = loadConfig();

const ENV_KEYS = ["AESTHETIK_MODEL", "AESTHETIK_MODELS", "AESTHETIK_REWRITE_BACKOFF_MS", "PENS_ROUTER_API_KEY", "FREEINFERENCE_API_KEY", "AESTHETIK_ROUTER_API_KEY"];
let saved: Record<string, string | undefined> = {};

const errJson = (status: number) => ({
	ok: false,
	status,
	headers: new Headers({ "content-type": "application/json" }),
	json: async () => ({ error: { message: "down", type: "server_error" } }),
	text: async () => JSON.stringify({ error: { message: "down" } }),
});
const spec = { source: "# T\n\nbody", format: "md", title: "T", preset: "reddit" };

afterEach(() => {
	vi.unstubAllGlobals();
	for (const k of ENV_KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	saved = {};
});

describe("circuit breaker", () => {
	it("opens after threshold failures and skips tripped models without fetching", async () => {
		saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
		process.env.AESTHETIK_MODELS = "breaker-a,breaker-b";
		process.env.AESTHETIK_REWRITE_BACKOFF_MS = "0";
		process.env.PENS_ROUTER_API_KEY = "test-key";
		let fetchCount = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				fetchCount++;
				return errJson(503);
			}),
		);
		// 2 calls x 2 rounds x 2 models = 4 consecutive failures per model -> both breakers open
		for (let i = 0; i < 2; i++) {
			const out: any = await rewriteSource({ ...spec }, cfg);
			expect(out.rewriteStatus).toBe("failed-fallback");
		}
		expect(fetchCount).toBe(8);
		// next call: all breakers open, no fetch at all
		const out: any = await rewriteSource({ ...spec }, cfg);
		expect(out.rewriteStatus).toBe("failed-fallback");
		expect(fetchCount).toBe(8);
	});
});
