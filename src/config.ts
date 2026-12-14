// config.ts — load aesthetik.jsonc (JSONC: strip comments + allow trailing commas),
// validated against a zod schema so registry drift fails fast at boot.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export interface Preset {
	lua: string;
	name: string;
	serif: boolean;
	uppercaseHeaders: boolean;
	accent: string;
	footnotes?: boolean;
	/**
	 * Fluxling voice-rewrite prompt (config is the single source; rewrite.ts
	 * reads it from here). `null` = explicitly inert: no rewrite attempt,
	 * rewriteStatus "skipped" (e.g. dune-visual, whose Lua renders SVG
	 * deterministically from JSON). `undefined` = field absent — the boot
	 * gate in index.ts treats that as a fatal registry error.
	 */
	prompt?: string | null;
}
export interface AesthetikConfig {
	server: { port: number; host: string; stateDir: string; cron: string | null };
	theme: { dark: boolean; bg: string; fg: string; accent: string; muted: string; font: string };
	presets: Record<string, Preset>;
}

const PresetSchema = z.object({
	lua: z.string().min(1),
	name: z.string().min(1),
	serif: z.boolean(),
	uppercaseHeaders: z.boolean(),
	accent: z.string().min(1),
	footnotes: z.boolean().optional(),
	prompt: z.string().min(1).nullable().optional(),
});
const ConfigSchema = z.object({
	server: z.object({
		port: z.number().int().positive(),
		host: z.string().min(1),
		stateDir: z.string().min(1),
		cron: z.string().nullable(),
	}),
	theme: z.object({
		dark: z.boolean(),
		bg: z.string().min(1),
		fg: z.string().min(1),
		accent: z.string().min(1),
		muted: z.string().min(1),
		font: z.string().min(1),
	}),
	presets: z.record(z.string(), PresetSchema).refine((p) => Object.keys(p).length > 0, "at least one preset required"),
});

// Strip line comments (//), block comments (/* */) and trailing commas — the
// JSONC trio. String-aware single pass: comment/comma markers INSIDE a JSON
// string (e.g. a preset prompt containing "//" or ",}") are copied verbatim.
// The previous regex version corrupted such strings (block-comment regex ran
// over string contents; the // regex only spared "://" by accident).
export function jsoncToJson(src: string): string {
	let out = "";
	let i = 0;
	const n = src.length;
	while (i < n) {
		const c = src[i];
		if (c === '"') {
			// copy the whole string verbatim, honoring backslash escapes
			out += c;
			i++;
			while (i < n) {
				const s = src[i];
				out += s;
				i++;
				if (s === "\\") {
					if (i < n) { out += src[i]; i++; }
				} else if (s === '"') break;
			}
			continue;
		}
		if (c === "/" && src[i + 1] === "/") {
			while (i < n && src[i] !== "\n") i++;
			continue;
		}
		if (c === "/" && src[i + 1] === "*") {
			i += 2;
			while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
			i = Math.min(n, i + 2);
			continue;
		}
		if (c === ",") {
			// trailing comma? lookahead past whitespace/comments to } or ]
			let j = i + 1;
			for (;;) {
				while (j < n && /\s/.test(src[j])) j++;
				if (src[j] === "/" && src[j + 1] === "/") { while (j < n && src[j] !== "\n") j++; continue; }
				if (src[j] === "/" && src[j + 1] === "*") { j += 2; while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j++; j = Math.min(n, j + 2); continue; }
				break;
			}
			if (src[j] === "}" || src[j] === "]") { i++; continue; } // drop the comma
			out += c;
			i++;
			continue;
		}
		out += c;
		i++;
	}
	return out;
}

export function loadConfig(path = join(import.meta.dir, "..", "aesthetik.jsonc")): AesthetikConfig {
	const raw = readFileSync(path, "utf8");
	return ConfigSchema.parse(JSON.parse(jsoncToJson(raw))) as AesthetikConfig;
}

/** Resolve a preset by registry key OR display name (e.g. "wowhead-db" -> key "wowhead"). */
export function resolvePreset(cfg: AesthetikConfig, name: string): { key: string; preset: Preset } | undefined {
	if (cfg.presets[name]) return { key: name, preset: cfg.presets[name] };
	for (const [key, preset] of Object.entries(cfg.presets)) {
		if (preset.name === name) return { key, preset };
	}
	return undefined;
}
