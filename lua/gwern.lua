-- gwern.lua — clinical-but-warm dark minimal. Framing only; md.lua parses.
-- Footnotes: [^id] refs become superscript links; [^id]: text definitions
-- are collected and rendered as a footnotes section after the body.
if FORMAT == "code" or FORMAT == "json" then return '<pre class="code">' .. (esc and esc(SOURCE) or SOURCE) .. '</pre>' end
if FORMAT == "diff" then return '<pre class="diff">' .. esc(SOURCE) .. '</pre>' end
if FORMAT == "html" then return SOURCE end
local defs, order = {}, {}
local body = SOURCE:gsub("\n%[%^([^%]]+)%]:%s*([^\n]*)", function(id, text)
  if not defs[id] then order[#order+1] = id end
  defs[id] = text
  return ""
end)
local n = 0
body = body:gsub("%[%^([^%]]+)%]", function(id)
  if not defs[id] then return "[^" .. id .. "]" end
  n = n + 1
  return '<sup><a href="#fn-' .. id .. '" id="fnref-' .. id .. '">' .. n .. '</a></sup>'
end)
local html = render_md(body)
if n > 0 then
  local foot = '<section class="footnotes"><hr><ol>'
  for _, id in ipairs(order) do
    if defs[id] then foot = foot .. '<li id="fn-' .. id .. '">' .. inline(defs[id]) .. ' <a href="#fnref-' .. id .. '">↩</a></li>' end
  end
  html = html .. foot .. "</ol></section>"
end
return html
