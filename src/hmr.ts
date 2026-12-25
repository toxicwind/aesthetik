// hmr.ts - toggleable live-publish hot reload + real Vite/Svelte HMR proxy.
//
// Two modes per site slug (controlled by global AESTHETIK_LIVE_RELOAD default
// and per-site SiteMeta.liveReload):
//   1. "vite": when liveReload is enabled AND SiteMeta.sourceDir points to a
//      Vite project (e.g. Svelte 5 + @sveltejs/vite-plugin-svelte), spawns the
//      real vite dev server bound to 127.0.0.1:<ephemeral> and reverse-proxies
//      HTTP + vite-hmr WebSocket upgrades directly under /s/<slug>/.
//   2. "sse": for plain static snapshot sites when liveReload is enabled, runs
//      a debounced fs.watch over sites/<slug>/ + pushes updates on POST /site
//      republish and POST /site/:slug/rollback over GET /__hmr/<slug>.
//      Injected script hot-swaps <link rel="stylesheet"> in place without full
//      reload and triggers location.reload() on HTML/JS/JSON/republish changes.
//   3. "off": when liveReload is disabled, stops any watcher or Vite process
//      and serves strictly frozen static HTML with zero injected scripts.
import { existsSync, watch, type FSWatcher } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import type { SiteMeta } from "./store.ts";

export type HmrMode = "vite" | "sse" | "off";

export interface HmrEvent {
  type: "css" | "reload" | "publish" | "rollback";
  path?: string;
  ts: number;
  rev?: string;
}

export interface SiteHmrStatus {
  slug: string;
  enabled: boolean;
  globalDefault: boolean;
  mode: HmrMode;
  sourceDir: string | null;
  vitePort: number | null;
  viteRunning: boolean;
  sseClients: number;
}

export function globalLiveReloadDefault(): boolean {
  const v = (process.env.AESTHETIK_LIVE_RELOAD ?? "1").trim().toLowerCase();
  return v !== "0" && v !== "false" && v !== "off" && v !== "no";
}

export function isSiteLiveReloadEnabled(meta: SiteMeta | undefined): boolean {
  if (typeof meta?.liveReload === "boolean") return meta.liveReload;
  return globalLiveReloadDefault();
}

export function hasViteConfig(dir: string | undefined): boolean {
  if (!dir) return false;
  const abs = resolve(dir);
  if (!existsSync(abs)) return false;
  return (
    existsSync(join(abs, "vite.config.ts")) ||
    existsSync(join(abs, "vite.config.js")) ||
    existsSync(join(abs, "vite.config.mjs")) ||
    existsSync(join(abs, "vite.config.mts"))
  );
}

function findViteBin(sourceDir: string): string | null {
  const siteBin = join(sourceDir, "node_modules", ".bin", "vite");
  if (existsSync(siteBin)) return siteBin;
  const localBin = join(import.meta.dir, "..", "node_modules", ".bin", "vite");
  if (existsSync(localBin)) return localBin;
  return null;
}

async function pickFreePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => (port > 0 ? resolvePort(port) : reject(new Error("no free port"))));
    });
  });
}

// --- SSE client hub + debounced fs.watch for plain static snapshots --------

type SseListener = (ev: HmrEvent) => void;
const sseListeners = new Map<string, Set<SseListener>>();
const watchers = new Map<string, { dir: string; watcher: FSWatcher; timer: ReturnType<typeof setTimeout> | null }>();

function emitEvent(slug: string, ev: HmrEvent) {
  const set = sseListeners.get(slug);
  if (!set || set.size === 0) return;
  for (const fn of set) {
    try { fn(ev); } catch { /* ignore closed listener */ }
  }
}

export function ensureSiteWatcher(slug: string, dir: string) {
  const existing = watchers.get(slug);
  if (existing && existing.dir === dir) return;
  stopSiteWatcher(slug);
  if (!existsSync(dir)) return;
  try {
    let pending: HmrEvent | null = null;
    const entry = {
      dir,
      timer: null as ReturnType<typeof setTimeout> | null,
      watcher: watch(dir, { recursive: true }, (_event, filename) => {
        const rel = filename ? String(filename).replace(/\\/g, "/") : "";
        if (!rel || rel.includes(".tmp-")) return;
        const isCss = rel.toLowerCase().endsWith(".css");
        const next: HmrEvent = { type: isCss ? "css" : "reload", path: rel, ts: Date.now() };
        // Full reload takes precedence over css if multiple files changed in the same burst.
        if (!pending || pending.type === "css" || next.type !== "css") pending = next;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          const ev = pending;
          pending = null;
          entry.timer = null;
          if (ev) emitEvent(slug, ev);
        }, 120);
      }),
    };
    watchers.set(slug, entry);
  } catch (e) {
    console.error(`[aesthetik-hmr] watch failed for ${slug}: ${String(e).slice(0, 160)}`);
  }
}

export function stopSiteWatcher(slug: string) {
  const entry = watchers.get(slug);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  try { entry.watcher.close(); } catch { /* ignore */ }
  watchers.delete(slug);
}

export function notifySiteChanged(slug: string, kind: "publish" | "rollback" | "reload" | "css" = "publish", rev?: string, path?: string) {
  emitEvent(slug, { type: kind, ts: Date.now(), rev, path });
}

export function createSiteHmrSseStream(slug: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let cleanup = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (data: string) => {
        if (closed) return;
        try { controller.enqueue(enc.encode(data)); } catch { cleanup(); }
      };
      const listener: SseListener = (ev) => {
        send(`data: ${JSON.stringify(ev)}\n\n`);
      };
      let set = sseListeners.get(slug);
      if (!set) { set = new Set(); sseListeners.set(slug, set); }
      set.add(listener);

      send(`data: ${JSON.stringify({ type: "connected", slug, ts: Date.now() })}\n\n`);
      const ka = setInterval(() => send(`: ping ${Date.now()}\n\n`), 25000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(ka);
        const cur = sseListeners.get(slug);
        if (cur) {
          cur.delete(listener);
          if (cur.size === 0) sseListeners.delete(slug);
        }
        try { controller.close(); } catch { /* already closed */ }
      };
      if (signal) {
        if (signal.aborted) cleanup();
        else signal.addEventListener("abort", cleanup, { once: true });
      }
    },
    cancel() { cleanup(); },
  });
}

// Compact live-reload snippet injected ONLY when liveReload is enabled in SSE mode.
export function injectHmrScript(html: string, slug: string): string {
  if (html.includes("/__hmr/")) return html;
  const safeSlug = encodeURIComponent(slug);
  const snippet = `<script data-aesthetik-hmr="1">(function(){if(window.__aesthetikHmr)return;window.__aesthetikHmr=1;var es=null;function onMsg(e){try{var m=JSON.parse(e.data);if(m.type==='css'){var links=document.querySelectorAll('link[rel="stylesheet"]');var hit=0;var base=(m.path||'').split('/').pop();for(var i=0;i<links.length;i++){var h=links[i].getAttribute('href')||'';if(!base||h.indexOf(base)>=0){var u=new URL(links[i].href,location.href);u.searchParams.set('hmr',String(m.ts));links[i].href=u.toString();hit++;}}if(hit>0)return;}if(m.type==='reload'||m.type==='publish'||m.type==='rollback'||m.type==='css'){location.reload();}}catch(_){}}function close(){if(es){try{es.close();}catch(_){}es=null;}}function open(){if(es||document.visibilityState==='hidden')return;try{es=new EventSource('/__hmr/${safeSlug}');es.onmessage=onMsg;}catch(_){}}document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')close();else open();});window.addEventListener('pagehide',close);window.addEventListener('beforeunload',close);open();})();</script>`;
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, snippet + "</body>");
  }
  return html + snippet;
}

// --- Real Vite dev-server manager for Svelte 5 / Vite sourceDir sites ------

interface ViteEntry {
  slug: string;
  sourceDir: string;
  port: number;
  proc: ReturnType<typeof Bun.spawn>;
  ready: Promise<boolean>;
  running: boolean;
}

const viteEntries = new Map<string, ViteEntry>();

async function waitForViteReady(port: number, slug: string, proc: ReturnType<typeof Bun.spawn>, timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/s/${slug}/`, { signal: AbortSignal.timeout(1000) });
      if (res.status < 500) return true;
    } catch { /* still booting */ }
    await Bun.sleep(150);
  }
  return false;
}

export async function ensureViteServer(slug: string, sourceDir: string): Promise<ViteEntry | null> {
  const abs = resolve(sourceDir);
  if (!hasViteConfig(abs)) return null;
  const existing = viteEntries.get(slug);
  if (existing && existing.sourceDir === abs && existing.running && existing.proc.exitCode === null) {
    return existing;
  }
  stopViteServer(slug);
  const viteBin = findViteBin(abs);
  if (!viteBin) {
    console.error(`[aesthetik-hmr] vite binary not found for ${slug} (${abs})`);
    return null;
  }
  const port = await pickFreePort();
  const base = `/s/${slug}/`;
  const proc = Bun.spawn(
    [viteBin, "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--base", base],
    {
      cwd: abs,
      stdout: "ignore",
      stderr: "pipe",
      env: { ...process.env },
    }
  );
  const entry: ViteEntry = {
    slug,
    sourceDir: abs,
    port,
    proc,
    running: true,
    ready: waitForViteReady(port, slug, proc),
  };
  viteEntries.set(slug, entry);
  proc.exited.then(() => {
    entry.running = false;
    if (viteEntries.get(slug) === entry) viteEntries.delete(slug);
  });
  console.error(`[aesthetik-hmr] started vite for ${slug} at 127.0.0.1:${port} (cwd=${abs}, base=${base})`);
  return entry;
}

export function stopViteServer(slug: string) {
  const entry = viteEntries.get(slug);
  if (!entry) return;
  entry.running = false;
  try { entry.proc.kill("SIGTERM"); } catch { /* ignore */ }
  viteEntries.delete(slug);
}

export function getViteEntry(slug: string): ViteEntry | undefined {
  const entry = viteEntries.get(slug);
  if (!entry) return undefined;
  if (!entry.running || entry.proc.exitCode !== null) {
    viteEntries.delete(slug);
    return undefined;
  }
  return entry;
}

export async function proxyHttpToVite(entry: ViteEntry, req: Request, pathnameWithSearch: string): Promise<Response | null> {
  const ok = await entry.ready;
  if (!ok) return null;
  const target = `http://127.0.0.1:${entry.port}${pathnameWithSearch}`;
  try {
    const headers = new Headers(req.headers);
    headers.delete("host");
    headers.delete("content-length");
    const res = await fetch(target, {
      method: req.method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    const outHeaders = new Headers(res.headers);
    outHeaders.set("x-aesthetik-hmr", "vite");
    outHeaders.delete("content-encoding");
    outHeaders.delete("content-length");
    return new Response(res.body, { status: res.status, headers: outHeaders });
  } catch {
    return null;
  }
}

export function getSiteHmrStatus(slug: string, meta: SiteMeta | undefined): SiteHmrStatus {
  const enabled = isSiteLiveReloadEnabled(meta);
  const sourceDir = meta?.sourceDir ?? null;
  const vite = getViteEntry(slug);
  const mode: HmrMode = !enabled ? "off" : (sourceDir && hasViteConfig(sourceDir) ? "vite" : "sse");
  return {
    slug,
    enabled,
    globalDefault: globalLiveReloadDefault(),
    mode,
    sourceDir,
    vitePort: vite?.port ?? null,
    viteRunning: Boolean(vite),
    sseClients: sseListeners.get(slug)?.size ?? 0,
  };
}

export function shutdownAllHmr() {
  for (const slug of Array.from(watchers.keys())) stopSiteWatcher(slug);
  for (const slug of Array.from(viteEntries.keys())) stopViteServer(slug);
}

process.on("SIGINT", shutdownAllHmr);
process.on("SIGTERM", shutdownAllHmr);
process.on("exit", shutdownAllHmr);
