-- wowhead.lua — maximal item-database framing. Feeder only: the Wowhead
-- structure (DB tables, tier/id columns, category sections, farm-first list)
-- is produced by the fluxling completions rewrite (rewrite.ts PROMPTS.wowhead);
-- Lua just frames the rewritten markdown, same contract as reddit/substack/gwern.
if FORMAT == "code" or FORMAT == "json" then return '<pre class="code">' .. (esc and esc(SOURCE) or SOURCE) .. '</pre>' end
if FORMAT == "diff" then return '<pre class="diff">' .. esc(SOURCE) .. '</pre>' end
if FORMAT == "html" then return SOURCE end
local body = render_md(SOURCE)
body = body:gsub("<td>([SABC])</td>", '<td><span class="tier tier-%1">%1</span></td>')
return '<div class="wowhead-db">' .. body .. '</div>'
