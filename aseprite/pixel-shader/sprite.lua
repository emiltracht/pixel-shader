-- Reading the sprite for the web app, and writing the animation back.
--
-- Layout after an export (bottom to top):
--   Background            (if the sprite has one; Aseprite keeps it outside groups)
--   Source                your layers, untouched, continuous, one picture held across all frames.
--                         Each animated layer plays on "<name> [ANIM]" right above it
--                         (its original is hidden), "<name> FX [ANIM]" above that holds
--                         its effects. Nothing else is copied, except a still
--                         layer given another blend mode or opacity in the app,
--                         so stacking and blend modes stay as you drew them.
-- The Source group carries everything needed to reopen the animation.
-- Edit the art in the source layers: that's what the app reads.
--
-- Exports before 0.5.0 hid Source and put a copy of every layer in an Anim
-- group on top. Those files still open (the saved animation is read off the
-- Anim group) and the next export rewrites them in this layout.

local S = {}

local KEY = "pixel-shader"
-- Largest frame the app sends (its canvas limit).
local MAX_PIXELS = 16000000
-- And all distinct frames of one export together (1 GiB of pixels).
local MAX_TOTAL_PIXELS = 256000000
-- After the name of a layer an export animated, to tell it from your own.
local ANIM = " [ANIM]"

-- Aseprite's blend modes in file order (the web app's BLEND_MODES).
local BLEND_NAMES = { "NORMAL", "MULTIPLY", "SCREEN", "OVERLAY", "DARKEN", "LIGHTEN", "COLOR_DODGE", "COLOR_BURN",
  "HARD_LIGHT", "SOFT_LIGHT", "DIFFERENCE", "EXCLUSION", "HSL_HUE", "HSL_SATURATION", "HSL_COLOR", "HSL_LUMINOSITY",
  "ADDITION", "SUBTRACT", "DIVIDE" }
local BLEND_INDEX = {}
for i, n in ipairs(BLEND_NAMES) do
  if BlendMode[n] ~= nil then BLEND_INDEX[BlendMode[n]] = i - 1 end
end

local function props(layer) return layer.properties(KEY) end
local function role(layer) return props(layer).role end
S.role = role

-- Shown, as far as the user is concerned: a source layer hidden only
-- because its animation plays above it counts as shown.
local function shown(layer) return layer.isVisible or props(layer).hiddenForAnim == true end

local function randomHex(n, random)
  local bytes = random(n)
  return (bytes:gsub(".", function(c) return string.format("%02x", c:byte()) end))
end

-- The Anim group older exports made (see the top), or nil.
function S.animGroup(sprite)
  for _, l in ipairs(sprite.layers) do
    if l.isGroup and role(l) == "anim" then return l end
  end
end

function S.sourceGroup(sprite)
  for _, l in ipairs(sprite.layers) do
    if l.isGroup and role(l) == "source" then return l end
  end
end

-- Where the last export saved the animation: the Source group, or the Anim
-- group of an older export.
local function holder(sprite)
  for _, g in ipairs({ S.sourceGroup(sprite) or false, S.animGroup(sprite) or false }) do
    if g and type(props(g).project) == "string" then return g end
  end
end

-- What the last export saved, or nil.
function S.savedProject(sprite)
  local h = holder(sprite)
  if not h then return nil end
  local p = props(h)
  local parts = { p.project }
  for k = 2, math.huge do
    local more = p["project" .. k]
    if type(more) ~= "string" then break end
    parts[k] = more
  end
  return table.concat(parts)
end

-- Aseprite saves a text property with a 16-bit length, so a longer one
-- breaks the file (a painted map easily makes the project that long). It's
-- kept in parts: "project", then "project2", "project3"... each cut at a
-- whole UTF-8 character.
local PART = 60000
function S.saveProject(p, text)
  local k, at = 1, 1
  repeat
    local stop = math.min(#text, at + PART - 1)
    while stop < #text and stop > at do
      local b = text:byte(stop + 1)
      if b < 0x80 or b >= 0xC0 then break end
      stop = stop - 1
    end
    p[k == 1 and "project" or ("project" .. k)] = text:sub(at, stop)
    k, at = k + 1, stop + 1
  until at > #text
  while p["project" .. k] ~= nil do
    p["project" .. k] = nil
    k = k + 1
  end
end

-- A layer whose cels only repeat its first `period` frames (1: frame 1, or
-- nothing) on every later frame, up to `frames`.
local function repeats(layer, frames, period, from)
  for f = from or (period + 1), frames do
    local c, first = layer:cel(f), layer:cel((f - 1) % period + 1)
    if c and not (first and c.image:isEqual(first.image) and c.position == first.position) then return false end
  end
  return true
end
local function holdsStill(layer, frames) return repeats(layer, frames, 1) end

-- Whether a layer is animated by hand, as the app reads the file: a cel on
-- frame 1 only holds still (as an export leaves the art); otherwise a frame
-- without a cel is a blank one, and a cel that isn't frame 1's (pixels,
-- place, opacity) is a change.
local function drawnByHand(layer, frames)
  local first, later = layer:cel(1), false
  for f = 2, frames do
    if layer:cel(f) then later = true break end
  end
  if not later then return false end
  for f = 2, frames do
    local c = layer:cel(f)
    if not (c and first and c.image:isEqual(first.image) and c.position == first.position and c.opacity == first.opacity) then return true end
  end
  return false
end
S.drawnByHand = drawnByHand

-- Most frames a drawing is read with (the app's longest loop).
local MAX_DRAWN = 2000

local function usable(l)
  return l.isGroup or (l.isImage and not l.isReference and not l.isTilemap)
end

-- The source layers as a tree, bottom first: every layer but what exports
-- made (animated layers, an old Anim group, kept previous versions); the
-- Source group itself is see-through (its contents are the roots).
function S.sourceTree(sprite)
  local function walk(layers, top)
    local out = {}
    for _, l in ipairs(layers) do
      local r = role(l)
      if r == "anim" or r == "previous" then
        -- generated, not source
      elseif top and r == "source" and l.isGroup then
        for _, n in ipairs(walk(l.layers, false)) do out[#out + 1] = n end
      elseif usable(l) then
        out[#out + 1] = { layer = l, children = l.isGroup and walk(l.layers, false) or nil }
      end
    end
    return out
  end
  return walk(sprite.layers, true)
end

-- Whether some source layer has no lasting id yet (or shares one).
function S.needsIds(tree)
  local seen = {}
  local function visit(nodes)
    for _, n in ipairs(nodes) do
      local uid = props(n.layer).uid
      if type(uid) ~= "string" or not uid:match("^%x+$") or seen[uid] then return true end
      seen[uid] = true
      if n.children and visit(n.children) then return true end
    end
    return false
  end
  return visit(tree)
end

-- Every source layer gets a lasting id (duplicated layers carry a copy of
-- the original's, so repeats get a new one). Returns true if any changed.
function S.assignIds(tree, random)
  local seen, changed = {}, false
  local function visit(nodes)
    for _, n in ipairs(nodes) do
      local p = props(n.layer)
      local uid = p.uid
      if type(uid) ~= "string" or not uid:match("^%x+$") or seen[uid] then
        uid = randomHex(8, random)
        p.uid = uid
        changed = true
      end
      seen[uid] = true
      n.uid = uid
      if n.children then visit(n.children) end
    end
  end
  visit(tree)
  return changed
end

-- ---- sending ---------------------------------------------------------------

-- The sprite as a message for the app: layers bottom first, each group
-- after its contents, and each cel on frame 1 as raw pixels (RGBA, or
-- palette indices for an indexed sprite). A layer animated by hand (its
-- picture changes over the frames) sends its cel on every frame too, and
-- the frames' lengths come along. Nothing touches the disk, so Aseprite
-- never has to ask for file access.
function S.describe(sprite, tree, project)
  local layers, blobs = {}, {}
  local frameCount, byHand = #sprite.frames, false
  -- inSource: in a group called Source, where a file the app wrote keeps its "… [ANIM]" layers (it marks nothing).
  local function visit(nodes, parentUid, inSource)
    for _, n in ipairs(nodes) do
      local l = n.layer
      if n.children then visit(n.children, n.uid, inSource or l.name == "Source") end
      local d = {
        uid = n.uid,
        name = l.name,
        group = l.isGroup,
        parent = parentUid,
        visible = shown(l),
        blend = BLEND_INDEX[l.blendMode] or 0,
        opacity = l.opacity or 255,
        celOpacity = 255,
        collapsed = l.isGroup and l.isCollapsed or false,
        x = 0,
        y = 0,
      }
      if not l.isGroup then
        local cel = l:cel(1)
        if cel and not cel.image:isEmpty() then
          blobs[#blobs + 1] = cel.image.bytes
          d.pixels = #blobs - 1
          d.w, d.h = cel.image.width, cel.image.height
          d.x, d.y = cel.position.x, cel.position.y
          d.celOpacity = cel.opacity
        end
        local madeByApp = inSource and (l.name:match("%[ANIM%]$") or l.name:match("%[ANIM%] %(previous%)$"))
        if frameCount > 1 and frameCount <= MAX_DRAWN and not madeByApp and drawnByHand(l, frameCount) then
          byHand = true
          -- Each different cel goes once (frame 1's is already there).
          local list, sent = {}, {}
          local first = l:cel(1)
          if d.pixels then sent[1] = { cel = first, blob = d.pixels } end
          for f = 1, frameCount do
            local c = l:cel(f)
            if c and not c.image:isEmpty() then
              local blob
              for _, e in ipairs(sent) do
                if e.cel.position == c.position and e.cel.opacity == c.opacity and e.cel.image:isEqual(c.image) then blob = e.blob break end
              end
              if not blob then
                blobs[#blobs + 1] = c.image.bytes
                blob = #blobs - 1
                sent[#sent + 1] = { cel = c, blob = blob }
              end
              list[f] = { x = c.position.x, y = c.position.y, w = c.image.width, h = c.image.height, pixels = blob, celOpacity = c.opacity }
            else
              list[f] = { x = 0, y = 0 }
            end
          end
          d.frames = list
        end
      end
      layers[#layers + 1] = d
    end
  end
  visit(tree, nil, false)
  local head = {
    t = "sprite",
    name = app.fs.fileTitle(sprite.filename),
    w = sprite.width,
    h = sprite.height,
    layers = layers,
    project = project,
    indexed = sprite.colorMode == ColorMode.INDEXED,
    -- This extension writes a layer's effects on a layer of their own.
    fxLayers = true,
    -- And gives it the blend mode and opacity it has in the app.
    layerMix = true,
  }
  if head.name == "" then head.name = "Sprite" end
  if byHand then
    local durations = {}
    for f = 1, frameCount do durations[f] = math.floor(sprite.frames[f].duration * 1000 + 0.5) end
    head.durations = durations
    -- How many frames the drawing is, as the last export noted: the ones after only repeat it.
    local src = S.sourceGroup(sprite)
    local drawn = src and math.tointeger(props(src).artFrames)
    if drawn then head.artFrames = drawn end
  end
  -- A marquee selection: only those pixels animate. One byte per pixel in its bounds.
  local sel = sprite.selection
  if sel and not sel.isEmpty then
    local b = sel.bounds
    local rows, char = {}, string.char
    for y = b.y, b.y + b.height - 1 do
      local row = {}
      for x = b.x, b.x + b.width - 1 do row[#row + 1] = char(sel:contains(x, y) and 1 or 0) end
      rows[#rows + 1] = table.concat(row)
    end
    blobs[#blobs + 1] = table.concat(rows)
    head.selection = { x = b.x, y = b.y, w = b.width, h = b.height, mask = #blobs - 1 }
  end
  if head.indexed then
    -- Palette as packed 0xAABBGGRR, and the index that means "empty".
    local pal, colours = sprite.palettes[1], {}
    for i = 0, #pal - 1 do
      local c = pal:getColor(i)
      colours[i + 1] = c.red | (c.green << 8) | (c.blue << 16) | (c.alpha << 24)
    end
    head.palette = colours
    head.transparent = sprite.transparentColor
  end
  return head, blobs
end

-- Frames arrive run-length encoded (u32 words): a word with the top bit set
-- repeats the next pixel that many times; otherwise that many pixels follow.
-- Every run is checked against what's left before it's expanded.
function S.unrle(s, count)
  local out, pos, got, unpack, rep = {}, 1, 0, string.unpack, string.rep
  while got < count do
    assert(pos + 3 <= #s, "frame data is cut short")
    local t = unpack("<I4", s, pos)
    pos = pos + 4
    if t >= 0x80000000 then
      local n = t - 0x80000000
      assert(n > 0 and n <= count - got and pos + 3 <= #s, "frame data doesn't match its size")
      out[#out + 1] = rep(s:sub(pos, pos + 3), n)
      pos = pos + 4
      got = got + n
    else
      assert(t > 0 and t <= count - got and pos + t * 4 - 1 <= #s, "frame data doesn't match its size")
      out[#out + 1] = s:sub(pos, pos + t * 4 - 1)
      pos = pos + t * 4
      got = got + t
    end
  end
  assert(got == count, "frame data doesn't match its size")
  return table.concat(out)
end

-- ---- hashing (to notice hand edits to Anim) ----------------------------------

local P = 0x100000001b3
local function hashImage(img, h)
  local s = img.bytes
  h = ((h ~ img.width) * P ~ img.height) * P
  local n, pos, unpack = #s, 1, string.unpack
  while pos + 63 <= n do
    local a, b, c, d, e, f, g, k = unpack("<i8i8i8i8i8i8i8i8", s, pos)
    h = (((((((((h ~ a) * P) ~ b) * P ~ c) * P ~ d) * P ~ e) * P ~ f) * P ~ g) * P ~ k) * P
    pos = pos + 64
  end
  for i = pos, n do h = (h ~ s:byte(i)) * P end
  return h
end

local function hashLayer(layer, frames)
  local h = 0xcbf29ce484222325
  for f = 1, frames do
    local cel = layer:cel(f)
    if cel then
      h = (h ~ cel.position.x * 31 ~ cel.position.y * 131071) * P
      h = hashImage(cel.image, h)
    else
      h = (h ~ 0x5a5a) * P
    end
  end
  return string.format("%016x", h)
end

local function animLayers(group, out)
  out = out or {}
  for _, l in ipairs(group.layers) do
    if l.isGroup then animLayers(l, out) elseif l.isImage then out[#out + 1] = l end
  end
  return out
end

-- The animated layers the last export wrote among the source layers.
local function playing(sprite)
  local out = {}
  local function walk(layers)
    for _, l in ipairs(layers) do
      local r = role(l)
      if l.isGroup then
        if r ~= "anim" and r ~= "previous" then walk(l.layers) end
      elseif r == "anim" then
        out[#out + 1] = l
      end
    end
  end
  walk(sprite.layers)
  return out
end

-- Animated layers changed since the last export (painted on by hand), as names.
function S.handEdits(sprite)
  local h = holder(sprite)
  if not h then return {} end
  local saved = props(h).hashes
  local frames = props(h).frames
  if type(saved) ~= "table" or type(frames) ~= "number" then return {} end
  local edited = {}
  for _, l in ipairs(role(h) == "anim" and animLayers(h) or playing(sprite)) do
    local id = props(l).src
    if id and saved[id] and saved[id] ~= hashLayer(l, math.min(frames, #sprite.frames)) then
      edited[#edited + 1] = l.name
    end
  end
  return edited
end

-- Exports before 0.5.0 copied every layer into Anim and hid Source, so art
-- got painted on those still copies, where the app never sees it. The
-- copies painted on since, with the Source layer each one copies.
function S.stillEdits(sprite)
  local anim = holder(sprite)
  if not anim or role(anim) ~= "anim" then return {} end
  local saved, frames = props(anim).hashes, props(anim).frames
  if type(saved) ~= "table" or type(frames) ~= "number" then return {} end
  frames = math.min(frames, #sprite.frames)
  local byUid = {}
  local function index(nodes)
    for _, n in ipairs(nodes) do
      local uid = props(n.layer).uid
      if type(uid) == "string" and n.layer.isImage then byUid[uid] = n.layer end
      if n.children then index(n.children) end
    end
  end
  index(S.sourceTree(sprite))
  local out = {}
  for _, l in ipairs(animLayers(anim)) do
    local id = props(l).src
    local src = id and byUid[id]
    if src and saved[id] and holdsStill(l, frames) and saved[id] ~= hashLayer(l, frames) then
      out[#out + 1] = { anim = l, source = src, id = id }
    end
  end
  return out
end

-- Copy those edits into Source (frame 1, which is what the app animates;
-- linked frames follow), and take them as the new state of Anim.
function S.copyIntoSource(sprite, edits)
  local anim = holder(sprite)
  local hashes, frames = {}, props(anim).frames
  for k, v in pairs(props(anim).hashes) do hashes[k] = v end
  for _, e in ipairs(edits) do
    local from, to = e.anim:cel(1), e.source:cel(1)
    if from and to then
      -- Every frame holding the old picture (linked or not) gets the new one.
      local old, at = to.image:clone(), to.position
      for f = 1, #sprite.frames do
        local c = e.source:cel(f)
        if c and c.position == at and c.image:isEqual(old) then
          c.image = from.image:clone()
          c.position = from.position
          c.opacity = from.opacity
        end
      end
    elseif from then
      local c = sprite:newCel(e.source, 1, from.image, from.position)
      c.opacity = from.opacity
    elseif to then
      -- Erased in Anim: erased in Source too, on every frame holding the picture.
      local first = to.image:clone()
      local at = to.position
      for f = #sprite.frames, 1, -1 do
        local c = e.source:cel(f)
        if c and c.position == at and c.image:isEqual(first) then sprite:deleteCel(c) end
      end
    end
    hashes[e.id] = hashLayer(e.anim, math.min(frames, #sprite.frames))
  end
  props(anim).hashes = hashes
end

-- ---- writing -------------------------------------------------------------------

-- RGBA image to the sprite's indexed palette (exact colours; anything new,
-- like a particle colour, takes the nearest entry). `indexer(sprite)` answers
-- the function that does it, which remembers the colours it has met.
local function indexer(sprite)
  local pal = sprite.palettes[1]
  local transparent = sprite.transparentColor
  local exact = {}
  for i = 0, #pal - 1 do
    local c = pal:getColor(i)
    local key = c.red | (c.green << 8) | (c.blue << 16)
    if exact[key] == nil and i ~= transparent then exact[key] = i end
  end
  local function nearest(key)
    local r, g, b = key & 255, (key >> 8) & 255, (key >> 16) & 255
    local best, bestD = transparent, math.huge
    for i = 0, #pal - 1 do
      if i ~= transparent then
        local c = pal:getColor(i)
        local d = (c.red - r) ^ 2 + (c.green - g) ^ 2 + (c.blue - b) ^ 2
        if d < bestD then best, bestD = i, d end
      end
    end
    return best
  end
  -- Four bytes of a pixel to the one it becomes, worked out when first met.
  local becomes = setmetatable({}, { __index = function(t, four)
    local px = string.unpack("<I4", four)
    local key = px & 0xffffff
    local one = string.char(px >> 24 < 128 and transparent or exact[key] or nearest(key))
    t[four] = one
    return one
  end })
  return function(img)
    local res = Image(img.width, img.height, ColorMode.INDEXED)
    res.bytes = img.bytes:gsub("....", becomes)
    return res
  end
end

-- Frames 1..n with the loop's timing. Later frames are removed only if
-- nothing but copies of frame 1 lives there (of the first `period` frames,
-- for art animated by hand); otherwise they stay and a tag marks the loop.
local function ensureFrames(sprite, n, duration, replaced, period, art)
  period = period or 1
  replaced = replaced or {}
  -- (A list: Aseprite hands out a new object for a layer each time, so only == tells them apart.)
  local function isReplaced(l)
    for _, r in ipairs(replaced) do if r == l then return true end end
    return false
  end
  local blocked = false
  if #sprite.frames > n then
    local function check(layers)
      for _, l in ipairs(layers) do
        if isReplaced(l) then
          -- about to be rebuilt
        elseif l.isGroup then
          check(l.layers)
        elseif l.isImage then
          if not repeats(l, #sprite.frames, period, n + 1) then blocked = true end
        end
      end
    end
    check(sprite.layers)
    if not blocked then
      for f = #sprite.frames, n + 1, -1 do sprite:deleteFrame(f) end
    end
  end
  local had = #sprite.frames
  while #sprite.frames < n do sprite:newEmptyFrame(#sprite.frames + 1) end
  for f = 1, n do
    -- A drawing keeps its frames' lengths; the frames that repeat it take them too.
    if not art then
      sprite.frames[f].duration = duration / 1000
    elseif f > had then
      sprite.frames[f].duration = sprite.frames[(f - 1) % period + 1].duration
    end
  end

  local tag
  for _, t in ipairs(sprite.tags) do
    if t.properties(KEY).loop then tag = t end
  end
  if blocked then
    if not tag then
      tag = sprite:newTag(1, n)
      tag.properties(KEY).loop = true
    end
    tag.fromFrame, tag.toFrame = sprite.frames[1], sprite.frames[n]
    tag.name = "Pixel Shader loop"
  elseif tag then
    sprite:deleteTag(tag)
  end
  return blocked
end

local function linkAcross(sprite, layers, n)
  if #layers == 0 or n < 2 then return end
  local frames = {}
  for f = 1, n do frames[f] = sprite.frames[f] end
  app.range.layers = layers
  app.range.frames = frames
  app.command.LinkCels()
  app.range:clear()
end

-- Put the user's layers into the Source group on the first export (and any
-- added at the top level since). The Background can't go into a group, nor
-- can what's animated on it.
local function ensureSource(sprite)
  local g = S.sourceGroup(sprite)
  local first = not g
  if first then
    g = sprite:newGroup()
    g.name = "Source"
    props(g).role = "source"
  end
  local move = {}
  for _, l in ipairs(sprite.layers) do
    local r = role(l)
    if l ~= g and not l.isBackground and r ~= "anim" and r ~= "previous" and r ~= "source" then move[#move + 1] = l end
  end
  for _, l in ipairs(move) do l.parent = g end
  if first then g.stackIndex = (sprite.backgroundLayer and 2) or 1 end
  -- What's animated plays among these layers now (exports before 0.5.0
  -- hid Source and showed a copy of everything in Anim).
  g.isVisible = true
  return g
end

-- The app's layer tree (bottom first, a group after its contents) as nodes
-- like the source tree's. Groups made in the app aren't in the sprite: they
-- get a stand-in with what Anim needs. Layers it doesn't list are left out.
local function appTree(tree, list)
  local known = {}
  local function index(nodes)
    for _, n in ipairs(nodes) do
      known[n.uid] = n.layer
      if n.children then index(n.children) end
    end
  end
  index(tree)
  local nodes, order, roots = {}, {}, {}
  for _, e in ipairs(list) do
    local uid = e.uid
    local layer, made = known[uid], false
    if not layer and e.group then
      made = true
      layer = { name = e.name, isVisible = e.visible == true, isGroup = true, isCollapsed = e.collapsed == true,
        blendMode = BlendMode.NORMAL, opacity = 255 }
    end
    if layer and not nodes[uid] then
      nodes[uid] = { uid = uid, layer = layer, made = made, children = layer.isGroup and {} or nil }
      order[#order + 1] = { node = nodes[uid], parent = e.parent }
    end
  end
  -- Groups come after their contents, so link once every node exists.
  for _, o in ipairs(order) do
    local p = o.parent and nodes[o.parent]
    if p and p.children then p.children[#p.children + 1] = o.node else roots[#roots + 1] = o.node end
  end
  return roots
end

-- Write the app's result into the sprite (one undo step).
-- `blobs` are the message's attachments (1-based). `keepPrevious` keeps
-- the last export's animated layers, hidden, instead of replacing them.
-- `plain`: the frames are pixels as they are, not run-length encoded.
function S.apply(sprite, tree, head, blobs, keepPrevious, plain)
  local n = math.tointeger(head.frames)
  assert(n and n >= 1 and n <= 2000, "bad frame count")
  local duration = tonumber(head.duration) or 83
  local frames, effects, keeps, mixes = {}, {}, {}, {}
  for _, l in ipairs(head.layers or {}) do
    frames[l.uid], effects[l.uid], keeps[l.uid] = l.frames, l.fx, l.keep == true
    mixes[l.uid] = { blend = math.tointeger(l.blend), opacity = math.tointeger(l.opacity) }
  end
  -- Art animated by hand: its frames stay as drawn and play a whole number of times.
  -- (Decoded JSON objects are userdata, not tables: tested by a field.)
  local art = head.art ~= nil and head.art.frames ~= nil and head.art or nil
  local period = art and math.tointeger(art.frames) or 1
  assert(period >= 1 and n % period == 0, "bad frame count for the art")
  local toIndexed = sprite.colorMode == ColorMode.INDEXED and indexer(sprite)
  local count = 0

  app.transaction("Pixel Shader", function()
    -- What the last export wrote: animated layers among the source layers,
    -- or an older export's Anim group.
    local oldGroup, oldLayers = S.animGroup(sprite), playing(sprite)
    local replaced = {}
    if not keepPrevious then
      if oldGroup then replaced[#replaced + 1] = oldGroup end
      for _, l in ipairs(oldLayers) do replaced[#replaced + 1] = l end
    end
    -- The layers drawn frame by frame, and how many frames there were.
    local hand, had = {}, #sprite.frames
    if art then
      local function find(nodes)
        for _, node in ipairs(nodes) do
          if node.children then find(node.children)
          elseif node.layer.isImage and drawnByHand(node.layer, had) then hand[#hand + 1] = node.layer end
        end
      end
      find(tree)
    end
    local function isHand(l)
      for _, k in ipairs(hand) do if k == l then return true end end
      return false
    end
    local blocked = ensureFrames(sprite, n, duration, replaced, period, art)
    -- New frames play the drawing again.
    for f = had + 1, n do
      for _, l in ipairs(hand) do
        local c = l:cel((f - 1) % period + 1)
        if c then sprite:newCel(l, f, c.image, c.position).opacity = c.opacity end
      end
    end
    local source = ensureSource(sprite)

    if oldGroup then
      if keepPrevious then
        oldGroup.name = "Anim (previous)"
        oldGroup.isVisible = false
        props(oldGroup).role = "previous"
        props(oldGroup).project = nil
        props(oldGroup).hashes = nil
      else
        sprite:deleteLayer(oldGroup)
      end
    end
    for _, l in ipairs(oldLayers) do
      if keepPrevious then
        l.name = l.name .. " (previous)"
        l.isVisible = false
        props(l).role = "previous"
      else
        sprite:deleteLayer(l)
      end
    end

    -- Source layers: continuous, picture held across the loop.
    local still = {}
    local function prepSource(nodes)
      for _, node in ipairs(nodes) do
        local l = node.layer
        if node.children then prepSource(node.children)
        elseif l.isImage and isHand(l) then
          -- drawn by hand: left exactly as it is
        elseif l.isImage and holdsStill(l, #sprite.frames) then
          l.isContinuous = true
          if l:cel(1) then still[#still + 1] = l end
        elseif l.isImage and not art then
          l.isContinuous = true
        end
      end
    end
    prepSource(tree)

    -- All frames together stay within this, however small their runs.
    local left = MAX_TOTAL_PIXELS
    local function place(layer, list)
      local made = {}
      for f, fr in ipairs(list) do
        if f > n then break end
        local cel
        if fr.same ~= nil then
          cel = made[math.tointeger(fr.same) + 1]
        else
          local w, h = math.tointeger(fr.w), math.tointeger(fr.h)
          local data = blobs[math.tointeger(fr.rle) + 1]
          assert(w and h and w > 0 and h > 0 and w <= 65535 and h <= 65535 and w * h <= MAX_PIXELS and data, "bad frame")
          left = left - w * h
          assert(left >= 0, "the animation is too big")
          local img = Image(w, h, ColorMode.RGB)
          if plain then assert(#data == w * h * 4, "frame data doesn't match its size") else data = S.unrle(data, w * h) end
          img.bytes = data
          if toIndexed then img = toIndexed(img) end
          cel = { img = img, pos = Point(math.tointeger(fr.x) or 0, math.tointeger(fr.y) or 0) }
        end
        made[f] = cel
        if cel and not cel.img:isEmpty() then
          -- Each cel gets its own copy, so a repeated frame counts again.
          if fr.same ~= nil then
            left = left - cel.img.width * cel.img.height
            assert(left >= 0, "the animation is too big")
          end
          sprite:newCel(layer, f, cel.img, cel.pos)
        end
      end
    end

    -- Source layers hidden by the last export show again; this export hides
    -- the ones it animates (so the art isn't drawn twice) and marks them.
    local function unhide(nodes)
      for _, node in ipairs(nodes) do
        local p = props(node.layer)
        if p.hiddenForAnim then
          node.layer.isVisible = true
          p.hiddenForAnim = nil
        end
        if node.children then unhide(node.children) end
      end
    end
    unhide(tree)

    -- A group made in the app isn't in the sprite: what's in it stands in.
    local function real(node) return not node.made end
    local function members(node, out)
      out = out or {}
      for _, k in ipairs(node.children or {}) do
        if real(k) then out[#out + 1] = k.layer else members(k, out) end
      end
      return out
    end
    local function hide(node)
      for _, l in ipairs(real(node) and { node.layer } or members(node)) do
        if l.isVisible then
          l.isVisible = false
          props(l).hiddenForAnim = true
        end
      end
    end

    -- A new layer right above `at`, in the same group.
    local function above(at)
      local l = sprite:newLayer()
      if at.parent ~= l.parent then l.parent = at.parent end
      -- Twice: if it started out below `at`, the first move shifts `at` down.
      for _ = 1, 2 do
        if l.stackIndex ~= at.stackIndex + 1 then l.stackIndex = at.stackIndex + 1 end
      end
      return l
    end

    local made = {}
    local function play(nodes)
      for _, node in ipairs(nodes) do
        local list = frames[node.uid]
        if list then
          local src = node.layer
          -- Right above the layer (or the group animated as one); for a group
          -- made in the app, above the topmost of what's in it.
          local at = src
          if not real(node) then
            local m = members(node)
            at = m[#m]
          end
          if at and keeps[node.uid] then
            -- Drawn by hand: it stays as it is, its effects go right above it.
            local fx = effects[node.uid]
            if fx then
              local over = above(at)
              over.name = src.name .. " FX" .. ANIM
              over.isVisible = src.isVisible
              place(over, fx)
              props(over).role = "anim"
              props(over).src = node.uid .. ":fx"
              made[#made + 1] = over
              count = count + 1
            end
          elseif at then
            local visible = src.isVisible
            local l = above(at)
            l.name = src.name .. ANIM
            l.isVisible = visible
            -- As it mixes in the app (the original's opacity is already in the animated pixels).
            local mix = mixes[node.uid]
            local blend = mix.blend and BlendMode[BLEND_NAMES[mix.blend + 1]]
            if blend then l.blendMode = blend
            elseif real(node) and not src.isGroup then l.blendMode = src.blendMode end
            if mix.opacity then l.opacity = math.max(0, math.min(255, mix.opacity)) end
            place(l, list)
            props(l).role = "anim"
            props(l).src = node.uid
            made[#made + 1] = l
            count = count + 1
            -- Its effects on a layer of their own right above, to hide or fade apart.
            local fx = effects[node.uid]
            if fx then
              local over = above(l)
              over.name = src.name .. " FX" .. ANIM
              over.isVisible = visible
              place(over, fx)
              props(over).role = "anim"
              props(over).src = node.uid .. ":fx"
              made[#made + 1] = over
            end
            hide(node)
          end
        elseif node.children then
          play(node.children)
        end
      end
    end
    play(head.tree and appTree(tree, head.tree) or tree)
    linkAcross(sprite, still, n)

    local hashes = {}
    for _, l in ipairs(made) do hashes[props(l).src] = hashLayer(l, n) end
    local p = props(source)
    S.saveProject(p, head.project)
    p.hashes = hashes
    p.frames = n
    p.artFrames = art and period or nil
    S.lastBlocked = blocked
  end)
  return count, n
end

return S
