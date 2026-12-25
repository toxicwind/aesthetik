# aesthetik

On-demand hosted aesthetic page-mint, gallery, and static-site hosting service.
Mint a permanent dark page at `/p/<slug>`, deploy a built frontend at `/s/<slug>/`, browse everything at `/`, and check fleet service status at `/api/pens-health`.

Extracted 2026-12-14 from the `dedicated` pen into its own repo (`toxicwind/aesthetik`; currently `PUBLIC` on GitHub). Live daemon serves on `:25270` (pitchfork `aesthetik`).
Note: the `@flux/fluxling` dependency uses a pens-tree-relative `file:` path (`../../../flux/product/fluxling`) and resolves only inside the `pens` layout.

## Surfaces

| Surface | Route / command |
| --- | --- |
| Studio dashboard (gallery, mint form, filters) | `GET /` |
| Mint a page | `POST /mint` |
| Autonomous site generator | `POST /site/generate` |
| Pages as JSON | `GET /pages?q=&preset=` |
| One page | `GET /p/<slug>` (standalone: `GET /export/<slug>.html`) |
| Deploy a static site | `POST /site` |
| Sites | `GET /sites` (JSON: `?format=json`), files at `GET /s/<slug>/...` |
| Health (rewrite router + live stats) | `GET /health` |
| Live pens health proxy (12/12 services) | `GET /api/pens-health` |
| Delete | `DELETE /p/<slug>`, `DELETE /s/<slug>` |

## Mint

`POST /mint {source, format, title, preset?, slug?, update?, ttlMs?, model?}` returns `{ok, slug, url, exportUrl, preset, rewriteModel, rewriteStatus, ...}`.
Existing slug without `update=true` returns 409.

Formats: `md`, `code`, `diff`, `json`, `table`, `live`.
Presets (`aesthetik.jsonc`): `reddit` (default), `gwern`, `substack`, `wowhead`, `dune-visual`. Display-name aliases resolve (for example `wowhead-db` -> `wowhead`).

## Theme Layer (`theme/`)

Unified matte-dark CSS/JS token pipeline (`tokens.css`, `scroll.css`, `scroll.js`, `tokens.schema.ts`, `compile.ts`, `pipeline.ts`) verified for 9/9 WCAG AA contrast passes and bare diamond SVG helpers.

## Fluxling Rewrite

For `format=md`, source text is rewritten in the preset voice via the `mimetite` router (`:25193`, OpenAI-compatible chat completions), then rendered by `lua/<preset>.lua` (Fengari). Models race hedged, first valid wins (`openai/gpt-oss-120b`, `nemotron-3-nano-omni`; override with `AESTHETIK_MODEL` / `AESTHETIK_MODELS`). Failures fall back cleanly to the original source with `rewriteStatus: "failed-fallback"`. Disable with `AESTHETIK_REWRITE=0`.

## MCP & CLI

- **MCP (stdio)**: `bun run bin/aesthetik.ts mcp` spawns `src/mcp.ts` exposing 8 tools: `aesthetik_mint`, `aesthetik_list`, `aesthetik_get`, `aesthetik_delete`, `aesthetik_site_list`, `aesthetik_site_deploy`, `aesthetik_site_delete`, `aesthetik_health`.
- **CLI**: `bin/aesthetik.ts` supports `post`, `mint-folder`, `site`, `list`, `health`, `export`, and `mcp`.

## Verification

Verified on 2026-12-22:

- `bun test`: `33 pass, 0 fail` (161 `expect()` calls across 8 test files, including `test/theme.test.ts` and `test/site-gen.test.ts`).
- `GET /api/pens-health`: `12/12` healthy (`thresher`, `doorbell-oauth-edge`, `mimetite`, `rig`, `rig-llm-gateway`, `blackbird`, `drover`, `qdrant`, `hindsight`, `gemini-mcp`, `adit`, `aesthetik`).

## Run

```bash
bun install
bun start
```

State on disk under `stateDir` (`~/.local/state/aesthetik`): `pages/*.html`, `index.json`, `sites/<slug>/`, `sites.json`, and `rewrite-winners.jsonl`.

## `#pens-manifest` Contract

Static sites deployed to `/s/<slug>/` may include an optional embedded manifest in `index.html` for progressive upgrade from static snapshots to live endpoints and actions:

```html
<script type="application/json" id="pens-manifest">
{
  "version": "1",
  "slug": "example-site",
  "title": "Example Site",
  "sourceDocs": ["docs/example.md"],
  "endpoints": [{ "id": "health", "method": "GET", "url": "/api/pens-health", "fallbackKey": "health" }],
  "actions": [{ "id": "refresh", "label": "Refresh", "endpointId": "health", "confirm": false }],
  "snapshotMode": "static-first"
}
</script>
```

Inspect a deployed site's manifest via `GET /api/manifest/<slug>`. Returns `{ ok, slug, hasManifest, manifest? }` (or `422` when malformed). Keep manifests free of credentials and secrets.
