// mint-mirror.ts - reusable continuous mirror for aesthetik /s/<slug>/ static sites
// Builds an atomic staging tree with deterministic SHA-256 manifest, diffs against
// the last mirrored manifest, and syncs via rsync over SSH (dry-run by default).
import { createHash } from "node:crypto";
import {
  copyFileSync,
  symlinkSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { injectFaviconHead, writeFaviconStackToDir } from "../theme/favicon-stack.ts";
import { isSafeSlug, type SiteMeta } from "./store.ts";

export interface MirrorFileEntry {
  relPath: string;
  size: number;
  sha256: string;
}

export interface MirrorSiteEntry {
  slug: string;
  title: string;
  mintedAt: string;
  fileCount: number;
  totalBytes: number;
  siteHash: string;
  files: MirrorFileEntry[];
}

export interface MirrorManifest {
  version: 1;
  generatedAt: string;
  publicUrl: string;
  sourceStateDir: string;
  totalSites: number;
  totalFiles: number;
  totalBytes: number;
  sites: MirrorSiteEntry[];
}

export interface MirrorDiff {
  added: string[];
  updated: string[];
  removed: string[];
  unchanged: string[];
  addedBytes: number;
  updatedBytes: number;
  removedBytes: number;
}

export interface MirrorOptions {
  stateDir: string;
  stageDir?: string;
  manifestStatePath?: string;
  allowlist?: string[];
  exclude?: string[];
  publicUrl?: string;
  remoteHost?: string;
  remoteDir?: string;
  dryRun?: boolean;
  deleteRemoved?: boolean;
}

export interface MirrorResult {
  ok: boolean;
  dryRun: boolean;
  publicUrl: string;
  remoteTarget: string;
  stageDir: string;
  manifest: MirrorManifest;
  diff: MirrorDiff;
  rsyncExitCode: number | null;
  rsyncOutput: string;
  skippedInvalidSlugs: string[];
  error?: string;
}

export function defaultMirrorOptions(stateDir: string): Required<
  Pick<
    MirrorOptions,
    "stateDir" | "stageDir" | "manifestStatePath" | "publicUrl" | "remoteHost" | "remoteDir" | "dryRun" | "deleteRemoved"
  >
> {
  return {
    stateDir,
    stageDir: process.env.MINT_MIRROR_STAGE_DIR ?? join(stateDir, "mint-stage"),
    manifestStatePath: process.env.MINT_MIRROR_MANIFEST ?? join(stateDir, "mint-mirror-manifest.json"),
    publicUrl: (process.env.MINT_MIRROR_PUBLIC_URL ?? "https://mint.mildlyawesome.com").replace(/\/+$/, ""),
    remoteHost: process.env.MINT_MIRROR_HOST ?? "root@172.96.160.178",
    remoteDir: (process.env.MINT_MIRROR_REMOTE_DIR ?? "/opt/dedi-ops/www/mint").replace(/\/+$/, ""),
    dryRun: true,
    deleteRemoved: true,
  };
}

export function loadAllowlistFile(filePath: string): string[] {
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (filePath.endsWith(".json")) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { slugs?: unknown }).slugs)) {
      return (parsed as { slugs: unknown[] }).slugs.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
    }
    throw new Error(`Invalid JSON allowlist format in ${filePath}`);
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter((line) => line.length > 0);
}

function sha256File(path: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(path));
  return hash.digest("hex");
}

function walkFiles(dir: string, root: string = dir): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, root));
    } else if (entry.isFile()) {
      if (/\.bak(-|$)/.test(entry.name)) continue;
      out.push(relative(root, full).split(sep).join("/"));
    }
  }
  out.sort();
  return out;
}

function readSitesIndex(stateDir: string): SiteMeta[] {
  const path = join(stateDir, "sites.json");
  if (!existsSync(path)) return [];
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(data) ? (data as SiteMeta[]) : [];
  } catch {
    return [];
  }
}

export function loadPreviousManifest(manifestPath: string): MirrorManifest | null {
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as MirrorManifest;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.sites)) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function computeManifestDiff(prev: MirrorManifest | null, next: MirrorManifest): MirrorDiff {
  const prevMap = new Map<string, MirrorSiteEntry>();
  if (prev) {
    for (const s of prev.sites) prevMap.set(s.slug, s);
  }
  const nextSlugs = new Set<string>();
  const added: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];
  let addedBytes = 0;
  let updatedBytes = 0;

  for (const s of next.sites) {
    nextSlugs.add(s.slug);
    const old = prevMap.get(s.slug);
    if (!old) {
      added.push(s.slug);
      addedBytes += s.totalBytes;
    } else if (old.siteHash !== s.siteHash) {
      updated.push(s.slug);
      updatedBytes += s.totalBytes;
    } else {
      unchanged.push(s.slug);
    }
  }

  const removed: string[] = [];
  let removedBytes = 0;
  if (prev) {
    for (const s of prev.sites) {
      if (!nextSlugs.has(s.slug)) {
        removed.push(s.slug);
        removedBytes += s.totalBytes;
      }
    }
  }

  added.sort();
  updated.sort();
  removed.sort();
  unchanged.sort();
  return { added, updated, removed, unchanged, addedBytes, updatedBytes, removedBytes };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeNoDashes(text: string): string {
  return text.replace(/[\u2013\u2014]/g, "-");
}

function classifySite(slug: string, title: string): { key: string; label: string } {
  const hay = `${slug} ${title}`.toLowerCase();
  if (hay.includes("compare") || hay.includes("arena") || hay.includes("seed-race")) {
    return { key: "compare", label: "compare" };
  }
  if (hay.includes("haetae") || hay.includes("tv-") || hay.includes("trakt") || hay.includes("oled")) {
    return { key: "tv", label: "haetae" };
  }
  if (hay.includes("audit") || hay.includes("recon") || hay.includes("graph") || hay.includes("research")) {
    return { key: "audit", label: "audit" };
  }
  return { key: "showcase", label: "showcase" };
}

function formatTimestamp(iso: string): string {
  if (!iso || iso.length < 16) return iso || "unknown";
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

export function renderMintIndexHtml(manifest: MirrorManifest): string {
  const sorted = manifest.sites
    .slice()
    .sort((a, b) => b.mintedAt.localeCompare(a.mintedAt));

  const categoryCounts = new Map<string, number>();
  for (const s of sorted) {
    const cat = classifySite(s.slug, s.title || s.slug);
    categoryCounts.set(cat.key, (categoryCounts.get(cat.key) ?? 0) + 1);
  }

  const latestMinted = sorted.length > 0 ? formatTimestamp(sorted[0].mintedAt) : "none";
  const shortGenerated = formatTimestamp(manifest.generatedAt);

  const cardsHtml = sorted
    .map((s) => {
      const cleanTitle = sanitizeNoDashes(s.title || s.slug);
      const safeTitle = escapeHtml(cleanTitle);
      const safeSlug = escapeHtml(s.slug);
      const cat = classifySite(s.slug, cleanTitle);
      const minted = escapeHtml(formatTimestamp(s.mintedAt));
      const hashShort = escapeHtml((s.siteHash || "00000000").slice(0, 8));
      const fileLabel = s.fileCount === 1 ? "1 file" : `${s.fileCount} files`;
      const sizeLabel = formatBytes(s.totalBytes);
      const searchText = escapeHtml(`${s.slug} ${cleanTitle} ${cat.label} ${minted}`.toLowerCase());
      return `<a class="card" href="/s/${safeSlug}/" data-cat="${cat.key}" data-search="${searchText}" data-bytes="${s.totalBytes}" data-ts="${escapeHtml(s.mintedAt)}" data-slug="${safeSlug}">
        <div class="card-top">
          <span class="badge cat-${cat.key}">${cat.label}</span>
          <span class="card-files">${fileLabel}</span>
        </div>
        <div class="card-title">${safeTitle}</div>
        <div class="card-slug">/s/${safeSlug}/</div>
        <div class="card-meta">
          <span>${sizeLabel}</span>
          <span class="dot">|</span>
          <span>${minted}</span>
          <span class="hash" title="SHA-256 site hash">${hashShort}</span>
        </div>
      </a>`;
    })
    .join("\n      ");

  const filterChips = [
    { key: "all", label: `All (${sorted.length})` },
    { key: "compare", label: `Compare (${categoryCounts.get("compare") ?? 0})` },
    { key: "haetae", label: `Haetae (${categoryCounts.get("tv") ?? 0})`, dataCat: "tv" },
    { key: "audit", label: `Audit (${categoryCounts.get("audit") ?? 0})` },
    { key: "showcase", label: `Showcase (${categoryCounts.get("showcase") ?? 0})` },
  ]
    .filter((c) => c.key === "all" || (categoryCounts.get(c.dataCat ?? c.key) ?? 0) > 0)
    .map(
      (c, i) =>
        `<button type="button" class="chip${i === 0 ? " active" : ""}" data-filter="${c.dataCat ?? c.key}">${escapeHtml(c.label)}</button>`,
    )
    .join("\n        ");

  const hostLabel = escapeHtml(
    sanitizeNoDashes(manifest.publicUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "") || "mint.mildlyawesome.com"),
  );

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${hostLabel} - Aesthetik Showcase Gallery</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0d0c0a;
      --card: #141310;
      --card-hover: #1a1814;
      --ink: #e8e4d8;
      --dim: #9a9488;
      --faint: #2e2c25;
      --line: #3a382f;
      --accent: #c9a227;
      --accent-soft: #6b5617;
      --green: #7ee787;
      --blue: #5a6b8a;
      --violet: #c084fc;
      --rose: #fb7185;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html { background: var(--bg); }
    body {
      background:
        radial-gradient(circle at 18% 0%, rgba(201, 162, 39, 0.08), transparent 42%),
        radial-gradient(circle at 88% 4%, rgba(90, 107, 138, 0.08), transparent 36%),
        var(--bg);
      color: var(--ink);
      font: 14px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      min-height: 100vh;
      padding: 28px 20px 56px;
    }
    .wrap { max-width: 1180px; margin: 0 auto; }
    .masthead {
      border-bottom: 1px solid var(--line);
      padding-bottom: 18px;
      margin-bottom: 18px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-end;
      gap: 14px;
    }
    .eyebrow {
      font-size: 11px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .eyebrow-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      transform: rotate(45deg);
      background: var(--accent);
    }
    h1 {
      font-size: clamp(1.25rem, 2.5vw, 1.7rem);
      font-weight: 600;
      letter-spacing: 0.04em;
      color: var(--ink);
      line-height: 1.2;
    }
    h1 span { color: var(--dim); font-weight: 400; }
    .sub {
      color: var(--dim);
      font-size: 12px;
      margin-top: 6px;
      max-width: 68ch;
    }
    .masthead-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .pill-link {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      font-size: 11px;
      color: var(--accent);
      text-decoration: none;
      background: var(--card);
      border: 1px solid var(--accent-soft);
      border-radius: 5px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .pill-link:hover, .pill-link:focus-visible {
      background: var(--card-hover);
      border-color: var(--accent);
      outline: none;
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 10px;
      margin-bottom: 18px;
    }
    .kpi {
      background: var(--card);
      border: 1px solid var(--faint);
      border-top: 2px solid var(--line);
      border-radius: 6px;
      padding: 12px 14px;
    }
    .kpi.kpi-accent { border-top-color: var(--accent); }
    .kpi .l {
      font-size: 10px;
      color: var(--dim);
      text-transform: uppercase;
      letter-spacing: 0.1em;
    }
    .kpi .v {
      font-size: 1.18rem;
      color: var(--ink);
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    .kpi.kpi-accent .v { color: var(--accent); }
    .kpi .note {
      font-size: 11px;
      color: var(--dim);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px 14px;
      margin-bottom: 16px;
      padding: 10px 12px;
      background: var(--card);
      border: 1px solid var(--faint);
      border-radius: 6px;
    }
    .search-box {
      flex: 1 1 240px;
      position: relative;
      display: flex;
      align-items: center;
    }
    .search-box input {
      width: 100%;
      background: #0f0e0b;
      color: var(--ink);
      border: 1px solid var(--line);
      border-radius: 4px;
      padding: 7px 34px 7px 11px;
      font: inherit;
      font-size: 12px;
      outline: none;
    }
    .search-box input::placeholder { color: #6e695f; }
    .search-box input:focus { border-color: var(--accent); }
    .kbd-hint {
      position: absolute;
      right: 9px;
      font-size: 10px;
      color: var(--dim);
      border: 1px solid var(--faint);
      border-radius: 3px;
      padding: 0 5px;
      pointer-events: none;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .chip {
      appearance: none;
      background: transparent;
      color: var(--dim);
      border: 1px solid var(--faint);
      border-radius: 4px;
      padding: 5px 9px;
      font: inherit;
      font-size: 11px;
      cursor: pointer;
      letter-spacing: 0.03em;
    }
    .chip:hover { color: var(--ink); border-color: var(--line); }
    .chip.active {
      color: var(--accent);
      background: rgba(201, 162, 39, 0.1);
      border-color: var(--accent-soft);
    }
    .sort-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 11px;
      color: var(--dim);
    }
    .sort-wrap select {
      background: #0f0e0b;
      color: var(--ink);
      border: 1px solid var(--line);
      border-radius: 4px;
      padding: 5px 8px;
      font: inherit;
      font-size: 11px;
      outline: none;
    }
    .sort-wrap select:focus { border-color: var(--accent); }
    .result-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
      font-size: 11px;
      color: var(--dim);
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 12px;
    }
    a.card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      text-decoration: none;
      color: var(--ink);
      background: var(--card);
      border: 1px solid var(--faint);
      border-top: 2px solid var(--faint);
      border-radius: 6px;
      padding: 14px 15px 13px;
      min-height: 128px;
      transition: border-color 120ms ease, background 120ms ease;
    }
    a.card:hover, a.card:focus-visible {
      background: var(--card-hover);
      border-color: var(--line);
      border-top-color: var(--accent);
      outline: none;
    }
    a.card[hidden] { display: none; }
    .card-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .badge {
      font-size: 10px;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      padding: 2px 7px;
      border-radius: 3px;
      border: 1px solid var(--faint);
      color: var(--dim);
    }
    .cat-compare { color: var(--accent); border-color: var(--accent-soft); }
    .cat-tv { color: var(--rose); border-color: #5c2a35; }
    .cat-audit { color: var(--green); border-color: #2c5234; }
    .cat-showcase { color: var(--violet); border-color: #4c3563; }
    .card-files {
      font-size: 11px;
      color: var(--dim);
      font-variant-numeric: tabular-nums;
    }
    .card-title {
      font-size: 13.5px;
      line-height: 1.4;
      color: var(--ink);
      font-weight: 500;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .card-slug {
      font-size: 11px;
      color: var(--accent);
      opacity: 0.9;
      word-break: break-all;
    }
    .card-meta {
      margin-top: auto;
      padding-top: 8px;
      border-top: 1px solid #22201a;
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 11px;
      color: var(--dim);
      font-variant-numeric: tabular-nums;
      flex-wrap: wrap;
    }
    .card-meta .dot { color: var(--line); }
    .card-meta .hash {
      margin-left: auto;
      color: #6e695f;
      font-size: 10px;
      letter-spacing: 0.04em;
    }
    .empty {
      background: var(--card);
      border: 1px dashed var(--line);
      border-radius: 6px;
      color: var(--dim);
      padding: 28px 18px;
      text-align: center;
      font-size: 13px;
      grid-column: 1 / -1;
    }
    .empty[hidden] { display: none; }
    footer {
      margin-top: 30px;
      padding-top: 14px;
      border-top: 1px solid var(--faint);
      font-size: 11px;
      color: var(--dim);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px 16px;
    }
    footer a {
      color: var(--accent);
      text-decoration: none;
      border-bottom: 1px dotted var(--accent-soft);
    }
    footer a:hover { border-bottom-style: solid; }
    @media (max-width: 640px) {
      body { padding: 18px 12px 42px; }
      .grid { grid-template-columns: 1fr; }
      .masthead { align-items: flex-start; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="masthead">
      <div>
        <div class="eyebrow"><span class="eyebrow-dot"></span>Aesthetik Mirror | Static Showcase</div>
        <h1>${hostLabel} <span>/ gallery</span></h1>
        <p class="sub">Read-only static archive of minted pages, A/B comparisons, and engineering audits. Every card links directly to its self-contained <code>/s/&lt;slug&gt;/</code> bundle.</p>
      </div>
      <div class="masthead-actions">
        <a class="pill-link" href="/manifest.json">manifest.json</a>
      </div>
    </header>

    <section class="kpis" aria-label="Archive summary">
      <div class="kpi kpi-accent">
        <div class="l">Mirrored Sites</div>
        <div class="v">${manifest.totalSites}</div>
        <div class="note">Direct /s/&lt;slug&gt;/ routes</div>
      </div>
      <div class="kpi">
        <div class="l">Total Files</div>
        <div class="v">${manifest.totalFiles}</div>
        <div class="note">SHA-256 checksummed</div>
      </div>
      <div class="kpi">
        <div class="l">Archive Size</div>
        <div class="v">${formatBytes(manifest.totalBytes)}</div>
        <div class="note">Static HTML, CSS, assets</div>
      </div>
      <div class="kpi">
        <div class="l">Latest Mint</div>
        <div class="v" style="font-size: 0.96rem; padding-top: 4px;">${escapeHtml(latestMinted)}</div>
        <div class="note">Manifest built ${escapeHtml(shortGenerated)}</div>
      </div>
    </section>

    <section class="controls" aria-label="Filter and sort gallery">
      <div class="search-box">
        <input id="site-filter" type="search" placeholder="Filter by title, slug, or date..." autocomplete="off" aria-label="Filter sites">
        <span class="kbd-hint">/</span>
      </div>
      <div class="chips" role="group" aria-label="Category filter">
        ${filterChips}
      </div>
      <div class="sort-wrap">
        <label for="site-sort">Sort</label>
        <select id="site-sort">
          <option value="newest">Newest</option>
          <option value="largest">Largest</option>
          <option value="slug">Slug A-Z</option>
        </select>
      </div>
    </section>

    <div class="result-bar">
      <span id="visible-count">Showing ${sorted.length} of ${sorted.length} sites</span>
      <span>Obsidian / Amber Monospace</span>
    </div>

    <main class="grid" id="site-grid">
      ${cardsHtml || `<div class="empty">No mirrored sites yet.</div>`}
      <div class="empty" id="no-matches" hidden>No sites match your filter. Press Escape or clear the search box.</div>
    </main>

    <footer>
      <span>Generated ${escapeHtml(manifest.generatedAt)}</span>
      <span><a href="/manifest.json">manifest.json</a> | static mirror v${manifest.version}</span>
    </footer>
  </div>

  <script>
    (function () {
      var input = document.getElementById("site-filter");
      var sortEl = document.getElementById("site-sort");
      var grid = document.getElementById("site-grid");
      var countEl = document.getElementById("visible-count");
      var noMatches = document.getElementById("no-matches");
      var chips = Array.prototype.slice.call(document.querySelectorAll(".chip"));
      var cards = Array.prototype.slice.call(document.querySelectorAll("a.card"));
      var activeCat = "all";

      function apply() {
        var q = (input ? input.value : "").trim().toLowerCase();
        var shown = 0;
        for (var i = 0; i < cards.length; i++) {
          var c = cards[i];
          var matchCat = activeCat === "all" || c.getAttribute("data-cat") === activeCat;
          var matchQ = !q || (c.getAttribute("data-search") || "").indexOf(q) !== -1;
          var visible = matchCat && matchQ;
          c.hidden = !visible;
          if (visible) shown++;
        }
        if (countEl) {
          countEl.textContent = "Showing " + shown + " of " + cards.length + " sites";
        }
        if (noMatches) {
          noMatches.hidden = cards.length === 0 || shown > 0;
        }
      }

      function sortCards() {
        if (!grid || !sortEl) return;
        var mode = sortEl.value;
        var sorted = cards.slice().sort(function (a, b) {
          if (mode === "largest") {
            return Number(b.getAttribute("data-bytes") || 0) - Number(a.getAttribute("data-bytes") || 0);
          }
          if (mode === "slug") {
            return (a.getAttribute("data-slug") || "").localeCompare(b.getAttribute("data-slug") || "");
          }
          return (b.getAttribute("data-ts") || "").localeCompare(a.getAttribute("data-ts") || "");
        });
        for (var i = 0; i < sorted.length; i++) {
          grid.insertBefore(sorted[i], noMatches);
        }
      }

      if (input) {
        input.addEventListener("input", apply);
      }
      if (sortEl) {
        sortEl.addEventListener("change", sortCards);
      }
      for (var i = 0; i < chips.length; i++) {
        (function (btn) {
          btn.addEventListener("click", function () {
            activeCat = btn.getAttribute("data-filter") || "all";
            for (var j = 0; j < chips.length; j++) {
              chips[j].classList.toggle("active", chips[j] === btn);
            }
            apply();
          });
        })(chips[i]);
      }
      document.addEventListener("keydown", function (ev) {
        if (!input) return;
        if (ev.key === "/" && document.activeElement !== input) {
          ev.preventDefault();
          input.focus();
        } else if (ev.key === "Escape" && document.activeElement === input) {
          input.value = "";
          activeCat = "all";
          for (var j = 0; j < chips.length; j++) {
            chips[j].classList.toggle("active", chips[j].getAttribute("data-filter") === "all");
          }
          apply();
          input.blur();
        }
      });
    })();
  </script>
</body>
</html>
`;
  return sanitizeNoDashes(html);
}

export function buildMirrorStage(opts: MirrorOptions): {
  manifest: MirrorManifest;
  diff: MirrorDiff;
  stageDir: string;
  skippedInvalidSlugs: string[];
} {
  const defaults = defaultMirrorOptions(opts.stateDir);
  const stageDir = opts.stageDir ?? defaults.stageDir;
  const manifestStatePath = opts.manifestStatePath ?? defaults.manifestStatePath;
  const publicUrl = (opts.publicUrl ?? defaults.publicUrl).replace(/\/+$/, "");

  const sitesRoot = join(opts.stateDir, "sites");
  const indexMeta = new Map<string, SiteMeta>();
  for (const meta of readSitesIndex(opts.stateDir)) {
    indexMeta.set(meta.slug, meta);
  }

  const allowSet = opts.allowlist && opts.allowlist.length > 0 ? new Set(opts.allowlist) : null;
  const excludeSet = new Set(opts.exclude ?? []);

  const skippedInvalidSlugs: string[] = [];
  const candidateSlugs: string[] = [];
  if (existsSync(sitesRoot)) {
    for (const entry of readdirSync(sitesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const slug = entry.name;
      if (!isSafeSlug(slug)) {
        skippedInvalidSlugs.push(slug);
        continue;
      }
      if (allowSet && !allowSet.has(slug)) continue;
      if (excludeSet.has(slug)) continue;
      candidateSlugs.push(slug);
    }
  }
  candidateSlugs.sort();

  const tempStage = `${stageDir}.tmp-${process.pid}-${Date.now()}`;
  rmSync(tempStage, { recursive: true, force: true });
  mkdirSync(join(tempStage, "s"), { recursive: true });

  const siteEntries: MirrorSiteEntry[] = [];
  let totalFiles = 0;
  let totalBytes = 0;

  for (const slug of candidateSlugs) {
    const srcDir = join(sitesRoot, slug);
    const dstDir = join(tempStage, "s", slug);
    const relPaths = walkFiles(srcDir);
    if (relPaths.length === 0) continue;

    const files: MirrorFileEntry[] = [];
    const siteHasher = createHash("sha256");
    let siteBytes = 0;

    for (const rel of relPaths) {
      const srcFile = join(srcDir, rel);
      const dstFile = join(dstDir, rel);
      mkdirSync(join(dstFile, ".."), { recursive: true });
      copyFileSync(srcFile, dstFile);
      const size = statSync(srcFile).size;
      const sha256 = sha256File(srcFile);
      files.push({ relPath: rel, size, sha256 });
      siteHasher.update(`${rel}:${size}:${sha256}\n`);
      siteBytes += size;
    }

    // Root-level short URL symlink: /<slug>/ -> /s/<slug>/ (zero extra bytes, works on stock nginx)
    const reservedRoot = new Set(["s", "p", "assets", "static", "icons", "manifest.json", "index.html", "favicon.ico", "favicon.svg", "apple-touch-icon.png", "site.webmanifest"]);
    if (!reservedRoot.has(slug)) {
      try {
        symlinkSync(`s/${slug}`, join(tempStage, slug));
      } catch {}
    }

    const meta = indexMeta.get(slug);
    const entry: MirrorSiteEntry = {
      slug,
      title: meta?.title ?? slug,
      mintedAt: meta?.mintedAt ?? new Date(statSync(srcDir).mtimeMs).toISOString(),
      fileCount: files.length,
      totalBytes: siteBytes,
      siteHash: siteHasher.digest("hex"),
      files,
    };
    siteEntries.push(entry);
    totalFiles += files.length;
    totalBytes += siteBytes;
  }

  const manifest: MirrorManifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    publicUrl,
    sourceStateDir: opts.stateDir,
    totalSites: siteEntries.length,
    totalFiles,
    totalBytes,
    sites: siteEntries,
  };

  writeFileSync(join(tempStage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const mintFav = writeFaviconStackToDir(tempStage, { pen: "control-plane", role: "pens", name: manifest.publicUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "") || "mint.mildlyawesome.com", basePath: "./" });
  writeFileSync(join(tempStage, "index.html"), injectFaviconHead(renderMintIndexHtml(manifest), { basePath: "./", version: mintFav.rev }).html, "utf8");

  const prev = loadPreviousManifest(manifestStatePath);
  const diff = computeManifestDiff(prev, manifest);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(join(stageDir, ".."), { recursive: true });
  // Atomic swap via rename when on same filesystem; fallback to copy if needed
  try {
    const fs = require("node:fs");
    fs.renameSync(tempStage, stageDir);
  } catch {
    rmSync(stageDir, { recursive: true, force: true });
    mkdirSync(stageDir, { recursive: true });
    const stagedFiles = walkFiles(tempStage);
    for (const rel of stagedFiles) {
      const from = join(tempStage, rel);
      const to = join(stageDir, rel);
      mkdirSync(join(to, ".."), { recursive: true });
      copyFileSync(from, to);
    }
    rmSync(tempStage, { recursive: true, force: true });
  }

  return { manifest, diff, stageDir, skippedInvalidSlugs };
}

export async function runMintMirror(opts: MirrorOptions): Promise<MirrorResult> {
  const defaults = defaultMirrorOptions(opts.stateDir);
  const dryRun = opts.dryRun ?? defaults.dryRun;
  const deleteRemoved = opts.deleteRemoved ?? defaults.deleteRemoved;
  const remoteHost = opts.remoteHost ?? defaults.remoteHost;
  const remoteDir = (opts.remoteDir ?? defaults.remoteDir).replace(/\/+$/, "");
  const publicUrl = (opts.publicUrl ?? defaults.publicUrl).replace(/\/+$/, "");
  const manifestStatePath = opts.manifestStatePath ?? defaults.manifestStatePath;

  const built = buildMirrorStage({
    ...opts,
    stageDir: opts.stageDir ?? defaults.stageDir,
    manifestStatePath,
    publicUrl,
  });

  const remoteTarget = `${remoteHost}:${remoteDir}/`;
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      publicUrl,
      remoteTarget,
      stageDir: built.stageDir,
      manifest: built.manifest,
      diff: built.diff,
      rsyncExitCode: null,
      rsyncOutput: "local dry-run only (remote untouched; pass --live to rsync)",
      skippedInvalidSlugs: built.skippedInvalidSlugs,
    };
  }

  const rsyncArgs = [
    "rsync",
    "--archive",
    "--checksum",
    "--compress",
    "--itemize-changes",
    "--delay-updates",
    `--rsync-path=mkdir -p ${remoteDir} && rsync`,
    ...(deleteRemoved ? ["--delete"] : []),
    "-e",
    "ssh -o BatchMode=yes -o ConnectTimeout=10",
    `${built.stageDir}/`,
    remoteTarget,
  ];

  const proc = Bun.spawn(rsyncArgs, {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const combined = `${stdout}${stderr}`.trim();

  if (exitCode !== 0) {
    return {
      ok: false,
      dryRun: false,
      publicUrl,
      remoteTarget,
      stageDir: built.stageDir,
      manifest: built.manifest,
      diff: built.diff,
      rsyncExitCode: exitCode,
      rsyncOutput: combined,
      skippedInvalidSlugs: built.skippedInvalidSlugs,
      error: `rsync failed with exit code ${exitCode}`,
    };
  }

  mkdirSync(join(manifestStatePath, ".."), { recursive: true });
  writeFileSync(manifestStatePath, JSON.stringify(built.manifest, null, 2) + "\n", "utf8");

  return {
    ok: true,
    dryRun: false,
    publicUrl,
    remoteTarget,
    stageDir: built.stageDir,
    manifest: built.manifest,
    diff: built.diff,
    rsyncExitCode: exitCode,
    rsyncOutput: combined,
    skippedInvalidSlugs: built.skippedInvalidSlugs,
  };
}

export async function probeMintHost(publicUrl = "https://mint.mildlyawesome.com"): Promise<{
  publicUrl: string;
  hostname: string;
  dnsResolved: boolean;
  httpStatus: number | null;
  error?: string;
}> {
  const cleanUrl = publicUrl.replace(/\/+$/, "");
  const hostname = new URL(cleanUrl).hostname;
  try {
    const res = await fetch(`${cleanUrl}/`, {
      method: "HEAD",
      signal: AbortSignal.timeout(5000),
      redirect: "manual",
    });
    return {
      publicUrl: cleanUrl,
      hostname,
      dnsResolved: true,
      httpStatus: res.status,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const dnsMiss = /resolve|ENOTFOUND|EAI_AGAIN|Name or service not known|Unable to connect/i.test(msg);
    return {
      publicUrl: cleanUrl,
      hostname,
      dnsResolved: !dnsMiss,
      httpStatus: null,
      error: msg.slice(0, 200),
    };
  }
}
