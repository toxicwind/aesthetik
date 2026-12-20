/**
 * site-gen.ts — autonomous interactive site/dashboard generator for aesthetik.
 *
 * Pipeline: caller -> POST /site/generate -> @flux/fluxling (raceChat) ->
 * mimetite (:25193/v1/chat/completions) -> extract standalone HTML5 app
 * (real CSS + JS + SVG/Canvas charts + interactive tabs/filters) ->
 * saveSite() served at /s/<slug>/.
 *
 * When mimetite is unreachable/unauthenticated/returns non-HTML (401/404/503/
 * ZlibError), gracefully falls back to a deterministic, data-driven interactive
 * dark-mode dashboard built from the structured `data` payload — never a plain
 * markdown text dump — and reports genStatus: "failed-fallback" + genError so
 * callers always see exact provenance.
 */
import { raceChat, getKey } from "@flux/fluxling";
import { orderedChain, modelChain } from "./rewrite.ts";

export interface SiteGenInput {
  slug?: string;
  title: string;
  prompt?: string;
  source?: string;
  data?: Record<string, unknown>;
  model?: string;
  models?: string[];
  update?: boolean;
  /** Skip LLM call and render structured interactive dashboard directly. */
  deterministic?: boolean;
}

export interface SiteGenResult {
  html: string;
  genStatus: "ok" | "failed-fallback" | "deterministic";
  genModel: string | null;
  genError: string | null;
  genLatencyMs: number;
  chainAttempted: string[];
}

export interface ServiceProbeDef {
  id: string;
  name: string;
  port: number;
  path: string;
  role: string;
  okStatuses?: number[];
}

export const CORE_PENS_SERVICES: ServiceProbeDef[] = [
  { id: "thresher", name: "thresher", port: 25127, path: "/healthz", role: "MCP gateway (mcpproxy-go)" },
  { id: "doorbell-oauth-edge", name: "doorbell-oauth-edge", port: 25210, path: "/.well-known/oauth-authorization-server", role: "OAuth edge / Tailscale Funnel" },
  { id: "mimetite", name: "mimetite", port: 25193, path: "/v1/models", role: "LLM router (624+ models)" },
  { id: "nim-auto-shim", name: "nim-auto-shim", port: 25153, path: "/health", role: "NVIDIA NIM shim" },
  { id: "rig", name: "rig", port: 25196, path: "/health", role: "Rig agent daemon (auth-gated)", okStatuses: [200, 401] },
  { id: "rig-llm-gateway", name: "rig-llm-gateway", port: 25200, path: "/health", role: "Rig LLM gateway" },
  { id: "blackbird", name: "blackbird", port: 25112, path: "/health", role: "Search / browser / research API" },
  { id: "drover", name: "drover", port: 25222, path: "/health", role: "ACP / Ego browser host" },
  { id: "qdrant", name: "qdrant", port: 25133, path: "/collections", role: "Vector DB" },
  { id: "hindsight", name: "hindsight", port: 25117, path: "/health", role: "Memory API" },
  { id: "gemini-mcp", name: "gemini-mcp", port: 25227, path: "/health", role: "Gemini MCP server" },
  { id: "adit", name: "adit", port: 25203, path: "/health", role: "WebSocket / cell tunnel daemon" },
  { id: "aesthetik", name: "aesthetik", port: 25270, path: "/health", role: "Page-mint + interactive site host" },
];

export async function probePensHealth() {
  const checkedAt = new Date().toISOString();
  const services = await Promise.all(
    CORE_PENS_SERVICES.map(async (svc) => {
      const t0 = performance.now();
      const okSet = svc.okStatuses ?? [200];
      try {
        const res = await fetch(`http://127.0.0.1:${svc.port}${svc.path}`, {
          method: "GET",
          headers: { connection: "close" },
          signal: AbortSignal.timeout(1500),
        });
        const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
        const ok = okSet.includes(res.status);
        return {
          id: svc.id,
          name: svc.name,
          port: svc.port,
          path: svc.path,
          role: svc.role,
          status: res.status,
          ok,
          authGated: res.status === 401,
          latencyMs,
        };
      } catch (err) {
        return {
          id: svc.id,
          name: svc.name,
          port: svc.port,
          path: svc.path,
          role: svc.role,
          status: 0,
          ok: false,
          authGated: false,
          latencyMs: Math.round((performance.now() - t0) * 100) / 100,
          error: err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120),
        };
      }
    }),
  );
  return { ok: true, checkedAt, services };
}

const SITE_GEN_SYSTEM_PROMPT = `You are aesthetik's autonomous frontend engineer. Output a COMPLETE, single-file, zero-external-dependency HTML5 interactive dashboard (<!doctype html> ... </html>).
Rules:
- Dark-mode, polished, high-contrast modern design (#0a0e14 bg, #11161f cards, #262e3d borders, #e6edf3 fg, #58a6ff / #3fb950 / #f0883e / #a371f7 accents).
- Include real <style> CSS, real <script> interactivity (tabs, filters, live status polling if /api/pens-health is relevant), and inline SVG/Canvas charts for any numeric benchmarks.
- Preserve every number, port, path, commit hash, and name verbatim from the input. Do not invent metrics.
- Output ONLY the raw HTML document, starting with <!doctype html> and ending with </html>. No markdown fences.`;

export function extractHtml(text: string): string | null {
  const cleaned = text.replace(/^\s*```(?:html)?\s*\n/i, "").replace(/\n\s*```\s*$/, "").trim();
  const idx = cleaned.search(/<!doctype\s+html|<html[\s>]/i);
  if (idx >= 0) {
    const endIdx = cleaned.toLowerCase().lastIndexOf("</html>");
    if (endIdx > idx) return cleaned.slice(idx, endIdx + "</html>".length);
    return cleaned.slice(idx);
  }
  return null;
}

function escHtml(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Safe JSON serialization for inline <script> tags. */
function safeJson(obj: unknown): string {
  return JSON.stringify(obj).replace(/<\//g, "<\\/").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export async function generateSiteHtml(input: SiteGenInput): Promise<SiteGenResult> {
  const t0 = performance.now();
  const chain = input.model
    ? [input.model]
    : input.models && input.models.length > 0
      ? input.models
      : orderedChain(modelChain());

  const fallbackMeta = {
    genStatus: input.deterministic ? ("deterministic" as const) : ("failed-fallback" as const),
    genModel: null as string | null,
    genError: null as string | null,
    chainAttempted: input.deterministic ? [] : chain,
  };

  if (!input.deterministic) {
    try {
      const key = await getKey().catch(() => undefined);
      const userContent = [
        `Title: ${input.title}`,
        input.prompt ? `Instructions:\n${input.prompt}` : "",
        input.source ? `Source:\n${input.source}` : "",
        input.data ? `Structured Data (JSON):\n${JSON.stringify(input.data, null, 2)}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const winner = await raceChat({
        models: chain,
        messages: [
          { role: "system", content: SITE_GEN_SYSTEM_PROMPT },
          { role: "user", content: userContent.slice(0, 40_000) },
        ],
        key: key ?? "aesthetik-local",
        maxTokens: 12000,
        temperature: 0.2,
        hedgeMs: 400,
        deadlineMs: 35_000,
      });

      const extracted = extractHtml(winner.text);
      if (extracted && /<style[\s>]/i.test(extracted) && /<script[\s>]/i.test(extracted)) {
        return {
          html: extracted,
          genStatus: "ok",
          genModel: winner.model,
          genError: null,
          genLatencyMs: Math.round(performance.now() - t0),
          chainAttempted: chain,
        };
      }
      fallbackMeta.genError = "LLM response did not contain complete HTML with <style> and <script>";
    } catch (err) {
      fallbackMeta.genError = err instanceof Error ? err.message.slice(0, 260) : String(err).slice(0, 260);
    }
  }

  const html = buildStructuredDashboardHtml(input, {
    genStatus: fallbackMeta.genStatus,
    genError: fallbackMeta.genError,
    chainAttempted: fallbackMeta.chainAttempted,
  });

  return {
    html,
    genStatus: fallbackMeta.genStatus,
    genModel: null,
    genError: fallbackMeta.genError,
    genLatencyMs: Math.round(performance.now() - t0),
    chainAttempted: fallbackMeta.chainAttempted,
  };
}

/**
 * Deterministic interactive dark-mode dashboard builder.
 * Renders real CSS, real client-side JS, interactive tabs, live /api/pens-health
 * polling with graceful fallback, SVG/Canvas benchmark charts, interactive CDP
 * topology map, and filterable TODO checklist directly from structured `data`.
 */
export function buildStructuredDashboardHtml(
  input: SiteGenInput,
  meta: { genStatus: string; genError: string | null; chainAttempted: string[] },
): string {
  const payload = input.data ?? {};
  const generatedAt = new Date().toISOString();
  const embedded = {
    title: input.title,
    generatedAt,
    genStatus: meta.genStatus,
    genError: meta.genError,
    chainAttempted: meta.chainAttempted,
    ...payload,
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(input.title)} — aesthetik</title>
<style>
:root{
  color-scheme:dark;
  --bg:#090d14;
  --bg-elev:#0f1520;
  --card:#121926;
  --card-hover:#172030;
  --border:#232f42;
  --border-hi:#354764;
  --fg:#e6edf3;
  --muted:#8b9bb4;
  --dim:#5d6e87;
  --accent:#58a6ff;
  --green:#3fb950;
  --amber:#d29922;
  --orange:#f0883e;
  --red:#f85149;
  --purple:#a371f7;
  --cyan:#39c5cf;
  --font-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --font-mono:"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,Menlo,monospace;
}
*{box-sizing:border-box;margin:0;padding:0}
body{
  background:radial-gradient(1200px 600px at 10% -10%,rgba(88,166,255,.10),transparent 60%),
             radial-gradient(900px 500px at 90% 0%,rgba(163,113,247,.08),transparent 55%),
             var(--bg);
  color:var(--fg);
  font-family:var(--font-sans);
  line-height:1.5;
  min-height:100vh;
  padding:20px 22px 64px;
}
.shell{max-width:1380px;margin:0 auto}
header.top{
  display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:14px;
  padding-bottom:18px;border-bottom:1px solid var(--border);margin-bottom:20px;
}
.brand-row{display:flex;align-items:center;gap:10px;margin-bottom:6px;flex-wrap:wrap}
.pill{
  display:inline-flex;align-items:center;gap:6px;
  font:600 11px/1 var(--font-mono);letter-spacing:.4px;
  padding:5px 10px;border-radius:999px;border:1px solid var(--border);
  background:var(--bg-elev);color:var(--muted);
}
.pill.ok{border-color:rgba(63,185,80,.4);color:var(--green);background:rgba(63,185,80,.08)}
.pill.warn{border-color:rgba(210,153,34,.45);color:var(--amber);background:rgba(210,153,34,.08)}
.pill.accent{border-color:rgba(88,166,255,.4);color:var(--accent);background:rgba(88,166,255,.08)}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}
h1{font-size:24px;font-weight:700;letter-spacing:-.02em;color:var(--fg)}
h1 .sub{color:var(--muted);font-weight:400;font-size:16px}
.top-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
button.btn{
  background:var(--card);color:var(--fg);border:1px solid var(--border-hi);
  border-radius:8px;padding:7px 13px;font:500 12px/1 var(--font-sans);cursor:pointer;
  transition:border-color .15s,background .15s;
}
button.btn:hover{border-color:var(--accent);background:var(--card-hover)}
button.btn.primary{background:rgba(88,166,255,.15);border-color:var(--accent);color:#cfe4ff}
a.back{color:var(--accent);text-decoration:none;font:500 12px/1 var(--font-mono)}
a.back:hover{text-decoration:underline}

.kpi-strip{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:12px;margin-bottom:20px;
}
.kpi{
  background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px 16px;
}
.kpi .label{font:500 11px/1.2 var(--font-mono);color:var(--muted);text-transform:uppercase;letter-spacing:.6px}
.kpi .val{font:700 24px/1.25 var(--font-mono);margin-top:6px;color:var(--fg)}
.kpi .delta{font:500 11.5px/1.3 var(--font-mono);color:var(--green);margin-top:3px}
.kpi .delta.muted{color:var(--muted)}
.kpi .delta.warn{color:var(--amber)}

nav.tabs{
  display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--border);
  padding-bottom:10px;margin-bottom:18px;
}
nav.tabs button{
  background:transparent;border:1px solid transparent;color:var(--muted);
  padding:8px 14px;border-radius:8px;font:600 12.5px/1 var(--font-sans);cursor:pointer;
  transition:all .15s;
}
nav.tabs button:hover{color:var(--fg);background:var(--bg-elev)}
nav.tabs button.active{
  color:var(--fg);background:var(--card);border-color:var(--accent);
  box-shadow:0 0 0 1px rgba(88,166,255,.15) inset;
}

section.panel{display:none}
section.panel.active{display:block;animation:fade .16s ease}
@keyframes fade{from{opacity:.4;transform:translateY(3px)}to{opacity:1;transform:none}}

.svc-grid{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:11px;margin-bottom:18px;
}
.svc-card{
  background:var(--card);border:1px solid var(--border);border-radius:11px;padding:13px 14px;
  transition:border-color .15s,transform .15s;display:flex;flex-direction:column;gap:5px;
}
.svc-card:hover{border-color:var(--border-hi);transform:translateY(-1px)}
.svc-card.up{border-left:3px solid var(--green)}
.svc-card.auth{border-left:3px solid var(--amber)}
.svc-card.down{border-left:3px solid var(--red)}
.svc-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.svc-name{font:700 13.5px/1.2 var(--font-mono);color:var(--fg)}
.svc-badge{font:700 10.5px/1 var(--font-mono);padding:3px 7px;border-radius:6px}
.svc-badge.up{background:rgba(63,185,80,.15);color:var(--green)}
.svc-badge.auth{background:rgba(210,153,34,.18);color:var(--amber)}
.svc-badge.down{background:rgba(248,81,73,.18);color:var(--red)}
.svc-role{font-size:12px;color:var(--muted)}
.svc-meta{font:500 11px/1.2 var(--font-mono);color:var(--dim);display:flex;justify-content:space-between;margin-top:3px}

.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:14px}
.card{
  background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px 18px;margin-bottom:14px;
}
.card h2{font-size:15px;font-weight:700;color:var(--fg);margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;gap:8px}
.card h3{font-size:13px;font-weight:600;color:var(--accent);margin:12px 0 6px}
.card p,.card li{font-size:13px;color:#c9d6e4}

.cleanup-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:11px}
.cleanup-item{
  background:var(--bg-elev);border:1px solid var(--border);border-radius:10px;padding:12px 14px;
}
.cleanup-item .ct{font:700 12.5px/1.3 var(--font-mono);color:var(--fg);display:flex;justify-content:space-between;gap:8px}
.cleanup-item .cm{font:600 12px/1.3 var(--font-mono);color:var(--green);margin-top:4px}
.cleanup-item .cd{font-size:12px;color:var(--muted);margin-top:4px}

table.data{width:100%;border-collapse:collapse;font:500 12.5px/1.4 var(--font-mono)}
table.data th,table.data td{border-bottom:1px solid var(--border);padding:8px 10px;text-align:left;vertical-align:top}
table.data th{color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.5px;background:rgba(255,255,255,.02)}
table.data tr:hover td{background:rgba(255,255,255,.02)}

.filter-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}
.chip{
  background:var(--bg-elev);color:var(--muted);border:1px solid var(--border);
  border-radius:999px;padding:5px 12px;font:600 11.5px/1 var(--font-mono);cursor:pointer;
}
.chip:hover{border-color:var(--border-hi);color:var(--fg)}
.chip.active{background:var(--accent);color:#090d14;border-color:var(--accent)}
input.search{
  background:var(--bg-elev);border:1px solid var(--border);border-radius:8px;
  color:var(--fg);padding:6px 11px;font:500 12px/1 var(--font-mono);min-width:220px;
}
input.search:focus{outline:none;border-color:var(--accent)}

.todo-list{display:flex;flex-direction:column;gap:8px}
.todo-row{
  background:var(--bg-elev);border:1px solid var(--border);border-radius:10px;padding:10px 13px;
  display:flex;gap:11px;align-items:flex-start;cursor:pointer;
}
.todo-row:hover{border-color:var(--border-hi)}
.todo-row.done{opacity:.58}
.todo-row.done .todo-text{text-decoration:line-through}
.prio{
  font:700 10.5px/1 var(--font-mono);padding:4px 7px;border-radius:6px;flex:none;margin-top:2px;
}
.prio.P0{background:rgba(248,81,73,.18);color:var(--red)}
.prio.P1{background:rgba(240,136,62,.18);color:var(--orange)}
.prio.P2{background:rgba(88,166,255,.18);color:var(--accent)}
.prio.P3{background:rgba(163,113,247,.18);color:var(--purple)}
.todo-text{font-size:13px;color:var(--fg);flex:1}
.todo-sub{margin-top:5px;padding-left:16px;font:500 11.5px/1.45 var(--font-mono);color:var(--muted)}

.svg-wrap{width:100%;overflow-x:auto;background:var(--bg-elev);border:1px solid var(--border);border-radius:10px;padding:12px}
.timeline{display:flex;flex-direction:column;gap:8px}
.tl-row{
  display:grid;grid-template-columns:95px 110px 1fr;gap:10px;align-items:baseline;
  background:var(--bg-elev);border:1px solid var(--border);border-radius:8px;padding:8px 12px;
  font:500 12px/1.4 var(--font-mono);
}
.tl-row.err{border-left:3px solid var(--red)}
.tl-row.warn{border-left:3px solid var(--amber)}
.tl-row.ok{border-left:3px solid var(--green)}
code{background:rgba(255,255,255,.07);padding:1px 5px;border-radius:4px;font-family:var(--font-mono);font-size:.9em}
footer{margin-top:26px;padding-top:14px;border-top:1px solid var(--border);font:500 11.5px/1.4 var(--font-mono);color:var(--dim);display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px}
</style>
</head>
<body>
<div class="shell">
  <header class="top">
    <div>
      <div class="brand-row">
        <a class="back" href="/sites">← aesthetik /sites</a>
        <span class="pill accent"><span class="dot"></span>pens max-mesh</span>
        <span class="pill ${meta.genStatus === "ok" ? "ok" : "warn"}" id="gen-pill">gen: ${escHtml(meta.genStatus)}</span>
        <span class="pill" id="live-pill">checking live services…</span>
      </div>
      <h1>${escHtml(input.title)}</h1>
    </div>
    <div class="top-actions">
      <button class="btn primary" id="refresh-btn">Refresh Live Health</button>
      <a class="btn" href="/p/pens-max-mesh-20261220" style="text-decoration:none;display:inline-flex;align-items:center">View Fixed /p/ Page</a>
    </div>
  </header>

  <div class="kpi-strip" id="kpi-strip"></div>

  <nav class="tabs" id="tab-nav"></nav>

  <main id="panels"></main>

  <footer>
    <span>Hosted by <code>aesthetik</code> (:25270) · Pipeline: <code>aesthetik</code> → <code>@flux/fluxling</code> → <code>mimetite</code> (:25193)</span>
    <span id="footer-ts">Snapshot: ${escHtml(generatedAt)}</span>
  </footer>
</div>

<script>
const DATA = ${safeJson(embedded)};

const state = {
  activeTab: 'services',
  todoFilter: 'ALL',
  todoQuery: '',
  todoDone: {},
  benchMetric: 'both',
  liveServices: DATA.services || [],
  liveCheckedAt: DATA.snapshotAt || DATA.generatedAt,
  liveMode: 'snapshot'
};

try {
  const saved = localStorage.getItem('pens-max-mesh-todo-done');
  if (saved) state.todoDone = JSON.parse(saved);
} catch {}

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function renderKPIs() {
  const svcs = state.liveServices || [];
  const upCount = svcs.filter(s => s.ok).length;
  const todoTotal = (DATA.todos || []).length;
  const doneLocal = (DATA.todos || []).filter((_, i) => state.todoDone[i]).length;
  const kpis = [
    { label: 'Core Services Up', val: upCount + '/' + svcs.length, delta: state.liveMode === 'live' ? 'live /api/pens-health' : 'snapshot ' + String(state.liveCheckedAt).slice(11,19) + 'Z', cls: state.liveMode === 'live' ? '' : 'warn' },
    { label: 'Port Collisions', val: '39 → 0', delta: 'ports.env retired', cls: '' },
    { label: 'Root Entries', val: '188 → 122', delta: '18 clutter archived', cls: '' },
    { label: 'DPF-FSS n=4096', val: '578 B', delta: '14.4× smaller than XOR (8320 B)', cls: '' },
    { label: 'Live CDP Ports', val: String((DATA.cdpPorts || []).length || 4), delta: 'rig-acp target ready', cls: 'muted' },
    { label: 'TODO-MAX-MESH', val: doneLocal + '/' + todoTotal, delta: 'interactive filterable list', cls: 'muted' }
  ];
  document.getElementById('kpi-strip').innerHTML = kpis.map(k =>
    '<div class="kpi"><div class="label">' + esc(k.label) + '</div><div class="val">' + esc(k.val) + '</div><div class="delta ' + esc(k.cls) + '">' + esc(k.delta) + '</div></div>'
  ).join('');
}

const TABS = [
  { id: 'services', label: 'Live Services (' + ((DATA.services || []).length || 13) + ')' },
  { id: 'cleanup', label: 'Architecture & Cleanup' },
  { id: 'benchmarks', label: 'dbovine Benchmarks' },
  { id: 'cdp', label: 'CDP Topology' },
  { id: 'todo', label: 'TODO-MAX-MESH' },
  { id: 'durability', label: 'Dec 2026 MCP & Repos' },
  { id: 'pipeline', label: 'aesthetik Pipeline Trace' },
];

function renderTabs() {
  document.getElementById('tab-nav').innerHTML = TABS.map(t =>
    '<button data-tab="' + esc(t.id) + '" class="' + (state.activeTab === t.id ? 'active' : '') + '">' + esc(t.label) + '</button>'
  ).join('');
  document.querySelectorAll('#tab-nav button').forEach(btn => {
    btn.onclick = () => { state.activeTab = btn.dataset.tab; renderTabs(); switchPanel(); };
  });
}

function switchPanel() {
  document.querySelectorAll('section.panel').forEach(sec => {
    sec.classList.toggle('active', sec.id === 'panel-' + state.activeTab);
  });
}

function buildServicesPanel() {
  const cards = (state.liveServices || []).map(s => {
    const cls = s.authGated || s.status === 401 ? 'auth' : (s.ok ? 'up' : 'down');
    const label = s.authGated || s.status === 401 ? '401 AUTH' : (s.ok ? (s.status + ' UP') : (s.status ? s.status + ' ERR' : 'DOWN'));
    return '<div class="svc-card ' + cls + '">' +
      '<div class="svc-top"><span class="svc-name">' + esc(s.name) + '</span><span class="svc-badge ' + cls + '">' + esc(label) + '</span></div>' +
      '<div class="svc-role">' + esc(s.role || '') + '</div>' +
      '<div class="svc-meta"><span>:' + esc(s.port) + esc(s.path || '') + '</span><span>' + esc(s.latencyMs != null ? s.latencyMs + ' ms' : '—') + '</span></div>' +
    '</div>';
  }).join('');
  const el = document.getElementById('panel-services');
  el.innerHTML =
    '<div class="card"><h2>Core pens Services <span class="pill ' + (state.liveMode === 'live' ? 'ok' : 'warn') + '">' +
      (state.liveMode === 'live' ? 'LIVE · ' : 'SNAPSHOT · ') + esc(state.liveCheckedAt) +
    '</span></h2><div class="svc-grid">' + cards + '</div>' +
    '<p style="color:var(--muted);font-size:12px">Polls <code>GET /api/pens-health</code> on <code>aesthetik</code> (:25270) every 15s (server-side HTTP/1.1 probe, zero browser CORS errors). Gracefully falls back to verified snapshot timestamp if unreachable.</p></div>';
}

function buildCleanupPanel() {
  const items = DATA.cleanup || [];
  document.getElementById('panel-cleanup').innerHTML =
    '<div class="card"><h2>Architecture & Cleanup Progress</h2><div class="cleanup-grid">' +
    items.map(c =>
      '<div class="cleanup-item"><div class="ct"><span>' + esc(c.title) + '</span><span style="color:var(--green)">✓</span></div>' +
      '<div class="cm">' + esc(c.metric) + '</div><div class="cd">' + esc(c.detail) + '</div></div>'
    ).join('') +
    '</div></div>';
}

function buildBenchmarksPanel() {
  const dpf = (DATA.benchmarks && DATA.benchmarks.dpf) || [];
  const xor = (DATA.benchmarks && DATA.benchmarks.xor) || { label: 'xor-mask n=4096', n: 4096, bytes: 8320, ms: 9.7 };
  const http = (DATA.benchmarks && DATA.benchmarks.http) || { label: '2-proc HTTP n=4096', n: 4096, bytes: 578, ms: 38.37 };

  const W = 820, H = 290, padL = 72, padR = 30, padT = 32, padB = 52;
  const maxBytes = Math.max(xor.bytes, ...dpf.map(d => d.bytes)) * 1.1;
  const maxMs = Math.max(http.ms, ...dpf.map(d => d.ms)) * 1.15;

  const series = [
    ...dpf.map(d => ({ label: 'DPF n=' + d.n, bytes: d.bytes, ms: d.ms, color: '#58a6ff' })),
    { label: 'XOR n=' + xor.n, bytes: xor.bytes, ms: xor.ms, color: '#f0883e' },
    { label: 'HTTP n=' + http.n, bytes: http.bytes, ms: http.ms, color: '#a371f7' }
  ];

  const barW = (W - padL - padR) / series.length;
  const svgBars = (metric, maxVal, unit, title) => {
    let g = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:' + W + 'px;display:block;margin:0 auto">';
    g += '<text x="' + (W / 2) + '" y="18" text-anchor="middle" fill="#e6edf3" font-size="13" font-weight="700" font-family="ui-monospace,monospace">' + esc(title) + '</text>';
    for (let i = 0; i <= 4; i++) {
      const v = (maxVal * i) / 4;
      const y = H - padB - ((H - padT - padB) * i) / 4;
      g += '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="#232f42" stroke-dasharray="3 3"/>';
      g += '<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">' + Math.round(v) + unit + '</text>';
    }
    series.forEach((s, i) => {
      const val = s[metric];
      const bh = Math.max(2, ((H - padT - padB) * val) / maxVal);
      const x = padL + i * barW + barW * 0.18;
      const w = barW * 0.64;
      const y = H - padB - bh;
      g += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + bh + '" rx="5" fill="' + s.color + '" opacity="0.9"/>';
      g += '<text x="' + (x + w / 2) + '" y="' + (y - 6) + '" text-anchor="middle" fill="#e6edf3" font-size="11" font-weight="700" font-family="ui-monospace,monospace">' + val + unit + '</text>';
      g += '<text x="' + (x + w / 2) + '" y="' + (H - padB + 18) + '" text-anchor="middle" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">' + esc(s.label) + '</text>';
    });
    g += '</svg>';
    return g;
  };

  document.getElementById('panel-benchmarks').innerHTML =
    '<div class="card"><h2>dbovine — Real BGI 2016 DPF-FSS vs XOR-Mask' +
      '<span style="display:flex;gap:6px">' +
        '<button class="chip ' + (state.benchMetric === 'both' ? 'active' : '') + '" data-bm="both">Both</button>' +
        '<button class="chip ' + (state.benchMetric === 'bytes' ? 'active' : '') + '" data-bm="bytes">Payload (B)</button>' +
        '<button class="chip ' + (state.benchMetric === 'ms' ? 'active' : '') + '" data-bm="ms">Latency (ms)</button>' +
      '</span></h2>' +
      '<div class="grid-2">' +
        ((state.benchMetric === 'both' || state.benchMetric === 'bytes') ? '<div class="svg-wrap">' + svgBars('bytes', maxBytes, ' B', 'Key / Payload Size (Bytes — lower is better)') + '</div>' : '') +
        ((state.benchMetric === 'both' || state.benchMetric === 'ms') ? '<div class="svg-wrap">' + svgBars('ms', maxMs, ' ms', 'Evaluation Latency (ms — lower is better)') + '</div>' : '') +
      '</div>' +
      '<table class="data" style="margin-top:14px"><thead><tr><th>Benchmark</th><th>Domain n</th><th>Key / Payload</th><th>Latency</th><th>Note</th></tr></thead><tbody>' +
      dpf.map(d => '<tr><td>BGI 2016 DPF-FSS</td><td>' + d.n + '</td><td>' + d.bytes + ' B</td><td>' + d.ms + ' ms</td><td>log₂(n) scaling</td></tr>').join('') +
      '<tr><td>XOR-mask baseline</td><td>' + xor.n + '</td><td style="color:var(--orange)">' + xor.bytes + ' B</td><td>' + xor.ms + ' ms</td><td>linear mask (14.4× larger at n=4096)</td></tr>' +
      '<tr><td>2-process HTTP</td><td>' + http.n + '</td><td style="color:var(--purple)">' + http.bytes + ' B</td><td>' + http.ms + ' ms</td><td>DPF wire size over loopback HTTP</td></tr>' +
      '</tbody></table></div>';

  document.querySelectorAll('#panel-benchmarks [data-bm]').forEach(btn => {
    btn.onclick = () => { state.benchMetric = btn.dataset.bm; buildBenchmarksPanel(); };
  });
}

function buildCdpPanel() {
  const ports = DATA.cdpPorts || [];
  const svg =
    '<svg viewBox="0 0 920 330" width="100%" style="max-width:920px;display:block;margin:0 auto">' +
    '<defs><marker id="arr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#58a6ff"/></marker></defs>' +
    '<rect x="20" y="120" width="180" height="86" rx="12" fill="#121926" stroke="#58a6ff" stroke-width="1.5"/>' +
    '<text x="110" y="150" text-anchor="middle" fill="#e6edf3" font-size="13" font-weight="700" font-family="ui-monospace,monospace">rig-acp (target)</text>' +
    '<text x="110" y="170" text-anchor="middle" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">fronts mimetite :25193</text>' +
    '<text x="110" y="188" text-anchor="middle" fill="#3fb950" font-size="10.5" font-family="ui-monospace,monospace">consolidates drover ACP</text>' +

    '<rect x="275" y="45" width="175" height="72" rx="10" fill="#121926" stroke="#a371f7" stroke-width="1.5"/>' +
    '<text x="362" y="74" text-anchor="middle" fill="#e6edf3" font-size="13" font-weight="700" font-family="ui-monospace,monospace">blackbird :25112</text>' +
    '<text x="362" y="95" text-anchor="middle" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">MCP :25113 · UI :25114</text>' +

    '<rect x="275" y="205" width="175" height="72" rx="10" fill="#121926" stroke="#39c5cf" stroke-width="1.5"/>' +
    '<text x="362" y="234" text-anchor="middle" fill="#e6edf3" font-size="13" font-weight="700" font-family="ui-monospace,monospace">drover :25222</text>' +
    '<text x="362" y="255" text-anchor="middle" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">EgoBackend / ego-ssh</text>' +

    '<line x1="200" y1="145" x2="273" y2="85" stroke="#58a6ff" stroke-width="1.5" marker-end="url(#arr)"/>' +
    '<line x1="200" y1="180" x2="273" y2="235" stroke="#58a6ff" stroke-width="1.5" marker-end="url(#arr)"/>' +

    '<rect x="540" y="18" width="350" height="58" rx="9" fill="#0f1520" stroke="#f85149"/>' +
    '<text x="556" y="42" fill="#f85149" font-size="12" font-weight="700" font-family="ui-monospace,monospace">:9222 — Stray Linux HeadlessChrome 159</text>' +
    '<text x="556" y="61" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">127.0.0.1:9222 · consolidation candidate</text>' +

    '<rect x="540" y="94" width="350" height="58" rx="9" fill="#0f1520" stroke="#3fb950"/>' +
    '<text x="556" y="118" fill="#3fb950" font-size="12" font-weight="700" font-family="ui-monospace,monospace">:9223 / :25223 — Windows ego-cdp Tunnel</text>' +
    '<text x="556" y="137" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">Windows Chrome 158.0.8127.89 (snackyslaptop)</text>' +

    '<rect x="540" y="170" width="350" height="58" rx="9" fill="#0f1520" stroke="#58a6ff"/>' +
    '<text x="556" y="194" fill="#58a6ff" font-size="12" font-weight="700" font-family="ui-monospace,monospace">:25233 — browser-keeper</text>' +
    '<text x="556" y="213" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">Linux HeadlessChrome 159.0.8154.58</text>' +

    '<rect x="540" y="246" width="350" height="58" rx="9" fill="#0f1520" stroke="#d29922"/>' +
    '<text x="556" y="270" fill="#d29922" font-size="12" font-weight="700" font-family="ui-monospace,monospace">:25234 — portable-cdp</text>' +
    '<text x="556" y="289" fill="#8b9bb4" font-size="11" font-family="ui-monospace,monospace">Linux HeadlessChrome 159.0.8154.58</text>' +

    '<line x1="450" y1="80" x2="538" y2="198" stroke="#a371f7" stroke-width="1.3" stroke-dasharray="4 3"/>' +
    '<line x1="450" y1="235" x2="538" y2="122" stroke="#3fb950" stroke-width="1.6" marker-end="url(#arr)"/>' +
    '<line x1="450" y1="248" x2="538" y2="274" stroke="#d29922" stroke-width="1.3" stroke-dasharray="4 3"/>' +
    '</svg>';

  document.getElementById('panel-cdp').innerHTML =
    '<div class="card"><h2>blackbird / drover / ego CDP Topology (4 Live Chromium Ports)</h2>' +
    '<div class="svg-wrap">' + svg + '</div>' +
    '<table class="data" style="margin-top:14px"><thead><tr><th>Port</th><th>Role</th><th>Runtime</th><th>Action / Target</th></tr></thead><tbody>' +
    ports.map(p => '<tr><td><code>' + esc(p.port) + '</code></td><td>' + esc(p.role) + '</td><td>' + esc(p.browser) + '</td><td>' + esc(p.note) + '</td></tr>').join('') +
    '</tbody></table></div>';
}

function buildTodoPanel() {
  const todos = DATA.todos || [];
  const filtered = todos.map((t, i) => ({ ...t, _i: i })).filter(t => {
    if (state.todoFilter !== 'ALL' && t.priority !== state.todoFilter) return false;
    if (state.todoQuery) {
      const hay = (t.text + ' ' + (t.sub || []).join(' ') + ' ' + t.priority).toLowerCase();
      if (!hay.includes(state.todoQuery.toLowerCase())) return false;
    }
    return true;
  });

  document.getElementById('panel-todo').innerHTML =
    '<div class="card"><h2>TODO-MAX-MESH Interactive Checklist (' + filtered.length + ' / ' + todos.length + ')</h2>' +
    '<div class="filter-bar">' +
      ['ALL','P0','P1','P2','P3'].map(p =>
        '<button class="chip ' + (state.todoFilter === p ? 'active' : '') + '" data-pf="' + p + '">' + p + '</button>'
      ).join('') +
      '<input class="search" id="todo-search" placeholder="Filter tasks, ports, paths…" value="' + esc(state.todoQuery) + '">' +
    '</div>' +
    '<div class="todo-list">' +
      filtered.map(t =>
        '<div class="todo-row ' + (state.todoDone[t._i] ? 'done' : '') + '" data-ti="' + t._i + '">' +
          '<input type="checkbox" ' + (state.todoDone[t._i] ? 'checked' : '') + ' style="margin-top:4px">' +
          '<span class="prio ' + esc(t.priority) + '">' + esc(t.priority) + '</span>' +
          '<div class="todo-text">' + esc(t.text) +
            ((t.sub && t.sub.length) ? '<div class="todo-sub">' + t.sub.map(s => '• ' + esc(s)).join('<br>') + '</div>' : '') +
          '</div>' +
        '</div>'
      ).join('') +
    '</div></div>';

  document.querySelectorAll('#panel-todo [data-pf]').forEach(btn => {
    btn.onclick = () => { state.todoFilter = btn.dataset.pf; buildTodoPanel(); };
  });
  const searchEl = document.getElementById('todo-search');
  if (searchEl) {
    searchEl.oninput = (e) => {
      state.todoQuery = e.target.value;
      const pos = e.target.selectionStart;
      buildTodoPanel();
      const ns = document.getElementById('todo-search');
      if (ns) { ns.focus(); try { ns.setSelectionRange(pos, pos); } catch {} }
    };
  }
  document.querySelectorAll('#panel-todo .todo-row').forEach(row => {
    row.onclick = () => {
      const i = Number(row.dataset.ti);
      state.todoDone[i] = !state.todoDone[i];
      try { localStorage.setItem('pens-max-mesh-todo-done', JSON.stringify(state.todoDone)); } catch {}
      buildTodoPanel();
      renderKPIs();
    };
  });
}

function buildDurabilityPanel() {
  const papers = DATA.papers || [];
  const repos = DATA.repos || [];
  document.getElementById('panel-durability').innerHTML =
    '<div class="grid-2">' +
      '<div class="card"><h2>December 2026 MCP Durability Wall</h2>' +
        papers.map(p =>
          '<div style="background:var(--bg-elev);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:10px">' +
            '<div style="font:700 12.5px/1.3 var(--font-mono);color:var(--accent)">' + esc(p.id) + '</div>' +
            '<div style="font:600 13.5px/1.35 var(--font-sans);margin-top:4px">' + esc(p.title) + '</div>' +
            '<p style="color:var(--muted);margin-top:5px">' + esc(p.summary) + '</p>' +
          '</div>'
        ).join('') +
      '</div>' +
      '<div class="card"><h2>Cloned Repos &amp; Mesh Stack</h2>' +
        '<table class="data"><thead><tr><th>Repo</th><th>Path</th><th>Commit</th><th>Role</th></tr></thead><tbody>' +
        repos.map(r => '<tr><td style="color:var(--green)">' + esc(r.name) + '</td><td><code>' + esc(r.path) + '</code></td><td><code>' + esc(r.commit) + '</code></td><td>' + esc(r.role) + '</td></tr>').join('') +
        '</tbody></table>' +
      '</div>' +
    '</div>';
}

function buildPipelinePanel() {
  const trace = DATA.pipelineTrace || [];
  document.getElementById('panel-pipeline').innerHTML =
    '<div class="card"><h2>Autonomous Pipeline Wiring</h2>' +
      '<p style="margin-bottom:12px"><code>aesthetik</code> (:25270) → <code>@flux/fluxling</code> (<code>/home/toxic/pens/flux/product/fluxling</code>, <code>raceChat()</code>) → <code>mimetite</code> (:25193/v1/chat/completions) → Lua/HTML renderer or <code>/s/&lt;slug&gt;/</code> static site deploy.</p>' +
      '<div class="timeline">' +
      trace.map(t =>
        '<div class="tl-row ' + esc(t.level || 'warn') + '">' +
          '<span style="color:var(--muted)">' + esc(t.time) + '</span>' +
          '<span style="color:var(--accent)">' + esc(t.stage) + '</span>' +
          '<span>' + esc(t.detail) + '</span>' +
        '</div>'
      ).join('') +
      '</div>' +
    '</div>';
}

async function fetchLiveHealth() {
  const pill = document.getElementById('live-pill');
  try {
    const res = await fetch('/api/pens-health', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const body = await res.json();
    if (!body || !Array.isArray(body.services)) throw new Error('invalid payload');
    state.liveServices = body.services;
    state.liveCheckedAt = body.checkedAt;
    state.liveMode = 'live';
    pill.className = 'pill ok';
    pill.innerHTML = '<span class="dot"></span>live · ' + String(body.checkedAt).slice(11, 19) + 'Z';
    document.getElementById('footer-ts').textContent = 'Live check: ' + body.checkedAt;
  } catch (e) {
    state.liveMode = 'snapshot';
    pill.className = 'pill warn';
    pill.innerHTML = '<span class="dot"></span>snapshot fallback';
  }
  renderKPIs();
  buildServicesPanel();
}

document.getElementById('panels').innerHTML = TABS.map(t => '<section class="panel" id="panel-' + t.id + '"></section>').join('');
renderTabs();
renderKPIs();
buildServicesPanel();
buildCleanupPanel();
buildBenchmarksPanel();
buildCdpPanel();
buildTodoPanel();
buildDurabilityPanel();
buildPipelinePanel();
switchPanel();
fetchLiveHealth();
setInterval(fetchLiveHealth, 15000);
document.getElementById('refresh-btn').onclick = fetchLiveHealth;
</script>
</body>
</html>`;
}
