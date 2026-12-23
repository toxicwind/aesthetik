// store.ts — on-disk page store under stateDir/pages/<slug>.html + index.json
// plus static sites under stateDir/sites/<slug>/ + sites.json (built
// frontends: Vite/Svelte dist output served at /s/<slug>/).
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync, rmSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";

export interface PageMeta { slug: string; title: string; format: string; preset: string; mintedAt: string; sourceHash?: string; rewriteModel?: string; sourceUrl?: string; ttlMs?: number; fetchedAt?: string; }
export interface Page extends PageMeta { html: string; }

export interface SiteFile { path: string; contentType: string; dataBase64: string; }
export interface SiteMeta { slug: string; title: string; mintedAt: string; fileCount: number; totalBytes: number; }

let stateDir = "/home/toxic/.local/state/aesthetik";
export function initStore(dir: string) {
  stateDir = dir;
  pagesCache = null;
  sitesCache = null;
  mkdirSync(join(stateDir, "pages"), { recursive: true });
  mkdirSync(join(stateDir, "sites"), { recursive: true });
}

// --- index caches -------------------------------------------------------
// listPages()/listSites() re-read + re-parse the whole index.json on every
// call (gallery, /health, /pages, every getPage/savePage). Cache the parsed
// array keyed by (mtimeMs,size); writes through this module null the cache
// explicitly (same-size/same-ms writes would otherwise alias). Callers get
// a shallow copy so they cannot mutate the cached array.
let pagesCache: { key: string; data: PageMeta[] } | null = null;
let sitesCache: { key: string; data: SiteMeta[] } | null = null;
function indexKey(path: string): string | null {
  try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return null; }
}
function readIndex<T>(path: string, cache: { key: string; data: T[] } | null, set: (c: { key: string; data: T[] } | null) => void): T[] {
  const key = indexKey(path);
  if (!key) { set(null); return []; }
  if (cache && cache.key === key) return cache.data.slice();
  let data: T[];
  try { data = JSON.parse(readFileSync(path, "utf8")); } catch { set(null); return []; }
  if (!Array.isArray(data)) { set(null); return []; }
  set({ key, data });
  return data.slice();
}

/** Slugs become path segments (pages/<slug>.html, sites/<slug>/); reject traversal. */
export function isSafeSlug(slug: string): boolean {
  return !!slug && slug !== "." && slug !== ".." && !slug.includes("/") && !slug.includes("\\") && !slug.includes("..");
}

function indexPath() { return join(stateDir, "index.json"); }
function pagePath(slug: string) { return join(stateDir, "pages", `${slug}.html`); }
function sitesIndexPath() { return join(stateDir, "sites.json"); }
function siteDir(slug: string) { return join(stateDir, "sites", slug); }

export function listPages(): PageMeta[] {
  return readIndex<PageMeta>(indexPath(), pagesCache, (c) => { pagesCache = c; });
}
export function savePage(p: Page) {
  if (!isSafeSlug(p.slug)) throw new Error(`unsafe page slug: ${p.slug}`);
  mkdirSync(join(stateDir, "pages"), { recursive: true });
  writeFileSync(pagePath(p.slug), p.html, "utf8");
  const idx = listPages().filter((x) => x.slug !== p.slug);
  idx.push({ slug: p.slug, title: p.title, format: p.format, preset: p.preset, mintedAt: p.mintedAt, sourceHash: p.sourceHash, rewriteModel: p.rewriteModel, sourceUrl: p.sourceUrl, ttlMs: p.ttlMs, fetchedAt: p.fetchedAt });
  writeFileSync(indexPath(), JSON.stringify(idx, null, 2), "utf8");
  pagesCache = null;
}
export function getPage(slug: string): Page | null {
  if (!isSafeSlug(slug)) return null;
  const meta = listPages().find((x) => x.slug === slug);
  if (!meta || !existsSync(pagePath(slug))) return null;
  return { ...meta, html: readFileSync(pagePath(slug), "utf8") };
}
export function deletePage(slug: string): boolean {
  if (!isSafeSlug(slug)) return false;
  const p = pagePath(slug);
  const hadFile = existsSync(p);
  const idx = listPages();
  if (!hadFile && !idx.some((x) => x.slug === slug)) return false;
  if (hadFile) unlinkSync(p);
  // also drop any orphan index entry whose html file is already gone
  writeFileSync(indexPath(), JSON.stringify(idx.filter((x) => x.slug !== slug), null, 2), "utf8");
  pagesCache = null;
  return true;
}

// --- static sites (built frontends) ---

export function listSites(): SiteMeta[] {
  return readIndex<SiteMeta>(sitesIndexPath(), sitesCache, (c) => { sitesCache = c; });
}

/** Normalize a site-relative path; null if it escapes the site root. */
export function safeSitePath(rel: string): string | null {
  const cleaned = normalize(rel).split(sep).join("/");
  if (cleaned.startsWith("../") || cleaned === ".." || cleaned.startsWith("/")) return null;
  return cleaned;
}

export function saveSite(slug: string, title: string, files: SiteFile[]): SiteMeta {
  if (!isSafeSlug(slug)) throw new Error(`unsafe site slug: ${slug}`);
  const dir = siteDir(slug);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let totalBytes = 0;
  for (const f of files) {
    const rel = safeSitePath(f.path);
    if (!rel) throw new Error(`unsafe site path: ${f.path}`);
    const dest = join(dir, rel);
    mkdirSync(join(dest, ".."), { recursive: true });
    const buf = Buffer.from(f.dataBase64, "base64");
    totalBytes += buf.length;
    writeFileSync(dest, buf);
  }
  const meta: SiteMeta = { slug, title, mintedAt: new Date().toISOString(), fileCount: files.length, totalBytes };
  const idx = listSites().filter((x) => x.slug !== slug);
  idx.push(meta);
  writeFileSync(sitesIndexPath(), JSON.stringify(idx, null, 2), "utf8");
  sitesCache = null;
  return meta;
}

export function getSiteFile(slug: string, rel: string): { contentType: string; body: Buffer } | null {
  if (!isSafeSlug(slug)) return null;
  const clean = safeSitePath(rel);
  if (!clean) return null;
  const dest = join(siteDir(slug), clean);
  if (!existsSync(dest)) return null;
  const ext = clean.split(".").pop()?.toLowerCase() ?? "";
  const types: Record<string, string> = {
    html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
    js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
    css: "text/css; charset=utf-8", json: "application/json; charset=utf-8",
    svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
    gif: "image/gif", webp: "image/webp", ico: "image/x-icon",
    woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
    txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8", csv: "text/csv; charset=utf-8",
    xml: "application/xml; charset=utf-8", avif: "image/avif", wasm: "application/wasm", map: "application/json",
  };
  return { contentType: types[ext] ?? "application/octet-stream", body: readFileSync(dest) };
}

export function deleteSite(slug: string): boolean {
  if (!isSafeSlug(slug)) return false;
  const dir = siteDir(slug);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  const idx = listSites().filter((x) => x.slug !== slug);
  writeFileSync(sitesIndexPath(), JSON.stringify(idx, null, 2), "utf8");
  sitesCache = null;
  return true;
}
