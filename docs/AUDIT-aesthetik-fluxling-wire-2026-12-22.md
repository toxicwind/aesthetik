# Audit & Wiring: aesthetik + fluxling (2026-12-22)

## Scope

- `dedicated/product/aesthetik` (`:25270`, MCP `aesthetik` + `dedicated-mcp:aesthetik/*`)
- `flux/product/fluxling` (`@flux/fluxling` barrel, CLI, MCP `fluxling`)
- Backups saved beside every edited file with suffix `.bak-20261222-wire`
- No git commits, no pushes, no Dropbox writes, no secrets echoed

## Dead / Broken Pieces Found

1. **CRITICAL: `flux/product/fluxling/index.ts:21-22`**
   - Ambiguous `export *` re-export of `raceChat` from both `fluxling/rewrite.ts:213` and `fluxling/llm.ts:131`.
   - Any consumer importing `@flux/fluxling` crashed on startup with `SyntaxError: Export named 'raceChat' cannot be resolved due to ambiguous multiple bindings`.
   - Direct blast radius: `dedicated/product/aesthetik/src/mcp.ts` failed with exit 1 (`thresher` state `Error`), and 6 of 8 `aesthetik` test files failed to load.
2. **`flux/product/fluxling/fluxling/llm.ts:266-267`**
   - `applyAndVerify` dynamically imported nonexistent `smartapply` from `./core` using stale model `muse-ember-1.1`.
3. **`flux/product/fluxling/fluxling/freeinference.py:41`**
   - `DEFAULT_MODEL` defaulted to retired `muse-ember-1.1`.
4. **`flux/product/fluxling/mcp/server.ts`**
   - Exposed only `fluxling_transform`, `fluxling_diff`, `fluxling_smell`; lacked fast `fluxling_doctor` and `fluxling_ask` tools.
5. **`dedicated/product/aesthetik/src/mcp.ts`**
   - Crashed on boot due to `#1`.
   - `aesthetik_mint` `preset` enum omitted `dune-visual`.
   - `aesthetik_health` omitted `sites` count and `presets` list.
   - Lacked `aesthetik_site_list`, `aesthetik_site_deploy`, and `aesthetik_site_delete` tools.
6. **`dedicated/product/aesthetik/bin/aesthetik.ts`**
   - `site` subcommand hardcoded `contentType: "application/octet-stream"` for all files.
   - Missing `sites`, `delete <slug>`, and `site-delete <slug>` subcommands.
   - Help text omitted `html` format.
7. **`dedicated/product/aesthetik/src/store.ts:109-121`**
   - `getSiteFile` MIME table omitted `.md`, `.csv`, `.xml`, and `.avif`.

## Changes Applied

- `flux/product/fluxling/index.ts`: Replaced wildcard `export * from "./fluxling/llm.ts"` with explicit re-exports, aliasing `raceChat as llmRaceChat`. Canonical `raceChat` remains `fluxling/rewrite.ts`.
- `flux/product/fluxling/fluxling/llm.ts`: Removed dead `smartapply` dynamic import and stale `muse-ember-1.1` reference; returns structured `{ applied: false, errors: [...] }` when `applyDiff` fails.
- `flux/product/fluxling/fluxling/freeinference.py`: Updated `DEFAULT_MODEL` from `muse-ember-1.1` to `openai/gpt-oss-120b`.
- `flux/product/fluxling/mcp/server.ts`: Added `fluxling_doctor` and `fluxling_ask` MCP tools (5 tools total).
- `dedicated/product/aesthetik/src/mcp.ts`: Added `dune-visual` preset, `sites` + `presets` in `aesthetik_health`, and `aesthetik_site_list` / `aesthetik_site_deploy` / `aesthetik_site_delete` tools (8 tools total).
- `dedicated/product/aesthetik/src/store.ts`: Added `.md`, `.csv`, `.xml`, and `.avif` MIME entries.
- `dedicated/product/aesthetik/bin/aesthetik.ts`: Added extension-based MIME inference for `site` uploads, added `sites`, `delete`, and `site-delete` subcommands, and updated help text.

## Live Findings Left Unchanged (Informational)

- `/api/pens-health`: 12/13 core services healthy (0.95ms to 1.99ms); `nim-auto-shim :25153` returned `HTTP 0` (not listening).
- Active live sites preserved untouched: 14 sites including `haetae-guide-fixed`, `haetae-8tab-deploy`, `haetae-osd-koq-s01e25`, `full-panel-audit-20261222`, `pen-diamond-showcase`, `pens-max-mesh`, `pack-docs`, and `dune`.
- Live minted pages preserved untouched: 290 pages.
