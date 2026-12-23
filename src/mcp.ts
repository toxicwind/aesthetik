#!/usr/bin/env bun
/**
 * aesthetik MCP server — page-mint + static site tools for LLM clients (stdio, newline JSON-RPC).
 *
 * Run: `bun src/mcp.ts` (or `aesthetik mcp`). Register with a gateway as a
 * stdio MCP server. stdout is the protocol channel; diagnostics go to stderr.
 */
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { loadConfig, resolvePreset } from "./config.ts";
import { render } from "./render.ts";
import { routerInfo } from "./rewrite.ts";
import {
	deletePage,
	deleteSite,
	getPage,
	initStore,
	listPages,
	listSites,
	savePage,
	saveSite,
	type PageMeta,
	type SiteFile,
} from "./store.ts";

const cfg = loadConfig();
initStore(cfg.server.stateDir);

function isStale(pg: PageMeta): boolean {
	const fetched = pg.fetchedAt ? Date.parse(pg.fetchedAt) : 0;
	return Date.now() - fetched > (pg.ttlMs ?? 300000);
}

const TOOLS = [
	{
		name: "aesthetik_mint",
		description:
			"Mint a permanent hosted page: fluxling voice rewrite (preset) + Lua render. update=true overwrites an existing slug. format=live: source is an http(s) URL fetched at mint; page re-fetches after ttlMs (default 300000) when viewed.",
		inputSchema: {
			type: "object",
			properties: {
				source: { type: "string" },
				format: { type: "string", enum: ["md", "code", "diff", "json", "table", "html", "live"] },
				title: { type: "string" },
				preset: { type: "string", enum: ["reddit", "gwern", "substack", "wowhead", "dune-visual"] },
				slug: { type: "string" },
				model: { type: "string" },
				update: { type: "boolean" },
				ttlMs: { type: "number" },
			},
			required: ["source"],
		},
	},
	{
		name: "aesthetik_list",
		description: "List minted pages, optionally filtered by title query and/or preset.",
		inputSchema: {
			type: "object",
			properties: { q: { type: "string" }, preset: { type: "string" } },
		},
	},
	{
		name: "aesthetik_get",
		description: "Get one minted page by slug (metadata + html).",
		inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
	},
	{
		name: "aesthetik_delete",
		description: "Delete a minted page by slug.",
		inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
	},
	{
		name: "aesthetik_site_list",
		description: "List deployed static sites served at /s/<slug>/.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "aesthetik_site_deploy",
		description: "Deploy a static site (HTML/CSS/JS/SVG/MD/images) served at /s/<slug>/ with SPA fallback.",
		inputSchema: {
			type: "object",
			properties: {
				slug: { type: "string" },
				title: { type: "string" },
				files: {
					type: "array",
					items: {
						type: "object",
						properties: {
							path: { type: "string" },
							contentType: { type: "string" },
							dataBase64: { type: "string" },
						},
						required: ["path", "dataBase64"],
					},
				},
			},
			required: ["files"],
		},
	},
	{
		name: "aesthetik_site_delete",
		description: "Delete a deployed static site by slug.",
		inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
	},
	{
		name: "aesthetik_health",
		description: "Daemon state: port, page count, site count, fluxling rewrite router status, live page stats.",
		inputSchema: { type: "object", properties: {} },
	},
];

function slugify(s: string, index: string[]): string {
	const base =
		(s || "page").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page";
	let slug = base;
	let n = 1;
	while (index.includes(slug)) {
		n++;
		slug = `${base}-${n}`;
	}
	return slug;
}

function send(payload: unknown): void {
	process.stdout.write(JSON.stringify(payload) + "\n");
}
function toolResult(id: unknown, text: string, isError = false): void {
	send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } });
}

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
	switch (name) {
		case "aesthetik_health": {
			const all = listPages();
			const live = all.filter((x) => x.format === "live");
			const sites = listSites();
			return {
				ok: true,
				port: cfg.server.port,
				pages: all.length,
				sites: sites.length,
				presets: Object.keys(cfg.presets),
				rewrite: routerInfo(),
				live: { pages: live.length, stale: live.filter(isStale).length },
			};
		}
		case "aesthetik_list": {
			const q = typeof args.q === "string" ? args.q.toLowerCase() : "";
			const preset = typeof args.preset === "string" ? args.preset : "";
			return listPages().filter(
				(pg) =>
					(!q || pg.title.toLowerCase().includes(q) || pg.slug.includes(q)) &&
					(!preset || pg.preset === preset),
			);
		}
		case "aesthetik_get": {
			const slug = typeof args.slug === "string" ? args.slug : "";
			const pg = getPage(slug);
			if (!pg) throw new Error(`page not found: ${slug}`);
			return pg;
		}
		case "aesthetik_delete": {
			const slug = typeof args.slug === "string" ? args.slug : "";
			return { ok: deletePage(slug), slug };
		}
		case "aesthetik_site_list": {
			return { ok: true, sites: listSites() };
		}
		case "aesthetik_site_deploy": {
			const files = args.files as SiteFile[] | undefined;
			if (!Array.isArray(files) || files.length === 0) throw new Error("files[] required");
			const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : "site";
			const existing = listSites().map((s) => s.slug);
			const slug = typeof args.slug === "string" && args.slug.trim() ? slugify(args.slug.trim(), []) : slugify(title, existing);
			const meta = saveSite(slug, title, files);
			return { ok: true, slug, url: `/s/${slug}/`, title, fileCount: meta.fileCount, totalBytes: meta.totalBytes, updated: existing.includes(slug) };
		}
		case "aesthetik_site_delete": {
			const slug = typeof args.slug === "string" ? args.slug : "";
			return { ok: deleteSite(slug), slug };
		}
		case "aesthetik_mint": {
			const source = typeof args.source === "string" ? args.source : "";
			if (!source.trim()) throw new Error("source required");
			const format = typeof args.format === "string" ? args.format : "md";
			const title = typeof args.title === "string" ? args.title : "minted page";
			const presetRaw = typeof args.preset === "string" ? args.preset : "reddit";
			const preset = resolvePreset(cfg, presetRaw)?.key ?? presetRaw;
			const model = typeof args.model === "string" ? args.model : undefined;
			const update = args.update === true;
			const ttlMs = typeof args.ttlMs === "number" ? args.ttlMs : undefined;
			const pages = listPages();
			const slugs = pages.map((p) => p.slug);
			const wantSlug = typeof args.slug === "string" && args.slug ? args.slug : undefined;
			const slug = wantSlug ?? slugify(title, slugs);
			if (slugs.includes(slug) && !update) {
				throw new Error(`slug '${slug}' exists; pass a different slug or update=true`);
			}
			const { html, rewriteModel, renderFallback, rewriteStatus, fetchedAt, sourceUrl } = await render({ source, format, title, preset, model, ttlMs }, cfg);
			const sourceHash = createHash("sha1").update(source).digest("hex");
			savePage({
				slug,
				title,
				format,
				preset,
				html,
				mintedAt: new Date().toISOString(),
				sourceHash,
				rewriteModel,
				sourceUrl,
				ttlMs: format === "live" ? (ttlMs ?? 300000) : undefined,
				fetchedAt,
			});
			return {
				ok: true,
				slug,
				url: `/p/${slug}`,
				exportUrl: `/export/${slug}.html`,
				preset,
				model: model ?? "auto",
				rewriteModel: rewriteModel ?? null,
				renderFallback: !!renderFallback,
				rewriteStatus: rewriteStatus ?? "skipped",
				sourceHash,
				updated: slugs.includes(slug),
				live: format === "live" ? { sourceUrl, ttlMs: ttlMs ?? 300000, fetchedAt } : undefined,
			};
		}
		default:
			throw new Error(`unknown tool: ${name}`);
	}
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
	const trimmed = line.trim();
	if (!trimmed) continue;
	let msg: { id?: unknown; method?: string; params?: Record<string, unknown> };
	try {
		msg = JSON.parse(trimmed) as typeof msg;
	} catch {
		continue;
	}
	const { id, method, params } = msg;
	try {
		if (method === "initialize") {
			send({
				jsonrpc: "2.0",
				id,
				result: {
					protocolVersion: "2024-11-05",
					capabilities: { tools: {} },
					serverInfo: { name: "aesthetik", version: "1.0.0" },
				},
			});
		} else if (method === "ping") {
			send({ jsonrpc: "2.0", id, result: {} });
		} else if (method === "tools/list") {
			send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
		} else if (method === "tools/call") {
			const name = typeof params?.name === "string" ? params.name : "";
			const args = (params?.arguments ?? {}) as Record<string, unknown>;
			try {
				const result = await callTool(name, args);
				toolResult(id, JSON.stringify(result, null, 2));
			} catch (error) {
				toolResult(id, error instanceof Error ? error.message : String(error), true);
			}
		} else if (id !== undefined) {
			send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
		}
	} catch (error) {
		process.stderr.write(`[aesthetik-mcp] ${error instanceof Error ? error.message : String(error)}\n`);
		if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32603, message: "internal error" } });
	}
}
