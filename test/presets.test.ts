import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";

const root = join(import.meta.dir, "..");
const cfg = loadConfig();
type PresetEntry = [string, { lua: string; prompt?: string | null }];

describe("preset registry coherence", () => {
	it("every preset has a lua feeder and a fluxling prompt; reddit exists, plain does not", () => {
		for (const [name, preset] of Object.entries(cfg.presets) as PresetEntry[]) {
			expect(existsSync(join(root, "lua", preset.lua + ".lua")), name).toBe(true);
			// prompt is config SSOT: non-empty string, or null = explicitly inert (dune-visual)
			expect(preset.prompt === null || (typeof preset.prompt === "string" && preset.prompt.length > 0), name).toBe(true);
		}
		expect(cfg.presets.reddit).toBeTruthy();
		expect((cfg.presets as any).plain).toBeUndefined();
	});

	it("every lua feeder except the md.lua core is registered in aesthetik.jsonc", () => {
		const registered = new Set((Object.values(cfg.presets) as { lua: string }[]).map((p) => p.lua));
		for (const f of readdirSync(join(root, "lua")).filter((f) => f.endsWith(".lua") && f !== "md.lua")) {
			expect(registered.has(f.replace(/\.lua$/, "")), f).toBe(true);
		}
	});

	it("every preset lua parses under Fengari (md.lua + preset)", async () => {
		const fengari: any = await import("fengari");
		const { luaL_loadbuffer, luaL_newstate } = fengari.lauxlib;
		const { lua_close } = fengari.lua;
		const md = readFileSync(join(root, "lua", "md.lua"), "utf8");
		for (const [, preset] of Object.entries(cfg.presets) as PresetEntry[]) {
			const script = md + "\n" + readFileSync(join(root, "lua", preset.lua + ".lua"), "utf8");
			const L = luaL_newstate();
			const rc = luaL_loadbuffer(L, fengari.to_luastring(script), script.length, "preset");
			lua_close(L);
			expect(rc, preset.lua).toBe(0);
		}
	});
});
