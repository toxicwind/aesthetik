-- md.lua — shared markdown core for aesthetik presets.
-- Global (like inline below) so preset scripts concatenated after this chunk
-- can reuse it; render.ts no longer injects a duplicate definition.
function esc(s)
  return (s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

local function links(s)
  local out, i = {}, 1
  while true do
    local a = s:find("[", i, true)
    if not a then out[#out+1] = s:sub(i); break end
    local b = s:find("](", a, true)
    if not b then out[#out+1] = s:sub(i); break end
    local c = s:find(")", b, true)
    if not c then out[#out+1] = s:sub(i); break end
    out[#out+1] = s:sub(i, a - 1)
    out[#out+1] = "<a href='" .. s:sub(b + 2, c - 1) .. "'>" .. s:sub(a + 1, b - 1) .. "</a>"
    i = c + 1
  end
  return table.concat(out, "")
end

-- Global (not local) so preset scripts concatenated after this chunk can
-- reuse inline formatting (e.g. gwern.lua footnotes). Fresh Lua state per
-- render, so the global never leaks across mints.
function inline(t)
  local s = links(esc(t))
  s = s:gsub("%*%*([^*]+)%*%*", "<strong>%1</strong>")
  s = s:gsub("%*([^*]+)%*", "<em>%1</em>")
  s = s:gsub("`([^`]+)`", "<code>%1</code>")
  return s
end
local function isSep(line) return line:match("^%s*|[%s%-%|:]+|%s*$") ~= nil end
local function isHr(line)
  return line:match("^%s*%-%-%-+%s*$") ~= nil
      or line:match("^%s*%*%*%*+%s*$") ~= nil
      or line:match("^%s*___+%s*$") ~= nil
end
local function cells(line)
  local out = {}
  for c in line:gmatch("|([^|]*)") do out[#out+1] = inline(c:match("^%s*(.-)%s*$")) end
  if out[1] == "" then table.remove(out, 1) end
  if out[#out] == "" then table.remove(out) end
  return out
end
function render_md(src)
  local out, inFence, inTable, rows, bqLines, listDepth = {}, false, false, {}, {}, 0
  local openLi = {}
  local function flushLists()
    while listDepth > 0 do
      if openLi[listDepth] then out[#out+1] = "</li>"; openLi[listDepth] = false end
      out[#out+1] = "</ul>"
      listDepth = listDepth - 1
    end
  end
  local function flushTable()
    if #rows == 0 then return end
    local h = "<table>"
    for i, r in ipairs(rows) do
      local tag = (i == 1) and "th" or "td"
      h = h .. "<tr>"
      for _, c in ipairs(r) do h = h .. "<" .. tag .. ">" .. c .. "</" .. tag .. ">" end
      h = h .. "</tr>"
    end
    out[#out+1] = h .. "</table>"
    rows = {}
  end
  local function flushBq()
    if #bqLines == 0 then return end
    local h = "<blockquote>"
    for _, l in ipairs(bqLines) do h = h .. "<p>" .. inline(l) .. "</p>" end
    out[#out+1] = h .. "</blockquote>"
    bqLines = {}
  end
  local function flushBlocks()
    flushTable()
    flushBq()
    flushLists()
  end
  for line in (src .. "\n"):gmatch("(.-)\n") do
    local fence = line:match("^```(%w*)")
    if fence ~= nil then
      flushBlocks(); inTable = false
      if not inFence then
        inFence = fence
        out[#out+1] = (fence == "mermaid") and '<pre class="mermaid">' or '<pre class="code">'
      else
        inFence = false
        out[#out+1] = "</pre>"
      end
    elseif not inFence and line:match("^>%s?") then
      flushTable(); flushLists(); inTable = false
      bqLines[#bqLines+1] = line:match("^>%s?(.*)$")
    elseif not inFence and line:match("^%s*|") and not isSep(line) then
      flushBq(); flushLists()
      if not inTable then inTable = true; rows = {} end
      rows[#rows+1] = cells(line)
    elseif not inFence and isSep(line) then
      flushBq(); flushLists()
      if not inTable then inTable = true; rows = {} end
    elseif not inFence and line:match("^%s*<!%-%-") then
      -- html comment: drop
    elseif not inFence and line:match("^%s*$") then
      flushBlocks(); inTable = false; out[#out+1] = "\n"
    elseif not inFence and isHr(line) then
      flushBlocks(); inTable = false
      out[#out+1] = "<hr>"
    elseif not inFence then
      flushTable(); flushBq(); inTable = false
      local n, t = line:match("^(#+)%s+(.*)$")
      if n then
        flushLists()
        out[#out+1] = "<h" .. #n .. ">" .. inline(t) .. "</h" .. #n .. ">"
      else
        local indent, content = line:match("^(%s*)[-*]%s+(.*)$")
        if content ~= nil then
          local level = math.floor(#indent / 2) + 1
          if level > listDepth then
            while listDepth < level do
              listDepth = listDepth + 1
              out[#out+1] = "<ul>"
              openLi[listDepth] = false
            end
          elseif level < listDepth then
            while listDepth > level do
              if openLi[listDepth] then out[#out+1] = "</li>"; openLi[listDepth] = false end
              out[#out+1] = "</ul>"
              listDepth = listDepth - 1
            end
            if openLi[listDepth] then out[#out+1] = "</li>"; openLi[listDepth] = false end
          else
            if openLi[listDepth] then out[#out+1] = "</li>"; openLi[listDepth] = false end
          end
          local taskMark, taskText = content:match("^%[(%s|x|X)%]%s+(.*)$")
          if taskMark ~= nil then
            local checked = (taskMark ~= " ") and " checked" or ""
            out[#out+1] = '<li class="task"><input type="checkbox" disabled' .. checked .. "> " .. inline(taskText)
          else
            out[#out+1] = "<li>" .. inline(content)
          end
          openLi[listDepth] = true
        else
          flushLists()
          out[#out+1] = "<p>" .. inline(line) .. "</p>"
        end
      end
    else
      flushBlocks(); inTable = false
      out[#out+1] = esc(line) .. "\n"
    end
  end
  flushBlocks()
  return table.concat(out, "")
end
