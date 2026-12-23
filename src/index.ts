#!/usr/bin/env bun
/**
 * aesthetik — on-demand hosted aesthetic page-mint + gallery + static sites.
 *
 * POST content (md/code/diff/json/table/live) → a PERMANENT hosted page at
 * /p/<slug>, kept in a browsable gallery at /. JSONC look via aesthetik.jsonc,
 * Lua renderers + fluxling rewriter presets.
 * live format: source is an http(s) URL; the page re-fetches + re-renders
 * when its ttlMs expires (stale snapshot served if the source is down).
 * Static sites: POST /site {slug, title, files:[{path, contentType,
 * dataBase64}]} deploys a built frontend (Vite/Svelte dist) served at
 * /s/<slug>/ with SPA fallback to index.html.
 *
 * Endpoints:
 *   POST /mint {source, format, title, preset?, slug?, ttlMs?} -> {ok, slug, url}
 *   POST /site {slug?, title, files} -> {ok, slug, url}
 *   GET  /            gallery index of all minted pages
 *   GET  /sites       list deployed static sites
 *   GET  /s/<slug>/…  static site files (SPA fallback to index.html)
 *   GET  /p/<slug>    the minted page (live pages revalidate when stale)
 *   GET  /export/<slug>.html   standalone self-contained .html
 *   GET  /theme/diamond/<pen>.svg  per-pen bare diamond favicon SVG
 *   GET  /health      daemon state (rewrite router + live page stats)
 *   DELETE /p/<slug>  remove a page
 *   DELETE /s/<slug>  remove a static site
 */
import { createHash } from "node:crypto";
import { render } from "./render.ts";
import { routerInfo } from "./rewrite.ts";
import { initStore, savePage, listPages, getPage, deletePage, listSites, saveSite, getSiteFile, deleteSite, type Page, type PageMeta, type SiteFile } from "./store.ts";
import { loadConfig, resolvePreset } from "./config.ts";
import { renderRootDashboard } from "./dashboard.ts";
import { generateSiteHtml, probePensHealth } from "./site-gen.ts";
import { compileTheme, createThemeSseStream, getThemeManifest, startThemeWatcher } from "../theme/pipeline.ts";
import { renderPenDiamondSvg } from "../theme/tokens.schema.ts";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const cfg = loadConfig();
// store stateDir comes from config (previously ignored: index.ts imported a
// nonexistent loadStore and never called initStore, so the hardcoded default
// in store.ts silently won; mcp.ts already wired this correctly).
initStore(cfg.server.stateDir);
for (const [presetName, presetCfg] of Object.entries(cfg.presets)) {
	const luaPath = join(import.meta.dir, "..", "lua", presetCfg.lua + ".lua");
	if (!existsSync(luaPath)) { console.error(`[aesthetik] FATAL preset ${presetName}: missing lua feeder ${luaPath}`); process.exit(1); }
	// prompt lives in aesthetik.jsonc (single source): a non-empty string, or
	// explicit null = inert/skipped (dune-visual). Absent/empty is fatal.
	if (presetCfg.prompt === undefined || presetCfg.prompt === "") { console.error(`[aesthetik] FATAL preset ${presetName}: missing fluxling prompt (aesthetik.jsonc presets.${presetName}.prompt)`); process.exit(1); }
}
console.error(`[aesthetik] registry ok: ${Object.keys(cfg.presets).length} presets (lua feeder + fluxling prompt each)`);
const bootManifest = compileTheme();
startThemeWatcher();
console.error(`[aesthetik] theme mainline ok: rev=${bootManifest.rev} contrast=${bootManifest.contrast.aaPass}/${bootManifest.contrast.total} AA`);
const PORT = cfg.server.port;

// Verbose daemon log (always-on; the point of aesthetik is observability).
function log(...parts: unknown[]) {
  const ts = new Date().toISOString();
  console.error(`[aesthetik ${ts}]`, ...parts);
}

function logReq(method: string, path: string, status: number, ms: number, extra = "") {
  log(`${method} ${path} -> ${status} (${ms}ms)${extra ? ` ${extra}` : ""}`);
}

// bytes -> a usable slug (kebab, deduped with counter)
function slugify(s: string, index: string[]) {
  const base = (s || "page").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  let slug = base;
  let n = 1;
  while (index.includes(slug)) { n++; slug = `${base}-${n}`; }
  return slug;
}

// live pages: re-fetch + re-render once their ttl expires; serve the stale
// snapshot if the source is unreachable. Single-flight per slug.
const refreshing = new Set<string>();
function isStale(pg: PageMeta): boolean {
  const fetched = pg.fetchedAt ? Date.parse(pg.fetchedAt) : 0;
  return Date.now() - fetched > (pg.ttlMs ?? 300000);
}
async function refreshLive(pg: Page): Promise<Page | null> {
  if (refreshing.has(pg.slug)) return null;
  refreshing.add(pg.slug);
  try {
    const r = await render({ source: pg.sourceUrl!, format: "live", title: pg.title, preset: pg.preset }, cfg);
    const updated: Page = { ...pg, html: r.html, fetchedAt: r.fetchedAt, rewriteModel: r.rewriteModel };
    savePage(updated);
    log(`live refresh ${pg.slug} ok`);
    return updated;
  } catch (e) {
    log(`live refresh ${pg.slug} FAILED (serving stale): ${String(e).slice(0, 200)}`);
    return null;
  } finally { refreshing.delete(pg.slug); }
}

const SITE_MAX_BYTES = 25 * 1024 * 1024;
// Mint source cap: unbounded source fed the rewrite hang (multi-doc ~30KB+
// sources never returned). 200KB is far above legitimate single-doc mints;
// oversize is a clean 413, never a hang. (Rewrite-side oversize skipping is
// rewrite.ts's job; this is the hard intake bound.)
const MINT_MAX_SOURCE_BYTES = 200 * 1024;
// Squawk announce: append a dated block to the fleet channel file on
// mint/site deploy (fleet-talk/fleet.md). Never fails the request.
// Disable with AESTHETIK_SQUAWK=0; override path with AESTHETIK_SQUAWK_FILE.
function announceSquawk(kind: string, title: string, slug: string, urlPath: string, extra: string) {
  if (process.env.AESTHETIK_SQUAWK === "0") return;
  const file = process.env.AESTHETIK_SQUAWK_FILE ?? "/home/toxic/pens/fleet-talk/fleet.md";
  try {
    appendFileSync(file, `\n## ${new Date().toISOString()} — aesthetik (${kind})\n- ${title} → ${urlPath} ${extra}\n  http://100.72.199.93:${PORT}${urlPath}\n`);
    log(`squawk announce ${kind} ${slug}`);
  } catch (e) {
    log(`squawk announce FAILED ${kind} ${slug}: ${String(e).slice(0, 120)}`);
  }
}

const server = Bun.serve({
  port: PORT,
  hostname: cfg.server.host,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const method = req.method;
    const t0 = performance.now();
    const done = (status: number, extra = "") => {
      const ms = Math.round(performance.now() - t0);
      logReq(method, p, status, ms, extra);
    };
    try {
      // gallery index
      if (p === "/" && method === "GET") {
        const allPages = listPages();
        const allSites = listSites();
        const ri = routerInfo();
        done(200, `studio ${allPages.length} pages ${allSites.length} sites`);
        return html(renderRootDashboard({ cfg, pages: allPages, sites: allSites, router: ri, port: PORT }));
      }
      // live core pens service health proxy (CORS-free for /s/<slug>/ dashboards)
      if (p === "/api/pens-health" && method === "GET") {
        const report = await probePensHealth();
        done(200, `pens-health ${report.services.filter((s) => s.ok).length}/${report.services.length}`);
        return new Response(JSON.stringify(report), {
          headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "no-store" },
        });
      }
      // reactive theme manifest, manual recompile, and SSE live-update stream
      if (p === "/theme/manifest.json" && (method === "GET" || method === "HEAD")) {
        const m = getThemeManifest();
        done(200, `theme manifest rev=${m.rev}`);
        return new Response(method === "HEAD" ? null : JSON.stringify(m, null, 2) + "\n", {
          headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "no-store" },
        });
      }
      if (p === "/theme/compile" && method === "POST") {
        const m = compileTheme();
        done(200, `theme compile rev=${m.rev} aa=${m.contrast.aaPass}/${m.contrast.total}`);
        return Response.json({ ok: true, ...m }, {
          headers: { "access-control-allow-origin": "*" },
        });
      }
      if (p === "/theme/events" && (method === "GET" || method === "HEAD")) {
        const headers = {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "connection": "keep-alive",
          "access-control-allow-origin": "*",
        };
        if (method === "HEAD") {
          done(200, "theme sse head");
          return new Response(null, { headers });
        }
        const stream = createThemeSseStream(req.signal);
        done(200, "theme sse connected");
        return new Response(stream, { headers });
      }
      // per-pen bare diamond favicon SVGs (unknown valid slugs fall back to mainline #5ad1c4)
      const dm = p.match(/^\/theme\/diamond\/([a-z0-9-]+)\.svg$/);
      if (dm && (method === "GET" || method === "HEAD")) {
        const pen = dm[1];
        const { svg, color, fallback } = renderPenDiamondSvg(pen);
        const bytes = Buffer.byteLength(svg, "utf8");
        done(200, `diamond ${pen} ${color}${fallback ? " fallback" : ""}`);
        return new Response(method === "HEAD" ? null : svg, {
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "content-length": String(bytes),
            "access-control-allow-origin": "*",
            "cache-control": "public, max-age=300",
            ...(fallback ? { "x-diamond-fallback": "1" } : {}),
          },
        });
      }
      // unified theme/CSS/JS assets (tokens.css, scroll.css, scroll.js, pen-diamonds.json)
      if (p.startsWith("/theme/") && (method === "GET" || method === "HEAD")) {
        const name = p.slice("/theme/".length);
        const allow: Record<string, [string, string]> = {
          "tokens.css": ["dist/tokens.css", "text/css; charset=utf-8"],
          "tailwind.css": ["dist/tailwind.css", "text/css; charset=utf-8"],
          "dtcg.json": ["dist/dtcg.json", "application/json; charset=utf-8"],
          "tui.json": ["dist/tui.json", "application/json; charset=utf-8"],
          "kodi.xml": ["dist/kodi.xml", "application/xml; charset=utf-8"],
          "pen-diamonds.json": ["dist/pen-diamonds.json", "application/json; charset=utf-8"],
          "scroll.css": ["scroll.css", "text/css; charset=utf-8"],
          "scroll.js": ["scroll.js", "application/javascript; charset=utf-8"],
        };
        const entry = allow[name];
        if (!entry) { done(404); return new Response("not found", { status: 404 }); }
        const [rel, ct] = entry;
        const filePath = join(import.meta.dir, "..", "theme", rel);
        const file = Bun.file(filePath);
        done(200, `theme ${name}`);
        return new Response(method === "HEAD" ? null : file, {
          headers: {
            "content-type": ct,
            "content-length": String(file.size),
            "access-control-allow-origin": "*",
            "cache-control": "public, max-age=60",
          },
        });
      }
      // health
      if (p === "/health") { const all = listPages(); const live = all.filter((x) => x.format === "live"); done(200); return Response.json({ ok: true, port: PORT, rewrite: routerInfo(), live: { pages: live.length, stale: live.filter(isStale).length }, sites: listSites().length }); }
      // pages index (JSON for MCP/CLI)
      if (p === "/pages" && method === "GET") {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const presetFilter = url.searchParams.get("preset") ?? "";
        const pages = listPages().filter((pg) => (!q || pg.title.toLowerCase().includes(q) || pg.slug.includes(q)) && (!presetFilter || pg.preset === presetFilter));
        done(200, `pages json ${pages.length}`);
        return Response.json({ ok: true, pages });
      }
      // sites index
      if (p === "/sites" && method === "GET") {
        const sites = listSites();
        done(200, `sites ${sites.length}`);
        if ((url.searchParams.get("format") ?? "") === "json") return Response.json({ ok: true, sites });
        const rows = sites.map((s) => `<li><a href="/s/${escapeHtml(s.slug)}/">${escapeHtml(s.title)}</a> <span class="meta">${s.fileCount} files · ${s.totalBytes}B · ${s.mintedAt}</span></li>`).join("");
        return html(`<!doctype html><html><head><meta charset="utf8"><link rel="icon" type="image/svg+xml" href="/theme/diamond/dedicated.svg"><title>aesthetik — sites</title>${style(cfg)}</head><body><div class="wrap"><h1>aesthetik <span class="dim">— sites</span></h1><div class="meta"><a class="back" href="/">← gallery</a></div><ul class="gallery">${rows || "<li class='empty'>no sites deployed</li>"}</ul></div></body></html>`);
      }
      // deploy static site
      if (p === "/site" && method === "POST") {
        const body = await req.json();
        const title = typeof body.title === "string" && body.title ? body.title : "site";
        const files = body.files as SiteFile[] | undefined;
        if (!Array.isArray(files) || files.length === 0) { done(400); return Response.json({ ok: false, error: "files[] required" }, { status: 400 }); }
        let total = 0;
        for (const f of files) {
          if (typeof f?.path !== "string" || typeof f?.dataBase64 !== "string") { done(400); return Response.json({ ok: false, error: "each file needs path + dataBase64" }, { status: 400 }); }
          total += Buffer.from(f.dataBase64, "base64").length;
          if (total > SITE_MAX_BYTES) { done(413); return Response.json({ ok: false, error: `site exceeds ${SITE_MAX_BYTES} bytes` }, { status: 413 }); }
        }
        const slugs = listSites().map((s) => s.slug);
        const slug = typeof body.slug === "string" && body.slug ? slugify(body.slug, []) : slugify(title, slugs);
        try {
          const meta = saveSite(slug, title, files);
          announceSquawk("site", title, slug, `/s/${slug}/`, `${meta.fileCount} files · ${meta.totalBytes}B`);
          done(200, `site slug=${slug} files=${meta.fileCount} bytes=${meta.totalBytes}`);
          return Response.json({ ok: true, slug, url: `/s/${slug}/`, title, fileCount: meta.fileCount, totalBytes: meta.totalBytes, updated: slugs.includes(slug) });
        } catch (e) {
          done(400);
          return Response.json({ ok: false, error: String(e).slice(0, 300) }, { status: 400 });
        }
      }
      // autonomous interactive site generation (aesthetik -> @flux/fluxling -> mimetite)
      if (p === "/site/generate" && method === "POST") {
        const body = await req.json();
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "generated site";
        const slugs = listSites().map((s) => s.slug);
        const slug = typeof body.slug === "string" && body.slug.trim() ? slugify(body.slug.trim(), []) : slugify(title, slugs);
        if (slugs.includes(slug) && body.update === false) {
          done(409);
          return Response.json({ ok: false, error: `site '${slug}' exists; pass update=true`, existing: `/s/${slug}/` }, { status: 409 });
        }
        const gen = await generateSiteHtml({
          slug,
          title,
          prompt: typeof body.prompt === "string" ? body.prompt : undefined,
          source: typeof body.source === "string" ? body.source : undefined,
          data: body.data && typeof body.data === "object" ? body.data : undefined,
          model: typeof body.model === "string" ? body.model : undefined,
          models: Array.isArray(body.models) ? body.models.filter((m: unknown) => typeof m === "string") : undefined,
          update: body.update !== false,
          deterministic: body.deterministic === true,
        });
        const files: SiteFile[] = [{
          path: "index.html",
          contentType: "text/html; charset=utf-8",
          dataBase64: Buffer.from(gen.html, "utf8").toString("base64"),
        }];
        const meta = saveSite(slug, title, files);
        announceSquawk("site", title, slug, `/s/${slug}/`, `gen=${gen.genStatus}${gen.genModel ? " · " + gen.genModel : ""}`);
        done(200, `site-gen slug=${slug} status=${gen.genStatus} bytes=${meta.totalBytes} ms=${gen.genLatencyMs}`);
        return Response.json({
          ok: true,
          slug,
          url: `/s/${slug}/`,
          title,
          fileCount: meta.fileCount,
          totalBytes: meta.totalBytes,
          updated: slugs.includes(slug),
          genStatus: gen.genStatus,
          genModel: gen.genModel,
          genError: gen.genError,
          genLatencyMs: gen.genLatencyMs,
          chainAttempted: gen.chainAttempted,
        });
      }
      // serve static site files (SPA fallback to index.html)
      if (p.startsWith("/s/") && method === "GET") {
        const rest = p.slice("/s/".length);
        const slash = rest.indexOf("/");
        const slug = slash >= 0 ? rest.slice(0, slash) : rest;
        const rel = slash >= 0 ? rest.slice(slash + 1) : "";
        // No trailing slash (/s/<slug>): the SPA index uses relative asset
        // paths that would resolve against /s/, so redirect to /s/<slug>/.
        if (slash < 0 && listSites().some((s) => s.slug === slug)) {
          done(302, "site " + slug + " -> /s/" + slug + "/");
          return Response.redirect(new URL("/s/" + slug + "/" + url.search, url.origin), 302);
        }
        let file = rel ? getSiteFile(slug, rel) : null;
        if (!file && !rel.includes(".")) file = getSiteFile(slug, "index.html");
        if (!file) { done(404); return new Response("not found", { status: 404 }); }
        done(200, `site ${slug}/${rel || "index.html"}`);
        return new Response(file.body, { headers: { "content-type": file.contentType } });
      }
      // delete static site
      if (p.startsWith("/s/") && method === "DELETE") {
        const slug = p.slice("/s/".length).replace(/\/$/, "");
        const ok = deleteSite(slug);
        done(200, `delete site ${slug} ok=${ok}`);
        return Response.json({ ok, slug });
      }
      // mint
      if (p === "/mint" && method === "POST") {
        const t1 = performance.now();
        // cheap pre-parse reject when the client declares a huge body
        // (chunked bodies bypass this; the exact byte check below still applies)
        const declaredLen = Number(req.headers.get("content-length") ?? 0);
        if (declaredLen > MINT_MAX_SOURCE_BYTES + 64 * 1024) { done(413); return Response.json({ ok: false, error: `request exceeds ${MINT_MAX_SOURCE_BYTES} byte source cap` }, { status: 413 }); }
        const body = await req.json();
        const { source, format = "md", title = "minted page", preset: presetRaw = "reddit", slug: wantSlug, model, update, ttlMs } = body;
        const preset = resolvePreset(cfg, presetRaw)?.key ?? presetRaw;
        if (typeof source !== "string" || !source.trim()) { done(400); return Response.json({ ok: false, error: "source required" }, { status: 400 }); }
        if (Buffer.byteLength(source, "utf8") > MINT_MAX_SOURCE_BYTES) { done(413); return Response.json({ ok: false, error: `source exceeds ${MINT_MAX_SOURCE_BYTES} bytes` }, { status: 413 }); }
        const pages = listPages();
        const slugs = pages.map((pg) => pg.slug);
        const slug = wantSlug ? slugify(String(wantSlug), []) : slugify(title, slugs);
        if (slugs.includes(slug) && !update) { done(409); return Response.json({ ok: false, error: `slug '${slug}' exists; pass a different slug, use auto, or update=true`, existing: `/p/${slug}` }, { status: 409 }); }
        const { html, rewriteModel, renderFallback, rewriteStatus, fetchedAt, sourceUrl } = await render({ source, format, title, preset, model, ttlMs }, cfg);
        const sourceHash = createHash("sha1").update(source).digest("hex");
        savePage({ slug, title, format, preset, html, mintedAt: new Date().toISOString(), sourceHash, rewriteModel, sourceUrl, ttlMs: format === "live" ? (ttlMs ?? 300000) : undefined, fetchedAt });
        announceSquawk("mint", title, slug, `/p/${slug}`, `${format} · ${preset}${rewriteStatus === "ok" ? " · rewritten" : ""}`);
        const renderMs = Math.round(performance.now() - t1);
        done(200, `mint slug=${slug} format=${format} preset=${preset} src=${source.length}B render=${renderMs}ms`);
        return Response.json({ ok: true, slug, url: `/p/${slug}`, exportUrl: `/export/${slug}.html`, preset, model: model ?? "auto", rewriteModel: rewriteModel ?? null, renderFallback: !!renderFallback, rewriteStatus: rewriteStatus ?? "skipped", sourceHash, updated: slugs.includes(slug), live: format === "live" ? { sourceUrl, ttlMs: ttlMs ?? 300000, fetchedAt } : undefined });
      }
      // export standalone
      if (p.startsWith("/export/") && p.endsWith(".html")) {
        const slug = p.slice("/export/".length, -".html".length);
        const pg = getPage(slug);
        if (!pg) { done(404); return new Response("not found", { status: 404 }); }
        done(200, `export ${slug}`);
        return new Response(pg.html.replace("<!--aesthetik-standalone-->", "<!-- standalone export: open directly in any browser/static host -->"), { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      // served page (live pages revalidate when stale)
      const m = p.match(/^\/p\/([^/]+)$/);
      if (m && method === "GET") {
        let pg = getPage(m[1]);
        if (!pg) { done(404); return new Response("<title>404</title>not found", { status: 404 }); }
        if (pg.format === "live" && pg.sourceUrl && isStale(pg)) {
          pg = (await refreshLive(pg)) ?? pg;
        }
        done(200, `page ${m[1]}`);
        return new Response(pg.html, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      // delete
      if (p.startsWith("/p/") && method === "DELETE") {
        const slug = p.slice("/p/".length);
        const ok = deletePage(slug);
        done(200, `delete ${slug} ok=${ok}`);
        return Response.json({ ok, slug });
      }
      done(404);
      return new Response("aesthetik: POST /mint · POST /site · POST /site/generate · GET /api/pens-health · GET / studio · GET /sites · GET /s/<slug>/… · GET /p/<slug> · GET /export/<slug>.html", { status: 404 });
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      log(`ERROR ${method} ${p} (${ms}ms): ${e}`);
      if (e instanceof Error && e.stack) {
        const lines = e.stack.split(/\r?\n/).slice(0, 6).join(" | ");
        log("  stack:", lines);
      }
      return Response.json({ ok: false, error: String(e).slice(0, 300) }, { status: 500 });
    }
  },
});

function escapeHtml(s: string): string { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function html(s: string): Response { return new Response("\uFEFF" + s, { headers: { "content-type": "text/html; charset=utf-8" } }); }
function style(c: typeof cfg) { return `<style>:root{color-scheme:dark}*{box-sizing:border-box;margin:0;padding:0}body{background:${c.theme.bg};color:${c.theme.fg};font-family:${c.theme.font};padding:24px 16px;min-height:100vh}.wrap{max-width:900px;margin:0 auto}h1{font-size:15px;letter-spacing:2px;text-transform:uppercase;color:${c.theme.fg}}h1 .dim{color:${c.theme.muted}}a.back{color:${c.theme.accent};text-decoration:none;font-size:12px}.gallery{list-style:none;margin:18px 0 0;padding:0}.gallery li{padding:8px 0;border-bottom:1px solid #30363d}.gallery a{color:${c.theme.fg};text-decoration:none}.gallery a:hover{color:${c.theme.accent}}.meta{color:${c.theme.muted};font-size:11px}.empty{color:${c.theme.muted}}</style>`; }

console.error(`[aesthetik] gallery on http://${cfg.server.host}:${PORT} (${Object.keys(cfg.presets).length} presets)`);
