-- Controls drawn on a dialog's canvas with the parts and colours of
-- Aseprite's own theme. Everything is drawn anew on each paint; what can be
-- clicked is noted as it's drawn (`hot`), for the mouse to find.

return function(icons)
  local UI = {}

  UI.ROW = 14

  -- Small icons, drawn in the colour of the text around them.
  local ICONS = {
    play = { "#....", "###..", "#####", "###..", "#...." },
    pause = { "##.##", "##.##", "##.##", "##.##", "##.##" },
    plus = { "..#..", "..#..", "#####", "..#..", "..#.." },
    up = { "..#..", ".###.", "#####", "..#..", "..#.." },
    down = { "..#..", "..#..", "#####", ".###.", "..#.." },
    cross = { "#...#", ".#.#.", "..#..", ".#.#.", "#...#" },
    dice = { "#######", "#.....#", "#.#.#.#", "#.....#", "#.#.#.#", "#.....#", "#######" },
    undo = { "..#....", ".##....", "######.", ".##...#", "..#...#", "......#", "...###." },
    redo = { "....#..", "....##.", ".######", "#...##.", "#...#..", "#......", ".###..." },
    eye = { "..###..", ".#...#.", "#..#..#", ".#...#.", "..###.." },
    shut = { ".......", "#.....#", ".#####.", "#..#..#", "......." },
    open = { "#######", ".#####.", "..###..", "...#..." },
    dot = { ".##.", "####", "####", ".##." },
    folded = { "#...", "##..", "###.", "####", "###.", "##..", "#..." },
    minus = { "#####" },
    prev = { "..#.#", ".##.#", "###.#", ".##.#", "..#.#" },
    next = { "#.#..", "#.##.", "#.###", "#.##.", "#.#.." },
    key = { "..#..", ".###.", "#####", ".###.", "..#.." },
    nokey = { "..#..", ".#.#.", "#...#", ".#.#.", "..#.." },
    copy = { "#####..", "#...#..", "#.#####", "#.#...#", "###...#", "..#...#", "..#####" },
    more = { "#.#.#" },
    solo = { "..###..", ".#...#.", "#..#..#", "#.###.#", "#..#..#", ".#...#.", "..###.." },
    one = { "#######", "#.....#", "#######", ".......", "...#...", "..###..", "...#..." },
    fit = { "##...##", "#.....#", ".......", ".......", ".......", "#.....#", "##...##" },
    compare = { "#######", "###...#", "###...#", "###...#", "###...#", "###...#", "#######" },
    pieces = { "###.###", "###.###", "###.###", ".......", "###.###", "###.###", "###.###" },
    mask = { "#.#.#.#", ".#...#.", "#..#..#", "..###..", "#..#..#", ".#...#.", "#.#.#.#" },
    picker = { ".......##", "......###", "....#.##.", ".....##..", "....#.##.", "...#.#...", "..#.#....", ".#.#.....", "##......." },
    handle = { "..#####..", ".#.....#.", "#.......#", "#...#...#", "#..###..#", "#...#...#", "#.......#", ".#.....#.", "..#####.." },
    handleBack = { "..#######..", ".#########.", "###########", "###########", "###########", "###########", "###########", "###########", "###########", ".#########.", "..#######.." },
    select = { "#......", "##.....", "###....", "####...", "#####..", "######.", "###....", "#..##..", "...##.." },
    brush = { ".......##", "......###", ".....###.", "....###..", "..#.##...", ".###.....", ".###.....", "###......", "#........" },
    eraser = { ".....##..", "....####.", "...######", "..#.####.", ".#...##..", "#.....#..", "#....#...", ".#..#....", "..##....." },
    wand = { ".....#...", "...#.#.#.", "....#.#..", "..##...##", "....#.#..", "...#.#.#.", "..#..#...", ".#.......", "#........" },
    box = { "##.##.##.", "#.......#", "........#", "#........", "#.......#", "........#", "#........", "#.......#", ".##.##.##" },
    lasso = { "...####..", ".##....#.", "#.......#", "#.......#", ".#.....#.", "..#####..", ".#.#.....", "..##.....", "....##..." },
    marks = { "####.....", "#..#.##..", "#..##..#.", "#...#...#", "#...#...#", ".#..#...#", "..##.#..#", "......##.", "........." },
    hand = { "...#.#...", "..#.#.#..", "..#.#.##.", "..#.#.#.#", "#.#.....#", "##......#", ".#......#", "..#....#.", "...####.." },
  }

  local images = {}
  local function key(c) return c.rgbaPixel end

  -- An image from rows of "#" and ".", in colour `c`.
  local function glyph(name, rows, c)
    local k = name .. ":" .. key(c)
    local img = images[k]
    if not img then
      img = Image(#rows[1], #rows, ColorMode.RGB)
      for y, row in ipairs(rows) do
        for x = 1, #row do if row:sub(x, x) == "#" then img:drawPixel(x - 1, y - 1, key(c)) end end
      end
      images[k] = img
    end
    return img
  end

  -- A mode's icon: the drawn one (icons.lua, made by the build), or its
  -- built-in rows. One drawn in a single colour takes the text's.
  local drawn = {}
  function UI.modeIcon(id, rows, c)
    local d = drawn[id]
    if d == nil then
      d = false
      local icon = icons[id]
      if icon then
        local img = Image(icon.w, icon.h, ColorMode.RGB)
        img.bytes = icon.rgba:gsub("%x%x", function(h) return string.char(tonumber(h, 16)) end)
        local one, single = nil, true
        for it in img:pixels() do
          local v = it()
          if v >> 24 > 0 then
            if not one then one = v & 0xffffff elseif v & 0xffffff ~= one then single = false break end
          end
        end
        d = { img = img, single = single }
      end
      drawn[id] = d
    end
    if not d then return glyph("mode " .. id, rows, c) end
    if not d.single then return d.img end
    local k = "mode " .. id .. ":" .. key(c)
    if not images[k] then
      local img, rgb = d.img:clone(), key(c) & 0xffffff
      for it in img:pixels() do
        local v = it()
        it(v >> 24 > 0 and (v & 0xff000000) | rgb or 0)
      end
      images[k] = img
    end
    return images[k]
  end

  -- What one paint draws with. `mouse`: { x, y, down } or nil; `hot`: filled with what's drawn.
  function UI.painter(gc, mouse)
    local P = { gc = gc, hot = {}, w = gc.width, h = gc.height }
    local theme = app.theme.color
    local known = {}
    local clip

    function P.colour(id)
      if not known[id] then known[id] = theme[id] end
      return known[id]
    end
    function P.inside(x, y, w, h)
      if not mouse or mouse.x < x or mouse.y < y or mouse.x >= x + w or mouse.y >= y + h then return false end
      return not clip or (mouse.x >= clip.x and mouse.y >= clip.y and mouse.x < clip.x + clip.w and mouse.y < clip.y + clip.h)
    end
    -- Something for the mouse, over what was drawn before it: { click, drag(x, y), wheel(by, ev), double, hint, cursor,
    -- press(ev): any button, answers { move(x, y, ev), up(ev) } to follow the drag }. Tests find it by `name`.
    function P.on(x, y, w, h, item)
      if clip then
        local x1, y1 = math.min(x + w, clip.x + clip.w), math.min(y + h, clip.y + clip.h)
        x, y = math.max(x, clip.x), math.max(y, clip.y)
        w, h = x1 - x, y1 - y
        if w <= 0 or h <= 0 then return item end
      end
      item.x, item.y, item.w, item.h = x, y, w, h
      P.hot[#P.hot + 1] = item
      return item
    end
    function P.clip(x, y, w, h, fn)
      gc:save()
      gc:beginPath()
      gc:rect(Rectangle(x, y, w, h))
      gc:clip()
      clip = { x = x, y = y, w = w, h = h }
      fn()
      clip = nil
      gc:restore()
    end
    function P.fill(x, y, w, h, c)
      gc.color = type(c) == "string" and P.colour(c) or c
      gc:fillRect(Rectangle(x, y, w, h))
    end
    function P.part(id, x, y, w, h) gc:drawThemeRect(id, Rectangle(x, y, w, h)) end
    function P.width(s) return gc:measureText(s).width end
    -- Text cut to `w` pixels with an ellipsis.
    function P.fit(s, w)
      if P.width(s) <= w then return s end
      local ends = {}
      for i in utf8.codes(s) do ends[#ends + 1] = i - 1 end
      local lo, hi = 0, #ends
      while lo < hi do
        local mid = (lo + hi + 1) // 2
        if P.width(s:sub(1, ends[mid]) .. "…") <= w then lo = mid else hi = mid - 1 end
      end
      return lo == 0 and "" or s:sub(1, ends[lo]) .. "…"
    end
    function P.text(s, x, y, c, w)
      if w then s = P.fit(s, w) end
      gc.color = type(c) == "string" and P.colour(c) or c or P.colour("text")
      gc:fillText(s, x, y)
    end
    -- Text in lines no wider than `w`.
    function P.wrap(s, w)
      local lines, line = {}, ""
      for word in s:gmatch("%S+") do
        local more = line == "" and word or line .. " " .. word
        if line ~= "" and P.width(more) > w then
          lines[#lines + 1] = line
          line = word
        else line = more end
      end
      if line ~= "" then lines[#lines + 1] = line end
      return lines
    end
    function P.image(img, x, y) gc:drawImage(img, x, y) end
    function P.icon(name, x, y, c) P.image(glyph(name, ICONS[name], type(c) == "string" and P.colour(c) or c or P.colour("text")), x, y) end

    -- A button: `o` = { text, icon, image, on (pressed in), off (disabled), click or press, hint, left (aligned), open (a list's arrow), h }.
    function P.button(x, y, w, o)
      local h = o.h or UI.ROW
      local over = not o.off and (o.click or o.press) and P.inside(x, y, w, h)
      local down = o.on or (over and mouse.down)
      P.part(down and "buttonset_item_pushed" or over and "buttonset_item_hot" or "buttonset_item_normal", x, y, w, h)
      local c = o.off and "disabled" or down and "button_selected_text" or over and "button_hot_text" or "button_normal_text"
      local room = w - 8 - (o.open and 10 or 0)
      if o.icon then
        local rows = ICONS[o.icon]
        P.icon(o.icon, o.text and x + 5 or x + (w - #rows[1]) // 2, y + (h - 1 - #rows) // 2, c)
        if o.text then P.text(o.text, x + 8 + #rows[1], y + 3, c, room - #rows[1] - 3) end
      elseif o.text then
        local dx = 4
        if o.image then
          local img = o.image(P.colour(c))
          P.image(img, x + 3, y + (h - 1 - img.height) // 2)
          dx = dx + img.width + 1
        end
        local s = P.fit(o.text, room - dx + 4)
        P.text(s, o.left and x + dx or x + (w - P.width(s)) // 2, y + 3, c)
      end
      if o.open then P.icon("open", x + w - 11, y + 5, c) end
      P.on(x, y, w, h, { name = o.name or o.text or o.icon, click = not o.off and o.click or nil, press = not o.off and o.press or nil, hint = o.hint })
    end

    -- A slider: `o` = { at, steps, text, set(at), start, off, focused, focus(), hint }.
    function P.slider(x, y, w, o)
      local h = UI.ROW
      local at = math.max(0, math.min(o.steps, o.at))
      local full = math.floor(w * at / math.max(1, o.steps) + 0.5)
      local f = o.focused and "_focused" or ""
      P.part("mini_slider_empty" .. f, x, y, w, h)
      local s = P.fit(o.text, w - 6)
      local tx = x + (w - P.width(s)) // 2
      P.text(s, tx, y + 3, o.off and "disabled" or "slider_empty_text")
      if full > 0 and not o.off then
        gc:save()
        gc:beginPath()
        local cx, cy, cw, ch = x, y, full, h
        if clip then
          local y1 = math.min(cy + ch, clip.y + clip.h)
          cy = math.max(cy, clip.y)
          ch = math.max(0, y1 - cy)
        end
        gc:rect(Rectangle(cx, cy, cw, ch))
        gc:clip()
        P.part("mini_slider_full" .. f, x, y, w, h)
        P.text(s, tx, y + 3, "slider_full_text")
        gc:restore()
      end
      if o.off then return P.on(x, y, w, h, { name = o.name, hint = o.hint }) end
      local function to(mx) o.set(math.max(0, math.min(o.steps, math.floor((mx - x) / w * o.steps + 0.5)))) end
      P.on(x, y, w, h, {
        name = o.name, drag = to, hint = o.hint, focus = o.focus,
        double = o.start and function() o.set(o.start) end,
      })
    end

    -- Buttons side by side, one pressed in, in as many rows as they need.
    -- Returns the height. `options` = { { value, label } }.
    function P.choice(x, y, w, options, value, set, hint, off, name)
      local need, widest = 0, 0
      for _, op in ipairs(options) do
        local n = P.width(op.label) + 8
        need, widest = need + n, math.max(widest, n)
      end
      local rows = { options }
      if need > w then
        local across = math.max(1, math.min(#options, w // widest))
        rows = {}
        for i, op in ipairs(options) do
          if (i - 1) % across == 0 then rows[#rows + 1] = {} end
          table.insert(rows[#rows], op)
        end
      end
      for r, row in ipairs(rows) do
        local across = #rows > 1 and #rows[1] or #row
        -- Evenly, unless a name needs more than its share: then what's over is shared.
        local even = #rows > 1 or widest <= w // #row
        local x1 = x
        for i, op in ipairs(row) do
          local x0 = x1
          if even then x1 = x + i * w // across
          elseif i == #row then x1 = x + w
          else x1 = x0 + P.width(op.label) + 8 + (w - need) // #row end
          P.button(x0, y + (r - 1) * (UI.ROW - 1), x1 - x0, {
            name = name and name .. " " .. op.label, text = op.label, on = op.value == value, off = off, hint = hint, click = function() set(op.value) end,
          })
        end
      end
      return #rows * (UI.ROW - 1) + 1
    end

    -- A list in a sunken box: `rows` = { { draw(x, y, w, colour), on, click, double, hint, name, h } }, scrolled by `scroll.at`.
    -- `click`: for the room below them.
    function P.list(x, y, w, h, rows, rowH, scroll, click)
      P.part("sunken_normal", x, y, w, h)
      local ix, iy, iw, ih = x + 3, y + 3, w - 6, h - 6
      P.fill(ix, iy, iw, ih, "listitem_normal_face")
      local total = 0
      for _, r in ipairs(rows) do total = total + (r.h or rowH) end
      scroll.at = math.max(0, math.min(scroll.at, total - ih))
      local bar = total > ih and 4 or 0
      P.on(ix, iy, iw, ih, { name = click and "below the list", click = click, wheel = function(d) scroll.at = scroll.at + d * rowH end })
      P.clip(ix, iy, iw, ih, function()
        local ry = iy - scroll.at
        for _, r in ipairs(rows) do
          local rh = r.h or rowH
          if ry + rh > iy and ry < iy + ih then
            if r.on then P.fill(ix, ry, iw - bar, rh, "listitem_selected_face") end
            P.on(ix, ry, iw - bar, rh, { name = r.name, click = r.click, double = r.double, hint = r.hint, row = r })
            r.draw(ix, ry, iw - bar, r.on and "listitem_selected_text" or "listitem_normal_text")
          end
          ry = ry + rh
        end
      end)
      P.scrollbar(ix + iw - 3, iy, ih, total, scroll)
    end

    function P.scrollbar(x, y, h, total, scroll)
      if total <= h then return end
      local size = math.max(8, h * h // total)
      local at = (h - size) * scroll.at // math.max(1, total - h)
      P.fill(x, y, 3, h, "face")
      P.fill(x, y + at, 3, size, "disabled")
      local grab
      P.on(x - 2, y, 6, h, { drag = function(_, my)
        grab = grab or (my >= y + at and my < y + at + size and my - y - at or size // 2)
        scroll.at = math.max(0, math.min(total - h, (my - y - grab) * (total - h) // math.max(1, h - size)))
      end })
    end

    -- A note by the pointer, over everything else.
    function P.tip(s, x, y)
      local lines = P.wrap(s, math.min(230, P.w - 16))
      local w = 0
      for _, l in ipairs(lines) do w = math.max(w, P.width(l)) end
      w = w + 8
      local h = #lines * 10 + 6
      x = math.max(2, math.min(x, P.w - w - 2))
      if y + 14 + h > P.h then y = math.max(2, y - h - 6) else y = y + 14 end
      P.fill(x - 1, y - 1, w + 2, h + 2, "popup_window_border")
      P.fill(x, y, w, h, "tooltip_face")
      for i, l in ipairs(lines) do P.text(l, x + 4, y + 4 + (i - 1) * 10, "tooltip_text") end
    end

    return P
  end

  -- What's under the pointer that has `what` (or any of several), the topmost.
  function UI.find(hot, x, y, what, ...)
    for i = #hot, 1, -1 do
      local h = hot[i]
      if x >= h.x and y >= h.y and x < h.x + h.w and y < h.y + h.h then
        if h[what] then return h end
        for _, other in ipairs { ... } do if h[other] then return h end end
      end
    end
  end

  -- The mouse of a canvas: returns the handlers for `dlg:canvas`. `hot()` is
  -- what the last paint drew; `changed()` paints again.
  function UI.mouse(hot, changed)
    local M = { x = -1, y = -1, down = false }
    local held, pressed, tipTimer
    local function under(...) return UI.find(hot(), M.x, M.y, ...) end
    local function untip()
      M.tip = nil
      if tipTimer then tipTimer:stop() end
    end
    function M.stop() untip() end
    local function hint()
      local h = under("hint")
      return h and h.hint ~= "" and h.hint or nil
    end
    function M.cursor()
      local h = under("cursor", "click", "drag", "press")
      return h and h.cursor or "ARROW"
    end
    function M.move(ev)
      M.x, M.y = ev.x, ev.y
      if held then
        if held.move then held.move(ev.x, ev.y, ev) end
        return changed()
      end
      untip()
      if hint() then
        tipTimer = tipTimer or Timer { interval = 0.6, ontick = function()
          tipTimer:stop()
          M.tip = not M.down and hint() or nil
          if M.tip then changed() end
        end }
        tipTimer:start()
      end
      changed()
    end
    function M.press(ev)
      if held then return end
      untip()
      M.x, M.y = ev.x, ev.y
      local top = under("press", "drag", "click")
      if not top then return end
      if top.press then
        M.down = true
        held = top.press(ev)
      elseif ev.button and ev.button ~= MouseButton.LEFT then
        -- The right button puts a slider back where it starts.
        if ev.button == MouseButton.RIGHT and top.drag and top.double then top.double() end
      elseif top.drag then
        M.down = true
        if top.focus then top.focus() end
        held = { move = top.drag }
        top.drag(ev.x, ev.y)
      else
        M.down, pressed = true, top
      end
      changed()
    end
    function M.release(ev)
      M.x, M.y, M.down = ev.x, ev.y, false
      local h, p = held, pressed
      held, pressed = nil, nil
      if h and h.up then h.up(ev) end
      if p then
        -- Let go on what was pressed, or it isn't a click.
        local now = under("press", "drag", "click")
        if now and now.click and now.x == p.x and now.y == p.y then now.click(ev) end
      end
      changed()
    end
    -- (The second press of a double click comes as this alone.)
    function M.twice(ev)
      M.x, M.y = ev.x, ev.y
      local h = under("double", "press", "drag", "click")
      if h and h.double then
        h.double()
        changed()
      else M.press(ev) end
    end
    function M.wheel(ev)
      untip()
      local h = UI.find(hot(), ev.x, ev.y, "wheel")
      if h then h.wheel(ev.deltaY or 0, ev) changed() end
    end
    return M
  end

  return UI
end
