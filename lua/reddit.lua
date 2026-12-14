-- reddit.lua — threaded compact framing. Framing only; md.lua parses.
if FORMAT == "code" or FORMAT == "json" then return '<pre class="code">' .. (esc and esc(SOURCE) or SOURCE) .. '</pre>' end
if FORMAT == "diff" then return '<pre class="diff">' .. esc(SOURCE) .. '</pre>' end
if FORMAT == "html" then return SOURCE end
return '<div class="compact"><div class="virgin">&#9650;</div><div class="thread">' .. render_md(SOURCE) .. '</div></div>'
