-- Runs the jobs of scripts/test-native.ts on the compiled engine: the same
-- calls the TypeScript side makes, answered as JSON. Used under a plain Lua
-- 5.4 and inside Aseprite.
return function(engine, text)
  local api, rt = engine.api, engine.rt
  local function unhex(s) return (s:gsub("%x%x", function(h) return string.char(tonumber(h, 16)) end)) end
  local function hex(s) return (s:gsub(".", function(c) return string.format("%02x", c:byte()) end)) end
  local function arg(v)
    if type(v) == "table" and v.hex then return rt.fromBytes(unhex(v.hex)) end
    if type(v) == "table" and v.mask then v.mask = arg(v.mask) end
    return v
  end
  -- An answer with its typed arrays as hex. (null and undefined are both nil here.)
  local Arr = getmetatable(rt.array {})
  local function plain(v)
    if type(v) ~= "table" then return v end
    if getmetatable(v) == Arr then
      local list = rt.list(v)
      for i = 1, #list do list[i] = plain(list[i]) end
      return rt.array(list)
    end
    if v.length then return hex(rt.bytesOf(v)) end
    local t = {}
    for k, x in pairs(v) do t[k] = plain(x) end
    return t
  end
  local out = {}
  for _, job in ipairs(rt.list(rt.parse(text))) do
    local t0 = os.clock()
    local answer = { name = job.name }
    local ok, err = xpcall(function()
      local blobs = {}
      for i, b in ipairs(rt.list(job.blobs)) do blobs[i] = rt.fromBytes(unhex(b)) end
      local s = api.open(job.head, rt.array(blobs))
      local said = {}
      for i, step in ipairs(rt.list(job.steps)) do
        local a = rt.list(step)
        for k = 2, step.length do a[k] = arg(step[k - 1]) end
        local r = api[a[1]](s, table.unpack(a, 2, step.length))
        said[i] = r == nil and "nil" or rt.stringify(plain(r))
      end
      answer.said = rt.array(said)
      local frames = {}
      for i, f in ipairs(rt.list(job.frames)) do frames[i] = hex(rt.bytesOf(api.frame(s, f, false))) end
      answer.frames = rt.array(frames)
      if job.result then
        local r = api.result(s)
        answer.header = rt.stringify(r.header)
        local parts = {}
        for i, b in ipairs(rt.list(r.frames)) do parts[i] = hex(rt.bytesOf(b)) end
        answer.parts = rt.array(parts)
      end
    end, function(e)
      return (type(e) == "table" and e.message or tostring(e)) .. (debug and debug.traceback and "\n" .. debug.traceback("", 2) or "")
    end)
    if not ok then answer.error = err end
    answer.ms = (os.clock() - t0) * 1000
    out[#out + 1] = answer
  end
  return rt.stringify(rt.array(out))
end
