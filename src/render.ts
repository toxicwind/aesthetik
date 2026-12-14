// render.ts — render source (md/code/diff/json/table/live) into an aesthetic page.
// Dispatches to a Lua rewriter preset via Fengari (pure-JS Lua, same as lg-lua),
// passing the source + preset metadata. Falls back to a clean TS renderer if
// Fengari isn't available so the daemon still works.
// live format: source is an http(s) URL fetched at mint/refresh time; JSON
// payloads become markdown tables, HTML becomes readable text, then the
// normal preset pipeline renders it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePreset, type AesthetikConfig, type Preset } from "./config.ts";
import { rewriteSource } from "./rewrite.ts";

export interface MintSpec { source: string; format: string; title: string; preset: string; model?: string; ttlMs?: number; }

function esc(s: string): string { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// local Lua rewriter directory
function luaDir() { return join(import.meta.dir, "..", "lua"); }

export async function render(spec: MintSpec, cfg: AesthetikConfig) {
  const resolved = resolvePreset(cfg, spec.preset);
  const preset: Preset = resolved?.preset ?? cfg.presets.reddit;
  const canonical: MintSpec = { ...spec, preset: resolved?.key ?? spec.preset };
  if (spec.format === "live") {
    const sourceUrl = spec.source.trim();
    const md = await fetchLiveMarkdown(sourceUrl);
    const liveSpec: MintSpec = { ...canonical, source: md, format: "md" };
    const rewritten = await rewriteSource(liveSpec, cfg);
    const body = await renderBody(rewritten, preset, cfg);
    return { html: shell({ ...liveSpec, format: "live" }, preset, body, cfg), rewriteModel: rewritten.rewriteModel as string | undefined, renderFallback: !!(rewritten as any).renderFallback, rewriteStatus: (rewritten as any).rewriteStatus ?? "skipped", fetchedAt: new Date().toISOString(), sourceUrl };
  }
  const rewritten = await rewriteSource(canonical, cfg);
  const body = await renderBody(rewritten, preset, cfg);
  return { html: shell(rewritten, preset, body, cfg), rewriteModel: rewritten.rewriteModel as string | undefined, renderFallback: !!(rewritten as any).renderFallback, rewriteStatus: (rewritten as any).rewriteStatus ?? "skipped" };
}

// --- live sources: fetch a URL at mint/refresh time, normalize to markdown ---
export async function fetchLiveMarkdown(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) throw new Error(`live source must be an http(s) URL, got: ${url.slice(0, 80)}`);
  const res = await fetch(url, { headers: { "user-agent": "aesthetik/1.0 (+live-mint)", accept: "application/json, text/html, text/plain" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`live fetch ${res.status} ${res.statusText} for ${url}`);
  const text = await res.text();
  if (text.includes("_cf_chl") || text.includes("Just a moment...")) throw new Error(`live fetch blocked by a Cloudflare challenge for ${url} — point live format at a direct API/feed URL instead`);
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("json") || /^\s*[[{]/.test(text)) {
    try { return jsonToMarkdown(JSON.parse(text)); } catch { /* not JSON after all — fall through */ }
  }
  if (ct.includes("html")) return htmlToText(text);
  return text.slice(0, 200000);
}

function cellStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v).slice(0, 120);
  return String(v).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").slice(0, 120);
}

function tableMd(rows: Record<string, unknown>[]): string {
  const cols: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k) && cols.length < 12) cols.push(k);
  const head = `| ${cols.join(" | ")} |`;
  const sep = `| ${cols.map(() => "---").join(" | ")} |`;
  const body = rows.slice(0, 500).map((r) => `| ${cols.map((c) => cellStr(r[c])).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

function jsonToMarkdown(data: unknown): string {
  if (Array.isArray(data)) {
    if (data.length && typeof data[0] === "object" && data[0] !== null && !Array.isArray(data[0])) return tableMd(data as Record<string, unknown>[]);
    return data.map((x) => `- ${cellStr(x)}`).join("\n");
  }
  if (data && typeof data === "object") {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      if (Array.isArray(v) && v.length && typeof v[0] === "object" && v[0] !== null && !Array.isArray(v[0])) parts.push(`## ${k}\n\n${tableMd(v as Record<string, unknown>[])}`);
      else if (v && typeof v === "object" && !Array.isArray(v)) parts.push(`## ${k}\n\n${Object.entries(v as Record<string, unknown>).map(([kk, vv]) => `- ${kk}: ${cellStr(vv)}`).join("\n")}`);
      else parts.push(`- ${k}: ${cellStr(v)}`);
    }
    return parts.join("\n\n");
  }
  return String(data ?? "");
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim()
    .slice(0, 200000);
}

// TS fallback only: parse a markdown pipe table into a real <table>
// (mirrors md.lua cells/isSep; first row is the header).
function fallbackTable(source: string): string {
  const rows: string[][] = [];
  for (const line of source.split("\n")) {
    if (!/^\s*\|/.test(line) || /^\s*\|[\s\-:|]+\|\s*$/.test(line)) continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cells[0] === "") cells.shift();
    if (cells[cells.length - 1] === "") cells.pop();
    rows.push(cells);
  }
  if (!rows.length) return `<pre class="code">${esc(source)}</pre>`;
  const body = rows.map((r, i) => `<tr>${r.map((c) => `<${i === 0 ? "th" : "td"}>${esc(c)}</${i === 0 ? "th" : "td"}>`).join("")}</tr>`).join("");
  return `<table>${body}</table>`;
}

async function renderBody(spec: MintSpec, preset: Preset, cfg: AesthetikConfig): Promise<string> {
  // try Lua preset via Fengari (pure-JS Lua, same binding as lg-lua)
  try {
    const fengari = await import("fengari");
    const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;
    const { luaL_loadbuffer, luaL_newstate } = lauxlib;
    const { luaL_openlibs } = lualib;
    const { lua_pcall, lua_setglobal, lua_pushstring, lua_tostring, lua_close } = lua;
    const L = luaL_newstate();
    luaL_openlibs(L);
    const luaPath = join(luaDir(), `${preset.lua}.lua`);
    const script = readFileSync(join(luaDir(), "md.lua"), "utf8") + "\n" + readFileSync(luaPath, "utf8");
    // set globals for the script to consume (Fengari wants byte strings → to_luastring)
    lua_pushstring(L, to_luastring(spec.source)); lua_setglobal(L, "SOURCE");
    lua_pushstring(L, to_luastring(spec.format)); lua_setglobal(L, "FORMAT");
    // esc() comes from md.lua (global there, like inline) — single definition.
    if (luaL_loadbuffer(L, to_luastring(script), script.length, "aesthetik") !== 0) throw new Error("lua load: " + to_jsstring(lua_tostring(L, -1)));
    if (lua_pcall(L, 0, 1, 0) !== 0) throw new Error("lua pcall: " + to_jsstring(lua_tostring(L, -1)));
    const out = to_jsstring(lua_tostring(L, -1));
    lua_close(L);
    if (out && out.length > 0) return out;
  } catch (e) {
    // fall through to TS renderer
    console.error("[aesthetik] Lua preset failed, using TS fallback:", String(e).slice(0, 200));
    (spec as any).renderFallback = true;
  }
  // TS fallback renderer (md/code/diff/json/table) — reached only when the
  // Lua preset above fails; every fallback page is labelled as such.
  const fallback = (html: string) => `<!-- aesthetik TS fallback renderer (Lua preset unavailable) -->${html}`;
  const { source } = spec;
  if (spec.format === "code") return fallback(`<pre class="code">${esc(source)}</pre>`);
  if (spec.format === "diff") return fallback(`<pre class="diff">${esc(source)}</pre>`);
  if (spec.format === "json") return fallback(`<pre class="code">${esc(source)}</pre>`);
  if (spec.format === "table") return fallback(fallbackTable(source));
  if (spec.format === "html") return source;
  // md: naive block renderer (headings, code fences, lists, paragraphs)
  const fence: string[] = [];
  let out = "";
  for (const line of source.split("\n")) {
    const f = line.match(/^```(\w*)/);
    if (f) { fence.push(f[1]); out += "<pre class=\"code\">"; continue; }
    if (line.trim() === "```") { fence.pop(); out += "</pre>"; continue; }
    if (fence.length) { out += esc(line) + "\n"; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out += `<h${h[1].length}>${esc(h[2])}</h${h[1].length}>`; continue; }
    if (/^[-*] /.test(line)) { out += `<li>${esc(line.slice(2))}</li>`; continue; }
    if (/^\s*$/.test(line)) { out += "\n"; continue; }
    out += `<p>${esc(line)}</p>`;
  }
  return fallback(out);
}

const WOWHEAD_CSS = `.wowhead-db h2{border-bottom:1px solid rgba(255,209,0,.35);padding-bottom:6px}.wowhead-db td:nth-child(2){color:#8b949e}.tier{display:inline-block;min-width:22px;text-align:center;padding:1px 7px;border-radius:4px;font-weight:700;font-size:11px;letter-spacing:.5px}.tier-S{background:#ffd100;color:#0a0e14}.tier-A{background:#a371f7;color:#0a0e14}.tier-B{background:#3fb950;color:#0a0e14}.tier-C{background:#484f58;color:#e6edf3}`;
const DUNE_CSS = `.dune-visual .dv-intro{color:#c9d1d9;max-width:760px}.dune-visual .chips{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0 6px}.dune-visual .chip{background:#0d1117;color:#c9d1d9;border:1px solid #30363d;border-radius:999px;padding:6px 14px;font:inherit;font-size:12px;letter-spacing:1px;cursor:pointer}.dune-visual .chip:hover{border-color:#ffd100}.dune-visual .chip.active{background:#ffd100;color:#0a0e14;border-color:#ffd100;font-weight:700}.dune-visual .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:14px;margin:12px 0 22px}.dune-visual .card{background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:14px 16px}.dune-visual .card h3{margin:0 0 2px;font-size:13px;color:#ffd100}.dune-visual .dv-meta{color:#8b949e;font-size:11px;margin-bottom:8px}.dune-visual .dv-flag{color:#f0883e}.dune-visual .chart{display:block}.dune-visual .dv-src{color:#4d5566;font-size:11px;max-width:760px}`;
const PRESET_CSS: Record<string, string> = { wowhead: WOWHEAD_CSS, "dune-visual": DUNE_CSS };
function shell(spec: MintSpec, preset: Preset, body: string, cfg: AesthetikConfig): string {
  const family = preset.serif ? `ui-serif, Georgia, 'Times New Roman', serif` : `ui-monospace, 'JetBrains Mono', 'Fira Code', monospace`;
  const header = preset.uppercaseHeaders ? "text-transform:uppercase" : "";
  return `<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(spec.title)} — aesthetik</title><!--aesthetik-standalone-->
<style>${PRESET_CSS[preset.lua] ?? ""}:root{color-scheme:dark}*{box-sizing:border-box;margin:0;padding:0}::selection{background:${preset.accent};color:#0a0e14}body{background:${cfg.theme.bg};color:${cfg.theme.fg};font-family:${family};padding:44px 20px 72px;min-height:100vh;line-height:1.7;font-size:15px;-webkit-font-smoothing:antialiased}.wrap{max-width:${preset.serif ? "720" : "980"}px;margin:0 auto}h1{font-size:${preset.serif ? "28" : "17"}px;letter-spacing:${preset.serif ? "0" : "2px"};${header};color:${preset.accent};line-height:1.25;margin-bottom:6px}h1 .sub{color:${cfg.theme.muted};font-weight:400}.meta{color:${cfg.theme.muted};font-size:11px;margin:4px 0 22px;letter-spacing:1px}.back{color:${preset.accent};text-decoration:none;font-size:12px}.back:hover{text-decoration:underline}h2{font-size:${preset.serif ? "21" : "14"}px;color:${preset.accent};margin:28px 0 10px;${header};letter-spacing:${preset.serif ? "0" : "1.5px"}}h3{font-size:13px;color:${preset.accent};margin:22px 0 8px;${header};letter-spacing:1.5px}p{margin:10px 0}li{margin:5px 0 5px 22px}ul,ol{margin:8px 0}a{color:${preset.accent};text-decoration:underline;text-underline-offset:3px}a:hover{opacity:.85}code{background:rgba(255,255,255,.08);padding:1px 6px;border-radius:4px;font-size:.88em}pre.code{background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px 18px;overflow:auto;font:12.5px/1.6 ui-monospace,monospace;tab-size:2;max-height:70vh;margin:14px 0}pre.code code{background:none;padding:0}pre.diff{background:#0d1117;border:1px solid #30363d;border-radius:10px;padding:16px 18px;overflow:auto;font:12.5px/1.6 ui-monospace,monospace;margin:14px 0}pre.mermaid{background:transparent;text-align:center;padding:18px 8px;overflow:auto;margin:16px 0}pre.mermaid svg{max-width:100%;height:auto}table{border-collapse:collapse;width:100%;margin:16px 0;font-size:13.5px}th,td{border:1px solid rgba(255,255,255,.12);padding:8px 12px;text-align:left;vertical-align:top}th{color:${preset.accent};text-transform:uppercase;font-size:11px;letter-spacing:1px;background:rgba(255,255,255,.04)}tr:nth-child(even) td{background:rgba(255,255,255,.025)}blockquote{border-left:3px solid ${preset.accent};margin:14px 0;padding:6px 16px;color:${cfg.theme.muted}}hr{border:none;border-top:1px solid rgba(255,255,255,.14);margin:26px 0}.fn{color:${cfg.theme.muted};font-size:11px;cursor:pointer}strong{color:#fff}</style>
</head><body><div class="wrap">
<h1>${esc(spec.title)} <span class="sub">— ${esc(preset.name)}</span></h1>
<div class="meta"><a class="back" href="/">← aesthetik gallery</a> · ${spec.format} · ${esc(spec.preset)} · ${new Date().toISOString().slice(0,16)}Z</div>
${body.replace(/\s*<\/div>\s*<\/body>\s*<\/html>\s*$/i, "")}
</div>${body.includes("mermaid") ? '<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script><script>mermaid.initialize({startOnLoad:true,theme:"dark"});</script>' : ""}</body></html>`;
}
