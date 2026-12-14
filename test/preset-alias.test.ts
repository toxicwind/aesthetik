import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { render } from "../src/render.js";
import { rewriteSource } from "../src/rewrite.js";

const cfg = loadConfig();
const MD = "# T\n\n| Augment | DB id | Tier |\n|---|---|---|\n| Overlong Edge | 23282 | S |\n| Weighted Core | 23283 | A |\n";

const ENV_KEYS = ["AESTHETIK_REWRITE", "AESTHETIK_STATE_DIR", "PENS_ROUTER_API_KEY"];
let saved: Record<string, string | undefined> = {};
function saveEnv() {
	saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
}
afterEach(() => {
	vi.unstubAllGlobals();
	for (const k of ENV_KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	saved = {};
});

describe("preset display-name alias (wowhead-db -> wowhead)", () => {
	it("renders wowhead styling for the wowhead-db alias, with balanced style tags and tier chips", async () => {
		saveEnv();
		process.env.AESTHETIK_REWRITE = "0";
		const { html, renderFallback } = await render({ source: MD, format: "md", title: "T", preset: "wowhead-db" }, cfg);
		expect(renderFallback).toBe(false);
		expect(html).toContain('class="wowhead-db"');
		expect(html).toContain("#ffd100"); // wowhead accent, not reddit #ff4500
		expect(html).not.toContain("#ff4500");
		expect(html).toContain('class="tier tier-S"');
		expect(html).toContain('class="tier tier-A"');
		const open = (html.match(/<style/g) ?? []).length;
		const close = (html.match(/<\/style>/g) ?? []).length;
		expect(close).toBe(open);
	});

	it("renders identical wowhead styling for the canonical wowhead key", async () => {
		saveEnv();
		process.env.AESTHETIK_REWRITE = "0";
		const { html } = await render({ source: MD, format: "md", title: "T", preset: "wowhead" }, cfg);
		expect(html).toContain('class="wowhead-db"');
		expect(html).toContain('class="tier tier-S"');
	});

	it("fluxling rewrite fires for the wowhead-db alias (prompt resolved, not skipped)", async () => {
		saveEnv();
		process.env.PENS_ROUTER_API_KEY = "test-key";
		process.env.AESTHETIK_STATE_DIR = "/tmp/aesthetik-test-state";
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				status: 200,
				headers: new Headers({ "content-type": "application/json" }),
				json: async () => ({
					id: "x",
					object: "chat.completion",
					created: 0,
					model: "m",
					choices: [{ index: 0, message: { role: "assistant", content: "rewritten via alias" }, finish_reason: "stop" }],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				}),
				text: async () => JSON.stringify({ choices: [{ message: { content: "rewritten via alias" } }] }),
			})),
		);
		const out: any = await rewriteSource({ source: MD, format: "md", title: "T", preset: "wowhead-db" }, cfg);
		expect(out.rewriteStatus).toBe("ok");
		expect(out.source).toBe("rewritten via alias");
	});
});
