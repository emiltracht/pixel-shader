-- What the window in Aseprite (editor.lua) and the link to the web app
-- (link.lua) share: random ids, questions, and what to ask before writing.

return function(M)
  local SP = M.sprite
  local U = {}

  -- Secure random bytes from the system (never a fallback that isn't).
  function U.random(n)
    local f = io.open("/dev/urandom", "rb")
    if f then
      local s = f:read(n)
      f:close()
      if s and #s == n then return s end
    end
    if app.os.windows then
      local cmd = 'powershell -NoProfile -Command "$b=New-Object byte[] ' .. n ..
        ';[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b);[BitConverter]::ToString($b)"'
      local p = io.popen(cmd)
      if p then
        local hex = (p:read("a") or ""):gsub("[^%x]", "")
        p:close()
        if #hex == n * 2 then return (hex:gsub("..", function(h) return string.char(tonumber(h, 16)) end)) end
      end
    end
    error("no secure random source on this system")
  end

  -- Random bytes for the layers' ids, which only have to differ: reading the
  -- system's (above) makes Aseprite ask for permission.
  function U.loose(n)
    local t = {}
    for i = 1, n do t[i] = string.char(math.random(0, 255)) end
    return table.concat(t)
  end

  function U.hex(s) return (s:gsub(".", function(c) return string.format("%02x", c:byte()) end)) end

  function U.spriteOpen(sprite)
    for _, s in ipairs(app.sprites) do
      if s == sprite then return true end
    end
    return false
  end

  function U.ask(title, lines, buttons)
    if M.ask then return M.ask(lines, buttons) end -- tests
    local dlg = Dialog { title = title }
    for _, l in ipairs(lines) do dlg:label { text = l }:newrow() end
    local picked
    for i, b in ipairs(buttons) do
      dlg:button { id = "b" .. i, text = b, focus = i == 1, onclick = function() picked = i; dlg:close() end }
    end
    dlg:show { wait = true }
    return picked
  end

  -- Art painted on the still copies older exports put in Anim: only Source is
  -- read, so offer to move it there first. False when cancelled.
  function U.takeEdits(sprite)
    local edits = SP.stillEdits(sprite)
    if #edits == 0 then return true end
    local names = {}
    for i = 1, math.min(#edits, 4) do names[i] = edits[i].anim.name end
    local list = table.concat(names, ", ") .. (#edits > 4 and ", …" or "")
    local choice = U.ask("Pixel Shader", {
      "Some layers were painted on in Anim, not in Source (" .. list .. ").",
      "Pixel Shader reads your art from Source, and only animated layers get a copy now.",
      "Copy those changes into Source?",
    }, { "Copy into Source", "Leave Source as it is", "Cancel" })
    if choice == 1 then
      app.sprite = sprite
      app.transaction("Pixel Shader: copy edits into Source", function() SP.copyIntoSource(sprite, edits) end)
    end
    return choice == 1 or choice == 2
  end

  -- Whether to keep the animation already there as a hidden "(previous)":
  -- `keep`, or what's answered when it was painted on. Nil when cancelled.
  function U.keepPrevious(sprite, keep)
    local edited = SP.handEdits(sprite)
    if #edited == 0 or keep then return keep == true end
    local list = table.concat(edited, ", ", 1, math.min(#edited, 4)) .. (#edited > 4 and ", …" or "")
    local choice = U.ask("Pixel Shader", {
      "Animated layers were painted on since the last export (" .. list .. ").",
      "Replacing it loses those changes.",
    }, { "Replace", "Keep them, hidden, as (previous)", "Cancel" })
    if choice ~= 1 and choice ~= 2 then return nil end
    return choice == 2
  end

  return U
end
