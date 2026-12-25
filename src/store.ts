// store.ts - on-disk page store under stateDir/pages/<slug>.html + index.json
// plus static sites under stateDir/sites/<slug>/ + sites.json (built
// frontends: Vite/Svelte dist output served at /s/<slug>/), with atomic
// per-slug revision history under stateDir/sites-revisions/<slug>/.
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  rmSync,
  statSync,
  renameSync,
  cpSync,
} from "node:fs";
import { join, normalize, sep } from "node:path";

export interface PageMeta {
  slug: string;
  title: string;
  format: string;
  preset: string;
  mintedAt: string;
  sourceHash?: string;
  rewriteModel?: string;
  sourceUrl?: string;
  ttlMs?: number;
  fetchedAt?: string;
}
export interface Page extends PageMeta { html: string; }

export interface SiteFile { path: string; contentType: string; dataBase64: string; }
export interface SiteMeta {
  slug: string;
  title: string;
  mintedAt: string;
  fileCount: number;
  totalBytes: number;
  liveReload?: boolean;
  sourceDir?: string;
  currentRev?: string;
}

export interface SiteRevision {
  rev: string;
  mintedAt: string;
  title: string;
  fileCount: number;
  totalBytes: number;
  note?: string;
}

const MAX_REVISIONS = Math.max(1, Number(process.env.AESTHETIK_MAX_REVISIONS ?? 10) || 10);

let stateDir = "/home/toxic/.local/state/aesthetik";
export function initStore(dir: string) {
  stateDir = dir;
  pagesCache = null;
  sitesCache = null;
  mkdirSync(join(stateDir, "pages"), { recursive: true });
  mkdirSync(join(stateDir, "sites"), { recursive: true });
  mkdirSync(join(stateDir, "sites-revisions"), { recursive: true });
}

// --- index caches -------------------------------------------------------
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
export function siteDir(slug: string) { return join(stateDir, "sites", slug); }
function revisionsRoot(slug: string) { return join(stateDir, "sites-revisions", slug); }
function revisionsManifestPath(slug: string) { return join(revisionsRoot(slug), "revisions.json"); }

function readRevisions(slug: string): SiteRevision[] {
  const p = revisionsManifestPath(slug);
  if (!existsSync(p)) return [];
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRevisions(slug: string, revs: SiteRevision[]) {
  const root = revisionsRoot(slug);
  mkdirSync(root, { recursive: true });
  writeFileSync(revisionsManifestPath(slug), JSON.stringify(revs, null, 2), "utf8");
}

function nextRevId(existing: SiteRevision[]): string {
  let maxN = 0;
  for (const r of existing) {
    const m = /^r(\d+)/.exec(r.rev);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  const n = String(maxN + 1).padStart(4, "0");
  const stamp = new Date().toISOString().replace(/[:.]/g, "").replace("Z", "Z");
  return `r${n}-${stamp}`;
}

function pruneRevisions(slug: string, revs: SiteRevision[]): SiteRevision[] {
  if (revs.length <= MAX_REVISIONS) return revs;
  const drop = revs.slice(0, revs.length - MAX_REVISIONS);
  for (const r of drop) {
    const d = join(revisionsRoot(slug), r.rev);
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return revs.slice(revs.length - MAX_REVISIONS);
}

const MIME_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8", csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8", avif: "image/avif", wasm: "application/wasm", map: "application/json",
};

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
  writeFileSync(indexPath(), JSON.stringify(idx.filter((x) => x.slug !== slug), null, 2), "utf8");
  pagesCache = null;
  return true;
}

// --- static sites (built frontends) ---

export function listSites(): SiteMeta[] {
  return readIndex<SiteMeta>(sitesIndexPath(), sitesCache, (c) => { sitesCache = c; });
}

export function getSiteMeta(slug: string): SiteMeta | undefined {
  if (!isSafeSlug(slug)) return undefined;
  return listSites().find((x) => x.slug === slug);
}

export function updateSiteMeta(slug: string, patch: Partial<Pick<SiteMeta, "title" | "liveReload" | "sourceDir">>): SiteMeta | null {
  if (!isSafeSlug(slug)) return null;
  const idx = listSites();
  const pos = idx.findIndex((x) => x.slug === slug);
  if (pos < 0) return null;
  const cur = { ...idx[pos] };
  if (typeof patch.title === "string" && patch.title.trim()) cur.title = patch.title.trim();
  if (typeof patch.liveReload === "boolean") cur.liveReload = patch.liveReload;
  if ("sourceDir" in patch) {
    if (patch.sourceDir) cur.sourceDir = patch.sourceDir;
    else delete cur.sourceDir;
  }
  idx[pos] = cur;
  writeFileSync(sitesIndexPath(), JSON.stringify(idx, null, 2), "utf8");
  sitesCache = null;
  return cur;
}

/** Normalize a site-relative path; null if it escapes the site root. */
export function safeSitePath(rel: string): string | null {
  const cleaned = normalize(rel).split(sep).join("/").replace(/\/+$/, "");
  if (cleaned.startsWith("../") || cleaned === ".." || cleaned.startsWith("/")) return null;
  return cleaned;
}

export function saveSite(
  slug: string,
  title: string,
  files: SiteFile[],
  opts?: { liveReload?: boolean; sourceDir?: string; note?: string }
): SiteMeta & { rev: string } {
  if (!isSafeSlug(slug)) throw new Error(`unsafe site slug: ${slug}`);
  const sitesBase = join(stateDir, "sites");
  const liveDir = siteDir(slug);
  const prevMeta = getSiteMeta(slug);
  mkdirSync(sitesBase, { recursive: true });
  mkdirSync(revisionsRoot(slug), { recursive: true });

  // Validate and stage new upload in a sibling temp directory before swapping.
  const tmpDir = join(sitesBase, `.tmp-${slug}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  let totalBytes = 0;
  try {
    for (const f of files) {
      const rel = safeSitePath(f.path);
      if (!rel) throw new Error(`unsafe site path: ${f.path}`);
      const dest = join(tmpDir, rel);
      mkdirSync(join(dest, ".."), { recursive: true });
      const buf = Buffer.from(f.dataBase64, "base64");
      totalBytes += buf.length;
      writeFileSync(dest, buf);
    }
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }

  let revs = readRevisions(slug);
  // If an existing live directory has no snapshot recorded yet, archive it first.
  if (existsSync(liveDir) && revs.length === 0) {
    const legacyRev = nextRevId(revs);
    const legacyDest = join(revisionsRoot(slug), legacyRev);
    cpSync(liveDir, legacyDest, { recursive: true });
    revs.push({
      rev: legacyRev,
      mintedAt: prevMeta?.mintedAt ?? new Date().toISOString(),
      title: prevMeta?.title ?? title,
      fileCount: prevMeta?.fileCount ?? 0,
      totalBytes: prevMeta?.totalBytes ?? 0,
      note: "pre-versioning snapshot",
    });
  }

  // Create new revision snapshot and swap atomically into liveDir.
  const rev = nextRevId(revs);
  const revDest = join(revisionsRoot(slug), rev);
  cpSync(tmpDir, revDest, { recursive: true });

  const oldTmp = join(sitesBase, `.old-${slug}-${Date.now()}`);
  if (existsSync(liveDir)) renameSync(liveDir, oldTmp);
  renameSync(tmpDir, liveDir);
  if (existsSync(oldTmp)) rmSync(oldTmp, { recursive: true, force: true });

  const mintedAt = new Date().toISOString();
  revs.push({ rev, mintedAt, title, fileCount: files.length, totalBytes, note: opts?.note });
  revs = pruneRevisions(slug, revs);
  writeRevisions(slug, revs);

  const meta: SiteMeta = {
    slug,
    title,
    mintedAt,
    fileCount: files.length,
    totalBytes,
    liveReload: typeof opts?.liveReload === "boolean" ? opts.liveReload : prevMeta?.liveReload,
    sourceDir: typeof opts?.sourceDir === "string" ? opts.sourceDir : prevMeta?.sourceDir,
    currentRev: rev,
  };
  if (meta.liveReload === undefined) delete meta.liveReload;
  if (meta.sourceDir === undefined) delete meta.sourceDir;

  const idx = listSites().filter((x) => x.slug !== slug);
  idx.push(meta);
  writeFileSync(sitesIndexPath(), JSON.stringify(idx, null, 2), "utf8");
  sitesCache = null;
  return { ...meta, rev };
}

export function listSiteRevisions(slug: string): { currentRev: string | null; revisions: SiteRevision[] } {
  if (!isSafeSlug(slug)) return { currentRev: null, revisions: [] };
  const meta = getSiteMeta(slug);
  const revisions = readRevisions(slug);
  return {
    currentRev: meta?.currentRev ?? (revisions.length ? revisions[revisions.length - 1].rev : null),
    revisions,
  };
}

export function rollbackSite(slug: string, targetRev?: string): (SiteMeta & { rev: string }) | null {
  if (!isSafeSlug(slug)) return null;
  const meta = getSiteMeta(slug);
  if (!meta) return null;
  const revs = readRevisions(slug);
  if (revs.length === 0) return null;

  let chosen: SiteRevision | undefined;
  if (targetRev) {
    chosen = revs.find((r) => r.rev === targetRev);
  } else {
    const cur = meta.currentRev ?? revs[revs.length - 1].rev;
    const curIdx = revs.findIndex((r) => r.rev === cur);
    chosen = curIdx > 0 ? revs[curIdx - 1] : revs[revs.length - 2];
  }
  if (!chosen) return null;

  const src = join(revisionsRoot(slug), chosen.rev);
  if (!existsSync(src)) return null;

  const sitesBase = join(stateDir, "sites");
  const liveDir = siteDir(slug);
  const tmpDir = join(sitesBase, `.rb-${slug}-${Date.now()}`);
  cpSync(src, tmpDir, { recursive: true });
  const oldTmp = join(sitesBase, `.old-${slug}-${Date.now()}`);
  if (existsSync(liveDir)) renameSync(liveDir, oldTmp);
  renameSync(tmpDir, liveDir);
  if (existsSync(oldTmp)) rmSync(oldTmp, { recursive: true, force: true });

  const updated: SiteMeta = {
    ...meta,
    title: chosen.title || meta.title,
    fileCount: chosen.fileCount,
    totalBytes: chosen.totalBytes,
    currentRev: chosen.rev,
  };
  const idx = listSites().filter((x) => x.slug !== slug);
  idx.push(updated);
  writeFileSync(sitesIndexPath(), JSON.stringify(idx, null, 2), "utf8");
  sitesCache = null;
  return { ...updated, rev: chosen.rev };
}

export function getSiteEntryKind(slug: string, rel: string): "file" | "dir" | "missing" {
  if (!isSafeSlug(slug)) return "missing";
  const clean = safeSitePath(rel);
  if (clean === null) return "missing";
  const dest = join(siteDir(slug), clean);
  if (!existsSync(dest)) return "missing";
  try {
    const st = statSync(dest);
    if (st.isDirectory()) return "dir";
    if (st.isFile()) return "file";
    return "missing";
  } catch {
    return "missing";
  }
}

export function getSiteFile(slug: string, rel: string): { contentType: string; body: Buffer; resolvedPath: string } | null {
  if (!isSafeSlug(slug)) return null;
  const clean = safeSitePath(rel);
  if (clean === null) return null;
  let relPath = clean || "index.html";
  let dest = join(siteDir(slug), relPath);
  if (!existsSync(dest)) return null;
  try {
    const st = statSync(dest);
    if (st.isDirectory()) {
      relPath = relPath ? `${relPath}/index.html` : "index.html";
      dest = join(siteDir(slug), relPath);
      if (!existsSync(dest) || !statSync(dest).isFile()) return null;
    } else if (!st.isFile()) {
      return null;
    }
  } catch {
    return null;
  }
  const ext = relPath.split(".").pop()?.toLowerCase() ?? "";
  return { contentType: MIME_TYPES[ext] ?? "application/octet-stream", body: readFileSync(dest), resolvedPath: relPath };
}

export function deleteSite(slug: string): boolean {
  if (!isSafeSlug(slug)) return false;
  const dir = siteDir(slug);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  rmSync(revisionsRoot(slug), { recursive: true, force: true });
  const idx = listSites().filter((x) => x.slug !== slug);
  writeFileSync(sitesIndexPath(), JSON.stringify(idx, null, 2), "utf8");
  sitesCache = null;
  return true;
}
