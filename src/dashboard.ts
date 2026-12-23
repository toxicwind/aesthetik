/**
 * dashboard.ts — modern dark-mode studio/dashboard UI for aesthetik root (/).
 *
 * Replaces the barebones gallery list with a high-craft studio:
 * - Real telemetry strip from listPages(), listSites(), and routerInfo()
 * - Live aesthetik -> @flux/fluxling -> mimetite (:25193) pipeline status bar
 * - Unified instant client-side search & filtering across /p/ pages and /s/ sites
 * - One-click Mint Page (POST /mint) and Generate Site (POST /site/generate)
 * - Live pens service health tab wired to GET /api/pens-health
 * - Zero fake data, zero external CDN dependencies
 */
import type { AesthetikConfig } from "./config.ts";
import type { PageMeta, SiteMeta } from "./store.ts";
import { PEN_DIAMONDS } from "../theme/tokens.schema.ts";

function esc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function safeJson(v: unknown): string {
  return JSON.stringify(v).replace(/<\//g, "<\\/").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export interface DashboardData {
  cfg: AesthetikConfig;
  pages: PageMeta[];
  sites: SiteMeta[];
  router: ReturnType<typeof import("./rewrite.ts").routerInfo>;
  port: number;
}

export function renderRootDashboard({ cfg, pages, sites, router, port }: DashboardData): string {
  const presetKeys = Object.keys(cfg.presets);
  const rewrittenCount = pages.filter((p) => Boolean(p.rewriteModel)).length;
  const fallbackOrPlainCount = pages.length - rewrittenCount;
  const liveCount = pages.filter((p) => p.format === "live").length;
  const diamondStripHtml = Object.entries(PEN_DIAMONDS).map(([pen, hex]) =>
    `<a class="pill" href="/theme/diamond/${esc(pen)}.svg" target="_blank" rel="noopener" style="text-decoration:none;gap:6px;padding:4px 8px" title="${esc(pen)} ${esc(hex)}">` +
    `<img src="/theme/diamond/${esc(pen)}.svg" alt="${esc(pen)}" width="14" height="14" style="display:block;flex:none">` +
    `<span>${esc(pen)}</span><span style="color:var(--dim)">${esc(hex)}</span></a>`
  ).join("");

  const bootstrap = {
    port,
    presets: presetKeys,
    pages,
    sites,
    router,
    stats: {
      totalPages: pages.length,
      totalSites: sites.length,
      rewrittenCount,
      fallbackOrPlainCount,
      liveCount,
    },
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/svg+xml" href="/theme/diamond/dedicated.svg">
<title>aesthetik — studio</title>
<style>
:root{
  color-scheme:dark;
  --bg:#080b11;
  --bg2:#0d121c;
  --card:#111723;
  --card-hi:#161e2e;
  --border:#1f2a3c;
  --border-hi:#31425e;
  --fg:#e6edf5;
  --muted:#8a9bb5;
  --dim:#596b85;
  --accent:#58a6ff;
  --accent-soft:rgba(88,166,255,.14);
  --green:#3fb950;
  --green-soft:rgba(63,185,80,.13);
  --amber:#d29922;
  --amber-soft:rgba(210,153,34,.14);
  --orange:#f0883e;
  --red:#f85149;
  --red-soft:rgba(248,81,73,.14);
  --purple:#a371f7;
  --purple-soft:rgba(163,113,247,.14);
  --sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --mono:"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,Menlo,monospace;
}
*{box-sizing:border-box;margin:0;padding:0}
body{
  background:
    radial-gradient(1100px 520px at 8% -12%,rgba(88,166,255,.11),transparent 58%),
    radial-gradient(850px 440px at 94% -5%,rgba(163,113,247,.09),transparent 55%),
    var(--bg);
  color:var(--fg);
  font-family:var(--sans);
  font-size:14px;
  line-height:1.5;
  min-height:100vh;
  padding:20px 24px 64px;
}
.shell{max-width:1380px;margin:0 auto}
header.topbar{
  display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px;
  padding-bottom:18px;border-bottom:1px solid var(--border);margin-bottom:18px;
}
.brand{display:flex;align-items:center;gap:12px}
.logo{
  width:36px;height:36px;border-radius:10px;
  background:linear-gradient(135deg,rgba(88,166,255,.28),rgba(163,113,247,.28));
  border:1px solid var(--border-hi);
  display:grid;place-items:center;font:800 16px/1 var(--mono);color:#fff;
}
.brand h1{font-size:20px;font-weight:750;letter-spacing:-.02em;line-height:1.15}
.brand .sub{font:500 11.5px/1.2 var(--mono);color:var(--muted)}
.top-right{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pill{
  display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;
  font:600 11px/1 var(--mono);border:1px solid var(--border);background:var(--bg2);color:var(--muted);
}
.pill.ok{color:var(--green);border-color:rgba(63,185,80,.38);background:var(--green-soft)}
.pill.warn{color:var(--amber);border-color:rgba(210,153,34,.4);background:var(--amber-soft)}
.pill.err{color:var(--red);border-color:rgba(248,81,73,.4);background:var(--red-soft)}
.pill.accent{color:var(--accent);border-color:rgba(88,166,255,.38);background:var(--accent-soft)}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}

button.btn,a.btn{
  display:inline-flex;align-items:center;gap:6px;text-decoration:none;
  background:var(--card);color:var(--fg);border:1px solid var(--border-hi);
  border-radius:8px;padding:7px 13px;font:600 12px/1 var(--sans);cursor:pointer;
  transition:border-color .14s,background .14s,transform .1s;
}
button.btn:hover,a.btn:hover{border-color:var(--accent);background:var(--card-hi)}
button.btn.primary,a.btn.primary{background:var(--accent-soft);border-color:var(--accent);color:#d7e9ff}
button.btn.danger:hover{border-color:var(--red);color:#ffb4af;background:var(--red-soft)}
button.btn.sm,a.btn.sm{padding:5px 9px;font-size:11px;border-radius:6px}

.kpi-grid{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:11px;margin-bottom:14px;
}
.kpi{
  background:var(--card);border:1px solid var(--border);border-radius:12px;padding:13px 15px;
}
.kpi .k-lbl{font:600 10.5px/1.2 var(--mono);text-transform:uppercase;letter-spacing:.6px;color:var(--muted)}
.kpi .k-val{font:750 24px/1.2 var(--mono);margin-top:6px;color:var(--fg)}
.kpi .k-sub{font:500 11px/1.3 var(--mono);color:var(--dim);margin-top:3px}

.pipeline-bar{
  background:var(--card);border:1px solid var(--border);border-radius:12px;
  padding:12px 15px;margin-bottom:18px;
  display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;
}
.chain{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font:600 11.5px/1 var(--mono)}
.node{
  padding:5px 9px;border-radius:7px;border:1px solid var(--border-hi);background:var(--bg2);color:var(--fg);
}
.arrow{color:var(--dim)}
.model-chips{display:flex;gap:6px;flex-wrap:wrap;align-items:center}

nav.tabs{
  display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--border);
  padding-bottom:10px;margin-bottom:16px;align-items:center;
}
nav.tabs button{
  background:transparent;border:1px solid transparent;color:var(--muted);
  padding:8px 13px;border-radius:8px;font:600 12.5px/1 var(--sans);cursor:pointer;
}
nav.tabs button:hover{color:var(--fg);background:var(--bg2)}
nav.tabs button.active{color:var(--fg);background:var(--card);border-color:var(--accent)}

.toolbar{
  display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;
}
input.search,select.sel,input.inp,textarea.ta{
  background:var(--bg2);border:1px solid var(--border);border-radius:8px;
  color:var(--fg);padding:8px 11px;font:500 12.5px/1.35 var(--mono);
}
input.search{min-width:250px;flex:1;max-width:420px}
input.search:focus,select.sel:focus,input.inp:focus,textarea.ta:focus{outline:none;border-color:var(--accent)}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.chip{
  background:var(--bg2);border:1px solid var(--border);color:var(--muted);
  padding:6px 11px;border-radius:999px;font:600 11px/1 var(--mono);cursor:pointer;
}
.chip.active{background:var(--accent);border-color:var(--accent);color:#080b11}

.section-label{
  font:700 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.7px;
  color:var(--muted);margin:14px 0 9px;display:flex;align-items:center;justify-content:space-between;
}

.site-grid{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px;margin-bottom:18px;
}
.site-card{
  background:linear-gradient(180deg,rgba(88,166,255,.04),transparent 45%),var(--card);
  border:1px solid var(--border-hi);border-radius:12px;padding:15px 16px;
  display:flex;flex-direction:column;gap:8px;transition:border-color .15s,transform .12s;
}
.site-card:hover{border-color:var(--accent);transform:translateY(-1px)}
.site-title{font-size:15px;font-weight:700;color:var(--fg);text-decoration:none}
.site-title:hover{color:var(--accent)}
.site-meta{font:500 11px/1.35 var(--mono);color:var(--muted);display:flex;flex-wrap:wrap;gap:8px}

.page-list{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:10px;
}
.page-card{
  background:var(--card);border:1px solid var(--border);border-radius:10px;padding:12px 14px;
  display:flex;flex-direction:column;gap:7px;transition:border-color .14s;
}
.page-card:hover{border-color:var(--border-hi)}
.page-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.page-title{font-size:13.5px;font-weight:650;color:var(--fg);text-decoration:none;line-height:1.3}
.page-title:hover{color:var(--accent)}
.badges{display:flex;gap:5px;flex-wrap:wrap;align-items:center}
.badge{
  font:650 10px/1 var(--mono);padding:3px 6px;border-radius:5px;
  border:1px solid var(--border);background:var(--bg2);color:var(--muted);text-transform:uppercase;
}
.badge.site{color:var(--accent);border-color:rgba(88,166,255,.35);background:var(--accent-soft)}
.badge.rewritten{color:var(--green);border-color:rgba(63,185,80,.35);background:var(--green-soft)}
.badge.raw{color:var(--amber);border-color:rgba(210,153,34,.35);background:var(--amber-soft)}
.badge.live{color:var(--purple);border-color:rgba(163,113,247,.38);background:var(--purple-soft)}
.page-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto}
.slug{font:500 11px/1.2 var(--mono);color:var(--dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.actions{display:flex;gap:5px;flex:none}

.composer{
  background:var(--card);border:1px solid var(--border);border-radius:12px;padding:18px;max-width:920px;
}
.composer h2{font-size:16px;font-weight:700;margin-bottom:4px}
.composer p.desc{font-size:12.5px;color:var(--muted);margin-bottom:14px}
.mode-toggle{display:flex;gap:8px;margin-bottom:14px}
.form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:10px}
label.fld{display:flex;flex-direction:column;gap:5px;font:600 11px/1 var(--mono);color:var(--muted);text-transform:uppercase}
textarea.ta{width:100%;min-height:170px;resize:vertical;margin-bottom:12px}
.result-box{
  margin-top:12px;padding:12px 14px;border-radius:9px;border:1px solid var(--border);
  background:var(--bg2);font:500 12px/1.45 var(--mono);display:none;
}
.result-box.show{display:block}
.result-box.ok{border-color:rgba(63,185,80,.45)}
.result-box.warn{border-color:rgba(210,153,34,.45)}
.result-box.err{border-color:rgba(248,81,73,.45)}

.svc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:10px}
.svc-card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:12px 13px}
.svc-card.up{border-left:3px solid var(--green)}
.svc-card.auth{border-left:3px solid var(--amber)}
.svc-card.down{border-left:3px solid var(--red)}

.empty{
  padding:28px;text-align:center;color:var(--muted);background:var(--card);
  border:1px dashed var(--border-hi);border-radius:11px;font:500 12.5px/1.4 var(--mono);
}
.toast{
  position:fixed;bottom:20px;right:20px;background:#162033;border:1px solid var(--accent);
  color:#fff;padding:10px 14px;border-radius:9px;font:600 12px/1 var(--mono);
  opacity:0;transform:translateY(8px);pointer-events:none;transition:all .18s;z-index:50;
}
.toast.show{opacity:1;transform:none}
section.panel{display:none}
section.panel.active{display:block}
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div class="logo">æ</div>
      <div>
        <h1>aesthetik studio</h1>
        <div class="sub">hosted pages (/p/) · interactive sites (/s/) · port ${port}</div>
      </div>
    </div>
    <div class="top-right">
      <span class="pill ${router.enabled ? "ok" : "warn"}"><span class="dot"></span>fluxling ${router.enabled ? "enabled" : "disabled"}</span>
      <span class="pill ${router.auth === "env" ? "ok" : "warn"}">auth: ${esc(router.auth)}</span>
      <a class="btn" href="/sites">sites index</a>
      <button class="btn primary" id="open-compose-btn">+ Mint / Generate</button>
    </div>
  </header>

  <div class="kpi-grid" id="kpi-grid"></div>

  <div class="pipeline-bar" style="margin-bottom:14px;padding:10px 14px">
    <div class="section-label" style="margin:0;width:100%;margin-bottom:4px"><span>Pen Diamonds (17)</span><a href="/theme/pen-diamonds.json" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none;font-weight:500">pen-diamonds.json</a></div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">${diamondStripHtml}</div>
  </div>

  <div class="pipeline-bar">
    <div class="chain">
      <span class="node">aesthetik :${port}</span>
      <span class="arrow">→</span>
      <span class="node">@flux/fluxling (raceChat)</span>
      <span class="arrow">→</span>
      <span class="node">mimetite (${esc(router.baseUrl.replace(/^https?:\/\//, ""))})</span>
      <a class="pill accent" href="http://127.0.0.1:25201/health" target="_blank" rel="noopener" style="text-decoration:none">mimetite-bin :25201</a>
      <a class="pill" href="http://127.0.0.1:25203/health" target="_blank" rel="noopener" style="text-decoration:none">adit :25203</a>
      <span class="pill" title="geode/product/mimetite-dashboard source repo">geode: mimetite-dashboard</span>
    </div>
    <div class="model-chips" id="model-chips"></div>
  </div>

  <nav class="tabs" id="tab-nav">
    <button data-tab="all" class="active">All Artifacts</button>
    <button data-tab="sites">Sites (/s/)</button>
    <button data-tab="pages">Pages (/p/)</button>
    <button data-tab="compose">Mint &amp; Generate</button>
    <button data-tab="health">Live pens Health</button>
  </nav>

  <section class="panel active" id="panel-all">
    <div class="toolbar">
      <input class="search" id="search-input" placeholder="Search titles, slugs, presets, models…">
      <select class="sel" id="preset-filter"><option value="">all presets</option></select>
      <select class="sel" id="format-filter">
        <option value="">all formats</option>
        <option value="md">md</option>
        <option value="live">live</option>
        <option value="code">code</option>
        <option value="diff">diff</option>
        <option value="json">json</option>
        <option value="table">table</option>
        <option value="html">html</option>
      </select>
      <div class="chips" id="status-chips">
        <button class="chip active" data-status="">all</button>
        <button class="chip" data-status="rewritten">rewritten</button>
        <button class="chip" data-status="raw">raw / fallback</button>
        <button class="chip" data-status="live">live</button>
      </div>
    </div>
    <div id="sites-section"></div>
    <div id="pages-section"></div>
  </section>

  <section class="panel" id="panel-sites"><div id="sites-only"></div></section>
  <section class="panel" id="panel-pages"><div id="pages-only"></div></section>

  <section class="panel" id="panel-compose">
    <div class="composer">
      <h2>Create via aesthetik → @flux/fluxling → mimetite</h2>
      <p class="desc">Choose a voice-rewritten page (<code>/p/&lt;slug&gt;</code>) or an autonomous interactive site (<code>/s/&lt;slug&gt;/</code>). Fallback statuses are always surfaced verbatim.</p>
      <div class="mode-toggle">
        <button class="btn primary" id="mode-page-btn" type="button">Page (/p/ · POST /mint)</button>
        <button class="btn" id="mode-site-btn" type="button">Interactive Site (/s/ · POST /site/generate)</button>
      </div>
      <form id="compose-form">
        <div class="form-grid">
          <label class="fld">Title<input class="inp" id="c-title" placeholder="Pens Mesh Overview" required></label>
          <label class="fld">Slug (optional)<input class="inp" id="c-slug" placeholder="auto-from-title"></label>
          <label class="fld" id="c-format-wrap">Format
            <select class="sel" id="c-format">
              <option value="md">md</option>
              <option value="live">live (URL)</option>
              <option value="code">code</option>
              <option value="diff">diff</option>
              <option value="json">json</option>
              <option value="table">table</option>
              <option value="html">html</option>
            </select>
          </label>
          <label class="fld" id="c-preset-wrap">Preset
            <select class="sel" id="c-preset"></select>
          </label>
          <label class="fld">Model override (optional)<input class="inp" id="c-model" placeholder="auto chain"></label>
        </div>
        <label class="fld" style="margin-bottom:6px"><span id="c-source-label">Source Markdown / URL</span>
          <textarea class="ta" id="c-source" placeholder="Paste markdown, JSON, code, or a live http(s) URL…"></textarea>
        </label>
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <button class="btn primary" type="submit" id="c-submit">Mint Page</button>
          <label style="display:flex;align-items:center;gap:6px;font:500 12px/1 var(--mono);color:var(--muted)">
            <input type="checkbox" id="c-update"> overwrite if slug exists
          </label>
        </div>
      </form>
      <div class="result-box" id="c-result"></div>
    </div>
  </section>

  <section class="panel" id="panel-health">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:10px">
      <div class="section-label" style="margin:0">Live Core pens Service Probes (GET /api/pens-health)</div>
      <button class="btn sm" id="health-refresh-btn">Refresh</button>
    </div>
    <div id="health-grid" class="svc-grid"><div class="empty">Loading live health…</div></div>
  </section>
</div>
<div class="toast" id="toast"></div>

<script>
const BOOT = ${safeJson(bootstrap)};
let pages = BOOT.pages || [];
let sites = BOOT.sites || [];
let router = BOOT.router || {};
let activeTab = 'all';
let composeMode = 'page';
let statusFilter = '';
let pendingDelete = null;

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}
function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1024*1024) return (n/(1024*1024)).toFixed(2) + ' MB';
  if (n >= 1024) return (n/1024).toFixed(1) + ' KB';
  return n + ' B';
}
function fmtDate(iso) {
  return iso ? String(iso).slice(0, 16).replace('T', ' ') + 'Z' : '—';
}

function renderKPIs() {
  const rw = pages.filter(p => Boolean(p.rewriteModel)).length;
  const raw = pages.length - rw;
  const live = pages.filter(p => p.format === 'live').length;
  const rStats = router.rewrite || {};
  const kpis = [
    { lbl: 'Interactive Sites', val: sites.length, sub: '/s/<slug>/ static SPAs' },
    { lbl: 'Minted Pages', val: pages.length, sub: live + ' live · ' + (BOOT.presets || []).length + ' presets' },
    { lbl: 'LLM Rewritten', val: rw, sub: raw + ' raw / fallback' },
    { lbl: 'Router Attempts', val: (rStats.ok || 0) + ' ok', sub: (rStats.failed || 0) + ' failed · ' + (rStats.skipped || 0) + ' skipped' },
    { lbl: 'Active Chain', val: (router.models || []).length, sub: (router.model || 'none').slice(0, 26) },
  ];
  document.getElementById('kpi-grid').innerHTML = kpis.map(k =>
    '<div class="kpi"><div class="k-lbl">' + esc(k.lbl) + '</div><div class="k-val">' + esc(k.val) + '</div><div class="k-sub">' + esc(k.sub) + '</div></div>'
  ).join('');

  const chips = (router.models || []).map(m => {
    const b = (router.breakers || {})[m] || {};
    const l = (router.latency || {})[m] || {};
    const cls = b.open ? 'err' : (b.failures > 0 ? 'warn' : 'ok');
    const lat = l.ewmaMs != null ? l.ewmaMs + 'ms' : 'cold';
    return '<span class="pill ' + cls + '" title="failures=' + (b.failures||0) + ' samples=' + (l.samples||0) + '">' +
      '<span class="dot"></span>' + esc(m) + ' · ' + lat + (b.open ? ' (OPEN)' : '') + '</span>';
  }).join('');
  document.getElementById('model-chips').innerHTML = chips;
}

function populateSelects() {
  const pf = document.getElementById('preset-filter');
  const cp = document.getElementById('c-preset');
  (BOOT.presets || []).forEach(k => {
    pf.insertAdjacentHTML('beforeend', '<option value="' + esc(k) + '">' + esc(k) + '</option>');
    cp.insertAdjacentHTML('beforeend', '<option value="' + esc(k) + '">' + esc(k) + '</option>');
  });
  cp.value = (BOOT.presets || []).includes('gwern') ? 'gwern' : ((BOOT.presets || [])[0] || '');
}

function siteCardHtml(s) {
  return '<div class="site-card">' +
    '<div class="page-head">' +
      '<a class="site-title" href="/s/' + esc(s.slug) + '/">' + esc(s.title) + '</a>' +
      '<span class="badge site">SITE</span>' +
    '</div>' +
    '<div class="site-meta"><span>/s/' + esc(s.slug) + '/</span><span>' + esc(s.fileCount) + ' files</span><span>' + esc(fmtBytes(s.totalBytes)) + '</span></div>' +
    '<div class="page-foot">' +
      '<span class="slug">' + esc(fmtDate(s.mintedAt)) + '</span>' +
      '<div class="actions">' +
        '<a class="btn sm primary" href="/s/' + esc(s.slug) + '/">Open</a>' +
        '<button class="btn sm" data-copy="/s/' + esc(s.slug) + '/">Copy</button>' +
        '<button class="btn sm danger" data-del-site="' + esc(s.slug) + '">Del</button>' +
      '</div>' +
    '</div>' +
  '</div>';
}

function pageCardHtml(p) {
  const isRw = Boolean(p.rewriteModel);
  const isLive = p.format === 'live';
  return '<div class="page-card">' +
    '<div class="page-head">' +
      '<a class="page-title" href="/p/' + esc(p.slug) + '">' + esc(p.title) + '</a>' +
      '<div class="badges">' +
        (isLive ? '<span class="badge live">LIVE</span>' : '') +
        '<span class="badge">' + esc(p.preset) + '</span>' +
        (isRw ? '<span class="badge rewritten" title="' + esc(p.rewriteModel) + '">REWRITTEN</span>' : '<span class="badge raw">RAW/FB</span>') +
      '</div>' +
    '</div>' +
    '<div class="page-foot">' +
      '<span class="slug" title="' + esc(p.slug) + '">/p/' + esc(p.slug) + ' · ' + esc(fmtDate(p.mintedAt)) + '</span>' +
      '<div class="actions">' +
        '<a class="btn sm" href="/export/' + esc(p.slug) + '.html" title="Standalone HTML">HTML</a>' +
        '<button class="btn sm" data-copy="/p/' + esc(p.slug) + '">Copy</button>' +
        '<button class="btn sm danger" data-del-page="' + esc(p.slug) + '">Del</button>' +
      '</div>' +
    '</div>' +
  '</div>';
}

function bindCardActions(root) {
  root.querySelectorAll('[data-copy]').forEach(btn => {
    btn.onclick = async () => {
      const full = location.origin + btn.dataset.copy;
      try { await navigator.clipboard.writeText(full); toast('Copied ' + full); }
      catch { toast(full); }
    };
  });
  root.querySelectorAll('[data-del-page]').forEach(btn => {
    btn.onclick = async () => {
      const slug = btn.dataset.delPage;
      const key = 'p:' + slug;
      if (pendingDelete !== key) {
        pendingDelete = key;
        btn.textContent = 'Confirm?';
        setTimeout(() => { if (pendingDelete === key) { pendingDelete = null; btn.textContent = 'Del'; } }, 3500);
        return;
      }
      pendingDelete = null;
      await fetch('/p/' + encodeURIComponent(slug), { method: 'DELETE' });
      pages = pages.filter(x => x.slug !== slug);
      toast('Deleted /p/' + slug);
      renderAll();
    };
  });
  root.querySelectorAll('[data-del-site]').forEach(btn => {
    btn.onclick = async () => {
      const slug = btn.dataset.delSite;
      const key = 's:' + slug;
      if (pendingDelete !== key) {
        pendingDelete = key;
        btn.textContent = 'Confirm?';
        setTimeout(() => { if (pendingDelete === key) { pendingDelete = null; btn.textContent = 'Del'; } }, 3500);
        return;
      }
      pendingDelete = null;
      await fetch('/s/' + encodeURIComponent(slug), { method: 'DELETE' });
      sites = sites.filter(x => x.slug !== slug);
      toast('Deleted /s/' + slug + '/');
      renderAll();
    };
  });
}

function renderAll() {
  renderKPIs();
  const q = (document.getElementById('search-input').value || '').toLowerCase().trim();
  const pf = document.getElementById('preset-filter').value;
  const ff = document.getElementById('format-filter').value;

  const fSites = sites.filter(s => !q || (s.title + ' ' + s.slug).toLowerCase().includes(q));
  const fPages = pages.filter(p => {
    if (q && !(p.title + ' ' + p.slug + ' ' + p.preset + ' ' + (p.rewriteModel || '')).toLowerCase().includes(q)) return false;
    if (pf && p.preset !== pf) return false;
    if (ff && p.format !== ff) return false;
    if (statusFilter === 'rewritten' && !p.rewriteModel) return false;
    if (statusFilter === 'raw' && p.rewriteModel) return false;
    if (statusFilter === 'live' && p.format !== 'live') return false;
    return true;
  });

  const ss = document.getElementById('sites-section');
  ss.innerHTML = fSites.length
    ? '<div class="section-label"><span>Interactive Sites (/s/)</span><span>' + fSites.length + '</span></div><div class="site-grid">' + fSites.map(siteCardHtml).join('') + '</div>'
    : '';

  const ps = document.getElementById('pages-section');
  const shown = fPages.slice(0, 120);
  ps.innerHTML = '<div class="section-label"><span>Minted Pages (/p/)</span><span>' + fPages.length + (fPages.length > shown.length ? ' (showing ' + shown.length + ')' : '') + '</span></div>' +
    (shown.length ? '<div class="page-list">' + shown.map(pageCardHtml).join('') + '</div>' : '<div class="empty">No matching pages</div>');

  document.getElementById('sites-only').innerHTML = sites.length
    ? '<div class="site-grid">' + sites.map(siteCardHtml).join('') + '</div>'
    : '<div class="empty">No static sites deployed yet</div>';
  document.getElementById('pages-only').innerHTML = pages.length
    ? '<div class="page-list">' + pages.slice(0, 180).map(pageCardHtml).join('') + '</div>'
    : '<div class="empty">No minted pages yet</div>';

  bindCardActions(document);
}

function setTab(id) {
  activeTab = id;
  document.querySelectorAll('#tab-nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
  document.querySelectorAll('section.panel').forEach(s => s.classList.toggle('active', s.id === 'panel-' + id));
  if (id === 'health') loadPensHealth();
}

function setComposeMode(mode) {
  composeMode = mode;
  document.getElementById('mode-page-btn').className = 'btn' + (mode === 'page' ? ' primary' : '');
  document.getElementById('mode-site-btn').className = 'btn' + (mode === 'site' ? ' primary' : '');
  document.getElementById('c-format-wrap').style.display = mode === 'page' ? '' : 'none';
  document.getElementById('c-preset-wrap').style.display = mode === 'page' ? '' : 'none';
  document.getElementById('c-source-label').textContent = mode === 'page' ? 'Source Markdown / URL' : 'Dashboard Prompt / Source Spec';
  document.getElementById('c-submit').textContent = mode === 'page' ? 'Mint Page (/p/)' : 'Generate Site (/s/)';
}

async function loadPensHealth() {
  const grid = document.getElementById('health-grid');
  try {
    const res = await fetch('/api/pens-health', { cache: 'no-store' });
    const body = await res.json();
    grid.innerHTML = (body.services || []).map(s => {
      const cls = s.authGated ? 'auth' : (s.ok ? 'up' : 'down');
      const badge = s.authGated ? '401 AUTH' : (s.ok ? s.status + ' UP' : (s.status || 'DOWN'));
      return '<div class="svc-card ' + cls + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center"><strong style="font-family:var(--mono);font-size:13px">' + esc(s.name) + '</strong>' +
        '<span class="badge ' + (cls === 'up' ? 'rewritten' : (cls === 'auth' ? 'raw' : '')) + '">' + esc(badge) + '</span></div>' +
        '<div style="color:var(--muted);font-size:12px;margin-top:4px">' + esc(s.role) + '</div>' +
        '<div style="color:var(--dim);font:500 11px/1 var(--mono);margin-top:8px">:' + esc(s.port) + esc(s.path) + ' · ' + esc(s.latencyMs) + 'ms</div>' +
      '</div>';
    }).join('');
  } catch (e) {
    grid.innerHTML = '<div class="empty">Health probe failed: ' + esc(String(e)) + '</div>';
  }
}

document.querySelectorAll('#tab-nav button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
document.getElementById('open-compose-btn').onclick = () => setTab('compose');
document.getElementById('mode-page-btn').onclick = () => setComposeMode('page');
document.getElementById('mode-site-btn').onclick = () => setComposeMode('site');
document.getElementById('search-input').oninput = renderAll;
document.getElementById('preset-filter').onchange = renderAll;
document.getElementById('format-filter').onchange = renderAll;
document.getElementById('health-refresh-btn').onclick = loadPensHealth;
document.querySelectorAll('#status-chips .chip').forEach(c => {
  c.onclick = () => {
    statusFilter = c.dataset.status;
    document.querySelectorAll('#status-chips .chip').forEach(x => x.classList.toggle('active', x === c));
    renderAll();
  };
});

document.getElementById('compose-form').onsubmit = async (e) => {
  e.preventDefault();
  const box = document.getElementById('c-result');
  const btn = document.getElementById('c-submit');
  btn.disabled = true;
  box.className = 'result-box show';
  box.textContent = composeMode === 'page' ? 'Minting via @flux/fluxling → mimetite…' : 'Generating interactive site via @flux/fluxling → mimetite…';
  try {
    const title = document.getElementById('c-title').value.trim();
    const slug = document.getElementById('c-slug').value.trim() || undefined;
    const model = document.getElementById('c-model').value.trim() || undefined;
    const update = document.getElementById('c-update').checked;
    const source = document.getElementById('c-source').value;

    const endpoint = composeMode === 'page' ? '/mint' : '/site/generate';
    const payload = composeMode === 'page'
      ? { title, slug, model, update, source, format: document.getElementById('c-format').value, preset: document.getElementById('c-preset').value }
      : { title, slug, model, update, prompt: source, source };

    const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const d = await res.json();
    if (!d.ok) {
      box.className = 'result-box show err';
      box.textContent = 'Error: ' + (d.error || res.status);
    } else {
      const st = d.rewriteStatus || d.genStatus || 'ok';
      box.className = 'result-box show ' + (st === 'ok' ? 'ok' : 'warn');
      box.innerHTML = 'Created <a href="' + esc(d.url) + '" style="color:var(--accent)">' + esc(d.url) + '</a>' +
        ' · status: <strong>' + esc(st) + '</strong>' +
        ((d.rewriteModel || d.genModel) ? ' · model: <strong>' + esc(d.rewriteModel || d.genModel) + '</strong>' : '') +
        (d.genError ? '<br>fallback reason: ' + esc(d.genError) : '');
      toast('Published ' + d.url);
      if (composeMode === 'page') {
        const pr = await fetch('/pages');
        pages = (await pr.json()).pages || pages;
      } else {
        const sr = await fetch('/sites?format=json');
        sites = (await sr.json()).sites || sites;
      }
      renderAll();
    }
  } catch (err) {
    box.className = 'result-box show err';
    box.textContent = String(err);
  } finally {
    btn.disabled = false;
  }
};

populateSelects();
renderAll();
</script>
</body>
</html>`;
}
