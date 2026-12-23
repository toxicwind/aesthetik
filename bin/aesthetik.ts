#!/usr/bin/env bun
/**
 * aesthetik CLI — mint pages and manage static sites against the running daemon.
 *
 *   aesthetik post <file-or-stdin> [--format md|code|diff|json|table|html|live] [--preset reddit|gwern|substack|wowhead|dune-visual] [--title "..."] [--slug ...] [--update]
 *   aesthetik mint-folder DIR [--preset ..] [--slug-prefix ..]
 *   aesthetik site DIR [--slug ..] [--title ..]
 *   aesthetik sites
 *   aesthetik list
 *   aesthetik delete <slug>
 *   aesthetik site-delete <slug>
 *   aesthetik export <slug>
 *   aesthetik health
 *   aesthetik mcp
 */
import { readFileSync, readdirSync } from "node:fs";

const PORT = process.env.AESTHETIK_PORT ?? "25270";
const HOST = process.env.AESTHETIK_HOST ?? "127.0.0.1";
const BASE = `http://${HOST}:${PORT}`;

const MIME_BY_EXT: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  wasm: "application/wasm",
  map: "application/json",
};

function inferMime(relPath: string): string {
  const ext = relPath.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

const args = process.argv.slice(2);
const cmd = args[0] ?? "help";

async function main() {
  switch (cmd) {
    case "post": {
      const rest = args.slice(1);
      const flags: Record<string, string> = {};
      let path = "-";
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
        if (m) {
          if (m[2] !== undefined) flags[m[1]] = m[2];
          else if (i + 1 < rest.length && !rest[i + 1].startsWith("--")) { flags[m[1]] = rest[i + 1]; i++; }
          else flags[m[1]] = "";
        } else if (path === "-") { path = a; }
      }
      let source = "";
      if (path && path !== "-") source = readFileSync(path, "utf8");
      else { const chunks: Buffer[] = []; for await (const c of Bun.stdin) chunks.push(c as Buffer); source = Buffer.concat(chunks).toString("utf8"); }
      const body = {
        source,
        format: flags.format ?? "md",
        title: flags.title ?? (path && path !== "-" ? path.split(/[\\/]/).pop()! : "stdin"),
        preset: flags.preset ?? "reddit",
        slug: flags.slug || undefined,
        update: flags.update !== undefined,
      };
      const res = await fetch(BASE + "/mint", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json();
      console.log(JSON.stringify(j, null, 2));
      if (j.ok) console.log(`\n→ ${BASE}${j.url}`);
      break;
    }
    case "mint-folder": {
      const rest = args.slice(1);
      const flags: any = {};
      let dir = "";
      for (let i = 0; i !== rest.length; i++) {
        const a = rest[i];
        const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
        if (m) {
          if (m[2] !== undefined) flags[m[1]] = m[2];
          else if (rest[i + 1] && !rest[i + 1].startsWith("--")) { flags[m[1]] = rest[i + 1]; i++; }
          else flags[m[1]] = "";
        } else if (!dir) { dir = a; }
      }
      if (!dir) { console.error("FAIL: mint-folder needs a directory"); process.exit(1); }
      const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
      if (!files.length) { console.error("FAIL: no .md files in " + dir); process.exit(1); }
      const prefix = flags["slug-prefix"] ?? "";
      const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      const minted = [] as any[];
      for (const f of files) {
        const source = readFileSync(dir + "/" + f, "utf8");
        const heading = source.match(/^#\s+(.+)$/m);
        const title = heading ? heading[1].trim() : f.replace(/\.md$/, "");
        const base = slugify(f.replace(/\.md$/, ""));
        const slug = prefix ? slugify(prefix) + "-" + base : base;
        const body = { source: source, format: flags.format ?? "md", title: title, preset: flags.preset ?? "reddit", slug: slug };
        const res = await fetch(BASE + "/mint", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const j = await res.json();
        minted.push({ file: f, slug: j.slug ?? slug, url: j.url ?? null, ok: !!j.ok });
      }
      const indexLines = minted.map((x) => "- [" + x.file + "](" + BASE + x.url + ")").join("\n");
      const indexSource = "# " + (flags.title ?? dir) + "\n\nMinted " + minted.length + " pages from " + dir + ".\n\n" + indexLines + "\n";
      const indexSlug = prefix ? slugify(prefix) + "-index" : slugify(dir.split(/[\\/]/).pop() ?? "folder") + "-index";
      const res2 = await fetch(BASE + "/mint", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: indexSource, format: "md", title: flags.title ?? dir, preset: flags.preset ?? "reddit", slug: indexSlug }) });
      const j2 = await res2.json();
      console.log(JSON.stringify({ ok: true, minted: minted, index: j2 }, null, 2));
      break;
    }
    case "list": { const res = await fetch(BASE + "/pages"); console.log(await res.text()); break; }
    case "sites": { const res = await fetch(BASE + "/sites?format=json"); console.log(await res.text()); break; }
    case "delete": {
      const slug = args[1];
      if (!slug) { console.error("FAIL: delete needs a slug"); process.exit(1); }
      const res = await fetch(BASE + "/p/" + encodeURIComponent(slug), { method: "DELETE" });
      console.log(await res.text());
      break;
    }
    case "site-delete": {
      const slug = args[1];
      if (!slug) { console.error("FAIL: site-delete needs a slug"); process.exit(1); }
      const res = await fetch(BASE + "/s/" + encodeURIComponent(slug), { method: "DELETE" });
      console.log(await res.text());
      break;
    }
    case "health": { const res = await fetch(BASE + "/health"); console.log(await res.text()); break; }
    case "export": {
      if (!args[1]) { console.error("FAIL: export needs a slug"); process.exit(1); }
      console.log(`${BASE}/export/${args[1]}.html`);
      break;
    }
    case "mcp": {
      const { spawn } = await import("node:child_process");
      const { fileURLToPath } = await import("node:url");
      const mcpPath = fileURLToPath(new URL("../src/mcp.ts", import.meta.url));
      const child = spawn("bun", [mcpPath], { stdio: "inherit" });
      process.exit(await new Promise((r) => child.on("exit", r)));
    }
    case "site": {
      const rest = args.slice(1);
      const flags: Record<string, string> = {};
      let dir = "";
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
        if (m) {
          if (m[2] !== undefined) flags[m[1]] = m[2];
          else if (i + 1 < rest.length && !rest[i + 1].startsWith("--")) { flags[m[1]] = rest[i + 1]; i++; }
          else flags[m[1]] = "";
        } else if (!dir) { dir = a; }
      }
      if (!dir) { console.error("FAIL: site needs a directory (built dist)"); process.exit(1); }
      const files: { path: string; contentType: string; dataBase64: string }[] = [];
      const walk = (d: string, rel: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const r = rel ? rel + "/" + e.name : e.name;
          if (e.isDirectory()) walk(d + "/" + e.name, r);
          else if (e.isFile()) files.push({ path: r, contentType: inferMime(r), dataBase64: readFileSync(d + "/" + e.name).toString("base64") });
        }
      };
      walk(dir, "");
      if (!files.some((f) => f.path === "index.html")) { console.error("FAIL: no index.html in " + dir + " (build first)"); process.exit(1); }
      const body = { slug: flags.slug || undefined, title: flags.title ?? dir.split(/[\\/]/).pop() ?? "site", files };
      const res = await fetch(BASE + "/site", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json();
      console.log(JSON.stringify(j, null, 2));
      if (j.ok) console.log(`\n→ ${BASE}${j.url}`);
      break;
    }
    default:
      console.log("aesthetik — on-demand aesthetic page-mint & static site host\n\n  post FILE [--format md|code|diff|json|table|html|live] [--preset reddit|gwern|substack|wowhead|dune-visual] [--title ..] [--slug ..] [--update]\n  mint-folder DIR [--preset ..] [--slug-prefix ..]\n  site DIR [--slug ..] [--title ..]\n  sites | list | delete SLUG | site-delete SLUG | health | export SLUG | mcp\n\nAgent hook: aesthetik post FILE --preset reddit → hosted /p/SLUG (or `aesthetik mcp` for MCP clients)");
  }
}
main().catch((e) => { console.error(String(e)); process.exit(1); });
