-- A stand-in for Aseprite's windows, to test the editor headless: a Dialog
-- whose canvas draws into an image with the theme's own parts and font, and
-- timers that only tick when told. Runs inside Aseprite (`-b`).
return function(data)
  local real = app
  local W = { dialogs = {}, timers = {}, alerts = {} }

  -- ---- the theme ----------------------------------------------------------------
  local dir = data .. "/extensions/aseprite-theme/"
  local f = io.open(dir .. "theme.xml", "rb")
  local xml = f:read("a")
  f:close()
  local colours, parts = {}, {}
  for id, v in xml:gmatch('<color id="([%w_]+)" value="#(%x+)"') do
    colours[id] = Color { r = tonumber(v:sub(1, 2), 16), g = tonumber(v:sub(3, 4), 16), b = tonumber(v:sub(5, 6), 16) }
  end
  for tag in xml:gmatch("<part ([^>]+)/?>") do
    local p = {}
    for k, v in tag:gmatch('([%w_]+)="([^"]*)"') do p[k] = tonumber(v) or v end
    parts[p.id] = p
  end
  local sheet = Image { fromFile = dir .. "sheet.png" }
  local font = Image { fromFile = data .. "/fonts/aseprite_font.png" }
  local theme = { color = setmetatable({}, { __index = function(_, id)
    return colours[id] or error("the theme has no colour called " .. tostring(id))
  end }) }

  -- The font is a sheet of cells from the space on, between lines of one colour.
  local glyphs, edge = {}, font:getPixel(0, 0)
  do
    local x, y, code = 0, 0, 32
    while y < font.height and code < 256 do
      while x < font.width and font:getPixel(x, y) == edge do x = x + 1 end
      if x >= font.width then
        x, y = 0, y + 1
        -- Down to the next row of cells.
        while y < font.height and font:getPixel(1, y) == edge do y = y + 1 end
      else
        local w, h = 0, 0
        while x + w < font.width and font:getPixel(x + w, y) ~= edge do w = w + 1 end
        while y + h < font.height and font:getPixel(x, y + h) ~= edge do h = h + 1 end
        glyphs[code] = { x = x, y = y, w = w, h = h }
        code, x = code + 1, x + w
        local more = false
        for k = x, font.width - 1 do if font:getPixel(k, y) ~= edge then more = true break end end
        if not more then x, y = 0, y + h + 1 end
      end
    end
  end
  local tall = glyphs[65].h
  local function glyph(code) return glyphs[code] or glyphs[63] end

  local pieces = {}
  local function painter(img)
    local gc = { width = img.width, height = img.height }
    local clip = { 0, 0, img.width, img.height }
    local saved, path = {}, nil
    local function put(x, y, v)
      if x < clip[1] or y < clip[2] or x >= clip[3] or y >= clip[4] then return end
      local a = v >> 24
      if a == 0 then return end
      if a < 255 then
        local u = img:getPixel(x, y)
        local function mix(s) return (((v >> s) & 255) * a + ((u >> s) & 255) * (255 - a)) // 255 << s end
        v = 0xff000000 | mix(0) | mix(8) | mix(16)
      end
      img:drawPixel(x, y, v)
    end
    function gc:save() saved[#saved + 1] = { table.unpack(clip) } end
    function gc:restore() clip = table.remove(saved) end
    function gc:beginPath() path = nil end
    function gc:rect(r) path = r end
    function gc:clip()
      clip = { math.max(clip[1], path.x), math.max(clip[2], path.y), math.min(clip[3], path.x + path.width), math.min(clip[4], path.y + path.height) }
    end
    function gc:fillRect(r)
      assert(gc.color, "no colour to fill with")
      local v = gc.color.rgbaPixel
      local x0, y0 = math.max(r.x, clip[1]) // 1, math.max(r.y, clip[2]) // 1
      local x1, y1 = math.min(r.x + r.width, clip[3]) // 1, math.min(r.y + r.height, clip[4]) // 1
      if v >> 24 == 255 then
        if x1 > x0 and y1 > y0 then img:clear(Rectangle(x0, y0, x1 - x0, y1 - y0), v) end
        return
      end
      for y = math.max(r.y, clip[2]), math.min(r.y + r.height, clip[4]) - 1 do
        for x = math.max(r.x, clip[1]), math.min(r.x + r.width, clip[3]) - 1 do put(x, y, v) end
      end
    end
    function gc:measureText(s)
      local w = 0
      for _, c in utf8.codes(s) do w = w + (c == 0x2026 and 6 or glyph(c).w) end
      return Size(w, tall)
    end
    function gc:fillText(s, x, y)
      assert(math.type(x) == "integer" or x == x // 1, "text between pixels")
      x, y = x // 1, y // 1
      local v = gc.color.rgbaPixel
      for _, c in utf8.codes(s) do
        if c == 0x2026 then
          for i = 0, 2 do put(x + i * 2, y + 7, v) end
          x = x + 6
        else
          local g = glyph(c)
          for b = 0, g.h - 1 do for a = 0, g.w - 1 do
            local p = font:getPixel(g.x + a, g.y + b)
            if p >> 24 > 0 and p ~= edge then put(x + a, y + b, v) end
          end end
          x = x + g.w
        end
      end
    end
    -- `keep`: a name to remember the stretched piece by.
    local function blit(src, s, d, keep)
      if d.width <= 0 or d.height <= 0 then return end
      local piece = keep and pieces[keep]
      if not piece then
        piece = Image(src, Rectangle(s.x, s.y, s.width, s.height))
        if s.width ~= d.width or s.height ~= d.height then piece:resize(d.width, d.height) end
        if keep then pieces[keep] = piece end
      end
      local x0, y0 = math.max(d.x, clip[1]) // 1, math.max(d.y, clip[2]) // 1
      local x1, y1 = math.min(d.x + d.width, clip[3]) // 1, math.min(d.y + d.height, clip[4]) // 1
      if x1 <= x0 or y1 <= y0 then return end
      if x0 ~= d.x or y0 ~= d.y or x1 ~= d.x + d.width or y1 ~= d.y + d.height then
        piece = Image(piece, Rectangle(x0 - d.x, y0 - d.y, x1 - x0, y1 - y0))
      end
      img:drawImage(piece, Point(x0, y0))
    end
    function gc:drawImage(src, a, b)
      if type(a) == "number" then return blit(src, Rectangle(0, 0, src.width, src.height), Rectangle(a, b, src.width, src.height)) end
      blit(src, a, b)
    end
    function gc:drawThemeRect(id, r)
      local p = parts[id] or error("the theme has no part called " .. id)
      local sx, dx = { p.x, p.x + p.w1, p.x + p.w1 + p.w2 }, { r.x, r.x + p.w1, r.x + r.width - p.w3 }
      local sy, dy = { p.y, p.y + p.h1, p.y + p.h1 + p.h2 }, { r.y, r.y + p.h1, r.y + r.height - p.h3 }
      local sw, dw = { p.w1, p.w2, p.w3 }, { p.w1, r.width - p.w1 - p.w3, p.w3 }
      local sh, dh = { p.h1, p.h2, p.h3 }, { p.h1, r.height - p.h1 - p.h3, p.h3 }
      for j = 1, 3 do for i = 1, 3 do
        if dw[i] > 0 and dh[j] > 0 then blit(sheet, Rectangle(sx[i], sy[j], sw[i], sh[j]), Rectangle(dx[i], dy[j], dw[i], dh[j]), id .. i .. j .. "/" .. dw[i] .. "x" .. dh[j]) end
      end end
    end
    return gc
  end

  -- ---- windows --------------------------------------------------------------------
  function W.Dialog(o)
    local d = { data = {}, widgets = {}, title = type(o) == "table" and o.title or o, bounds = Rectangle(0, 0, 10, 10) }
    local on = type(o) == "table" and o or {}
    local function add(kind)
      d[kind] = function(self, w)
        w = w or {}
        w.kind = kind
        d.widgets[#d.widgets + 1] = w
        if w.id then
          d.widgets[w.id] = w
          if kind == "color" then d.data[w.id] = w.color
          elseif kind == "check" or kind == "radio" then d.data[w.id] = w.selected
          else d.data[w.id] = w.text end
        end
        return self
      end
    end
    for _, k in ipairs { "canvas", "button", "check", "radio", "label", "entry", "number", "color", "separator", "newrow", "slider", "combobox" } do add(k) end
    function d.modify(_, o)
      if o.id == "view" then d.cursor = assert(o.mouseCursor, "no such cursor") end
    end
    function d.repaint() d.dirty = true end
    function d.close()
      if not d.open then return end
      d.open = false
      if on.onclose then on.onclose() end
    end
    function d.show(_, s)
      d.open = true
      W.dialogs[#W.dialogs + 1] = d
      if not s or s.wait ~= false then
        assert(W.answer, "a window waits for an answer: " .. tostring(d.title))
        W.answer(d)
        d.open = false
      end
      return d
    end
    -- What the canvas shows, `w`×`h`.
    function d.picture(w, h)
      local c = d.widgets.view
      local img = Image(w or c.width, h or c.height, ColorMode.RGB)
      c.onpaint { context = painter(img) }
      d.dirty = false
      return img
    end
    -- What was drawn under a name (the topmost), or nil.
    function d.find(name)
      local items = d.widgets.view.items()
      for i = #items, 1, -1 do if items[i].name == name then return items[i] end end
    end
    -- The mouse pressed at the first of `points` ({ x, y } each), moved along them and let go. `keys`: { button, altKey… }.
    function d.drag(points, keys)
      local c = d.widgets.view
      local function ev(p)
        local e = { x = p[1], y = p[2], button = MouseButton.LEFT }
        for k, v in pairs(keys or {}) do e[k] = v end
        return e
      end
      c.onmousemove(ev(points[1]))
      c.onmousedown(ev(points[1]))
      for i = 2, #points do c.onmousemove(ev(points[i])) end
      c.onmouseup(ev(points[#points]))
    end
    function d.press(x, y, button) d.drag({ { x, y } }, { button = button }) end
    -- Clicks what's drawn under a name, `dx` pixels in or in its middle.
    function d.click(name, dx, button)
      if d.dirty then d.picture() end
      local h = assert(d.find(name), "nothing here is called " .. name)
      d.press(h.x + (dx or h.w // 2), h.y + h.h // 2, button)
    end
    function d.key(code, mods)
      local ev = { code = code }
      for k, v in pairs(mods or {}) do ev[k] = v end
      function ev.stopPropagation() ev.used = true end
      d.widgets.view.onkeydown(ev)
      if d.widgets.view.onkeyup then d.widgets.view.onkeyup(ev) end
      return ev.used == true
    end
    return d
  end
  function W.Timer(o)
    local t = { isRunning = false, interval = o.interval }
    function t.start() t.isRunning = true end
    function t.stop() t.isRunning = false end
    t.tick = o.ontick
    W.timers[#W.timers + 1] = t
    return t
  end

  app = setmetatable({ theme = theme, alert = function(a) W.alerts[#W.alerts + 1] = a end }, {
    __index = function(_, k) return real[k] end, __newindex = function(_, k, v) real[k] = v end,
  })
  Dialog, Timer = W.Dialog, W.Timer
  return W
end
