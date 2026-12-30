-- See scripts/test-window.ts, which runs this inside Aseprite.
local out = io.open(OUT, "wb")
local function check(name, ok, more)
  out:write((ok and "ok  window: " or "FAIL window: ") .. name .. (not ok and more and " (" .. tostring(more) .. ")" or "") .. "\n")
  out:flush()
end
-- Each part opens its own sprite and window, so they can be shared out over processes.
local parts = 0
local function part(name, fn)
  parts = parts + 1
  if parts % SHARDS ~= SHARD then return end
  local ok, err = xpcall(fn, function(e) return tostring(type(e) == "table" and e.message or e) .. "\n" .. debug.traceback("", 2) end)
  if not ok then check(name, false, err) end
end

local W = dofile(ROOT .. "/scripts/lua/window.lua")(DATA)

-- Aseprite asks the user before a script opens a file or runs a command: the
-- window must never do either.
local asked = {}
local function watch(name, fn, opens)
  return function(...)
    local from = debug.getinfo(2, "S").source
    if from:find(EXT, 1, true) and opens(...) then asked[#asked + 1] = name .. " in " .. from:match("[^/\\]+$") end
    return fn(...)
  end
end
local function always() return true end
io.open, io.popen, os.execute = watch("io.open", io.open, always), watch("io.popen", io.popen, always), watch("os.execute", os.execute, always)
local function file(t) return type(t) == "table" and t.fromFile ~= nil end
Image, Sprite = watch("Image", Image, file), watch("Sprite", Sprite, file)

local commands, prefs = {}, {}
dofile(EXT .. "/plugin.lua")
init { path = EXT, preferences = prefs, newCommand = function(_, c) commands[c.id] = c end }

local function scene()
  local spr = Sprite(SCENE[2], SCENE[3], ColorMode.RGB)
  local f = io.open(SCENE[1], "rb")
  local img = Image(SCENE[2], SCENE[3], ColorMode.RGB)
  img.bytes = f:read("a")
  f:close()
  spr:newCel(spr.layers[1], 1, img, Point(0, 0))
  spr.layers[1].name = "Scene"
  app.sprite = spr
  return spr, img
end
local function shot(d, name)
  local img = d.picture()
  if SHOTS ~= "" then
    img:resize(img.width * 3, img.height * 3)
    img:saveAs(SHOTS .. "/" .. name .. ".png")
  end
end
local function open()
  commands.PixelShaderEditor.onclick()
  local d = W.dialogs[#W.dialogs]
  assert(d.widgets.write, "the editor didn't open: " .. (W.alerts[#W.alerts] and tostring(W.alerts[#W.alerts].text) or ""))
  d.picture()
  return d
end
-- The image layers of a sprite, bottom first, in and out of groups.
local function images(layers, all)
  all = all or {}
  for _, l in ipairs(layers) do if l.isGroup then images(l.layers, all) else all[#all + 1] = l end end
  return all
end
-- Ticks the work timers until nothing is left to do.
local function settle()
  for _ = 1, 100000 do
    local any = false
    for _, t in ipairs(W.timers) do
      if t.isRunning and t.interval ~= 0.6 and t.interval < 0.02 or t.isRunning and t.interval == 0.4 then t.tick() any = true end
    end
    if not any then return end
  end
  error("it never stops working")
end
local function play(d, n)
  for _ = 1, n do
    for _, t in ipairs(W.timers) do if t.isRunning and t.interval > 0.02 and t.interval < 0.4 then t.tick() end end
    if d.dirty then d.picture() end
  end
end
-- The window's own idea of what's under a button: found by what it draws.
local function count(img, was)
  local n = 0
  for it in img:pixels() do if it() ~= was:getPixel(it.x, it.y) then n = n + 1 end end
  return n
end
-- Answers the mode picker: a mode or preset by name, in the group it's in.
local function pickMode(name, group)
  group = group or "Nature"
  W.answer = function(p)
    p.picture()
    p.click("group " .. group)
    p.picture()
    shot(p, "pick " .. group)
    p.click("mode " .. name)
  end
end
local function add(d, name, group)
  pickMode(name, group)
  d.click("add")
  settle()
  d.picture()
  W.answer = nil
end
-- Where a pixel of the art is on the canvas (the scene, fitted to the window).
local function on(d, x, y)
  local c = d.find("canvas")
  local z = math.min(c.w / SCENE[2], c.h / SCENE[3]) // 1
  local ox, oy = c.x + (c.w - math.floor(SCENE[2] * z)) // 2, c.y + (c.h - math.floor(SCENE[3] * z)) // 2
  return { math.floor(ox + (x + 0.5) * z), math.floor(oy + (y + 0.5) * z) }
end
local function route(d, ...)
  local pts = {}
  for i, p in ipairs { ... } do pts[i] = on(d, p[1], p[2]) end
  return pts
end
-- The selected zone's area, as Aseprite's selection has it once asked for.
local function area(d, spr)
  W.answer = function(p) p.picture() p.click("item Select area in sprite") end
  d.click("more")
  W.answer = nil
  local sel, n = spr.selection, 0
  local b = sel.bounds
  for y = b.y, b.y + b.height - 1 do for x = b.x, b.x + b.width - 1 do if sel:contains(x, y) then n = n + 1 end end end
  local has = {}
  local copy = Selection()
  copy:add(sel)
  spr.selection = Selection()
  d.picture()
  return n, function(x, y) return copy:contains(x, y) end, b
end
-- The shortest loop: fewer frames to draw, where it's not about the frames.
local function short(d)
  d.click("loop", 2)
  settle()
end
local function away(d) d.widgets.view.onmousemove { x = 1, y = 200 } end

part("a selection is animated", function()
  local spr, art = scene()
  local d = open()
  spr.selection = Selection(Rectangle(8, 8, 60, 50))
  d.picture()
  add(d, "Leaves")
  shot(d, "leaves")
  play(d, 5)
  shot(d, "leaves-5")

  -- A drag on a slider moves it, and undo takes it back in one step.
  local h = d.find("depth")
  local before = d.picture()
  local pts = {}
  for x = h.x + 5, h.x + 45, 4 do pts[#pts + 1] = { x, h.y + 6 } end
  d.drag(pts)
  settle()
  away(d)
  local slid = d.picture()
  check("dragging a slider changes the setting", count(slid, before) > 100, count(slid, before))
  d.click("undo")
  settle()
  away(d)
  local back = d.picture()
  d.click("redo")
  settle()
  away(d)
  check("undo and redo", count(d.picture(), back) > 100)

  -- What's written: frames, an animated layer over the art, the art as it was.
  d.widgets.write.onclick()
  settle()
  shot(d, "written")
  local list = images(spr.layers)
  local anim = list[#list]
  local moved = false
  for f = 2, #spr.frames do
    local a, b = anim:cel(1), anim:cel(f)
    if a and b and not a.image:isEqual(b.image) then moved = true end
  end
  check("writing adds the frames", #spr.frames == 48 and #list == 2 and moved, #spr.frames .. " frames, " .. #list .. " layers")
  check("the art stays as drawn", list[1]:cel(1).image:isEqual(art))
  local outside = true
  for f = 1, #spr.frames, 7 do
    local flat = Image(spr.width, spr.height, ColorMode.RGB)
    flat:drawSprite(spr, f)
    for it in flat:pixels() do
      if (it.x < 4 or it.y < 4 or it.x > 71 or it.y > 61) and it() ~= art:getPixel(it.x, it.y) then outside = false end
    end
  end
  check("nothing moves away from the selection", outside)

  -- Closed with nothing unwritten: no question. Opened again: it's all there.
  local questions = 0
  W.answer = function(p) questions = questions + 1 p.widgets[#p.widgets].onclick() end
  d.widgets.close.onclick()
  W.answer = nil
  local d2 = open()
  settle()
  shot(d2, "again")
  check("closing asks nothing once it's written, and opening again finds the zone", questions == 0 and d2.find("zone Leaves") ~= nil, questions .. " questions")
  d2.close()
  spr:close()
end)

part("painting in the window", function()
  local spr, art = scene()
  local d = open()
  short(d)
  add(d, "Leaves")
  shot(d, "empty")
  check("a new zone starts empty, with the brush", area(d, spr) == 0)

  d.key("KeyB")
  d.picture()
  d.drag(route(d, { 20, 20 }, { 40, 20 }))
  settle()
  local n, has = area(d, spr)
  check("the brush paints", n >= 20 * 5 and has(30, 20) and not has(30, 40), n)
  shot(d, "brush")

  -- One stroke, one undo step.
  d.key("KeyZ", { metaKey = true })
  settle()
  check("undo takes a stroke back", area(d, spr) == 0)
  d.key("KeyZ", { metaKey = true, shiftKey = true })
  settle()
  check("redo", area(d, spr) == n)

  -- The right button erases, and so does the eraser.
  d.drag(route(d, { 30, 20 }, { 30, 20 }), { button = MouseButton.RIGHT })
  settle()
  local less = area(d, spr)
  check("the right button erases", less < n and less > 0, less)
  d.key("KeyE")
  d.picture()
  d.drag(route(d, { 16, 20 }, { 46, 20 }))
  settle()
  check("the eraser", area(d, spr) == 0)

  d.key("KeyM")
  d.picture()
  d.drag(route(d, { 50, 30 }, { 45, 28 }, { 41, 21 }))
  settle()
  local _, _, b = area(d, spr)
  check("the rectangle", b.x == 41 and b.y == 21 and b.width == 10 and b.height == 10, b.x .. "," .. b.y .. " " .. b.width .. "x" .. b.height)

  d.click("clear")
  settle()
  d.key("KeyQ")
  d.picture()
  local c = d.widgets.view
  local pts = route(d, { 60, 20 }, { 90, 20 }, { 90, 50 }, { 60, 50 })
  c.onmousemove { x = pts[1][1], y = pts[1][2] }
  c.onmousedown { x = pts[1][1], y = pts[1][2], button = MouseButton.LEFT }
  for i = 2, 4 do c.onmousemove { x = pts[i][1], y = pts[i][2] } end
  shot(d, "lasso")
  c.onmouseup { x = pts[4][1], y = pts[4][2] }
  settle()
  local l, inl = area(d, spr)
  check("the lasso", inl(75, 35) and not inl(95, 35) and l > 800 and l < 1100, l)

  -- Escape drops what's being drawn.
  c.onmousedown { x = pts[1][1], y = pts[1][2], button = MouseButton.LEFT }
  c.onmousemove { x = pts[3][1] + 60, y = pts[3][2] }
  d.key("Escape")
  c.onmouseup { x = pts[3][1], y = pts[3][2] }
  settle()
  check("Escape drops a stroke", area(d, spr) == l)

  d.click("clear")
  settle()
  d.key("KeyW")
  d.picture()
  local at = on(d, 40, 30)
  c.onmousemove { x = at[1], y = at[2] }
  settle()
  d.picture()
  settle()
  shot(d, "wand")
  d.drag({ at })
  settle()
  local w, inw = area(d, spr)
  check("the wand picks an object", w > 0 and inw(40, 30), w)
  shot(d, "wand-done")

  -- Zoomed in, a pixel is still where the pointer is.
  d.click("clear")
  settle()
  d.key("KeyM")
  d.picture()
  for _ = 1, 3 do c.onwheel { x = at[1], y = at[2], deltaY = -1 } end
  d.picture()
  d.drag({ at })
  settle()
  local one, hasOne = area(d, spr)
  check("painting zoomed in", one == 1 and hasOne(40, 30), one)
  shot(d, "zoomed")
  d.key("KeyF")
  d.click("grow")
  settle()
  check("growing the area", area(d, spr) > 1)
  d.click("all")
  settle()
  check("the whole layer", area(d, spr) > 5000)
  local kept = true
  for it in art:pixels() do if spr.layers[1]:cel(1).image:getPixel(it.x, it.y) ~= it() then kept = false end end
  check("painting leaves the sprite alone", kept and #spr.layers == 1 and #spr.frames == 1)
  W.answer = function(p) p.widgets[#p.widgets].onclick() end
  d.close()
  spr:close()
end)

part("keyframes", function()
  local spr = scene()
  spr.selection = Selection(Rectangle(8, 8, 60, 50))
  local d = open()
  add(d, "Leaves")
  spr.selection = Selection()
  d.picture()
  local f = d.find("frames")
  d.press(f.x + 2, f.y + 5)
  d.click("keyframe depth")
  settle()
  d.picture()
  check("a key is set", d.find("key depth 0") ~= nil)
  d.press(f.x + f.w // 2, f.y + 5)
  settle()
  d.picture()
  local s = d.find("depth")
  d.press(s.x + s.w - 4, s.y + 5)
  settle()
  d.picture()
  local mid = d.find("key depth 24") or d.find("key depth 23")
  check("moving a keyed slider sets one where it is", mid ~= nil)
  d.drag { { mid.x + 4, mid.y + 5 }, { mid.x + 20, mid.y + 5 }, { mid.x + 44, mid.y + 5 } }
  settle()
  d.picture()
  shot(d, "keys")
  check("a key is dragged to another frame", d.find(mid.name) == nil and d.find("key depth 0") ~= nil and d.find("drop key") ~= nil)
  d.key("Delete")
  settle()
  d.picture()
  local n = 0
  for _, i in ipairs(d.widgets.view.items()) do if (i.name or ""):find("^key depth") then n = n + 1 end end
  check("a key is taken away", n == 1, n)
  W.answer = function(p) p.widgets[#p.widgets].onclick() end
  d.close()
  spr:close()
end)

part("handles, colours, solo and compare", function()
  local spr, art = scene()
  local d, alerts = open(), #W.alerts
  short(d)
  add(d, "Relight", "Light")
  d.key("KeyV")
  settle()
  d.picture()
  local h = d.find("handle place")
  check("a light has a handle", h ~= nil)
  shot(d, "handle")
  local lit = d.picture()
  d.drag { { h.x + 6, h.y + 6 }, { h.x + 30, h.y + 6 }, { h.x + 50, h.y + 20 } }
  settle()
  away(d)
  d.picture()
  local now = d.find("handle place")
  check("dragging it moves the light", now.x > h.x + 40 and count(d.picture(), lit) > 500, now.x - h.x)

  d.key("KeyI")
  d.picture()
  d.drag { on(d, 30, 20) }
  settle()
  check("the eyedropper", #W.alerts == alerts)

  -- Held, the art as it was: the middle of the canvas has its own colours.
  d.click("compare")
  local c = d.find("compare")
  d.widgets.view.onmousemove { x = c.x + 4, y = c.y + 4 }
  d.widgets.view.onmousedown { x = c.x + 4, y = c.y + 4, button = MouseButton.LEFT }
  settle()
  local img, same = d.picture(), true
  for y = 10, SCENE[3] - 10, 9 do for x = 10, SCENE[2] - 10, 7 do
    local p = on(d, x, y)
    if art:getPixel(x, y) >> 24 == 255 and img:getPixel(p[1], p[2]) ~= art:getPixel(x, y) then same = false end
  end end
  check("comparing shows the art", same)
  shot(d, "compare")
  d.widgets.view.onmouseup { x = c.x + 4, y = c.y + 4, button = MouseButton.LEFT }
  settle()

  add(d, "Shine", "UI & items")
  d.key("KeyS")
  settle()
  shot(d, "solo")
  d.key("KeyS")
  settle()
  W.answer = function(p) p.widgets[#p.widgets].onclick() end
  d.close()
  spr:close()
end)

part("selecting", function()
  local spr = scene()
  local d = open()
  short(d)
  add(d, "Breathe", "Life")
  d.click("everything")
  settle()
  add(d, "Relight", "Light")
  d.key("KeyV")
  settle()
  d.picture()
  local function handles()
    local all = {}
    for _, i in ipairs(d.widgets.view.items()) do if (i.name or ""):find("^handle") then all[#all + 1] = i.name end end
    return table.concat(all, " ")
  end
  local function selected()
    for _, i in ipairs(d.widgets.view.items()) do if i.row and i.row.on then return i.name end end
    return "nothing"
  end
  local function pick(name)
    d.click("zone " .. name, 60)
    settle()
    d.picture()
  end
  local both = {}
  for i, name in ipairs { "Breathe", "Relight", "Breathe", "Relight" } do
    pick(name)
    both[i] = handles()
  end
  check("the handles are the selected zone's", table.concat(both, ", ") == "handle pivot, handle place, handle pivot, handle place", table.concat(both, ", "))
  shot(d, "relight-over-breathe")

  -- The eyedropper is for the zone it was taken up for: with another one selected it's put away.
  d.key("KeyI")
  d.picture()
  local picking = d.find("pick done") ~= nil
  pick("Breathe")
  check("the eyedropper stays with its zone", picking and d.find("pick done") == nil)
  pick("Relight")

  -- The circle goes along while the lamp is dragged.
  local h, c = d.find("handle place"), d.widgets.view
  local ring = d.find("ring")
  c.onmousemove { x = h.x + 7, y = h.y + 7 }
  c.onmousedown { x = h.x + 7, y = h.y + 7, button = MouseButton.LEFT }
  c.onmousemove { x = h.x + 47, y = h.y + 27 }
  d.picture()
  local now, lamp = d.find("ring"), d.find("handle place")
  check("the circle moves with the lamp", now.x - ring.x == 40 and now.y - ring.y == 20 and lamp.x - h.x == 40, now.x - ring.x .. "," .. now.y - ring.y)
  c.onmouseup { x = h.x + 47, y = h.y + 27, button = MouseButton.LEFT }
  settle()
  d.picture()
  local last = d.find("ring")
  check("and stays there", math.abs(last.x - now.x) <= 2 and math.abs(last.y - now.y) <= 2, last.x - now.x .. "," .. last.y - now.y)

  -- A click beside the art, or below the list, or Escape: nothing is selected.
  local canvas = d.find("canvas")
  d.press(canvas.x + 4, canvas.y + 4)
  d.picture()
  shot(d, "nothing")
  check("a click beside the art selects nothing", selected() == "layer Scene" and handles() == "" and d.find("mode") == nil, selected() .. " " .. handles())
  pick("Relight")
  local list = d.find("below the list")
  d.press(list.x + 20, list.y + list.h - 3)
  d.picture()
  check("so does one below the list", selected() == "layer Scene", selected())
  pick("Breathe")
  d.key("Escape")
  d.picture()
  check("so does Escape", selected() == "layer Scene" and d.open, selected())
  check("then Escape is the window's", not d.key("Escape"))

  -- It stays that way when the sprite is drawn on.
  local img = spr.layers[1]:cel(1).image:clone()
  img:drawPixel(3, 3, Color { r = 255, g = 0, b = 255 }.rgbaPixel)
  spr.layers[1]:cel(1).image = img
  settle()
  d.picture()
  check("and it stays so after drawing", selected() == "layer Scene", selected())

  -- Also while a frame is half drawn.
  d.click("zone Relight", 60)
  settle()
  d.picture()
  local s = d.find("reach")
  c.onmousemove { x = s.x + 10, y = s.y + 5 }
  c.onmousedown { x = s.x + 10, y = s.y + 5, button = MouseButton.LEFT }
  c.onmouseup { x = s.x + 10, y = s.y + 5, button = MouseButton.LEFT }
  for _, t in ipairs(W.timers) do if t.isRunning and t.interval < 0.02 then t.tick() end end
  d.click("zone Breathe", 60)
  d.picture()
  check("selecting doesn't wait for the frames", selected() == "zone Breathe", selected())

  -- A drag still moves the picture, and keeps what's selected.
  settle()
  d.drag { { canvas.x + 4, canvas.y + 4 }, { canvas.x + 14, canvas.y + 14 }, { canvas.x + 24, canvas.y + 14 } }
  d.picture()
  check("a drag there keeps it", selected() == "zone Breathe", selected())
  d.key("KeyF")

  -- Lanes for keys leave the picture where it is.
  local before = d.find("handle pivot")
  d.click("keyframe depth")
  settle()
  d.picture()
  local after = d.find("handle pivot")
  check("lanes don't move the picture", d.find("lane depth") ~= nil and after.y == before.y, after.y - before.y)
  W.answer = function(p) p.widgets[#p.widgets].onclick() end
  d.close()
  spr:close()
end)

part("drawing on the sprite while it plays", function()
  local spr = scene()
  local d = open()
  spr.selection = Selection(Rectangle(100, 90, 60, 20))
  d.picture()
  add(d, "Water", "Nature")
  local before = d.picture()
  local img = spr.layers[1]:cel(1).image:clone()
  for y = 40, 60 do for x = 90, 120 do img:drawPixel(x, y, Color { r = 255, g = 0, b = 255 }.rgbaPixel) end end
  spr.layers[1]:cel(1).image = img
  settle()
  check("the preview shows what was drawn", count(d.picture(), before) > 400, count(d.picture(), before))

  -- Closing now asks; "Write them" writes.
  local asked
  W.answer = function(p) asked = true p.widgets[#p.widgets - 1].onclick() end
  d.close()
  check("closing with changes asks first", asked and #spr.frames == 48, #spr.frames)
  spr:close()
end)

part("layers", function()
  local alerts = #W.alerts
  local spr = scene()
  local group = spr:newGroup()
  group.name = "Lamps"
  for i, x in ipairs { 40, 120 } do
    local l = spr:newLayer()
    l.name = "Lamp " .. i
    l.parent = group
    local img = Image(20, 20, ColorMode.RGB)
    img:clear(Color { r = 255, g = 220, b = 120 })
    spr:newCel(l, 1, img, Point(x, 20))
  end
  local d = open()
  settle()
  d.picture()
  d.click("layer Scene")
  settle()
  add(d, "Leaves")
  d.click("everything")
  settle()
  d.click("layer Lamp 2")
  settle()
  add(d, "Float", "Life")
  d.click("everything")
  settle()
  shot(d, "layers")
  local zones = {}
  for _, i in ipairs(d.widgets.view.items()) do if (i.name or ""):find("^zone ") then zones[#zones + 1] = i.name end end
  check("the list has every layer's zones", #zones == 2, table.concat(zones, ", "))

  -- A click in the picture goes to the zone there, on whichever layer.
  d.key("KeyV")
  d.picture()
  d.drag { on(d, 20, 100) }
  settle()
  d.picture()
  check("a click in the picture picks the zone", d.find("zone Leaves").row.on)
  d.drag({ on(d, 50, 30) }, { metaKey = true })
  settle()
  d.picture()
  check("Cmd-click picks the layer", d.find("layer Lamp 1").row.on)

  -- Hidden here only.
  local before = d.picture()
  d.click("layer Lamp 1", 6)
  settle()
  d.picture()
  check("a layer is hidden in the preview only", count(d.picture(), before) > 400 and group.layers[1].isVisible)
  d.click("layer Lamp 1", 6)
  settle()

  d.click("layer Lamps", 20)
  d.picture()
  check("a group folds", d.find("layer Lamp 1") == nil)
  d.click("layer Lamps", 20)
  d.picture()
  local g = d.find("layer Lamps")
  d.click("layer Lamps", g.w - 7)
  settle()
  d.picture()
  shot(d, "merged")
  check("a group is animated as one", d.find("layer Lamp 1") == nil and #W.alerts == alerts)
  add(d, "Float", "Life")
  d.click("everything")
  settle()
  d.widgets.write.onclick()
  settle()
  shot(d, "written-group")
  check("a group is written", #spr.frames == 48, #spr.frames)
  d.close()
  spr:close()
end)

part("a file the app exported", function()
  local spr = app.open(EXPORTED)
  app.sprite = spr
  local d = open()
  settle()
  shot(d, "exported")
  local zones = {}
  for _, i in ipairs(d.widgets.view.items()) do if (i.name or ""):find("^zone ") then zones[#zones + 1] = i.name end end
  check("it opens with its zones", #zones == 7, table.concat(zones, ", "))
  d.close()
  spr:close()
end)

part("sprites it can't take", function()
  local spr = Sprite(16, 16, ColorMode.GRAY)
  app.sprite = spr
  local n = #W.alerts
  commands.PixelShaderEditor.onclick()
  check("grayscale is refused", #W.alerts == n + 1)
  spr:close()
end)

part("every mode's settings", function()
  local spr = scene()
  spr.selection = Selection(Rectangle(8, 8, 90, 70))
  local d = open()
  local tried, names, alerts = 0, {}, #W.alerts
  short(d)
  W.answer = function(p)
    p.picture()
    local groups = {}
    for _, i in ipairs(p.widgets.view.items()) do
      if (i.name or ""):find("^group ") and not i.name:find("Presets") then groups[#groups + 1] = i.name end
    end
    for _, g in ipairs(groups) do
      p.click(g)
      p.picture()
      local seen = {}
      for _ = 1, 3 do
        for _, i in ipairs(p.widgets.view.items()) do
          if (i.name or ""):find("^mode ") and not seen[i.name] then
            seen[i.name] = true
            names[#names + 1] = { g:sub(7), i.name:sub(6) }
          end
        end
        p.widgets.view.onwheel { x = 200, y = 50, deltaY = 3 }
        p.picture()
      end
    end
  end
  d.click("add")
  settle()
  for k = 1, #names, QUICK and 4 or 1 do
    local group, name = table.unpack(names[k])
    W.answer = function(p)
      p.picture()
      p.click("group " .. group)
      p.picture()
      for _ = 1, 4 do
        if p.find("mode " .. name) then break end
        p.widgets.view.onwheel { x = 200, y = 50, deltaY = 1 }
        p.picture()
      end
      p.click("mode " .. name)
    end
    d.click("add")
    settle()
    shot(d, string.format("mode-%02d-%s", k, name))
    local r = d.find("mode")
    d.widgets.view.onwheel { x = r.x + 20, y = r.y + 60, deltaY = 50 }
    d.picture()
    tried = tried + 1
    d.key("Delete")
    settle()
    d.picture()
  end
  check("every mode opens (" .. tried .. ")", (QUICK or tried == #names and tried >= 40) and #W.alerts == alerts, W.alerts[alerts + 1] and tostring(W.alerts[alerts + 1].text))
  W.answer = function(p) p.widgets[#p.widgets].onclick() end
  d.close()
  spr:close()
end)

-- What only a newer version knows would be lost once this one writes.
part("an animation from a newer version", function()
  local spr = app.open(EXPORTED)
  app.sprite = spr
  local source
  for _, l in ipairs(spr.layers) do if l.properties("pixel-shader").project then source = l end end
  local was = source.properties("pixel-shader").project
  local history = #spr.layers
  for name, to in pairs { ["a mode"] = was:gsub('"behaviour":"[%w]+"', '"behaviour":"fromthefuture"', 1), ["a revision"] = was:gsub('"defaults":%d+', '"defaults":9999', 1) } do
    assert(to ~= was, name)
    source.properties("pixel-shader").project = to
    local n, windows = #W.alerts, #W.dialogs
    commands.PixelShaderEditor.onclick()
    check(name .. " it doesn't know isn't opened, and stays", #W.alerts == n + 1 and #W.dialogs == windows and #spr.layers == history and
      source.properties("pixel-shader").project == to, W.alerts[#W.alerts] and table.concat(W.alerts[#W.alerts].text, " "))
  end
  -- Undo in Aseprite brings one back while the window is open: writing leaves it.
  local newer = was:gsub('"behaviour":"[%w]+"', '"behaviour":"fromthefuture"', 1)
  source.properties("pixel-shader").project = was
  local d = open()
  settle()
  source.properties("pixel-shader").project = newer
  local n, layers = #W.alerts, #images(spr.layers)
  d.widgets.write.onclick()
  settle()
  check("nor written over when undo brings it back", #W.alerts == n + 1 and source.properties("pixel-shader").project == newer and #images(spr.layers) == layers)
  d.close()
  -- Closed with changes of its own: replacing it is asked, never assumed.
  for _, pick in ipairs { "Discard my changes", "Replace it" } do
    source.properties("pixel-shader").project = was
    d = open()
    settle()
    d.click("loop", 2)
    settle()
    source.properties("pixel-shader").project = newer
    local texts = {}
    W.answer = function(p)
      for _, w in ipairs(p.widgets) do
        texts[#texts + 1] = w.text
        if w.text == pick then return w.onclick() end
      end
      error("no " .. pick)
    end
    n = #W.alerts
    d.close()
    W.answer = nil
    settle()
    local now
    for _, l in ipairs(spr.layers) do now = l.properties("pixel-shader").project or now end
    check("closing asks: " .. pick, #W.alerts == n and type(now) == "string" and (now == newer) == (pick == "Discard my changes"),
      table.concat(texts, " | "))
  end
  spr:close()
end)

part("closing right after a change", function()
  local spr = app.open(EXPORTED)
  app.sprite = spr
  -- A change made while a frame is drawn waits for it: it's asked about too.
  local d = open()
  for _, t in ipairs(W.timers) do if t.isRunning and t.interval < 0.02 then t.tick() end end
  d.click("loop", 2)
  local question = false
  W.answer = function(p) question = true p.widgets[#p.widgets].onclick() end
  d.close()
  W.answer = nil
  check("a change made just before closing is asked about", question)
  spr:close()
end)

check("never needs a permission", #asked == 0, table.concat(asked, ", "))
out:write("done\n")
out:close()
