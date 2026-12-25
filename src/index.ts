#!/usr/bin/env bun
/**
 * aesthetik - on-demand hosted aesthetic page-mint + gallery + static sites.
 *
 * Endpoints:
 *   POST /mint {source, format, title, preset?, slug?, ttlMs?} -> {ok, slug, url}
 *   POST /site {slug?, title, files, liveReload?, sourceDir?, note?} -> {ok, slug, url, rev}
 *   GET  /site/:slug/revisions   list stored revisions for a site
 *   POST /site/:slug/rollback    {rev?} restore a previous revision atomically
 *   GET  /site/:slug/hmr         live-reload / Vite HMR status for a site
 *   PATCH /site/:slug/hmr        {enabled?, sourceDir?} toggle live-reload / Vite HMR
 *   GET  /__hmr/:slug            SSE live-reload stream (when enabled in sse mode)
 *   GET  /api/hmr                global HMR defaults + active sites
 *   GET  /                       gallery index of all minted pages
 *   GET  /sites                  list deployed static sites
 *   GET  /s/<slug>/...           static site files (dir index.html + SPA fallback + optional Vite HMR proxy)
 *   GET  /p/<slug>               the minted page (live pages revalidate when stale)
 *   GET  /export/<slug>.html     standalone self-contained .html
 *   GET  /theme/diamond/<pen>.svg  per-pen bare diamond favicon SVG
 *   GET  /health                 daemon state (rewrite router + live page stats)
 *   DELETE /p/<slug>             remove a page
 *   DELETE /s/<slug>             remove a static site
 */
import { createHash } from "node:crypto";
import { render } from "./render.ts";
import { routerInfo } from "./rewrite.ts";
import {
  isSafeSlug,
  initStore,
  savePage,
  listPages,
  getPage,
  deletePage,
  listSites,
  getSiteMeta,
  updateSiteMeta,
  siteDir,
  saveSite,
  listSiteRevisions,
  rollbackSite,
  getSiteEntryKind,
  getSiteFile,
  deleteSite,
  type Page,
  type PageMeta,
  type SiteFile,
} from "./store.ts";
import {
  globalLiveReloadDefault,
  isSiteLiveReloadEnabled,
  hasViteConfig,
  ensureSiteWatcher,
  stopSiteWatcher,
  notifySiteChanged,
  createSiteHmrSseStream,
  injectHmrScript,
  ensureViteServer,
  stopViteServer,
  proxyHttpToVite,
  getSiteHmrStatus,
} from "./hmr.ts";
import { loadConfig, resolvePreset } from "./config.ts";
import { renderRootDashboard } from "./dashboard.ts";
import { generateSiteHtml, probePensHealth } from "./site-gen.ts";
import { extractPensManifest } from "./manifest.ts";
import { compileTheme, createThemeSseStream, getThemeManifest, startThemeWatcher } from "../theme/pipeline.ts";
import { renderPenDiamondSvg } from "../theme/tokens.schema.ts";
import { buildWebManifest, generateFaviconStack, renderIsoSvg, type GeneratedFaviconStack, type IconThemeMode } from "../theme/favicon-stack.ts";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const cfg = loadConfig();
initStore(cfg.server.stateDir);
for (const [presetName, presetCfg] of Object.entries(cfg.presets)) {
  const luaPath = join(import.meta.dir, "..", "lua", presetCfg.lua + ".lua");
  if (!existsSync(luaPath)) { console.error(`[aesthetik] FATAL preset ${presetName}: missing lua feeder ${luaPath}`); process.exit(1); }
  if (presetCfg.prompt === undefined || presetCfg.prompt === "") { console.error(`[aesthetik] FATAL preset ${presetName}: missing fluxling prompt (aesthetik.jsonc presets.${presetName}.prompt)`); process.exit(1); }
}
console.error(`[aesthetik] registry ok: ${Object.keys(cfg.presets).length} presets (lua feeder + fluxling prompt each)`);
const bootManifest = compileTheme();
startThemeWatcher();
console.error(`[aesthetik] theme mainline ok: rev=${bootManifest.rev} contrast=${bootManifest.contrast.aaPass}/${bootManifest.contrast.total} AA`);
console.error(`[aesthetik] hmr default=${globalLiveReloadDefault() ? "enabled" : "disabled"}`);
const PORT = cfg.server.port;

function log(...parts: unknown[]) {
  const ts = new Date().toISOString();
  console.error(`[aesthetik ${ts}]`, ...parts);
}

function logReq(method: string, path: string, status: number, ms: number, extra = "") {
  log(`${method} ${path} -> ${status} (${ms}ms)${extra ? ` ${extra}` : ""}`);
}

function slugify(s: string, index: string[]) {
  const base = (s || "page").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  let slug = base;
  let n = 1;
  while (index.includes(slug)) { n++; slug = `${base}-${n}`; }
  return slug;
}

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
const MINT_MAX_SOURCE_BYTES = 200 * 1024;
function announceSquawk(kind: string, title: string, slug: string, urlPath: string, extra: string) {
  if (process.env.AESTHETIK_SQUAWK === "0") return;
  const file = process.env.AESTHETIK_SQUAWK_FILE ?? "/home/toxic/pens/fleet-talk/fleet.md";
  try {
    appendFileSync(file, `\n## ${new Date().toISOString()} - aesthetik (${kind})\n- ${title} -> ${urlPath} ${extra}\n  http://100.72.199.93:${PORT}${urlPath}\n`);
    log(`squawk announce ${kind} ${slug}`);
  } catch (e) {
    log(`squawk announce FAILED ${kind} ${slug}: ${String(e).slice(0, 120)}`);
  }
}

interface WsProxyData {
  slug: string;
  vitePort: number;
  path: string;
  protocol: string;
  upstream?: WebSocket;
  queue: Array<string | ArrayBuffer | Uint8Array>;
}


const isoStackCache = new Map<string, GeneratedFaviconStack>();
function getCachedIsoStack(pen: string, role: string): GeneratedFaviconStack {
  const key = `${role}:${pen}`;
  let st = isoStackCache.get(key);
  if (!st) {
    st = generateFaviconStack({ pen, role, name: pen, basePath: `/theme/iso/${role}/${pen}/` });
    isoStackCache.set(key, st);
  }
  return st;
}
function ifNoneMatchHit(req: Request, etag: string): boolean {
  const inm = req.headers.get("if-none-match");
  return !!inm && (inm === etag || inm === "*");
}

const server = Bun.serve<WsProxyData>({
  port: PORT,
  hostname: cfg.server.host,
  idleTimeout: 120,
  websocket: {
    open(ws) {
      const target = `ws://127.0.0.1:${ws.data.vitePort}${ws.data.path}`;
      const protocols = ws.data.protocol ? ws.data.protocol.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
      try {
        const upstream = new WebSocket(target, protocols);
        ws.data.upstream = upstream;
        upstream.binaryType = "arraybuffer";
        upstream.addEventListener("open", () => {
          for (const msg of ws.data.queue) {
            try { upstream.send(msg); } catch { /* ignore */ }
          }
          ws.data.queue.length = 0;
        });
        upstream.addEventListener("message", (ev) => {
          try {
            if (typeof ev.data === "string") ws.send(ev.data);
            else ws.send(new Uint8Array(ev.data as ArrayBuffer));
          } catch { /* client closed */ }
        });
        upstream.addEventListener("close", (ev) => {
          try { ws.close(ev.code || 1000, ev.reason || ""); } catch { /* already closed */ }
        });
        upstream.addEventListener("error", () => {
          try { ws.close(1011, "upstream error"); } catch { /* already closed */ }
        });
      } catch {
        try { ws.close(1011, "upstream connect failed"); } catch { /* already closed */ }
      }
    },
    message(ws, message) {
      const upstream = ws.data.upstream;
      if (upstream && upstream.readyState === WebSocket.OPEN) {
        try { upstream.send(message); } catch { /* ignore */ }
      } else if (ws.data.queue.length < 64) {
        ws.data.queue.push(message);
      }
    },
    close(ws) {
      try { ws.data.upstream?.close(); } catch { /* ignore */ }
    },
  },
  async fetch(req, srv) {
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
      if (p === "/" && (method === "GET" || method === "HEAD")) {
        const allPages = listPages();
        const allSites = listSites();
        const ri = routerInfo();
        done(200, `studio ${allPages.length} pages ${allSites.length} sites`);
        const body = renderRootDashboard({ cfg, pages: allPages, sites: allSites, router: ri, port: PORT });
        return method === "HEAD"
          ? new Response(null, { headers: { "content-type": "text/html; charset=utf-8" } })
          : html(body);
      }
      // inspect optional #pens-manifest contract inside a deployed site's index.html
      if (p.startsWith("/api/manifest/") && method === "GET") {
        const slug = p.slice("/api/manifest/".length).replace(/\/$/, "");
        if (!isSafeSlug(slug)) { done(400, "bad slug"); return Response.json({ ok: false, error: "invalid slug" }, { status: 400 }); }
        const file = getSiteFile(slug, "index.html");
        if (!file) { done(404, "site missing"); return Response.json({ ok: false, error: "site not found" }, { status: 404 }); }
        const result = extractPensManifest(file.body.toString("utf8"));
        if (!result.hasManifest) { done(200, "manifest none"); return Response.json({ ok: true, slug, hasManifest: false }); }
        if (!result.ok) { done(422, "manifest invalid"); return Response.json({ ok: false, slug, hasManifest: true, error: result.error }, { status: 422 }); }
        done(200, "manifest ok");
        return Response.json({ ok: true, slug, hasManifest: true, manifest: result.manifest });
      }
      // global HMR status
      if (p === "/api/hmr" && method === "GET") {
        const sites = listSites().map((s) => getSiteHmrStatus(s.slug, s));
        done(200, `hmr status ${sites.length} sites`);
        return Response.json({ ok: true, globalDefault: globalLiveReloadDefault(), sites });
      }
      // SSE live-reload stream for plain static sites
      const hmrMatch = p.match(/^\/__hmr\/([^/]+)$/);
      if (hmrMatch && (method === "GET" || method === "HEAD")) {
        const slug = decodeURIComponent(hmrMatch[1]);
        if (!isSafeSlug(slug)) { done(400, "bad slug"); return Response.json({ ok: false, error: "invalid slug" }, { status: 400 }); }
        const meta = getSiteMeta(slug);
        if (!meta) { done(404, "site missing"); return Response.json({ ok: false, error: "site not found" }, { status: 404 }); }
        if (!isSiteLiveReloadEnabled(meta)) {
          done(204, `hmr disabled ${slug}`);
          return new Response(null, { status: 204, headers: { "x-aesthetik-hmr": "off", "cache-control": "no-store" } });
        }
        ensureSiteWatcher(slug, siteDir(slug));
        const headers = {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "connection": "keep-alive",
          "access-control-allow-origin": "*",
          "x-aesthetik-hmr": "sse",
        };
        if (method === "HEAD") {
          done(200, `hmr sse head ${slug}`);
          return new Response(null, { headers });
        }
        const stream = createSiteHmrSseStream(slug, req.signal);
        done(200, `hmr sse connected ${slug}`);
        return new Response(stream, { headers });
      }
      // per-site HMR status & toggle
      const siteHmrMatch = p.match(/^\/site\/([^/]+)\/hmr$/);
      if (siteHmrMatch && method === "GET") {
        const slug = decodeURIComponent(siteHmrMatch[1]);
        const meta = getSiteMeta(slug);
        if (!meta) { done(404, "site missing"); return Response.json({ ok: false, error: "site not found" }, { status: 404 }); }
        const status = getSiteHmrStatus(slug, meta);
        done(200, `site hmr ${slug} mode=${status.mode}`);
        return Response.json({ ok: true, ...status });
      }
      if (siteHmrMatch && (method === "PATCH" || method === "POST")) {
        const slug = decodeURIComponent(siteHmrMatch[1]);
        const meta = getSiteMeta(slug);
        if (!meta) { done(404, "site missing"); return Response.json({ ok: false, error: "site not found" }, { status: 404 }); }
        const body = await req.json().catch(() => ({}));
        const patch: { liveReload?: boolean; sourceDir?: string } = {};
        if (typeof body.enabled === "boolean") patch.liveReload = body.enabled;
        else if (typeof body.liveReload === "boolean") patch.liveReload = body.liveReload;
        if ("sourceDir" in body) {
          if (body.sourceDir === null || body.sourceDir === "") patch.sourceDir = "";
          else if (typeof body.sourceDir === "string") {
            if (!existsSync(body.sourceDir)) { done(400, "sourceDir missing"); return Response.json({ ok: false, error: `sourceDir not found: ${body.sourceDir}` }, { status: 400 }); }
            patch.sourceDir = body.sourceDir;
          }
        }
        const updated = updateSiteMeta(slug, patch);
        if (!updated) { done(404); return Response.json({ ok: false, error: "site not found" }, { status: 404 }); }
        if (!isSiteLiveReloadEnabled(updated)) {
          stopSiteWatcher(slug);
          stopViteServer(slug);
        } else if (updated.sourceDir && hasViteConfig(updated.sourceDir)) {
          stopSiteWatcher(slug);
          await ensureViteServer(slug, updated.sourceDir);
        } else {
          stopViteServer(slug);
          ensureSiteWatcher(slug, siteDir(slug));
        }
        const status = getSiteHmrStatus(slug, updated);
        done(200, `site hmr update ${slug} mode=${status.mode}`);
        return Response.json({ ok: true, ...status });
      }
      // per-site revision history & rollback
      const revMatch = p.match(/^\/site\/([^/]+)\/revisions$/);
      if (revMatch && method === "GET") {
        const slug = decodeURIComponent(revMatch[1]);
        const meta = getSiteMeta(slug);
        if (!meta) { done(404, "site missing"); return Response.json({ ok: false, error: "site not found" }, { status: 404 }); }
        const data = listSiteRevisions(slug);
        done(200, `site revisions ${slug} count=${data.revisions.length}`);
        return Response.json({ ok: true, slug, currentRev: data.currentRev, revisions: data.revisions });
      }
      const rbMatch = p.match(/^\/site\/([^/]+)\/rollback$/);
      if (rbMatch && method === "POST") {
        const slug = decodeURIComponent(rbMatch[1]);
        const body = await req.json().catch(() => ({}));
        const targetRev = typeof body.rev === "string" && body.rev.trim() ? body.rev.trim() : undefined;
        const restored = rollbackSite(slug, targetRev);
        if (!restored) {
          done(404, `rollback failed ${slug}`);
          return Response.json({ ok: false, error: "no matching revision to roll back to" }, { status: 404 });
        }
        if (isSiteLiveReloadEnabled(restored)) {
          notifySiteChanged(slug, "rollback", restored.rev);
        }
        done(200, `site rollback ${slug} -> ${restored.rev}`);
        return Response.json({
          ok: true,
          slug,
          rolledBackTo: restored.rev,
          url: `/s/${slug}/`,
          fileCount: restored.fileCount,
          totalBytes: restored.totalBytes,
        });
      }

      if (p === "/api/pens-health" && method === "GET") {
        const report = await probePensHealth();
        done(200, `pens-health ${report.services.filter((s) => s.ok).length}/${report.services.length}`);
        return new Response(JSON.stringify(report), {
          headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "no-store" },
        });
      }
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
      const isoAsset = p.match(/^\/theme\/iso\/(pens|pen|product|agent)\/([a-z0-9-]+)\/(favicon\.svg|favicon\.ico|favicon-96x96\.png|apple-touch-icon\.png|web-app-manifest-192x192\.png|web-app-manifest-512x512\.png|site\.webmanifest)$/);
      if (isoAsset && (method === "GET" || method === "HEAD")) {
        const [, role, pen, asset] = isoAsset;
        const st = getCachedIsoStack(pen, role);
        const basePathParam = url.searchParams.get("basePath");
        let body: string | Buffer;
        let ct: string;
        if (asset === "favicon.svg") {
          body = st.faviconSvg;
          ct = "image/svg+xml; charset=utf-8";
        } else if (asset === "favicon.ico") {
          body = st.faviconIco;
          ct = "image/x-icon";
        } else if (asset === "favicon-96x96.png") {
          body = st.favicon96Png;
          ct = "image/png";
        } else if (asset === "apple-touch-icon.png") {
          body = st.appleTouchPng;
          ct = "image/png";
        } else if (asset === "web-app-manifest-192x192.png") {
          body = st.manifest192Png;
          ct = "image/png";
        } else if (asset === "web-app-manifest-512x512.png") {
          body = st.manifest512Png;
          ct = "image/png";
        } else {
          const manifestName = url.searchParams.get("name") || `${st.pen} (${st.role})`;
          body = basePathParam
            ? JSON.stringify(buildWebManifest({ name: manifestName, basePath: basePathParam, version: st.rev }), null, 2) + "\n"
            : st.manifestJson;
          ct = "application/manifest+json; charset=utf-8";
        }
        const etag = basePathParam ? `"iso-${role}-${st.pen}-${st.rev}-bp"` : st.etag;
        if (ifNoneMatchHit(req, etag)) {
          done(304, `iso ${role}/${pen}/${asset}`);
          return new Response(null, { status: 304, headers: { etag, "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
        }
        const bytes = typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.length;
        done(200, `iso ${role}/${pen}/${asset} ${st.color}${st.fallback ? " fallback" : ""}`);
        return new Response(method === "HEAD" ? null : body, {
          headers: {
            "content-type": ct,
            "content-length": String(bytes),
            "access-control-allow-origin": "*",
            "cache-control": "public, max-age=300",
            etag,
            "x-iso-role": st.role,
            "x-iso-rev": st.rev,
            ...(st.fallback ? { "x-diamond-fallback": "1" } : {}),
          },
        });
      }
      const isoSvg = p.match(/^\/theme\/iso\/(pens|pen|product|agent)\/([a-z0-9-]+)\.svg$/);
      if (isoSvg && (method === "GET" || method === "HEAD")) {
        const [, role, pen] = isoSvg;
        const themeParam = (url.searchParams.get("theme") || "auto") as IconThemeMode;
        const themeMode: IconThemeMode = themeParam === "light" || themeParam === "dark" ? themeParam : "auto";
        const res = renderIsoSvg(pen, role, { theme: themeMode });
        const bytes = Buffer.byteLength(res.svg, "utf8");
        const etag = `"iso-svg-${res.role}-${res.pen}-${themeMode}"`;
        if (ifNoneMatchHit(req, etag)) {
          done(304, `iso svg ${role}/${pen}`);
          return new Response(null, { status: 304, headers: { etag, "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
        }
        done(200, `iso svg ${role}/${pen} ${themeMode} ${res.color}${res.fallback ? " fallback" : ""}`);
        return new Response(method === "HEAD" ? null : res.svg, {
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "content-length": String(bytes),
            "access-control-allow-origin": "*",
            "cache-control": "public, max-age=300",
            etag,
            "x-iso-role": res.role,
            "x-iso-theme": themeMode,
            ...(res.fallback ? { "x-diamond-fallback": "1" } : {}),
          },
        });
      }
      const dm = p.match(/^\/theme\/(diamond|hexagon|product)\/([a-z0-9-]+)\.svg$/);
      if (dm && (method === "GET" || method === "HEAD")) {
        const shape = dm[1];
        const pen = dm[2];
        const styleParam = url.searchParams.get("style");
        if (styleParam === "iso" || styleParam === "monolith") {
          const role = shape === "hexagon" ? "agent" : shape === "product" ? "product" : "pen";
          const themeParam = (url.searchParams.get("theme") || "auto") as IconThemeMode;
          const themeMode: IconThemeMode = themeParam === "light" || themeParam === "dark" ? themeParam : "auto";
          const res = renderIsoSvg(pen, role, { theme: themeMode });
          const bytes = Buffer.byteLength(res.svg, "utf8");
          done(200, `${shape} ${pen} iso-${role} ${res.color}${res.fallback ? " fallback" : ""}`);
          return new Response(method === "HEAD" ? null : res.svg, {
            headers: {
              "content-type": "image/svg+xml; charset=utf-8",
              "content-length": String(bytes),
              "access-control-allow-origin": "*",
              "cache-control": "public, max-age=300",
              "x-iso-role": res.role,
              "x-diamond-variant": "04-isometric-monolith",
              ...(res.fallback ? { "x-diamond-fallback": "1" } : {}),
            },
          });
        }
        const variantParam =
          shape === "hexagon"
            ? "agent-hexagon"
            : shape === "product"
              ? "product-cube"
              : url.searchParams.get("variant");
        const { svg, color, fallback, variant } = renderPenDiamondSvg(pen, variantParam);
        const bytes = Buffer.byteLength(svg, "utf8");
        done(200, `${shape} ${pen} ${variant} ${color}${fallback ? " fallback" : ""}`);
        return new Response(method === "HEAD" ? null : svg, {
          headers: {
            "content-type": "image/svg+xml; charset=utf-8",
            "content-length": String(bytes),
            "access-control-allow-origin": "*",
            "cache-control": "public, max-age=300",
            "x-diamond-variant": variant,
            ...(fallback ? { "x-diamond-fallback": "1" } : {}),
          },
        });
      }
      if (p.startsWith("/theme/") && (method === "GET" || method === "HEAD")) {
        const name = p.slice("/theme/".length);
        const allow: Record<string, [string, string]> = {
          "tokens.css": ["dist/tokens.css", "text/css; charset=utf-8"],
          "tailwind.css": ["dist/tailwind.css", "text/css; charset=utf-8"],
          "dtcg.json": ["dist/dtcg.json", "application/json; charset=utf-8"],
          "tui.json": ["dist/tui.json", "application/json; charset=utf-8"],
          "kodi.xml": ["dist/kodi.xml", "application/xml; charset=utf-8"],
          "pen-diamonds.json": ["dist/pen-diamonds.json", "application/json; charset=utf-8"],
          "iso-monolith.json": ["dist/iso-monolith.json", "application/json; charset=utf-8"],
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
      if (p === "/health") {
        const all = listPages();
        const live = all.filter((x) => x.format === "live");
        done(200);
        return Response.json({
          ok: true,
          port: PORT,
          rewrite: routerInfo(),
          live: { pages: live.length, stale: live.filter(isStale).length },
          sites: listSites().length,
          hmrDefault: globalLiveReloadDefault(),
        });
      }
      // pages index (JSON for MCP/CLI)
      if (p === "/pages" && method === "GET") {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const presetFilter = url.searchParams.get("preset") ?? "";
        const pages = listPages().filter((pg) => (!q || pg.title.toLowerCase().includes(q) || pg.slug.includes(q)) && (!presetFilter || pg.preset === presetFilter));
        done(200, `pages json ${pages.length}`);
        return Response.json({ ok: true, pages });
      }
      // sites index
      if (p === "/sites" && (method === "GET" || method === "HEAD")) {
        const sites = listSites();
        done(200, `sites ${sites.length}`);
        if ((url.searchParams.get("format") ?? "") === "json") {
          return method === "HEAD"
            ? new Response(null, { headers: { "content-type": "application/json;charset=utf-8" } })
            : Response.json({ ok: true, sites });
        }
        if (method === "HEAD") {
          return new Response(null, { headers: { "content-type": "text/html; charset=utf-8" } });
        }
        const rows = sites.map((s) => {
          const hmr = getSiteHmrStatus(s.slug, s);
          const rev = s.currentRev ? ` · ${escapeHtml(s.currentRev)}` : "";
          return `<li><a href="/s/${escapeHtml(s.slug)}/">${escapeHtml(s.title)}</a> <span class="meta">${s.fileCount} files · ${s.totalBytes}B · hmr:${hmr.mode}${rev} · ${s.mintedAt}</span></li>`;
        }).join("");
        return html(`<!doctype html><html><head><meta charset="utf8"><link rel="icon" type="image/svg+xml" href="/theme/diamond/dedicated.svg"><title>aesthetik - sites</title>${style(cfg)}</head><body><div class="wrap"><h1>aesthetik <span class="dim">- sites</span></h1><div class="meta"><a class="back" href="/">← gallery</a></div><ul class="gallery">${rows || "<li class='empty'>no sites deployed</li>"}</ul></div></body></html>`);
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
        const liveReloadOpt = typeof body.liveReload === "boolean" ? body.liveReload : undefined;
        const sourceDirOpt = typeof body.sourceDir === "string" && body.sourceDir.trim() ? body.sourceDir.trim() : undefined;
        const noteOpt = typeof body.note === "string" && body.note.trim() ? body.note.trim() : undefined;
        try {
          const meta = saveSite(slug, title, files, { liveReload: liveReloadOpt, sourceDir: sourceDirOpt, note: noteOpt });
          if (isSiteLiveReloadEnabled(meta)) {
            if (meta.sourceDir && hasViteConfig(meta.sourceDir)) {
              stopSiteWatcher(slug);
            } else {
              ensureSiteWatcher(slug, siteDir(slug));
              notifySiteChanged(slug, "publish", meta.rev);
            }
          } else {
            stopSiteWatcher(slug);
            stopViteServer(slug);
          }
          announceSquawk("site", title, slug, `/s/${slug}/`, `${meta.fileCount} files · ${meta.totalBytes}B · ${meta.rev}`);
          done(200, `site slug=${slug} files=${meta.fileCount} bytes=${meta.totalBytes} rev=${meta.rev}`);
          return Response.json({
            ok: true,
            slug,
            url: `/s/${slug}/`,
            title,
            fileCount: meta.fileCount,
            totalBytes: meta.totalBytes,
            updated: slugs.includes(slug),
            rev: meta.rev,
            liveReload: isSiteLiveReloadEnabled(meta),
          });
        } catch (e) {
          done(400);
          return Response.json({ ok: false, error: String(e).slice(0, 300) }, { status: 400 });
        }
      }
      // autonomous interactive site generation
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
        if (isSiteLiveReloadEnabled(meta)) {
          ensureSiteWatcher(slug, siteDir(slug));
          notifySiteChanged(slug, "publish", meta.rev);
        }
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
          rev: meta.rev,
          genStatus: gen.genStatus,
          genModel: gen.genModel,
          genError: gen.genError,
          genLatencyMs: gen.genLatencyMs,
          chainAttempted: gen.chainAttempted,
        });
      }
      // serve static site files (optional Vite HMR proxy + directory index.html + SPA fallback + toggleable SSE live-reload)
      if (p.startsWith("/s/") && (method === "GET" || method === "HEAD")) {
        const rest = p.slice("/s/".length);
        const slash = rest.indexOf("/");
        const slug = slash >= 0 ? rest.slice(0, slash) : rest;
        const rel = slash >= 0 ? rest.slice(slash + 1) : "";
        const meta = getSiteMeta(slug);

        // No trailing slash (/s/<slug>): redirect to /s/<slug>/ so relative asset paths resolve correctly.
        if (slash < 0 && meta) {
          const target = "/s/" + slug + "/" + url.search;
          done(302, "site " + slug + " -> " + target);
          return new Response(null, { status: 302, headers: { location: target } });
        }

        const hmrEnabled = isSiteLiveReloadEnabled(meta);

        // Real Vite/Svelte HMR reverse proxy when enabled and sourceDir has vite.config.*
        if (meta && hmrEnabled && meta.sourceDir && hasViteConfig(meta.sourceDir)) {
          const viteEntry = await ensureViteServer(slug, meta.sourceDir);
          if (viteEntry) {
            const upgradeHeader = req.headers.get("upgrade");
            if (upgradeHeader && upgradeHeader.toLowerCase() === "websocket") {
              const ok = srv.upgrade(req, {
                data: {
                  slug,
                  vitePort: viteEntry.port,
                  path: p + url.search,
                  protocol: req.headers.get("sec-websocket-protocol") ?? "",
                  queue: [],
                },
              });
              if (ok) return undefined;
            }
            const proxied = await proxyHttpToVite(viteEntry, req, p + url.search);
            if (proxied) {
              done(proxied.status, `vite ${slug}/${rel || "index.html"}`);
              return proxied;
            }
          }
        }

        // Subdirectory without trailing slash (/s/<slug>/papers): redirect to /s/<slug>/papers/
        // so relative paths like ../assets/... resolve against the site root instead of /s/.
        if (rel && !rel.endsWith("/") && getSiteEntryKind(slug, rel) === "dir") {
          const target = "/s/" + slug + "/" + rel + "/" + url.search;
          done(302, `site dir redirect ${slug}/${rel} -> ${target}`);
          return new Response(null, { status: 302, headers: { location: target } });
        }

        let file = rel ? getSiteFile(slug, rel) : getSiteFile(slug, "index.html");
        if (!file && !rel.includes(".")) file = getSiteFile(slug, "index.html");
        if (!file) { done(404); return new Response("not found", { status: 404 }); }

        const isHtml = file.contentType.startsWith("text/html");
        const headers: Record<string, string> = { "content-type": file.contentType };

        if (isHtml && hmrEnabled && meta) {
          ensureSiteWatcher(slug, siteDir(slug));
          const injected = injectHmrScript(file.body.toString("utf8"), slug);
          headers["x-aesthetik-hmr"] = "sse";
          headers["cache-control"] = "no-store";
          done(200, `site ${slug}/${file.resolvedPath} (hmr:sse)`);
          return new Response(method === "HEAD" ? null : injected, { headers });
        }

        if (isHtml) {
          headers["x-aesthetik-hmr"] = "off";
        }
        done(200, `site ${slug}/${file.resolvedPath}`);
        return new Response(method === "HEAD" ? null : file.body, { headers });
      }
      // delete static site
      if (p.startsWith("/s/") && method === "DELETE") {
        const slug = p.slice("/s/".length).replace(/\/$/, "");
        stopSiteWatcher(slug);
        stopViteServer(slug);
        const ok = deleteSite(slug);
        done(200, `delete site ${slug} ok=${ok}`);
        return Response.json({ ok, slug });
      }
      // mint
      if (p === "/mint" && method === "POST") {
        const t1 = performance.now();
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
      return new Response("aesthetik: POST /mint · POST /site · POST /site/generate · GET /site/:slug/revisions · POST /site/:slug/rollback · GET/PATCH /site/:slug/hmr · GET /__hmr/:slug · GET /api/hmr · GET /api/pens-health · GET / studio · GET /sites · GET /s/<slug>/... · GET /p/<slug> · GET /export/<slug>.html", { status: 404 });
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
