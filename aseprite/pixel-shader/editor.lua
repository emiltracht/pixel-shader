-- Pixel Shader inside Aseprite: a window with the animation playing, the
-- sprite's layers with their zones, and the zones' settings, that writes the
-- result into the sprite. The animation itself is the web app's engine
-- (engine.lua, compiled from src/native/index.ts); the picture and the tools
-- that draw on it are in canvas.lua.
return function(M)
  local SP, U, UI = M.sprite, M.common, M.ui
  local Editor = {}
  local engine, current

  local PAD, ROW, LINE = 5, UI.ROW, 12
  -- Frames kept drawn for the preview, in bytes.
  local CACHE = 96 * 1024 * 1024
  -- How long work may hold the window up at a time, in seconds.
  local SLICE = 0.012
  local clock = os.clock

  local function load()
    engine = engine or M.load("engine.lua")
    return engine.api, engine.rt
  end

  -- A window with one canvas to pick something from; it waits for an answer.
  -- `draw(P, mouse, pick)` paints it, `pick(value)` answers.
  local function choose(title, parent, w, h, draw)
    local dlg, answer
    local hot = {}
    local mouse
    dlg = Dialog { title = title, parent = parent, resizeable = false }
    mouse = UI.mouse(function() return hot end, function() dlg:repaint() end)
    mouse.watch = true
    local function pick(v)
      answer = v
      dlg:close()
    end
    dlg:canvas {
      id = "view", width = w, height = h, autoscaling = true, items = function() return hot end, -- tests
      onpaint = function(ev)
        local P = UI.painter(ev.context, mouse)
        P.fill(0, 0, P.w, P.h, "window_face")
        draw(P, mouse, pick)
        hot = P.hot
      end,
      onmousemove = mouse.move, onmousedown = mouse.press, onmouseup = mouse.release, ondblclick = mouse.twice, onwheel = mouse.wheel,
    }
    dlg:show { wait = true }
    mouse.stop()
    return answer
  end

  -- The modes and presets, by group: icon and name, with what the one under
  -- the pointer does below. `now` = { id, preset } is marked.
  local lastGroup = 1
  local function pickMode(parent, menu, now)
    local groups = {}
    for i, g in ipairs(menu) do
      groups[i] = { label = g.label, items = g.items }
      if now then
        for _, m in ipairs(g.items) do
          if m.id == now.id and (m.preset or "") == now.preset then lastGroup = i now = nil break end
        end
      end
    end
    local at, scroll, list = math.min(lastGroup, #groups), { at = 0 }, { at = 0 }
    return choose("Pick an animation", parent, 372, 236, function(P, _, pick)
      local rows = {}
      for i, g in ipairs(groups) do
        rows[i] = {
          on = i == at, name = "group " .. g.label,
          click = function() at, lastGroup, scroll.at = i, i, 0 end,
          draw = function(x, y, w, c) P.text(g.label, x + 3, y + 2, c, w - 6) end,
        }
      end
      local side, foot = 112, 34
      P.list(0, 0, side, P.h - foot, rows, LINE, list)
      local items = groups[at].items
      local x0, w0 = side + 4, P.w - side - 4 - 5
      local across, h = 2, 20
      local total = math.ceil(#items / across) * h
      local room = P.h - foot
      scroll.at = math.max(0, math.min(scroll.at, total - room))
      P.on(x0, 0, w0 + 5, room, { wheel = function(d) scroll.at = scroll.at + d * h end })
      local under
      P.clip(x0, 0, w0, room, function()
        for i, m in ipairs(items) do
          local col, row = (i - 1) % across, (i - 1) // across
          local x, y, w = x0 + col * w0 // across, row * h - scroll.at, w0 // across - 2
          if y + h > 0 and y < room then
            local over = P.inside(x, y, w, h - 2)
            if over then under = m end
            P.part(over and "buttonset_item_hot" or "buttonset_item_normal", x, y, w, h - 1)
            local c = P.colour(over and "button_hot_text" or "button_normal_text")
            local img = UI.modeIcon(m.id, m.icon, c)
            P.image(img, x + 11 - img.width // 2, y + 9 - img.height // 2)
            P.text(m.label, x + 23, y + 6, c, w - 27)
            P.on(x, y, w, h - 1, { name = "mode " .. m.label, click = function() pick(m) end })
          end
        end
      end)
      P.scrollbar(P.w - 4, 0, room, total, scroll)
      if under then
        for i, l in ipairs(P.wrap(under.blurb, P.w - 6)) do
          if i <= 3 then P.text(l, 3, P.h - foot + 4 + (i - 1) * 10) end
        end
      end
    end)
  end

  -- One of a list of names: `items` = { { text, on, off, value } }.
  local function pickItem(title, parent, items)
    local scroll = { at = 0 }
    return choose(title, parent, 150, math.min(220, #items * LINE + 6), function(P, _, pick)
      local rows = {}
      for i, m in ipairs(items) do
        rows[i] = {
          on = m.on, name = "item " .. m.text, click = not m.off and function() pick(m.value) end or nil,
          draw = function(x, y, w, c) P.text(m.text, x + 3, y + 2, m.off and "disabled" or c, w - 6) end,
        }
      end
      P.list(0, 0, P.w, P.h, rows, LINE, scroll)
    end)
  end

  -- Canvas pixels as an image.
  local function picture(bytes, w, h)
    local img = Image(w, h, ColorMode.RGB)
    img.bytes = bytes
    return img
  end

  -- `quiet`: without asking about changes that aren't in the sprite yet.
  function Editor.stop(quiet)
    if current then current.close(quiet) end
  end

  function Editor.start(prefs)
    local sprite = app.sprite
    if not sprite then return end
    if current and current.sprite == sprite then return end
    if sprite.colorMode == ColorMode.GRAY then
      return app.alert { title = "Pixel Shader", text = { "Grayscale sprites aren't supported yet.", "Switch to RGB or Indexed (Sprite > Color Mode) and try again." } }
    end
    local api, rt = load()
    -- Writing one this version only knows a part of would lose the rest.
    local function isNewer()
      local saved = SP.savedProject(sprite)
      return saved ~= nil and api.newer(saved)
    end
    local function newer()
      if not isNewer() then return false end
      app.alert { title = "Pixel Shader", text = { "This sprite was animated with a newer version of Pixel Shader.",
        "To change it here, update the extension from pixel-shader.com.", "Or run Edit > FX > Pixel Shader in Browser or App." } }
      return true
    end
    if newer() then return end
    if not U.takeEdits(sprite) then return end
    Editor.stop()

    local session = { sprite = sprite }
    local S -- the engine's session
    local dlg, mouse
    local closed, dirty = false, false

    -- ---- the art ------------------------------------------------------------------
    -- Its layers as last read, to tell whether anything was drawn since; how often it was.
    local seen
    local artRev = 0

    local function read()
      local tree = SP.sourceTree(sprite)
      if SP.needsIds(tree) then
        app.sprite = sprite
        app.transaction("Pixel Shader: link layers", function() SP.assignIds(tree, U.loose) end)
      else
        SP.assignIds(tree, U.loose)
      end
      local head, blobs = SP.describe(sprite, tree, nil)
      -- What's selected is for the zones to take, not a limit on them all.
      if head.selection then
        head.selection = nil
        blobs[#blobs] = nil
      end
      return head, blobs
    end
    local function same(a, b)
      if not a or a.text ~= b.text or #a.blobs ~= #b.blobs then return false end
      for i = 1, #a.blobs do if a.blobs[i] ~= b.blobs[i] then return false end end
      return true
    end
    local function given(head, blobs)
      local list = {}
      for i, b in ipairs(blobs) do list[i] = rt.fromBytes(b) end
      return rt.parse(json.encode(head)), rt.array(list)
    end
    -- Selected pixels for the engine, or nil without a selection.
    local function picked()
      local sel = sprite.selection
      if not sel or sel.isEmpty then return nil end
      local b = sel.bounds
      local rows = {}
      for y = b.y, b.y + b.height - 1 do
        local row = {}
        for x = b.x, b.x + b.width - 1 do row[#row + 1] = sel:contains(x, y) and "\1" or "\0" end
        rows[#rows + 1] = table.concat(row)
      end
      return { x = b.x, y = b.y, w = b.width, h = b.height, mask = rt.fromBytes(table.concat(rows)) }
    end
    local function anySelected()
      local sel = sprite.selection
      return sel ~= nil and not sel.isEmpty
    end

    -- ---- playing ------------------------------------------------------------------
    local frames, kept = {}, 0 -- the loop's frames drawn so far
    local at, shown, playing = 0, nil, true
    local loop -- { seconds, fps, frames, fixed, clip }
    local solo = false -- only the selected zone plays
    local original = {} -- the art without the animation, to compare with
    local job, writing, problem
    local waiting = {} -- changes for when the frame being drawn is done
    local rev = 0 -- how often anything changed
    local work, play
    local news, newsAt = false, 0 -- frames drawn that the window doesn't show yet, and when it last did
    local note, noteUntil
    -- What the window shows, read again after each change.
    local view
    local canvas
    local scrolls = { layers = { at = 0 }, settings = { at = 0 }, tracks = { at = 0 } }
    local folded = {} -- groups in the list, by id
    local chosen -- the key picked in the lanes: { track, frame }

    local function paint() if dlg and not closed then dlg:repaint() end end
    local function say(text)
      note, noteUntil = text, os.time() + 5
      if M.log then M.log(text) end -- tests
      paint()
    end

    local function look()
      loop = api.loop(S)
      local layers = {}
      for i, l in ipairs(rt.list(api.tree(S))) do
        l.zones = rt.list(l.zones)
        for _, z in ipairs(l.zones) do z.iconRows = rt.list(z.icon) end
        if folded[l.id] == nil then folded[l.id] = l.group and l.closed end
        layers[i] = l
      end
      local groups = {}
      for i, g in ipairs(rt.list(api.settings(S, at))) do
        local controls = {}
        for k, c in ipairs(rt.list(g.controls)) do
          c.choices = rt.list(c.options)
          controls[k] = c
        end
        groups[i] = { id = g.id, title = g.title, controls = controls }
      end
      local info = api.zoneInfo(S)
      if info then
        info.iconRows = rt.list(info.icon)
        info.stamps = info.shapes and rt.list(info.shapes)
        info.slots = rt.list(info.colours)
      end
      if not view or not info or not view.info or view.info.id ~= info.id or view.info.mode ~= info.mode then
        scrolls.settings.at, chosen = 0, nil
      end
      local tracks = rt.list(api.tracks(S))
      for _, t in ipairs(tracks) do t.keys = rt.list(t.keys) end
      view = {
        layers = layers, groups = groups, info = info, tracks = tracks, at = at,
        marks = info and api.marks(S, info.id) or nil,
        found = info and view and view.info and view.info.id == info.id and view.found or "", searched = info == nil,
      }
      rev = rev + 1
      if canvas then canvas.looked() end
    end
    -- Settings with keys, as they are at the frame shown.
    local function follow()
      if view.at == at or #view.tracks == 0 then return end
      view.at = at
      local now = {}
      for _, k in ipairs(rt.list(api.keyed(S, at))) do now[k.id] = k end
      for _, g in ipairs(view.groups) do
        for _, c in ipairs(g.controls) do
          local k = now[c.id]
          if k then c.at, c.text, c.keys = k.at, k.text, k.keys end
        end
      end
    end

    local function tempo()
      if play then play:stop() play = nil end
      if not playing or closed then return end
      play = Timer { interval = 1 / loop.fps, ontick = function()
        if note and os.time() > noteUntil then note = nil paint() end
        local next = (at + 1) % loop.frames
        if frames[next] then
          at, shown = next, frames[next]
          paint()
        end
      end }
      play:start()
    end

    local function redraw()
      frames, kept = {}, 0
      if at >= loop.frames then at = 0 end
    end
    -- Changes one after another, once no frame is half drawn (the engine works
    -- on one thing at a time). A slider dragged on only counts where it is now.
    -- A change answers "still" when the frames stay as they are, or "look" when
    -- only what's looked at changed, not the animation.
    local function soloed() return solo and S.doc.activeLayer .. " " .. tostring(S.zone) or "" end
    local function flush()
      if #waiting == 0 then return end
      local list, moved, looked, failed, fps, was = waiting, false, false, nil, loop.fps, soloed()
      waiting = {}
      for _, w in ipairs(list) do
        local ok, still = pcall(w.fn)
        if not ok then failed = tostring(type(still) == "table" and still.message or still)
        elseif still == "look" then looked = true
        elseif still ~= "still" then moved = true end
      end
      look()
      if moved then dirty, problem = true, nil end
      if moved or looked or was ~= soloed() then redraw() end
      problem = failed or problem
      if loop.fps ~= fps then tempo() end
      paint()
    end

    local function finish()
      local w = writing
      writing = nil
      return w
    end

    local function written(w, header, blobs)
      if not U.spriteOpen(sprite) then return end
      app.sprite = sprite
      -- Undo in Aseprite can bring one back while this window is open.
      if not w.over and newer() then return end
      local tree = SP.sourceTree(sprite)
      SP.assignIds(tree, U.loose)
      local ok, layers, count = pcall(SP.apply, sprite, tree, json.decode(header), blobs, w.keep, true)
      app.refresh()
      if ok then
        dirty = false
        say(layers == 0 and "The animation was removed." or
          "Wrote " .. layers .. " animated layer" .. (layers == 1 and "" or "s") .. ", " .. count .. " frames" ..
          (SP.lastBlocked and "; later frames were kept and tagged" or "") .. ".")
        if M.onApplied then M.onApplied(sprite) end -- tests
      else
        say("Couldn't write the animation: " .. tostring(layers))
      end
    end

    -- The next thing to do: write the animation, or the first frame missing from here on.
    local function begin()
      if writing then
        local w = finish()
        return {
          run = rt.start(function()
            local r = api.result(S)
            local blobs = {}
            for i, b in ipairs(rt.list(r.frames)) do blobs[i] = rt.bytesOf(b) end
            return { header = rt.stringify(r.header), blobs = blobs }
          end),
          writing = true,
          done = function(r) written(w, r.header, r.blobs) end,
        }
      end
      if problem then return nil end
      -- What's shown about the selected zone, whether or not its frames change.
      local aid = canvas.aid()
      if aid then
        aid.aid = true
        return aid
      end
      if not view.searched then
        local of = view
        of.searched = true
        return {
          aid = true, run = rt.start(function() return api.found(S) end),
          done = function(text)
            if view == of and text and text ~= of.found then of.found = text paint() end
          end,
        }
      end
      local w, h = sprite.width, sprite.height
      local size = S.doc.image
      if canvas.compare then
        local k = loop.fixed and at or 0
        if not original[k] then
          return {
            run = rt.start(function() return rt.bytesOf(api.frame(S, k, false, true)) end),
            done = function(bytes) original[k] = picture(bytes, size.w, size.h) paint() end,
          }
        end
      end
      local most = math.max(4, CACHE // (w * h * 4))
      if kept >= most then
        -- Too big to keep it all: let go of what was just played.
        for f in pairs(frames) do
          if (f - at) % loop.frames >= most then frames[f] = nil kept = kept - 1 end
        end
      end
      for k = 0, math.min(loop.frames, most) - 1 do
        local f = (at + k) % loop.frames
        if not frames[f] then
          local only = solo and view.info ~= nil
          return {
            run = rt.start(function() return rt.bytesOf(api.frame(S, f, only)) end),
            done = function(bytes)
              frames[f], kept = picture(bytes, size.w, size.h), kept + 1
              if f == at then
                shown = frames[f]
                paint()
              else news = true end
            end,
          }
        end
      end
    end

    -- Goes on with the job at hand, or the next. False when there's none.
    local function advance(seconds)
      if not job then
        flush()
        job = begin()
      end
      if not job then return false end
      local state, a = job.run(seconds)
      if state ~= "more" then
        local was = job
        job = nil
        if state == "error" then
          if was.aid then was.done(nil)
          elseif was.writing then say("Couldn't write the animation: " .. tostring(a))
          else problem = tostring(a) paint() end
        else was.done(a) end
      end
      return true
    end
    -- One thing after another until the time is up: most frames take far
    -- less than a slice, and the next tick is a while away.
    local function pump(seconds)
      local till = clock() + seconds
      -- What the wand would pick comes first: the pointer waits for it.
      local aiming = canvas.work(seconds / 2)
      local more
      repeat more = advance(math.max(0.001, till - clock())) until not more or clock() >= till
      -- Frames drawn ahead only show as a line under the slider: now and then is enough.
      if news and (not more or clock() - newsAt > 0.1) then
        news, newsAt = false, clock()
        paint()
      end
      return more or aiming
    end

    local function wake() if work and not work.isRunning then work:start() end end

    -- `key`: a later change with the same one replaces it.
    local function change(key, fn)
      if key then
        for i, w in ipairs(waiting) do if w.key == key then table.remove(waiting, i) break end end
      end
      waiting[#waiting + 1] = { key = key, fn = fn }
      if not job then flush() end
      wake()
    end

    -- What's selected changes at once, also while a frame is half drawn: that
    -- has all it needs already. (After changes that still wait, it waits too.)
    local function pickNow(fn)
      if #waiting > 0 then return change(nil, function() fn() return "still" end) end
      local was = soloed()
      fn()
      look()
      if was ~= soloed() then change(nil, function() return "look" end) end
      paint()
      wake()
    end

    -- ---- the sprite changed --------------------------------------------------------
    local stale, settle = false, nil

    local function catchUp()
      stale = false
      if not U.spriteOpen(sprite) then return session.close(true) end
      local head, blobs = read()
      local now = { text = json.encode(head), blobs = blobs }
      if same(seen, now) then return end
      seen = now
      change("art", function()
        local h, b = given(head, blobs)
        api.refresh(S, h, b, api.project(S))
        artRev, original = artRev + 1, {}
      end)
    end

    local function onChange()
      if closed then return end
      stale = true
      if not settle then
        settle = Timer { interval = 0.4, ontick = function()
          settle:stop()
          if closed or not stale then return end
          if not U.spriteOpen(sprite) then return session.close(true) end
          -- A new layer needs an id, which is a change of its own: that waits
          -- until the pointer comes to this window.
          if SP.needsIds(SP.sourceTree(sprite)) then return paint() end
          catchUp()
          paint()
        end }
      end
      settle:stop()
      settle:start()
    end

    -- ---- what the buttons do ----------------------------------------------------------
    local function seed() return math.random(1, 999999) end
    local function refuse(why) if why then app.alert { title = "Pixel Shader", text = why } end end
    local function menu()
      local groups = {}
      for i, g in ipairs(rt.list(api.menu(S))) do
        local items = {}
        for k, m in ipairs(rt.list(g.items)) do
          m.icon = m.icon.length and rt.list(m.icon) or m.icon
          items[k] = m
        end
        groups[i] = { label = g.label, items = items }
      end
      return groups
    end

    local function choices() return menu(), view.info and { id = view.info.mode, preset = view.info.preset } end
    -- A new zone on what's selected in the sprite, or to paint here.
    local function addZone()
      local m = pickMode(dlg, (choices()))
      if not m then return end
      local area, n = picked(), seed()
      change(nil, function()
        local why = api.addZone(S, m.id, m.preset, area, n, true)
        refuse(why)
        if not why and not area and not api.zoneInfo(S).whole and not canvas.painting() then canvas.setTool("brush") end
        return why and "still"
      end)
    end
    local function setMode()
      local z = view.info
      local m = pickMode(dlg, choices())
      if m then
        change(nil, function()
          local why = api.setMode(S, z.id, m.id, m.preset)
          refuse(why)
          return why and "still"
        end)
      end
    end
    -- The layer itself, none of its zones.
    local function setLayer(id)
      pickNow(function()
        api.setLayer(S, id)
        api.selectZone(S, nil)
      end)
    end
    -- `id`: nil for none.
    local function select(id, layer)
      if not id and not view.info then return end
      pickNow(function()
        if layer then api.setLayer(S, layer) end
        api.selectZone(S, id)
      end)
    end
    local function showZone(o, layer)
      change(nil, function()
        api.setLayer(S, layer)
        api.setVisible(S, o.id, not o.visible)
      end)
    end
    local function showLayer(l) change(nil, function() api.setEye(S, l.id, not l.visible) return "look" end) end
    local function setMerged(l)
      change(nil, function()
        local why = api.setMerged(S, l.id, not l.merged)
        refuse(why)
        return why and "still"
      end)
    end
    local function setSolo()
      solo = not solo
      change(nil, function() return "look" end)
    end
    local function copyZone()
      local z, n = view.info, seed()
      change(nil, function()
        local why = api.duplicate(S, z.id, n)
        refuse(why)
        if not why and not canvas.painting() then canvas.setTool("brush") end
        return why and "still"
      end)
    end
    local function deleteZone() local z = view.info change(nil, function() api.deleteZone(S, z.id) end) end

    -- `area`: picked pixels, or nil for everything drawn on the layer.
    local function setArea(how, area)
      local id = view.info.id
      change(nil, function() api.setArea(S, id, area, how) end)
    end
    -- The zone's area as Aseprite's selection.
    local function showArea()
      local bytes, w = rt.bytesOf(api.areaOf(S, view.info.id)), S.doc.image.w
      local sel = Selection()
      local before, from = nil, 0
      local function put(row, y0, y1)
        local i = 1
        while row do
          local a, b = row:find("\1+", i)
          if not a then break end
          sel:add(Rectangle(a - 1, y0, b - a + 1, y1 - y0))
          i = b + 1
        end
      end
      local h = #bytes // w
      for y = 0, h do
        local row = y < h and bytes:sub(y * w + 1, y * w + w) or nil
        if row ~= before then
          put(before, from, y)
          before, from = row, y
        end
      end
      app.sprite = sprite
      sprite.selection = sel
      app.refresh()
    end
    local function setMarks(clear)
      local id, area = view.info.id, not clear and picked() or nil
      if not clear and not area then return end
      change(nil, function()
        if api.setMarks(S, id, area) == 0 and not clear then refuse("The selection is outside the zone.") return "still" end
      end)
    end
    local function colourOf(hex)
      local r, g, b = hex:match("^#(%x%x)(%x%x)(%x%x)")
      return Color { r = tonumber(r, 16), g = tonumber(g, 16), b = tonumber(b, 16) }
    end
    local function setColour(slot)
      local z = view.info
      local d = Dialog { title = slot.label, parent = dlg }
      d:color {
        id = "c", color = colourOf(slot.hex ~= "" and slot.hex or "#ffffff"),
        onchange = function()
          local c = d.data.c
          change("colour:" .. slot.id, function() api.setColour(S, z.id, slot.id, string.format("#%02x%02x%02x", c.red, c.green, c.blue)) end)
        end,
      }
      d:button { text = "OK", focus = true }
      d:show()
    end
    local function rename()
      local z = view.info
      local d = Dialog { title = "Name", parent = dlg }
      d:entry { id = "name", text = z.name, focus = true }
      d:button { id = "ok", text = "OK" }
      d:button { text = "Cancel" }
      d:show()
      if d.data.ok then change(nil, function() api.rename(S, z.id, d.data.name) return "still" end) dirty = true end
    end
    local function undo() change(nil, function() return not api.undo(S) and "still" or nil end) end
    local function redo() change(nil, function() return not api.redo(S) and "still" or nil end) end
    local function setLoop(seconds, fps)
      change("loop", function() api.setLoop(S, seconds, fps) end)
    end
    local function toggle()
      playing = not playing
      tempo()
    end
    local function pause() if playing then toggle() end end
    local function go(f)
      pause()
      at = math.max(0, math.min(loop.frames - 1, f))
      if frames[at] then shown = frames[at] end
      wake()
      paint()
    end
    local function toggleKey(id)
      pause()
      local z, f = view.info.id, at
      change(nil, function() api.toggleKey(S, z, id, f) end)
    end
    local function dropKey()
      local z, k = view.info.id, chosen
      chosen = nil
      change(nil, function() api.toggleKey(S, z, k.track, k.frame) end)
    end

    -- What's done now and then.
    local function more()
      local z = view.info
      local does = pickItem("More", dlg, {
        { text = "Rename…", off = not z, value = rename },
        { text = "Reset settings", off = not z, value = function() change(nil, function() api.resetZone(S, z.id) end) end },
        { text = "Select area in sprite", off = not z, value = showArea },
        { text = "Animate only the selection", off = not anySelected(), value = function()
          local area = picked()
          change(nil, function() api.setClip(S, area) end)
        end },
        { text = "Animate the whole canvas", off = not loop.clip, value = function() change(nil, function() api.setClip(S, nil) end) end },
      })
      if does then does() end
    end
    local function setBlend()
      local z, items = view.info, {}
      for i, b in ipairs(rt.list(api.blends())) do items[i] = { text = b.label, on = b.id == z.mix.blend, value = b.id } end
      local b = pickItem("Blend", dlg, items)
      if b then change(nil, function() api.setMix(S, z.id, z.mix.opacity, b) end) end
    end

    local function write()
      if writing or (job and job.writing) then return end
      if not U.spriteOpen(sprite) then return end
      if stale then catchUp() end
      if not api.moving(S) and not SP.savedProject(sprite) then
        return refuse("Nothing is animated yet.")
      end
      local keep = U.keepPrevious(sprite, dlg and dlg.data.keep == true)
      if keep == nil then return end
      writing = { keep = keep }
      say("Writing the animation…")
      wake()
    end

    -- ---- drawing the window --------------------------------------------------------------
    local hot, focused = {}, nil
    local LABEL = 62 -- the width of a setting's name

    local function drawNote(P, x, y, w, bottom)
      local text = problem or note
      if not text then return end
      local lines = P.wrap(text, w - 8)
      local h = #lines * 10 + 4
      P.fill(x, bottom - h, w, h, "tooltip_face")
      for i, l in ipairs(lines) do P.text(l, x + 4, bottom - h + 3 + (i - 1) * 10, "tooltip_text") end
    end

    -- Play, and the loop's frames: those drawn so far, and which one it's at.
    local STEP = 60 -- where the frames start
    local function drawTransport(P, x, y, w)
      P.button(x, y, 26, { name = "play", icon = playing and "pause" or "play", click = toggle, hint = "Play or pause (Enter)." })
      P.button(x + 26, y, 16, { icon = "prev", click = function() go((at - 1) % loop.frames) end, hint = "The frame before (,)." })
      P.button(x + 42, y, 16, { icon = "next", click = function() go((at + 1) % loop.frames) end, hint = "The next frame (.)." })
      local n = loop.frames
      local bx, bw = x + STEP, w - STEP
      P.part("mini_slider_empty", bx, y, bw, ROW)
      local ix, iw = bx + 2, bw - 4
      if kept < n then
        for f in pairs(frames) do
          local a, b = f * iw // n, (f + 1) * iw // n
          P.fill(ix + a, y + ROW - 5, math.max(1, b - a), 1, "disabled")
        end
      end
      P.fill(ix + at * iw // n, y + 2, math.max(2, iw // n), ROW - 5, "selected")
      local s = (at + 1) .. "/" .. n
      P.text(s, bx + bw - P.width(s) - 5, y + 3, "slider_empty_text")
      P.on(bx, y, bw, ROW, { name = "frames", drag = function(mx) go((mx - ix) * n // iw) end })
    end

    -- A lane for each setting with keys, under the frames.
    local LANE, LANES = 11, 4
    local EASES = { { value = "smooth", label = "Smooth" }, { value = "linear", label = "Linear" }, { value = "in", label = "In" }, { value = "out", label = "Out" }, { value = "hold", label = "Hold" } }
    local carried -- the key being dragged: { track, from, to }
    local function lanesHeight()
      local n = #view.tracks
      if n == 0 then return 0 end
      return math.min(n, LANES) * LANE + 6 + 2 + (chosen and ROW + 1 or 0)
    end
    local function drawLanes(P, x, y, w)
      local list = view.tracks
      if #list == 0 then return end
      local n = loop.frames
      local h = math.min(#list, LANES) * LANE + 6
      local rows, ease = {}, nil
      for i, t in ipairs(list) do
        rows[i] = { draw = function(rx, ry, rw, c)
          P.text(t.label, rx + 2, ry + 2, c, STEP - 8)
          local ix, iw = x + STEP + 2, math.min(w - STEP - 4, rx + rw - x - STEP - 2)
          local function px(f) return ix + f * iw // n + math.max(2, iw // n) // 2 end
          P.fill(ix, ry + LANE // 2, iw, 1, "disabled")
          P.fill(px(at), ry, 1, LANE, "selected")
          P.on(ix, ry, iw, LANE, { name = "lane " .. t.id, drag = function(mx) chosen = nil go((mx - ix) * n // iw) end })
          for _, k in ipairs(t.keys) do
            local here = chosen and chosen.track == t.id and chosen.frame == k.frame
            if here then ease = k.ease end
            local f = carried and carried.track == t.id and carried.from == k.frame and carried.to or k.frame
            P.icon("key", px(f) - 2, ry + 3, here and "selected" or c)
            P.on(px(f) - 4, ry, 9, LANE, { name = "key " .. t.id .. " " .. k.frame, cursor = "POINTER", hint = t.label .. ": " .. k.text .. ". Drag it to another frame, or press Delete.", press = function(ev)
              local id, from, x0 = view.info.id, k.frame, ev.x
              chosen = { track = t.id, frame = from }
              go(from)
              return {
                move = function(mx)
                  if not carried and math.abs(mx - x0) < 3 then return end
                  carried = { track = t.id, from = from, to = math.max(0, math.min(n - 1, (mx - ix) * n // iw)) }
                  go(carried.to)
                end,
                up = function()
                  local to = carried and carried.to
                  carried = nil
                  if not to or to == from then return end
                  chosen = { track = t.id, frame = to }
                  change(nil, function() api.moveKey(S, id, t.id, from, to) end)
                end,
              }
            end })
          end
        end }
      end
      P.list(x, y, w, h, rows, LANE, scrolls.tracks)
      if chosen then
        if not ease then
          -- It's gone (undone, or taken away).
          if not carried and #waiting == 0 then chosen = nil end
          return
        end
        local id, k = view.info.id, chosen
        P.choice(x + STEP, y + h + 1, w - STEP - 18, EASES, ease, function(v) change(nil, function() api.easeKey(S, id, k.track, k.frame, v) end) end, "How it leaves this key for the next.")
        P.button(x + w - 17, y + h + 1, 17, { name = "drop key", icon = "cross", click = dropKey, hint = "Take the key away (Delete)." })
      end
    end

    local LENGTHS = { min = 0.5, step = 0.5, steps = 23 } -- 0.5 to 12 s
    local function drawLoop(P, x, y, w)
      local half = (w - 3) // 2
      local function secs(s) return (string.format("%.2f", s):gsub("%.?0+$", "")) .. " s" end
      P.slider(x, y, half, {
        name = "loop", at = math.floor((loop.seconds - LENGTHS.min) / LENGTHS.step + 0.5), steps = LENGTHS.steps, text = "Loop " .. secs(loop.seconds), off = loop.fixed,
        hint = loop.fixed and "The art is drawn frame by frame: the loop is as long as that." or "How long the loop is.",
        set = function(v)
          loop.seconds = LENGTHS.min + v * LENGTHS.step
          setLoop(loop.seconds, loop.fps)
        end,
      })
      P.slider(x + half + 3, y, w - half - 3, {
        name = "fps", at = loop.fps - 1, steps = 29, text = loop.fps .. " fps", off = loop.fixed,
        hint = "Frames per second. Frames in the sprite: seconds times this.",
        set = function(v)
          loop.fps = v + 1
          setLoop(loop.seconds, v + 1)
        end,
      })
    end

    -- ---- the layers and their zones
    local thumbs = {}
    local function thumb(id)
      if thumbs.rev ~= artRev then thumbs = { rev = artRev } end
      if thumbs[id] == nil then
        local t = api.thumbnail(S, id, 12)
        thumbs[id] = t and picture(rt.bytesOf(t.data), t.w, t.h) or false
      end
      return thumbs[id]
    end

    local LAYER = 16
    -- Whether a row's small button was what was clicked.
    local function within(ev, x, w) return ev.x >= x and ev.x < x + w end
    local function layerRow(P, l)
      local ex, fx, ox
      return {
        h = LAYER, on = l.active and not view.info, name = "layer " .. l.name,
        hint = l.group and not l.merged and "Click the icon at the right to animate the whole group as one." or nil,
        click = function(ev)
          if within(ev, ex, 11) then showLayer(l)
          elseif fx and within(ev, fx, 9) then folded[l.id] = not folded[l.id]
          elseif ox and within(ev, ox, 11) then setMerged(l)
          elseif l.group and not l.merged then folded[l.id] = not folded[l.id]
          elseif not l.active or view.info then setLayer(l.id) end
        end,
        draw = function(x, y, w, c)
          if l.active and view.info then P.fill(x, y, 2, LAYER, "selected") end
          if not l.shown then c = "disabled" end
          ex = x + 3
          P.icon(l.visible and "eye" or "shut", x + 5, y + 5, c)
          local tx, right = x + 16 + l.depth * 7, x + w - 3
          if l.group then
            if not l.merged then
              fx = tx
              P.icon(folded[l.id] and "folded" or "open", tx + 1, y + (folded[l.id] and 4 or 6), c)
              tx = tx + 11
            end
            ox = right - 9
            P.icon("one", ox + 1, y + 4, l.merged and c or "disabled")
            right = ox - 2
          end
          if not l.group or l.merged then
            local img = thumb(l.id)
            if img then P.image(img, tx + (12 - img.width) // 2, y + 2 + (12 - img.height) // 2) end
            tx = tx + 15
          end
          if l.moving then
            P.icon("dot", right - 5, y + 6, c)
            right = right - 8
          end
          P.text(l.name, tx, y + 5, c, right - tx)
        end,
      }
    end
    local function zoneRow(P, l, o)
      local ex
      return {
        on = o.selected, zone = o.id, layer = l.id, name = "zone " .. o.name,
        click = function(ev)
          if within(ev, ex, 11) then showZone(o, l.id)
          elseif not o.selected then select(o.id, l.id) end
        end,
        double = function()
          if not within(mouse, ex, 11) and o.selected then rename() end
        end,
        draw = function(x, y, w, c)
          ex = x + 3
          if l.active and not o.selected then P.fill(x, y, 2, LINE, "selected") end
          if not o.visible then c = "disabled" end
          P.icon(o.visible and "eye" or "shut", x + 5, y + 3, c)
          local tx = x + 23 + l.depth * 7
          local img = UI.modeIcon(o.mode, o.iconRows, P.colour(type(c) == "string" and c or "text"))
          P.image(img, tx + (12 - img.width) // 2, y + (LINE - img.height) // 2)
          P.text(o.name, tx + 15, y + 3, c, x + w - tx - 17)
        end,
      }
    end

    local function drawLayers(P, x, y, w, h)
      local rows, hidden, brothers, place = {}, {}, 0, 0
      for _, l in ipairs(view.layers) do
        hidden[l.id] = hidden[l.parent] or folded[l.parent] or false
        if not hidden[l.id] then
          rows[#rows + 1] = layerRow(P, l)
          for _, o in ipairs(l.zones) do rows[#rows + 1] = zoneRow(P, l, o) end
        end
        if l.active then
          brothers = #l.zones
          for i, o in ipairs(l.zones) do if o.selected then place = i end end
        end
      end
      P.list(x, y, w, h, rows, LINE, scrolls.layers, function() select(nil) end)
      y = y + h + 1
      local z, bw = view.info, 17
      local wide = w - 6 * bw - 3
      P.button(x, y, wide, { name = "add", icon = "plus", text = anySelected() and "Selection" or "Add", click = addZone,
        hint = anySelected() and "Animate what's selected in the sprite (N)." or "Add an animation to the layer, then paint where it goes (N)." })
      local bx = x + wide + 3
      local function tool(name, icon, off, click, hint, on)
        P.button(bx, y, bw, { name = name, icon = icon, off = off, click = click, hint = hint, on = on })
        bx = bx + bw
      end
      tool("up", "up", not z or place <= 1, function() change(nil, function() api.moveZone(S, z.id, 1) end) end, "In front of the zone above.")
      tool("down", "down", not z or place == 0 or place >= brothers, function() change(nil, function() api.moveZone(S, z.id, -1) end) end, "Behind the zone below.")
      tool("solo", "solo", not z and not solo, setSolo, "Play only this zone (S).", solo)
      tool("copy", "copy", not z, copyZone, "The same settings again, to paint somewhere else.")
      tool("delete", "cross", not z, deleteZone, "Delete the zone (Delete).")
      tool("more", "more", false, more, "More.")
      return y + ROW + 3
    end

    -- ---- the zone's settings
    local function label(P, x, y, s, hint)
      P.text(s, x, y + 3, nil, LABEL - 4)
      if hint and hint ~= "" then P.on(x, y, LABEL, ROW, { hint = hint }) end
    end
    -- Buttons side by side, sharing the width.
    local function share(P, x, y, w, list)
      for i, b in ipairs(list) do
        local a, e = x + (i - 1) * w // #list, x + i * w // #list
        P.button(a, y, e - a, b)
      end
    end
    local SWATCHES = { "#fff3a8", "#d9ff8c", "#ffffff", "#ffb36b", "#ff7a5c", "#9fe8ff", "#e6b8ff" }

    local function drawSettings(P, x, y, w, h)
      local z = view.info
      if not z then return end
      local bar, keys = 5, 11
      local cx, full = x + LABEL, w - LABEL - bar
      local cw = full - keys
      local scroll = scrolls.settings
      P.on(x, y, w, h, { wheel = function(d) scroll.at = scroll.at + d * ROW end })
      local top = y - scroll.at
      local yy = top
      P.clip(x, y, w - bar, h, function()
        P.button(x, yy, w - bar - 18, { name = "mode", image = function(c)
          return UI.modeIcon(z.mode, z.iconRows, c)
        end, text = z.label, left = true, open = true, click = setMode, hint = z.blurb })
        P.button(x + w - bar - 17, yy, 17, { icon = "dice", click = function()
          local s = seed()
          change(nil, function() api.reroll(S, z.id, s) end)
        end, hint = "New random pieces and timing." })
        yy = yy + ROW + 2
        if z.pixels == 0 and not z.whole then
          for _, l in ipairs(P.wrap(z.tip, w - bar - 4)) do
            P.text(l, x + 2, yy + 1)
            yy = yy + 10
          end
          yy = yy + 3
          share(P, x, yy, w - bar, {
            { name = "start paint", text = "Paint", on = canvas.tool == "brush", click = function() canvas.setTool("brush") end },
            { name = "start wand", text = "Wand", on = canvas.tool == "wand", click = function() canvas.setTool("wand") end },
            { name = "everything", text = "Everything", click = function() setArea("set") end, hint = "All that's drawn on the layer." },
          })
          yy = yy + ROW + 1
        elseif not z.whole then
          label(P, x, yy, "Area", "The pixels it animates. Paint on the picture to change them.")
          share(P, cx, yy, full, {
            { name = "all", text = "All", click = function() setArea("set") end, hint = "All that's drawn on the layer." },
            { name = "grow", text = "Grow", off = z.pixels == 0, click = function() change(nil, function() api.grow(S, z.id, 1) end) end, hint = "One pixel wider all around." },
            { name = "shrink", text = "Shrink", off = z.pixels == 0, click = function() change(nil, function() api.grow(S, z.id, -1) end) end, hint = "One pixel less all around." },
            { name = "clear", text = "Clear", off = z.pixels == 0, click = function() change(nil, function() api.clearArea(S, z.id) end) end, hint = "Start the area over." },
          })
          yy = yy + ROW + 1
        end
        local sel = anySelected()
        if sel then
          local function take(how) return function() setArea(how, picked()) end end
          label(P, x, yy, "Selection", "What's selected in the sprite.")
          share(P, cx, yy, full, {
            { name = "selection set", text = "Set", click = take("set"), hint = "Only what's selected in the sprite." },
            { name = "selection add", text = "Add", click = take("add"), hint = "What's selected as well." },
            { name = "selection cut", text = "Cut", click = take("cut"), hint = "Not what's selected." },
          })
          yy = yy + ROW + 1
        end
        if view.marks then
          local what = view.marks.what
          local split = what == "pieces"
          label(P, x, yy, what:sub(1, 1):upper() .. what:sub(2))
          local list = {
            { name = "mark", text = split and "Mark" or "Paint", on = canvas.tool == "marks", click = function() canvas.setTool(canvas.tool == "marks" and "select" or "marks") end, hint = (split and "Mark the " or "Paint the ") .. what .. " in the picture." },
            { name = "clear marks", text = "Clear", off = view.marks.count == 0, click = function() setMarks(true) end },
          }
          if sel then table.insert(list, 2, { name = "marks from selection", text = "Selection", click = function() setMarks() end, hint = "What's selected in the sprite." }) end
          share(P, cx, yy, full, list)
          yy = yy + ROW + 1
        end
        local function colourRows()
          for _, slot in ipairs(z.slots) do
            local main = slot.id == "main"
            local tag = main and "" or " " .. slot.id
            label(P, x, yy, slot.label)
            local picking = canvas.tool == "picker" and canvas.picking == "colour" and canvas.slot == slot.id
            P.button(cx + full - 17, yy, 17, { name = "pick colour" .. tag, icon = "picker", on = picking, click = function() canvas.pick("colour", slot.id) end,
              hint = main and "Take a colour from the art, on any layer (I)." or "Take a colour from the art, on any layer." })
            local drop = not main and slot.set
            local first = main and math.max(20, full - 19 - #SWATCHES * 11) or full - 18 - (drop and 17 or 0)
            P.button(cx, yy, first, { name = "colour" .. tag, text = slot.hex == "" and (slot.id:match("^c%d$") and "Add" or "Auto") or "", click = function() setColour(slot) end })
            if slot.hex ~= "" then P.fill(cx + 3, yy + 3, first - 6, ROW - 7, colourOf(slot.hex)) end
            if drop then
              P.button(cx + full - 34, yy, 17, { name = "clear colour" .. tag, icon = "cross", click = function() change(nil, function() api.setColour(S, z.id, slot.id, "") end) end, hint = "Leave it to be worked out." })
            end
            if main then
              for i, hex in ipairs(SWATCHES) do
                local sx = cx + first + 1 + (i - 1) * 11
                if sx + 10 > cx + full - 17 then break end
                if hex == slot.hex:lower() then P.fill(sx, yy + 1, 10, ROW - 3, "text") end
                P.fill(sx + 1, yy + 2, 8, ROW - 5, colourOf(hex))
                P.on(sx, yy, 11, ROW, { name = "swatch " .. hex, click = function() change(nil, function() api.setColour(S, z.id, "main", hex) end) end })
              end
            end
            yy = yy + ROW + 1
          end
        end
        local function shapeRow()
          if not z.stamps then return end
          label(P, x, yy + 1, "Shapes", "Small shapes from the art to scatter. Click one to drop it.")
          local sx = cx
          for i, t in ipairs(z.stamps) do
            P.part(P.inside(sx, yy, 15, 15) and "buttonset_item_hot" or "buttonset_item_normal", sx, yy, 15, 16)
            t.img = t.img or picture(rt.bytesOf(t.data), t.w, t.h)
            local k = math.min(1, 9 / t.w, 9 / t.h)
            local tw, th = math.max(1, math.floor(t.w * k)), math.max(1, math.floor(t.h * k))
            P.gc:drawImage(t.img, Rectangle(0, 0, t.w, t.h), Rectangle(sx + (15 - tw) // 2, yy + (15 - th) // 2, tw, th))
            P.on(sx, yy, 15, 16, { name = "shape " .. i, hint = "Drop this shape.", click = function() change(nil, function() api.dropShape(S, z.id, i - 1) end) end })
            sx = sx + 15
          end
          P.button(cx + full - 17, yy + 1, 17, { name = "pick shape", icon = "picker", on = canvas.tool == "picker" and canvas.picking == "shape", click = function() canvas.pick("shape") end, hint = "Pick a small shape in the art, on any layer." })
          yy = yy + 18
        end
        if view.found ~= "" then
          P.text(view.found, cx, yy + 1, "disabled", full)
          yy = yy + 11
        end
        for _, g in ipairs(view.groups) do
          yy = yy + 3
          -- (A group named after its first setting needs no name of its own.)
          local named = g.title ~= g.controls[1].label
          local tx = x
          if named then
            P.text(g.title, x, yy + 1, "separator_label", w - bar)
            tx = x + P.width(P.fit(g.title, w - bar)) + 4
          end
          P.fill(tx, yy + (named and 5 or 0), math.max(0, x + w - bar - tx), 1, "separator_label")
          yy = yy + (named and 11 or 4)
          for _, c in ipairs(g.controls) do
            local off = c.locked ~= ""
            local hint = off and "Played by " .. c.locked .. " made in the Pixel Shader app. Open the sprite there to change it." or c.hint
            label(P, x, yy, c.label, hint)
            if c.kind == "select" then
              yy = yy + P.choice(cx, yy, full, c.choices, c.value, function(v)
                change(nil, function() api.setParam(S, z.id, c.id, v) end)
              end, nil, off, c.id)
            else
              local moves = c.keys == "on" or c.keys == "here"
              P.slider(cx, yy, cw, {
                name = c.id, at = c.at, steps = c.steps, start = c.start, text = off and c.locked or c.text, off = off,
                focused = focused == c.id, focus = function() focused = c.id end,
                set = function(v)
                  if v == c.at then return end
                  -- One with keys gets one at the frame shown.
                  if moves then pause() end
                  c.at, c.text = v, api.reads(S, z.id, c.id, v)
                  local f = at
                  change("slide:" .. c.id, function() api.slide(S, z.id, c.id, v, f) end)
                end,
              })
              if c.keys ~= "no" and not off then
                P.icon(c.keys == "here" and "key" or "nokey", cx + cw + 4, yy + 4, moves and "selected" or P.inside(cx + cw + 1, yy, keys, ROW) and "text" or "disabled")
                P.on(cx + cw + 1, yy, keys, ROW, { name = "keyframe " .. c.id, click = function() toggleKey(c.id) end,
                  hint = c.keys == "here" and "Take away the key at this frame." or "Set a key at this frame: the setting then changes over the loop." })
              end
              yy = yy + ROW
            end
            yy = yy + 1
          end
          if g.id == "look" then
            colourRows()
            shapeRow()
          end
        end
        if z.mix then
          yy = yy + 3
          P.fill(x, yy, w - bar, 1, "separator_label")
          yy = yy + 4
          label(P, x, yy, "Opacity")
          P.slider(cx, yy, cw, { name = "opacity", at = math.floor(z.mix.opacity * 100 / 255 + 0.5), steps = 100, start = 100, text = math.floor(z.mix.opacity * 100 / 255 + 0.5) .. "%", set = function(v)
            local blend, o = z.mix.blend, math.floor(v * 255 / 100 + 0.5)
            z.mix.opacity = o
            change("opacity", function() api.setMix(S, z.id, o, blend) end)
          end })
          yy = yy + ROW + 1
          label(P, x, yy, "Blend")
          local name = z.mix.blend
          P.button(cx, yy, full, { name = "blend", text = name:sub(1, 1):upper() .. name:sub(2):gsub("[-_]", " "), left = true, open = true, click = setBlend })
          yy = yy + ROW + 1
        end
      end)
      local total = yy - top + 4
      scroll.at = math.max(0, math.min(scroll.at, total - h))
      P.scrollbar(x + w - 3, y, h, total, scroll)
    end

    local function draw(ev)
      if closed or not view then return end
      follow()
      local over = UI.find(hot, mouse.x, mouse.y, "row")
      local P = UI.painter(ev.context, mouse)
      P.fill(0, 0, P.w, P.h, "window_face")
      local rw = math.max(200, math.min(280, P.w * 34 // 100))
      local TOOLS = 17
      local x, w = TOOLS + 3, P.w - rw - PAD - TOOLS - 3
      local foot = 2 * (ROW + 2) + lanesHeight()
      canvas.drawTools(P, 0, 0, TOOLS)
      P.button(0, P.h - 2 * TOOLS + 1, TOOLS, { name = "undo", icon = "undo", h = TOOLS, off = S.past.length == 0, click = undo, hint = "Undo (in this window)." })
      P.button(0, P.h - TOOLS, TOOLS, { name = "redo", icon = "redo", h = TOOLS, off = S.future.length == 0, click = redo, hint = "Redo." })
      canvas.drawOptions(P, x, 0, w)
      local cy = ROW + 2
      local ch = P.h - foot - cy
      canvas.draw(P, x, cy, w, ch, ch + lanesHeight(), canvas.compare and original[loop.fixed and at or 0] or shown, over and over.row.zone and over.row)
      drawNote(P, x + 3, cy + 3, w - 6, cy + ch - 3)
      local y = cy + ch + 2
      drawTransport(P, x, y, w)
      drawLanes(P, x, y + ROW + 1, w)
      drawLoop(P, x, P.h - ROW, w)
      local rx = P.w - rw
      y = drawLayers(P, rx, 0, rw, math.max(62, P.h * 32 // 100))
      drawSettings(P, rx, y, rw, P.h - y)
      if mouse.tip then P.tip(mouse.tip, mouse.x, mouse.y) end
      hot = P.hot
    end

    local function nudge(by)
      for _, g in ipairs(view.groups) do
        for _, c in ipairs(g.controls) do
          if c.id == focused and c.kind == "slider" and c.locked == "" then
            local v, id = math.max(0, math.min(c.steps, c.at + by)), view.info.id
            if c.keys == "on" or c.keys == "here" then pause() end
            c.at = v
            local f = at
            change("slide:" .. c.id, function() api.slide(S, id, c.id, v, f) end)
            return true
          end
        end
      end
      return false
    end

    local function onKey(ev)
      if closed or not view then return end
      local used = true
      local z = view.info
      if ev.ctrlKey or ev.metaKey then
        if ev.code == "KeyZ" then if ev.shiftKey then redo() else undo() end
        elseif ev.code == "KeyY" then redo()
        else used = false end
      elseif ev.code == "Enter" or ev.code == "NumpadEnter" then toggle() paint()
      elseif ev.code == "Comma" then go((at - 1) % loop.frames)
      elseif ev.code == "Period" then go((at + 1) % loop.frames)
      elseif ev.code == "KeyN" then addZone()
      elseif ev.code == "KeyS" then if z or solo then setSolo() end
      elseif ev.code == "Escape" then
        -- Drops what's being drawn, then the tool, then what's selected; after that it closes the window.
        if canvas.cancel() then paint()
        elseif canvas.tool == "picker" then canvas.endPick()
        elseif canvas.tool ~= "select" then canvas.setTool("select")
        elseif z then select(nil)
        else used = false end
      elseif ev.code == "Delete" or ev.code == "Backspace" then
        if chosen then dropKey() elseif z then deleteZone() end
      elseif ev.code == "ArrowLeft" or ev.code == "ArrowRight" then used = z ~= nil and nudge(ev.code == "ArrowLeft" and -1 or 1)
      else used = canvas.key(ev) end
      if used and ev.stopPropagation then ev:stopPropagation() end
    end
    local function onKeyUp(ev)
      if closed or not view then return end
      local used, tapped = canvas.keyUp(ev)
      if tapped then toggle() paint() end
      if used and ev.stopPropagation then ev:stopPropagation() end
    end

    -- ---- the window ---------------------------------------------------------------------
    function session.close(quiet)
      if closed then return end
      closed = true
      if current == session then current = nil end
      if work then work:stop() end
      if play then play:stop() end
      if canvas then canvas.cancel() end
      if settle then settle:stop() end
      if mouse then mouse.stop() end
      pcall(function() sprite.events:off(onChange) end)
      if dlg then
        pcall(function()
          local b = dlg.bounds
          prefs.editor = { x = b.x, y = b.y, w = b.width, h = b.height }
        end)
        dlg:close()
      end
      -- Closed with changes that aren't in the sprite yet.
      if quiet or not U.spriteOpen(sprite) then return end
      if #waiting > 0 then -- a change made while a frame was drawn
        while job do advance(math.huge) end
        flush()
      end
      if not dirty then return end
      if not api.moving(S) and not SP.savedProject(sprite) then return end
      -- Undo brought back one from a newer version: writing replaces it, so that's asked instead.
      local over = isNewer()
      if over then
        if U.ask("Pixel Shader", { "The sprite has an animation from a newer version of Pixel Shader again.", "Writing your latest changes replaces it." },
          { "Discard my changes", "Replace it" }) ~= 2 then return end
      elseif U.ask("Pixel Shader", { "The sprite doesn't have your latest changes to the animation." }, { "Write them", "Discard them" }) ~= 1 then return end
      local keep = U.keepPrevious(sprite, false)
      if keep == nil then return end
      while job do advance(math.huge) end
      flush()
      writing = { keep = keep, over = over }
      advance(math.huge)
    end

    local head, blobs = read()
    seen = { text = json.encode(head), blobs = blobs }
    head.project = SP.savedProject(sprite)
    local ok, opened = pcall(function() return api.open(given(head, blobs)) end)
    if not ok then
      return app.alert { title = "Pixel Shader", text = { "This sprite can't be opened: " .. tostring(type(opened) == "table" and opened.message or opened) } }
    end
    S = opened
    current = session
    canvas = M.canvas {
      api = api, rt = rt, S = S, prefs = prefs, change = change, wake = wake, say = say, repaint = paint,
      setLayer = setLayer, select = select,
      view = function() return view end, at = function() return at end, rev = function() return rev end, artRev = function() return artRev end,
      mouse = function() return mouse end, solo = function() return solo and view.info ~= nil end,
    }
    look()

    mouse = UI.mouse(function() return hot end, paint)
    local cursor
    local function pointer()
      local c = mouse.cursor()
      if c ~= cursor then
        cursor = c
        dlg:modify { id = "view", mouseCursor = MouseCursor[c] }
      end
    end
    local function onMove(ev)
      if stale and not canvas.busy() then catchUp() end
      mouse.move(ev)
      pointer()
    end
    dlg = Dialog { title = "Pixel Shader", resizeable = true, onclose = function() session.close() end }
    dlg:canvas {
      id = "view", width = 640, height = 380, hexpand = true, vexpand = true, autoscaling = true, focus = true, items = function() return hot end, -- tests
      onpaint = draw, onkeydown = onKey, onkeyup = onKeyUp, ontouchmagnify = function(ev) canvas.pinch(ev.magnification or 0) end,
      onmousemove = onMove, onmousedown = mouse.press, onmouseup = mouse.release, ondblclick = mouse.twice, onwheel = mouse.wheel,
    }
    dlg:check { id = "keep", text = "Keep the previous animation, hidden", selected = false, hexpand = false }
    dlg:button { id = "write", text = "Write to Sprite", focus = false, onclick = write }
    dlg:button { id = "close", text = "Close", onclick = function() session.close() end }
    work = Timer { interval = 0.005, ontick = function() if closed or not pump(SLICE) then work:stop() end end }
    sprite.events:on("change", onChange)
    local p = prefs.editor
    dlg:show { wait = false, bounds = p and p.w and Rectangle(p.x, p.y, p.w, p.h) or nil }
    tempo()
    wake()
    return session
  end

  return Editor
end
