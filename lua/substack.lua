-- substack.lua — long-form serif essay voice. Framing only; md.lua parses.
if FORMAT == "code" or FORMAT == "json" then return '<pre class="code">' .. (esc and esc(SOURCE) or SOURCE) .. '</pre>' end
if FORMAT == "diff" then return '<pre class="diff">' .. esc(SOURCE) .. '</pre>' end
if FORMAT == "html" then return SOURCE end
return '<article class="essay"><p class="lede">' .. render_md(SOURCE) .. '</p></article>'
