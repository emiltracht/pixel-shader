-- The picture in the window: the animation playing, zoomed and panned, and
-- the tools that draw on it. What a tool draws is a stroke (src/native/paint.ts):
-- it shows at once, and changes the zone when the button is let go.

return function(M)
  local UI = M.ui

  local TOOLS = {
    { id = "select", key = "KeyV", hint = "Select (V): click a zone in the picture. Hold Cmd or Ctrl to pick a layer." },
    { id = "brush", key = "KeyB", hint = "Paint the zone (B). The right button or Alt erases." },
    { id = "eraser", key = "KeyE", hint = "Erase from the zone (E)." },
    { id = "wand", key = "KeyW", hint = "Magic wand (W): an object or a colour. Drag to pick more." },
    { id = "box", key = "KeyM", hint = "Rectangle (M)." },
    { id = "lasso", key = "KeyQ", hint = "Lasso (Q): draw around an area." },
    { id = "marks", key = "KeyK", hint = "Mark by hand (K): the pieces it splits into, or the tree, ground or ledges it uses." },
    { id = "hand", key = "KeyH", hint = "Move the picture (H, or hold Space, or the middle button)." },
  }
  local PAINTS = { brush = true, eraser = true, wand = true, box = true, lasso = true, marks = true }
  local SIZED = { brush = true, eraser = true, marks = true }

  -- `E`: what the window lends (see editor.lua).
  return function(E)
    local api, rt, S = E.api, E.rt, E.S
    local prefs = E.prefs
    local C = { tool = "select", masks = false, pieces = false, compare = false }
    local size = math.max(1, math.min(64, prefs.brush or 6))
    local wand = { object = prefs.wandObject ~= false, auto = prefs.wandAuto ~= false, reach = prefs.wandReach or 60, colour = prefs.wandColour or 24, touching = prefs.wandTouching ~= false }

    local zoom, panX, panY = nil, 0, 0
    -- Where the picture is, from the last paint: its corner, the zoom, the view.
    local dx, dy, z = 0, 0, 1
    local vx, vy, vw, vh = 0, 0, 1, 1
    local tall = 1 -- the view's height with nothing under it: the picture stays put when lanes come and go
    local fits = 1
    local wheel = 0
    local held -- the drag going on: "stroke", "box", "lasso", "pan", "guide"
    local space = false -- held down, to pan; "used" once it did
    local cursor -- the pixel under the pointer
    local over = {} -- what's drawn over the art, until something it shows changes
    local lines = {} -- outlines of zones
    local guide, guideFor -- the selected zone's handles, and what they were asked for
    local aim -- what the wand would pick at the pointer
    local box, points

    local function art() return S.doc.image.w, S.doc.image.h end
    local function toArt(x, y) return math.floor((x - dx) / z), math.floor((y - dy) / z) end
    local function inside(x, y)
      local w, h = art()
      return x >= 0 and y >= 0 and x < w and y < h
    end
    local function coloured(v) return Color { red = v & 255, green = v >> 8 & 255, blue = v >> 16 & 255, alpha = v >> 24 } end
    local function picture(typed)
      local w, h = art()
      local img = Image(w, h, ColorMode.RGB)
      img.bytes = rt.bytesOf(typed)
      return img
    end

    function C.setTool(id)
      if C.tool == id then return end
      C.tool, C.picking, C.slot, aim = id, nil, nil, nil
      E.repaint()
    end
    -- The eyedropper: a colour for the zone, or shapes for it to scatter. It
    -- picks for the zone it was taken up for, then gives back the tool before it.
    local pickFor, toolWas = nil, "select"
    local function selected() return S.doc.activeLayer .. " " .. tostring(S.zone) end
    function C.endPick() if C.tool == "picker" then C.setTool(toolWas) end end
    function C.pick(what, slot)
      if C.tool == "picker" and C.picking == what and C.slot == slot then return C.endPick() end
      if C.tool ~= "picker" then toolWas = C.tool end
      pickFor = selected()
      C.tool, C.picking, C.slot, aim = "picker", what, slot, nil
      E.repaint()
    end
    -- What's selected may have changed.
    function C.looked() if pickFor ~= selected() then C.endPick() end end
    function C.painting() return PAINTS[C.tool] == true end
    function C.setSize(n)
      size = math.max(1, math.min(64, n))
      prefs.brush = size
    end

    -- ---- zoom ---------------------------------------------------------------------
    local function zoomTo(to, mx, my)
      local w, h = art()
      local px, py = (mx - dx) / z, (my - dy) / z
      zoom = to > fits and to or nil
      to = zoom or fits
      panX = math.floor(mx - px * to - (vx + (vw - w * to) // 2))
      panY = math.floor(my - py * to - (vy + (tall - h * to) // 2))
    end
    function C.zoomBy(step, mx, my)
      local all, at = {}, 1
      for _, n in ipairs { fits, 0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32 } do if n >= fits then all[#all + 1] = n end end
      table.sort(all)
      for i = #all, 2, -1 do if all[i] == all[i - 1] then table.remove(all, i) end end
      for i, n in ipairs(all) do if n <= z then at = i end end
      local to = all[math.max(1, math.min(#all, at + step))]
      if to ~= z then zoomTo(to, mx or vx + vw // 2, my or vy + vh // 2) end
    end
    function C.fit() zoom, panX, panY = nil, 0, 0 E.repaint() end
    function C.pinch(by)
      wheel = wheel + by * 4
      local n = wheel > 0 and wheel // 1 or -(-wheel // 1)
      if n ~= 0 then
        wheel = wheel - n
        C.zoomBy(math.tointeger(n) or 0, E.mouse().x, E.mouse().y)
        E.repaint()
      end
    end

    -- ---- what's drawn over the art -----------------------------------------------------
    local function overlayKey()
      local info = E.view().info
      local marking = C.tool == "marks"
      local split = marking or C.pieces
      if not (C.painting() or C.masks or C.pieces) then return nil end
      local of = table.concat({ S.doc.activeLayer, info and info.id or 0, split and "p" or "m", marking and "k" or "" }, " ")
      return of .. " " .. E.rev(), split and info ~= nil, marking, of
    end
    local function cover(img)
      -- What a stroke under way has covered so far.
      local s = S.stroke
      if s then
        local c, w = api.strokeColour(S), art()
        for p = 0, s.on.length - 1 do if s.on[p] == 1 then img:drawPixel(p % w, p // w, c) end end
      end
      return img
    end
    -- How a zone is split is the engine's work (see `C.aid`): until that's
    -- there it's the picture from before, or just the area.
    local function overlay()
      local k, split, marking, of = overlayKey()
      if not k then over = {} return nil end
      if over.key ~= k and not (split and over.of == of) then
        local info = E.view().info
        over = { key = not split and k or nil, of = of, img = cover(picture(api.tint(S, info and info.id or nil, true, marking))) }
      end
      return over.img
    end
    local function outlineOf(id, layer)
      layer = layer or S.doc.activeLayer
      local k = table.concat({ layer, layer == S.doc.activeLayer and S.version or S.doc.others[layer].version, id }, " ")
      if not lines[k] then
        local n = 0
        for _ in pairs(lines) do n = n + 1 end
        if n > 8 then lines = {} end
        lines[k] = rt.list(api.outline(S, id, layer))
      end
      return lines[k]
    end

    -- Runs of pixel edges from (ox, oy) in the art, dark under light so they show on anything.
    local function drawRuns(P, runs, ox, oy, colour)
      local dark = Color { r = 0, g = 0, b = 0, a = 160 }
      for pass = 1, 2 do
        local c = pass == 1 and dark or colour
        local off = pass == 1 and 1 or 0
        for i = 1, #runs, 4 do
          local x, y = math.floor(dx + (runs[i] + ox) * z), math.floor(dy + (runs[i + 1] + oy) * z)
          local n = math.max(1, math.floor(runs[i + 2] * z)) + 1
          local w, h = n, 1
          if runs[i + 3] == 1 then w, h = 1, n end
          if x < vx + vw and y < vy + vh and x + w > vx and y + h > vy then P.fill(x + off, y + off, w, h, c) end
        end
      end
    end
    -- The same as a dashed line, light on dark: for the selected zone.
    local function dashes(fill, runs)
      local dark, light = 0xff000000, 0xffffffff
      for i = 1, #runs, 4 do
        local x, y = math.floor(dx + runs[i] * z), math.floor(dy + runs[i + 1] * z)
        local n = math.max(1, math.floor(runs[i + 2] * z)) + 1
        local down = runs[i + 3] == 1
        if x < vx + vw and y < vy + vh and x + (down and 1 or n) > vx and y + (down and n or 1) > vy then
          fill(x, y, down and 1 or n, down and n or 1, dark)
          for a = -((x + y) % 8), n - 1, 8 do
            local from, to = math.max(0, a), math.min(n, a + 4)
            if to > from then
              if down then fill(x, y + from, 1, to - from, light) else fill(x + from, y, to - from, 1, light) end
            end
          end
        end
      end
    end
    -- An outline has thousands of dashes and is painted with every frame, so
    -- one that stays where it is becomes a picture.
    local dashed = {}
    local function drawDashes(P, runs)
      if vw < 1 or vh < 1 then return end
      local at = table.concat({ dx, dy, z, vx, vy, vw, vh }, " ")
      if dashed.runs ~= runs or dashed.at ~= at then
        dashed = { runs = runs, at = at }
        local black, white = Color { r = 0, g = 0, b = 0 }, Color { r = 255, g = 255, b = 255 }
        dashes(function(x, y, w, h, c) P.fill(x, y, w, h, c == 0xffffffff and white or black) end, runs)
        return
      end
      if not dashed.img then
        local img = Image(vw, vh, ColorMode.RGB)
        dashes(function(x, y, w, h, c)
          for v = math.max(0, y - vy), math.min(vh, y - vy + h) - 1 do
            for u = math.max(0, x - vx), math.min(vw, x - vx + w) - 1 do img:drawPixel(u, v, c) end
          end
        end, runs)
        dashed.img = img
      end
      P.gc:drawImage(dashed.img, Rectangle(0, 0, vw, vh), Rectangle(vx, vy, vw, vh))
    end
    -- A dotted line between two places on the screen.
    local function dots(P, x0, y0, x1, y1, step, c)
      local n = math.max(1, math.floor(math.max(math.abs(x1 - x0), math.abs(y1 - y0)) / step))
      local dark = Color { r = 0, g = 0, b = 0, a = 160 }
      for i = 0, n do
        local x, y = math.floor(x0 + (x1 - x0) * i / n), math.floor(y0 + (y1 - y0) * i / n)
        if x >= vx and y >= vy and x < vx + vw and y < vy + vh then
          P.fill(x, y + 1, 1, 1, dark)
          P.fill(x, y, 1, 1, c)
        end
      end
    end

    -- ---- strokes ----------------------------------------------------------------------
    local function show(fresh)
      local img = overlay()
      if not img then return end
      local c, w = api.strokeColour(S), art()
      for i = 0, fresh.length - 1 do
        local p = fresh[i]
        img:drawPixel(p % w, p // w, c)
      end
    end
    local function begin(erase, more)
      local info = E.view().info
      if not info then
        E.say(S.doc.zones.length > 0 and "Pick what to paint in the list first, or add something new." or "Add an animation first, then paint where it goes.")
        return false
      end
      if C.tool == "marks" and not E.view().marks then
        E.say(info.label .. " moves the zone as a whole, so there's nothing to mark.")
        return false
      end
      return api.beginStroke(S, info.id, C.tool == "marks" and "marks" or "area", erase, more)
    end
    -- Gives the zone the stroke once the engine is free. Another may have begun by then.
    local function finish()
      local mine = S.stroke
      S.stroke = nil
      if not mine then return end
      E.change(nil, function()
        local other = S.stroke
        S.stroke = mine
        local did = api.endStroke(S)
        S.stroke = other
        if not did then over = {} return "still" end
      end)
    end
    local function aimAt(x, y, flip)
      local touching = wand.touching ~= (flip == true)
      local k = table.concat({ x, y, tostring(wand.object), wand.auto and -1 or wand.reach, wand.colour, tostring(touching), S.doc.activeLayer, E.artRev(), S.doc.art and E.at() or 0 }, " ")
      if aim and aim.key == k then return aim end
      local f = E.at()
      aim = { key = k, run = rt.start(function()
        if wand.object then return api.wand(S, x, y, f, true, wand.auto and -1 or wand.reach, true) end
        return api.wand(S, x, y, f, false, wand.colour, touching)
      end) }
      return aim
    end
    local function aimed(a, seconds)
      if a.run then
        local state, r = a.run(seconds)
        if state == "more" then return nil end
        a.run, a.pixels = nil, state == "done" and r or rt.array {}
      end
      return a.pixels
    end
    -- The wand's answer for where the pointer rests. True while it's still at it.
    function C.work(seconds)
      if not aim or not aim.run then return false end
      if aimed(aim, seconds) then
        local img, w = Image(S.doc.image.w, S.doc.image.h, ColorMode.RGB), art()
        for i = 0, aim.pixels.length - 1 do
          local p = aim.pixels[i]
          img:drawPixel(p % w, p // w, 0x90ffffff)
        end
        aim.img = img
        E.repaint()
      end
      return aim.run ~= nil
    end

    -- ---- the mouse ---------------------------------------------------------------------
    -- `click`: when it wasn't a drag after all.
    local function pan(ev, click)
      local lx, ly = ev.x, ev.y
      local moved = not click
      if moved then held = "pan" end
      return {
        move = function(x, y)
          if not moved and math.abs(x - lx) + math.abs(y - ly) < 4 then return end
          moved, held = true, "pan"
          panX, panY, lx, ly = panX + x - lx, panY + y - ly, x, y
        end,
        up = function() if not moved then click() end end,
      }
    end

    local function press(ev)
      local button = ev.button or MouseButton.LEFT
      if button == MouseButton.MIDDLE or C.tool == "hand" or space or ev.spaceKey then
        if space then space = "used" end
        return pan(ev)
      end
      local x, y = toArt(ev.x, ev.y)
      local right = button == MouseButton.RIGHT
      if ev.metaKey or ev.ctrlKey then
        local id = api.layerAt(S, x, y, E.at())
        if id then E.setLayer(id) end
        return
      end
      local tool = C.tool
      if tool == "select" then
        if right then return pan(ev) end
        local h = api.hit(S, x, y)
        -- Nothing there: a click selects nothing, a drag moves the picture.
        if not h then return pan(ev, function() E.select(nil) end) end
        E.select(h.id, h.layer)
        return
      end
      if tool == "picker" then
        local info, f = E.view().info, E.at()
        if not info or pickFor ~= selected() then return C.endPick() end
        local seen, target = { solo = E.solo(), original = C.compare }, pickFor
        if C.picking == "shape" then
          E.change(nil, function()
            if target ~= selected() then return "still" end
            local why = api.addShape(S, info.id, x, y, f, seen)
            if why then E.say(why) return "still" end
          end)
        else
          local slot, shown = C.slot or "main", ev.altKey == true
          E.change(nil, function()
            if target ~= selected() then return "still" end
            local why = api.pickColour(S, info.id, slot, x, y, f, shown, seen)
            if why then if why ~= "" then E.say(why) end return "still" end
            C.endPick()
          end)
        end
        return
      end
      local erase = right or ev.altKey == true or tool == "eraser"
      if not begin(erase, ev.shiftKey == true) then return end
      held = "stroke"
      local lx, ly = x, y
      if tool == "box" then
        held, box = "box", { x, y, x, y }
        return {
          move = function(mx, my) box[3], box[4] = toArt(mx, my) end,
          up = function()
            show(api.strokeRect(S, table.unpack(box)))
            box = nil
            finish()
          end,
        }
      elseif tool == "lasso" then
        held, points = "lasso", { x, y }
        return {
          move = function(mx, my)
            local px, py = toArt(mx, my)
            if px == lx and py == ly then return end
            lx, ly = px, py
            points[#points + 1] = px
            points[#points + 1] = py
          end,
          up = function()
            -- A click without a drag selects nothing.
            if #points > 4 then show(api.strokeLasso(S, rt.array(points))) end
            points = nil
            finish()
          end,
        }
      elseif tool == "wand" then
        local function take(px, py, e)
          if inside(px, py) and not api.strokeHas(S, px, py) then
            show(api.strokePixels(S, aimed(aimAt(px, py, e and e.shiftKey), math.huge)))
          end
        end
        take(x, y, ev)
        aim = nil
        return {
          move = function(mx, my, e)
            local px, py = toArt(mx, my)
            if px == lx and py == ly then return end
            lx, ly = px, py
            take(px, py, e)
          end,
          up = finish,
        }
      end
      show(api.strokeTo(S, x, y, x, y, size))
      return {
        move = function(mx, my)
          local px, py = toArt(mx, my)
          if px == lx and py == ly then return end
          show(api.strokeTo(S, lx, ly, px, py, size))
          lx, ly = px, py
        end,
        up = finish,
      }
    end
    local going
    local function drag(ev)
      local d = press(ev)
      if not d then held = nil return nil end
      going = d
      -- (Dropped halfway, what's left of the drag does nothing.)
      return {
        move = function(x, y, e) if going == d and d.move then d.move(x, y, e) end end,
        up = function(e)
          if going ~= d then return end
          going, held = nil, nil
          if d.up then d.up(e) end
        end,
      }
    end
    -- Drops what's being drawn (Esc, or the window closes).
    function C.cancel()
      local was = held == "stroke" or held == "box" or held == "lasso"
      if S.stroke then api.cancelStroke(S) end
      box, points, held, going, over = nil, nil, nil, nil, {}
      return was
    end

    local function onWheel(d, ev)
      if SIZED[C.tool] and (ev.ctrlKey or ev.metaKey or ev.altKey) then return C.setSize(size + (d < 0 and 1 or -1)) end
      if ev.shiftKey then panX = panX - math.floor((ev.deltaX or 0) + d) * 8 return end
      wheel = wheel - d
      local n = math.floor(math.abs(wheel))
      if n >= 1 then
        C.zoomBy(wheel > 0 and 1 or -1, ev.x, ev.y)
        wheel = 0
      end
    end

    -- ---- handles for settings that are places ----------------------------------------------
    -- What the canvas needs from the engine, as work for when it's free (see
    -- `begin` in editor.lua): the handles, as some come from how the zone is
    -- split, and the pieces.
    function C.aid()
      local info = E.view().info
      local k = info and table.concat({ info.id, S.doc.activeLayer, E.rev(), #E.view().tracks > 0 and E.at() or "" }, " ") or ""
      if k ~= guideFor and held ~= "guide" then
        guideFor = k
        if not info then guide = nil return nil end
        local id, layer, f = info.id, S.doc.activeLayer, E.at()
        return {
          run = rt.start(function() return api.guides(S, f) end),
          done = function(g)
            if held == "guide" then return end
            guide = g and { id = id, layer = layer, handles = rt.list(g.handles), lines = rt.list(g.lines), arrows = rt.list(g.arrows), ring = rt.list(g.ring), path = rt.list(g.path) }
            for _, h in ipairs(guide and guide.handles or {}) do h.along = h.along and rt.list(h.along) end
            E.repaint()
          end,
        }
      end
      local want, split, marking, of = overlayKey()
      if want and split and over.key ~= want and over.failed ~= want then
        local id = info.id
        return {
          run = rt.start(function() return rt.bytesOf(api.pieces(S, id, marking)) end),
          done = function(bytes)
            if not bytes then over.failed = want return end
            local img = Image(S.doc.image.w, S.doc.image.h, ColorMode.RGB)
            img.bytes = bytes
            over = { key = want, of = of, img = cover(img) }
            E.repaint()
          end,
        }
      end
    end

    -- Moves a handle, and what's drawn around it with it: the engine's own
    -- answer comes when it's let go.
    local function carry(h, x, y)
      local w, hh = art()
      local mx, my
      if h.along then
        local ux, uy, back, ahead = table.unpack(h.along)
        local d = math.max(-back, math.min(ahead, (x - h.x) * ux + (y - h.y) * uy))
        mx, my = d * ux, d * uy
        h.along[3], h.along[4] = back + d, ahead - d
      elseif h.free then
        mx, my = x - h.x, y - h.y
      else
        mx, my = math.max(0, math.min(w - 1, x)) - h.x, math.max(0, math.min(hh - 1, y)) - h.y
      end
      local function near(a, b) return math.abs(a - h.x) < 0.01 and math.abs(b - h.y) < 0.01 end
      for i = 1, #guide.lines, 2 do
        if h.along or near(guide.lines[i], guide.lines[i + 1]) then guide.lines[i], guide.lines[i + 1] = guide.lines[i] + mx, guide.lines[i + 1] + my end
      end
      -- (An arrow is at the handle, or halfway between two.)
      for i = 1, #guide.arrows, 3 do
        guide.arrows[i], guide.arrows[i + 1] = guide.arrows[i] + mx / #guide.handles, guide.arrows[i + 1] + my / #guide.handles
      end
      if guide.ring[1] then guide.ring[1], guide.ring[2] = guide.ring[1] + mx, guide.ring[2] + my end
      h.x, h.y = h.x + mx, h.y + my
    end

    -- Handles are for the zone they came from: another may be selected by now.
    local function guided()
      local info = E.view().info
      return guide and info and guide.id == info.id and guide.layer == S.doc.activeLayer and not C.painting() and C.tool ~= "picker"
    end
    local function handleAt(h)
      local x, y = dx + (h.x + 0.5) * z, dy + (h.y + 0.5) * z
      return math.floor(math.max(vx + 4, math.min(vx + vw - 5, x))), math.floor(math.max(vy + 4, math.min(vy + vh - 5, y)))
    end
    local function onHandle(P)
      if not guided() then return false end
      for _, h in ipairs(guide.handles) do
        local x, y = handleAt(h)
        if P.inside(x - 7, y - 7, 15, 15) then return true end
      end
      return false
    end

    local function drawGuides(P)
      if not guided() then return end
      local c = Color { r = 255, g = 255, b = 255 }
      local function at(x, y) return dx + (x + 0.5) * z, dy + (y + 0.5) * z end
      for i = 1, #guide.lines, 4 do
        local x0, y0 = at(guide.lines[i], guide.lines[i + 1])
        local x1, y1 = at(guide.lines[i + 2], guide.lines[i + 3])
        dots(P, x0, y0, x1, y1, i == 1 and 2 or 5, c)
      end
      for i = 1, #guide.path, 2 do
        local x0, y0 = at(guide.path[i], guide.path[i + 1])
        local j = i + 2 > #guide.path and 1 or i + 2
        local x1, y1 = at(guide.path[j], guide.path[j + 1])
        dots(P, x0, y0, x1, y1, 3, c)
      end
      if guide.ring[1] then
        local x, y = at(guide.ring[1], guide.ring[2])
        local r = guide.ring[3] * z
        P.on(math.floor(x) - 1, math.floor(y) - 1, 3, 3, { name = "ring" })
        local n = math.max(24, math.floor(r * 2 * math.pi / 5))
        for i = 0, n - 1 do
          local a = i / n * 2 * math.pi
          local px, py = x + math.cos(a) * r, y + math.sin(a) * r
          dots(P, px, py, px, py, 1, c)
        end
      end
      for i = 1, #guide.arrows, 3 do
        local x, y = at(guide.arrows[i], guide.arrows[i + 1])
        local a = math.rad(guide.arrows[i + 2])
        local ex, ey = x + math.cos(a) * 22, y - math.sin(a) * 22
        dots(P, x, y, ex, ey, 2, c)
        for _, side in ipairs { 2.5, -2.5 } do dots(P, ex, ey, ex + math.cos(a + side) * 6, ey - math.sin(a + side) * 6, 1, c) end
      end
      for _, h in ipairs(guide.handles) do
        local x, y = handleAt(h)
        P.icon("handleBack", x - 5, y - 5, Color { r = 0, g = 0, b = 0 })
        P.icon("handle", x - 4, y - 4, (held == "guide" or P.inside(x - 7, y - 7, 15, 15)) and P.colour("selected") or c)
        P.on(x - 7, y - 7, 15, 15, { name = "handle " .. h.id, hint = "Drag the " .. h.label .. ".", cursor = "GRAB", press = function()
          held = "guide"
          return {
            move = function(mx, my)
              carry(h, (mx - dx) / z - 0.5, (my - dy) / z - 0.5)
              local f, gx, gy = E.at(), h.x, h.y
              E.change("guide", function() api.dragGuide(S, h.id, gx, gy, f) end)
            end,
            up = function() held, guideFor = nil, nil E.wake() end,
          }
        end })
      end
    end

    -- ---- painting it all ----------------------------------------------------------------
    local checks = {}
    -- The squares behind see-through art.
    local function checker(w, h)
      local k = w .. "x" .. h
      if checks.k ~= k then
        local img = Image(w, h, ColorMode.RGB)
        for it in img:pixels() do it((it.x + it.y) % 2 == 0 and 0xffc0c0c0 or 0xff808080) end
        checks = { k = k, img = img }
      end
      return checks.img
    end

    -- `full`: the height it has with no lanes below; `hover`: the row of a zone pointed at in the list.
    function C.draw(P, x, y, w, h, full, shown, hover)
      P.part("sunken_normal", x, y, w, h)
      x, y, w, h = x + 3, y + 3, w - 6, h - 6
      vx, vy, vw, vh, tall = x, y, w, h, full - 6
      P.fill(x, y, w, h, "editor_face")
      local iw, ih = art()
      fits = math.min(w / iw, tall / ih)
      if fits >= 1 then fits = fits // 1 end
      z = zoom and math.max(zoom, fits) or fits
      local dw, dh = math.floor(iw * z + 0.5), math.floor(ih * z + 0.5)
      local function hold(at, room, full)
        local far = full > room and (full - room) // 2 + 16 or 0
        return math.max(-far, math.min(far, at))
      end
      panX, panY = hold(panX, w, dw), hold(panY, h, dh)
      dx, dy = x + (w - dw) // 2 + panX, y + (tall - dh) // 2 + panY
      local mouse = E.mouse()
      local on = P.inside(x, y, w, h)
      cursor = nil
      if on then
        local cx, cy = toArt(mouse.x, mouse.y)
        if inside(cx, cy) then cursor = { x = cx, y = cy } end
      end
      local item = { name = "canvas", press = drag, wheel = onWheel }
      P.on(x, y, w, h, item)

      P.clip(x, y, w, h, function()
        local cw, ch = math.max(1, math.ceil(dw / 8)), math.max(1, math.ceil(dh / 8))
        P.gc:save()
        P.gc:beginPath()
        P.gc:rect(Rectangle(dx, dy, dw, dh))
        P.gc:clip()
        P.gc:drawImage(checker(cw, ch), Rectangle(0, 0, cw, ch), Rectangle(dx, dy, cw * 8, ch * 8))
        P.gc:restore()
        local from, to = Rectangle(0, 0, iw, ih), Rectangle(dx, dy, dw, dh)
        if shown then P.gc:drawImage(shown, Rectangle(0, 0, shown.width, shown.height), to) end
        if C.compare then return end
        local info = E.view().info
        local img = overlay()
        if img then P.gc:drawImage(img, from, to) end
        local c = P.colour("selected")
        local function other(id, layer) return not info or id ~= info.id or layer ~= S.doc.activeLayer end
        if hover and other(hover.zone, hover.layer) then drawRuns(P, outlineOf(hover.zone, hover.layer), 0, 0, c) end
        if info and not S.stroke and not C.pieces and C.tool ~= "marks" and C.tool ~= "picker" and (not info.whole or C.painting()) then
          drawDashes(P, outlineOf(info.id))
        end
        -- The wand shows what it would pick; pointing at another zone, its outline.
        if C.tool == "wand" and cursor and info and not held then
          local a = aimAt(cursor.x, cursor.y, false)
          if a.img then P.gc:drawImage(a.img, from, to) elseif a.run then E.wake() end
        elseif C.tool == "select" and cursor and not held and not onHandle(P) then
          local under = api.hit(S, cursor.x, cursor.y)
          if under then
            item.cursor = "POINTER"
            if other(under.id, under.layer) then drawRuns(P, outlineOf(under.id, under.layer), 0, 0, c) end
          end
        end
        drawGuides(P)
        local light = Color { r = 255, g = 255, b = 255 }
        if box then
          local x0, y0 = math.min(box[1], box[3]), math.min(box[2], box[4])
          local bw, bh = math.abs(box[1] - box[3]) + 1, math.abs(box[2] - box[4]) + 1
          drawRuns(P, { x0, y0, bw, 0, x0, y0 + bh, bw, 0, x0, y0, bh, 1, x0 + bw, y0, bh, 1 }, 0, 0, light)
        end
        if points then
          for i = 1, #points, 2 do
            local j = i + 2 > #points and 1 or i + 2
            dots(P, dx + (points[i] + 0.5) * z, dy + (points[i + 1] + 0.5) * z, dx + (points[j] + 0.5) * z, dy + (points[j + 1] + 0.5) * z, j == 1 and 4 or 1, light)
          end
        end
        if SIZED[C.tool] and on and held ~= "pan" then
          local cx, cy = toArt(mouse.x, mouse.y)
          drawRuns(P, C.brush(), cx, cy, light)
        end
      end)
      if held == "pan" or C.tool == "hand" or space then item.cursor = "GRABBING"
      elseif SIZED[C.tool] or C.painting() or C.tool == "picker" then item.cursor = "CROSSHAIR" end
    end

    local brushes = {}
    function C.brush()
      if not brushes[size] then brushes[size] = rt.list(api.brushOutline(S, size)) end
      return brushes[size]
    end

    -- The tools down the side.
    function C.drawTools(P, x, y, w)
      for _, t in ipairs(TOOLS) do
        P.button(x, y, w, { name = "tool " .. t.id, icon = t.id, h = w, on = C.tool == t.id, click = function() C.setTool(t.id) end, hint = t.hint })
        y = y + w - 1
      end
      return y + 1
    end

    -- What the tool can be set to, above the picture, and how it's looked at.
    function C.drawOptions(P, x, y, w)
      local bw = 17
      local right = x + w
      local function button(name, o)
        right = right - (o.w or bw)
        o.name = name
        P.button(right, y, o.w or bw, o)
      end
      button("fit", { icon = "fit", click = C.fit, hint = "Fit the picture (F)." })
      button("zoom in", { icon = "plus", click = function() C.zoomBy(1) end, hint = "Zoom in (+, or the wheel)." })
      button("zoom out", { icon = "minus", click = function() C.zoomBy(-1) end, hint = "Zoom out (-)." })
      right = right - 3
      button("compare", { icon = "compare", on = C.compare, hint = "Hold to see your art as it was (\\).", press = function()
        C.setCompare(true)
        return { up = function() C.setCompare(false) end }
      end })
      button("show pieces", { icon = "pieces", on = C.pieces, click = function() C.pieces = not C.pieces E.wake() end, hint = "Show how the zone is split into pieces (P)." })
      button("show masks", { icon = "mask", on = C.masks, click = function() C.masks = not C.masks end, hint = "Always show the zones (O)." })
      local room = right - 4 - x
      if SIZED[C.tool] then
        P.slider(x, y, math.min(110, room), { name = "brush size", at = size - 1, steps = 31, start = 5, text = "Size " .. size, set = function(v) C.setSize(v + 1) end, hint = "Brush size ([ and ])." })
      elseif C.tool == "wand" then
        local half = 84
        P.choice(x, y, half, { { label = "Object", value = true }, { label = "Colour", value = false } }, wand.object, function(v)
          wand.object, prefs.wandObject = v, v
        end)
        local sx = x + half + 3
        if wand.object then
          P.button(sx, y, 28, { text = "Auto", on = wand.auto, click = function() wand.auto = not wand.auto prefs.wandAuto = wand.auto end, hint = "Finds the edge of the object by itself." })
          sx = sx + 29
          if not wand.auto then
            P.slider(sx, y, math.max(30, math.min(90, x + room - sx)), { name = "wand reach", at = wand.reach, steps = 140, start = 60, text = "Reach " .. wand.reach, set = function(v) wand.reach, prefs.wandReach = v, v end })
          end
        else
          P.button(sx, y, 44, { text = "Touching", on = wand.touching, click = function() wand.touching = not wand.touching prefs.wandTouching = wand.touching end,
            hint = "Only pixels that touch each other. Off: the colour everywhere on the layer. Shift does the other one." })
          sx = sx + 45
          P.slider(sx, y, math.max(30, math.min(90, x + room - sx)), { name = "wand colour", at = wand.colour, steps = 120, start = 24, text = "Reach " .. wand.colour, set = function(v) wand.colour, prefs.wandColour = v, v end })
        end
      elseif C.tool == "picker" then
        P.text(C.picking == "shape" and "Click a small shape in the art" or "Click a colour in the art", x + 2, y + 3, nil, room - 40)
        P.button(x + room - 36, y, 36, { name = "pick done", text = "Done", click = C.endPick })
      end
    end

    function C.setCompare(v)
      if C.compare == v then return end
      C.compare = v
      E.wake()
      E.repaint()
    end

    -- True when the key was one of the canvas's.
    function C.key(ev)
      for _, t in ipairs(TOOLS) do if ev.code == t.key then C.setTool(t.id) return true end end
      if ev.code == "KeyI" then if E.view().info and E.view().info.canColour then C.pick("colour", "main") end
      elseif ev.code == "KeyF" then C.fit()
      elseif ev.code == "KeyO" then C.masks = not C.masks
      elseif ev.code == "KeyP" then C.pieces = not C.pieces E.wake()
      elseif ev.code == "Equal" or ev.code == "NumpadAdd" then C.zoomBy(1)
      elseif ev.code == "Minus" or ev.code == "NumpadSubtract" then C.zoomBy(-1)
      elseif ev.code == "BracketLeft" then C.setSize(size - 1)
      elseif ev.code == "BracketRight" then C.setSize(size + 1)
      elseif ev.code == "Backslash" then C.setCompare(true)
      elseif ev.code == "Space" then space = space or true
      else return false end
      E.repaint()
      return true
    end
    function C.keyUp(ev)
      if ev.code == "Space" then
        local tapped = space == true
        space = false
        E.repaint()
        return true, tapped
      elseif ev.code == "Backslash" then C.setCompare(false)
      else return false end
      return true
    end
    function C.busy() return held ~= nil end

    return C
  end
end
