# aesthetik

On-demand hosted **aesthetic page-mint + gallery + static-site hosting**.
Mint a permanent dark page at `/p/<slug>`, deploy a built frontend (Vite/
Svelte dist) at `/s/<slug>/`, browse everything at `/`. Every mint and
deploy is announced to the squawk fleet channel (`fleet-talk/fleet.md`).

Extracted 2026-12-14 from the `dedicated` pen into its own private repo
(`toxicwind/aesthetik`), boundary-only `git init` in place — paths unchanged;
the live daemon keeps serving from this same tree (pitchfork `aesthetik`,
`:25270`). `node_modules/` and `*.bak*` are excluded by `.gitignore`.
Note: the `@flux/fluxling` dependency is a pens-tree-relative `file:` path
(`../../../flux/product/fluxling`) — it resolves only in the pens layout.

## Surfaces

| Surface | Route / command |
|---|---|
| Dashboard (gallery + mint form + filters) | `GET /` |
| Mint a page | `POST /mint` |
| Pages as JSON | `GET /pages?q=&preset=` |
| One page | `GET /p/<slug>` · standalone: `GET /export/<slug>.html` |
| Deploy a static site | `POST /site` |
| Sites | `GET /sites` (JSON: `?format=json`) · files: `GET /s/<slug>/…` |
| Health (rewrite router + live stats) | `GET /health` |
| Delete | `DELETE /p/<slug>` · `DELETE /s/<slug>` |

## Mint

`POST /mint {source, format, title, preset?, slug?, update?, ttlMs?, model?}`
→ `{ok, slug, url, exportUrl, preset, rewriteModel, rewriteStatus, …}`.
Existing slug without `update=true` → 409.

Formats: `md` · `code` · `diff` · `json` · `table` · `live`.
`live`: source is an http(s) URL; the page re-fetches + re-renders when its
`ttlMs` (default 300000) expires, serving the stale snapshot if the source
is down.

Presets (voices, `aesthetik.jsonc`): `reddit` (default) · `gwern` ·
`substack` · `wowhead` · `dune-visual` (deterministic Lua SVG from JSON;
fluxling prompt inert on that path). Display-name aliases resolve
(`wowhead-db` → `wowhead`).

## Fluxling rewrite

For `format=md`, the source is first rewritten in the preset voice via the
mimetite router (`:25193`, OpenAI-compatible chat completions), then rendered
by the preset's Lua feeder (`lua/<preset>.lua`, Fengari). Models race
hedged, first valid wins (`muse-ember-1.1`, `openai/gpt-oss-120b`; override
`AESTHETIK_MODEL` / `AESTHETIK_MODELS`). Failures never block a mint: the
original source renders with `rewriteStatus: "failed-fallback"`.
Per-attempt latency + breakers surface in `/health`; every attempt appends
to `rewrite-winners.jsonl` in the state dir (replayed at boot to seed
fast-path ordering). Disable with `AESTHETIK_REWRITE=0`.

## Static sites

`POST /site {slug?, title, files: [{path, contentType, dataBase64}]}` deploys
a built frontend (25 MB cap). Files serve at `/s/<slug>/<path>` with MIME by
extension and SPA fallback to `index.html` for extensionless paths. This is
the hosting path for full Vite/Svelte apps — build the dist, deploy the dir.

## Squawk announce

Every mint and site deploy appends a dated block to
`/home/toxic/pens/fleet-talk/fleet.md` (the squawk fleet channel):
title, URL, preset/format. Disable with `AESTHETIK_SQUAWK=0`; override the
file with `AESTHETIK_SQUAWK_FILE`. Announce failures never fail a request.

## Agents

- **MCP (dedicated-mcp)**: namespace `aesthetik` — `page.mint`, `page.list`,
  `page.get`, `page.delete`, `site.deploy`, `site.list`, `site.delete`,
  `health` (module: `dedicated-mcp/src/pen/aesthetik.ts`).
- **MCP (stdio)**: `bun run bin/aesthetik.ts mcp` spawns `src/mcp.ts`
  (`aesthetik_mint/list/get/delete/health`).
- **CLI**: `bin/aesthetik.ts` —
  `post FILE [--format ..] [--preset ..] [--title ..] [--slug ..] [--update]` ·
  `mint-folder DIR` · `site DIR [--slug ..] [--title ..]` (deploy a dist dir) ·
  `list` · `health` · `export SLUG` · `mcp`.

## Run

```
bun install          # fengari (Lua) + openai SDK
bun start            # daemon on :25270 (pitchfork service `aesthetik`)
```

State on disk under `stateDir` (`~/.local/state/aesthetik`): `pages/*.html` +
`index.json`, `sites/<slug>/` + `sites.json`, `rewrite-winners.jsonl`.
Boot gate: every preset in `aesthetik.jsonc` must have both a Lua feeder
(`lua/<preset>.lua`) and a fluxling prompt (`rewrite.ts` PROMPTS) or the
daemon refuses to start.

## Why

The coercion-page lineage served one hardcoded aesthetic page. aesthetik
makes the *page-mint* universal: any content, any voice, hosted forever,
exportable to any static host — and a real home for built frontends.
