-- dune-visual.lua — chart preset: deterministic SVG bar charts generated IN LUA
-- from structured JSON data (mint with --format json). The fluxling rewrite
-- never runs on the json path (rewrite.ts only rewrites md), so numbers here
-- are exact, never model-invented. Charts are server-rendered into the HTML:
-- with JS disabled everything is visible; the inline script only filters.
-- Input shape (dune_visual_data.json):
--   { categories:[...], weapons:[{name,category,type,pool_size,combo_score,
--     combo_source,bars:[{augment,score,tier}]}], armourPairs:[{rank,score,
--     bars:[...]}] }  (bar score = per-augment weighted score, G5 max roll)
if FORMAT == "html" then return SOURCE end
if FORMAT == "code" or FORMAT == "diff" then return '<pre class="code">' .. esc(SOURCE) .. '</pre>' end
if FORMAT ~= "json" then
  return '<div class="wowhead-db dune-visual">' .. render_md(SOURCE) .. '</div>'
end

-- ---------- minimal pure-Lua JSON decoder (Fengari has no cjson) ----------
local function parse_json(s)
  local pos, len = 1, #s
  local parse_value
  local function ws()
    while pos <= len do
      local c = s:sub(pos, pos)
      if c == " " or c == "\n" or c == "\r" or c == "\t" then pos = pos + 1 else break end
    end
  end
  local function parse_string()
    pos = pos + 1
    local out = {}
    while pos <= len do
      local c = s:sub(pos, pos)
      if c == '"' then pos = pos + 1; return table.concat(out) end
      if c == "\\" then
        local n = s:sub(pos + 1, pos + 1); pos = pos + 2
        if n == "n" then out[#out + 1] = "\n"
        elseif n == "t" then out[#out + 1] = "\t"
        elseif n == "r" then out[#out + 1] = "\r"
        elseif n == "u" then
          local code = tonumber(s:sub(pos, pos + 3), 16) or 63; pos = pos + 4
          if code < 128 then out[#out + 1] = string.char(code)
          elseif utf8 and utf8.char then out[#out + 1] = utf8.char(code)
          else out[#out + 1] = "?" end
        else out[#out + 1] = n end
      else out[#out + 1] = c; pos = pos + 1 end
    end
    return table.concat(out)
  end
  parse_value = function()
    ws()
    local c = s:sub(pos, pos)
    if c == "{" then
      pos = pos + 1; local t = {}; ws()
      if s:sub(pos, pos) == "}" then pos = pos + 1; return t end
      while true do
        ws(); local k = parse_string(); ws(); pos = pos + 1
        t[k] = parse_value(); ws()
        local d = s:sub(pos, pos); pos = pos + 1
        if d == "}" then break end
      end
      return t
    elseif c == "[" then
      pos = pos + 1; local t = {}; ws()
      if s:sub(pos, pos) == "]" then pos = pos + 1; return t end
      while true do
        t[#t + 1] = parse_value(); ws()
        local d = s:sub(pos, pos); pos = pos + 1
        if d == "]" then break end
      end
      return t
    elseif c == '"' then return parse_string()
    elseif c == "t" then pos = pos + 4; return true
    elseif c == "f" then pos = pos + 5; return false
    elseif c == "n" then pos = pos + 4; return nil
    else
      local st = pos
      while pos <= len and s:sub(pos, pos):match("[%d%-%+%.eE]") do pos = pos + 1 end
      return tonumber(s:sub(st, pos - 1))
    end
  end
  return parse_value()
end

local data = parse_json(SOURCE)
if type(data) ~= "table" or type(data.weapons) ~= "table" then
  return '<pre class="code">' .. esc(SOURCE) .. '</pre>'
end

-- ---------- helpers ----------
local TIER_COLOR = { S = "#ffd100", A = "#a371f7", B = "#3fb950", C = "#6e7681" }
local function fmt(v)
  v = tonumber(v) or 0
  if v == math.floor(v) then return string.format("%d", v) end
  return string.format("%.1f", v)
end
local function trunc(s, n)
  if #s > n then return s:sub(1, n - 1) .. "…" end
  return s
end
local function max_bar_score(groups)
  local m = 0
  for _, list in ipairs(groups) do
    for _, b in ipairs(list) do if (b.score or 0) > m then m = b.score end end
  end
  return m
end

-- horizontal bar chart: label | bar (proportional to score) | value + tier
local function chart(bars, maxscore)
  local rowh, barx, maxbw = 24, 222, 268
  local h = #bars * rowh + 4
  local p = { '<svg class="chart" viewBox="0 0 560 ' .. h .. '" width="100%" role="img" aria-label="augment scores">' }
  for i, b in ipairs(bars) do
    local y = (i - 1) * rowh
    local bw = 0
    if maxscore > 0 then bw = math.floor((b.score or 0) / maxscore * maxbw) end
    if bw < 2 and (b.score or 0) > 0 then bw = 2 end
    local col = TIER_COLOR[b.tier] or "#58a6ff"
    p[#p + 1] = '<text x="0" y="' .. (y + 16) .. '" font-size="11" fill="#c9d1d9">' .. esc(trunc(b.augment or "?", 34)) .. '</text>'
    p[#p + 1] = '<rect x="' .. barx .. '" y="' .. (y + 4) .. '" width="' .. bw .. '" height="12" rx="2" fill="' .. col .. '"/>'
    p[#p + 1] = '<text x="' .. (barx + bw + 6) .. '" y="' .. (y + 15) .. '" font-size="11" font-weight="700" fill="#ffd100">' .. fmt(b.score) .. " · " .. esc(b.tier or "?") .. '</text>'
  end
  p[#p + 1] = "</svg>"
  return table.concat(p)
end

-- ---------- build page body ----------
local weapon_groups, armour_groups = {}, {}
for _, w in ipairs(data.weapons) do
  weapon_groups[#weapon_groups + 1] = w.bars or {}
end
for _, pr in ipairs(data.armourPairs or {}) do
  armour_groups[#armour_groups + 1] = pr.bars or {}
end
local wmax = max_bar_score({ weapon_groups })
local amax = max_bar_score({ armour_groups })

local out = { '<div class="dune-visual">' }
out[#out + 1] = '<p class="dv-intro">Dune: Awakening (Blood and Ice / Polar Cap) — best augment trinities per weapon and best armour pairs, Grade 5 max roll. '
  .. #data.weapons .. ' weapons · ' .. #(data.armourPairs or {}) .. ' armour pairs. Bars = per-augment weighted score (singles sum to the combo score). '
  .. esc(data._metric or "") .. '</p>'

-- filter chips (progressive enhancement only; all charts render without JS)
out[#out + 1] = '<div class="chips"><button class="chip active" data-filter="all">All</button>'
for _, c in ipairs(data.categories or {}) do
  out[#out + 1] = '<button class="chip" data-filter="' .. esc(c) .. '">' .. esc(c:sub(1, 1):upper() .. c:sub(2)) .. '</button>'
end
out[#out + 1] = '<button class="chip" data-filter="armour">Armour</button></div>'

-- weapons, grouped by category
for _, cat in ipairs(data.categories or {}) do
  out[#out + 1] = '<section data-cat="' .. esc(cat) .. '"><h2>' .. esc(cat:sub(1, 1):upper() .. cat:sub(2)) .. ' weapons</h2><div class="grid">'
  for _, w in ipairs(data.weapons) do
    if w.category == cat then
      local meta = esc(w.type or "")
      if w.pool_size then meta = meta .. " · pool " .. w.pool_size end
      if w.combo_score then meta = meta .. " · combo " .. fmt(w.combo_score) end
      if w.combo_source == "category" then
        meta = meta .. ' · <span class="dv-flag">pool too small — category best trinity</span>'
      end
      out[#out + 1] = '<div class="card"><h3>' .. esc(w.name or "?") .. '</h3><div class="dv-meta">' .. meta .. '</div>'
        .. chart(w.bars or {}, wmax) .. '</div>'
    end
  end
  out[#out + 1] = '</div></section>'
end

-- armour pairs
out[#out + 1] = '<section data-cat="armour"><h2>Armour pairs</h2><div class="grid">'
for _, pr in ipairs(data.armourPairs or {}) do
  out[#out + 1] = '<div class="card"><h3>Pair #' .. fmt(pr.rank) .. '</h3><div class="dv-meta">combo ' .. fmt(pr.score) .. '</div>'
    .. chart(pr.bars or {}, amax) .. '</div>'
end
out[#out + 1] = '</div></section>'

out[#out + 1] = '<p class="dv-src">' .. esc(data._source or "") .. '</p>'
out[#out + 1] = [[<script>document.querySelectorAll('.chip').forEach(function(c){c.addEventListener('click',function(){var f=c.dataset.filter;document.querySelectorAll('.chip').forEach(function(x){x.classList.toggle('active',x===c)});document.querySelectorAll('[data-cat]').forEach(function(s){s.style.display=(f==='all'||s.dataset.cat===f)?'':'none'})})})</script>]]
out[#out + 1] = '</div>'
return table.concat(out)
