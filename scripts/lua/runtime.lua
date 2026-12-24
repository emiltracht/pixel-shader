-- What the compiled engine needs from JavaScript: arrays counted from 0 with
-- a length, typed arrays, Map and Set in the order things went in, and the
-- parts of Math, String, Object and JSON it uses.

local __G = setmetatable({}, { __index = function() return nil end })
local __inf, __nan, __pi = math.huge, 0 / 0, math.pi
local __floor, __ceil, __sqrt, __sin, __cos, __tan, __exp, __fmod = math.floor, math.ceil, math.sqrt, math.sin, math.cos, math.tan, math.exp, math.fmod
local type, setmetatable, getmetatable, rawget, move, concat, unpack = type, setmetatable, getmetatable, rawget, table.move, table.concat, table.unpack
local spack, sunpack, sbyte, schar, srep = string.pack, string.unpack, string.byte, string.char, string.rep
local mathtype = math.type
-- Aseprite's math.tointeger rounds 1.3 to 1; here only a whole number is one.
local lossy = math.tointeger
local function tointeger(v)
  local n = lossy(v)
  if n == v then return n end
  return nil
end

-- ---- giving the window back while a long piece of work runs --------------------
-- Loops count their rounds here; when a slice of time is up, work running in
-- __rt.run's coroutine pauses until it's resumed.
local __n = 0
local __deadline, __job = math.huge, nil
local clock = os.clock
local function __tick()
  if clock() > __deadline and coroutine.running() == __job then coroutine.yield() end
  return 0
end

-- ---- numbers -------------------------------------------------------------------
local function __truthy(v) return v ~= nil and v ~= false and v ~= 0 and v ~= "" and v == v end
-- ToInt32: whole, wrapped into 32 signed bits (nothing, NaN and infinity are 0).
local function __i(v)
  if mathtype(v) ~= "integer" then
    if not v or v ~= v or v == __inf or v == -__inf then return 0 end
    if v == true then return 1 end
    v = v < 0 and __ceil(v) or __floor(v)
    if mathtype(v) ~= "integer" then v = tointeger(__fmod(v, 4294967296.0)) end
  end
  return ((v + 0x80000000) & 0xffffffff) - 0x80000000
end
-- Math.fround: to 24 bits by Veltkamp's split, four times faster than packing
-- it. That may round a tie the wrong way, so those (and the ends of the
-- range) are packed.
local function __f32(v)
  if v < 1e30 and v > 1e-30 or v > -1e30 and v < -1e-30 then
    local c = v * 536870913.0
    local r = c - (c - v)
    local t = r + (v - r) * 2.0
    if t == r then return r end
    c = t * 536870913.0
    if c - (c - t) ~= t then return r end
  elseif v == 0 or v ~= v or v == __inf or v == -__inf then return v end
  return (sunpack("<f", spack("<f", v)))
end
local function __round(v)
  if v < 1e15 and v > -1e15 then
    -- (Without a call into C, which takes longer than all of this.)
    local f = v // 1
    if v - f >= 0.5 then f = f + 1 end
    return f | 0
  end
  local f = __floor(v)
  if v - f >= 0.5 then return f + 1 end
  return f
end
-- To a byte, halves to the even one.
local function __clamp8(v)
  if not (v > 0) then return 0 end
  if v >= 255 then return 255 end
  local f = __floor(v)
  local d = v - f
  if d > 0.5 or (d == 0.5 and f % 2 == 1) then return f + 1 end
  return f
end
local function __trunc(v) return v < 0 and __ceil(v) or __floor(v) end
local function __sign(v) return v > 0 and 1 or v < 0 and -1 or v end
local function __abs(v) return v < 0 and -v or v end
local function __atan2(y, x) return math.atan(y, x or 1) end
local function __log(v) return math.log(v) end
local function __log2(v) return math.log(v, 2) end
local function __log1p(v)
  local u = 1 + v
  if u == 1 then return v end
  return math.log(u) * v / (u - 1)
end
local function __cbrt(v)
  if v == 0 or v ~= v then return v end
  local a = __abs(v)
  local r = a ^ (1 / 3)
  -- One Newton step lands on the nearest float.
  r = r - (r * r * r - a) / (3 * r * r)
  return v < 0 and -r or r
end
-- As V8 does it: scaled by the largest, summed with the rounding error carried
-- on. (A plain square root is off in the last bit now and then.)
local function __hypot(a, b, c)
  a, b = __abs(a), __abs(b or 0)
  local m = a > b and a or b
  if c then
    c = __abs(c)
    if c > m then m = c end
  end
  if m == 0 or m == __inf then return m end
  a, b = a / m, b / m
  local sum, add = a * a, b * b
  local both = sum + add
  if not c then return __sqrt(both) * m end
  c = c / m
  return __sqrt(both + (c * c - ((both - sum) - add))) * m
end
local function __random() return math.random() end
local function __mod(a, b)
  if a >= 0 and b > 0 then return a % b end
  if b == 0 or a == __inf or a == -__inf then return __nan end
  return __fmod(a, b)
end
local function __max2(a, b) if b > a or b ~= b then return b end return a end
local function __min2(a, b) if b < a or b ~= b then return b end return a end
local function __max(a, ...)
  for i = 1, select("#", ...) do
    local v = (select(i, ...))
    if v > a or v ~= v then a = v end
  end
  return a
end
local function __min(a, ...)
  for i = 1, select("#", ...) do
    local v = (select(i, ...))
    if v < a or v ~= v then a = v end
  end
  return a
end
local function __maxOf(t)
  local m = -__inf
  for i = 0, t.length - 1 do if t[i] > m then m = t[i] end end
  return m
end
local function __minOf(t)
  local m = __inf
  for i = 0, t.length - 1 do if t[i] < m then m = t[i] end end
  return m
end
-- A loop's first value as an integer when it's whole, and its limit when the loop stops short of it.
local function __int(v) return tointeger(v) or v end
local function __below(from, limit)
  if mathtype(from) == "integer" then return __ceil(limit) - 1 end
  return limit - __abs(limit) * 2.3e-16 - 5e-324
end
local function __above(from, limit)
  if mathtype(from) == "integer" then return __floor(limit) + 1 end
  return limit + __abs(limit) * 2.3e-16 + 5e-324
end
local function __isFinite(v) return type(v) == "number" and v == v and v ~= __inf and v ~= -__inf end
local function __isInteger(v) return type(v) == "number" and tointeger(v) ~= nil end
local function __isNaN(v) return v ~= v end
local function __is(a, b)
  if a ~= a and b ~= b then return true end
  if a == 0 and b == 0 then return (mathtype(a) == "integer" or 1 / a > 0) == (mathtype(b) == "integer" or 1 / b > 0) end
  return a == b
end
local function __now() return clock() * 1000 end

-- ---- text ------------------------------------------------------------------------
local function __numText(v)
  if mathtype(v) == "integer" then return tostring(v) end
  if v ~= v then return "NaN" end
  if v == __inf then return "Infinity" elseif v == -__inf then return "-Infinity" end
  local w = tointeger(v)
  if w and w < 1e15 and w > -1e15 then return tostring(w) end
  local s
  for p = 15, 17 do
    s = string.format("%." .. p .. "g", v)
    if tonumber(s) == v then break end
  end
  local sign, digits, e = s:match("^(%-?)([%d.]+)e([+-]%d+)$")
  if not e then return s end
  -- JavaScript writes small exponents out: 0.00001, 1e-7, 1e+21.
  e = tonumber(e)
  local int, frac = digits:match("^(%d+)%.?(%d*)$")
  if e < 0 and e >= -7 + 1 then return sign .. "0." .. srep("0", tointeger(-e - 1)) .. int .. frac end
  if e >= 0 and e < 21 then
    local all = int .. frac
    return sign .. all .. srep("0", tointeger(e + 1 - #all))
  end
  return sign .. digits .. "e" .. (e > 0 and "+" or "-") .. tointeger(__abs(e))
end
local __join
local function __str(v)
  if type(v) == "string" then return v end
  if type(v) == "number" then return __numText(v) end
  if v == nil then return "undefined" end
  if type(v) == "table" then return rawget(v, "message") or (v.length and __join(v, ",")) or "[object Object]" end
  return tostring(v)
end
local function __num(v)
  if type(v) == "number" then return v end
  if type(v) == "string" then
    if v:match("^%s*$") then return 0 end
    return tonumber(v) or __nan
  end
  if v == true then return 1 end
  if v == false then return 0 end
  return __nan
end
local function __parseInt(s, base)
  local text = __str(s):match(base == 16 and "^%s*(%x+)" or "^%s*(-?%d+)")
  return text and tonumber(text, base or 10) or __nan
end
local function __toString(v, base)
  if not base or base == 10 then return __numText(v) end
  local n = tointeger(v)
  local digits, out = "0123456789abcdefghijklmnopqrstuvwxyz", ""
  local neg = n < 0
  if neg then n = -n end
  repeat
    local d = n % base
    out = digits:sub(d + 1, d + 1) .. out
    n = n // base
  until n == 0
  return neg and "-" .. out or out
end
local function __toFixed(v, d) return string.format("%." .. (d or 0) .. "f", v) end
local function __typeof(v)
  local t = type(v)
  return t == "nil" and "undefined" or t == "table" and "object" or t
end
local function __error(message) return { message = message } end
local function __caught(e) return type(e) == "table" and e or { message = tostring(e) } end

local function __re_hex(s)
  local m = s:match("^#?(%x+)$")
  return m and #m == 6 and { [0] = s, m, length = 2 } or nil
end
local function __re_hash(s) return #s == 7 and s:match("^#%x+$") or nil end
local function __re_rle(s) return s:match("^[%d:,]*$") end
local function __re_uid(s) return s:match("^a[0-9a-f]+$") end

-- ---- arrays ------------------------------------------------------------------------
local Arr = {}
-- Typed arrays: writes past the end are dropped, as in JavaScript.
local Typed = {}
for _, name in ipairs { "Uint8Array", "Uint8ClampedArray", "Int8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array", "Float32Array", "Float64Array" } do
  Typed[name] = { name = name, typed = true, __newindex = function() end }
end
Typed.Uint8Array.size, Typed.Uint8ClampedArray.size, Typed.Int8Array.size, Typed.Uint16Array.size, Typed.Int16Array.size = 1, 1, 1, 2, 2
Typed.Uint32Array.size, Typed.Int32Array.size, Typed.Float32Array.size, Typed.Float64Array.size = 4, 4, 4, 8
local STORE = {
  Uint8Array = function(v) return __i(v) & 0xff end,
  Uint8ClampedArray = function(v) return __clamp8(v or 0) end,
  Int8Array = function(v) return ((__i(v) + 0x80) & 0xff) - 0x80 end,
  Uint16Array = function(v) return __i(v) & 0xffff end,
  Int16Array = function(v) return ((__i(v) + 0x8000) & 0xffff) - 0x8000 end,
  Uint32Array = function(v) return __i(v) & 0xffffffff end,
  Int32Array = __i,
  Float32Array = function(v) return v and __f32(v) or __nan end,
  Float64Array = function(v) return v or __nan end,
}
local Map, Set = { map = true }, { set = true }

local function __arr(t, n)
  t.length = n
  return setmetatable(t, Arr)
end
local function __isArray(v) return type(v) == "table" and getmetatable(v) == Arr end

-- `n` zeros counted from 0.
local ZEROS = {}
for i = 1, 256 do ZEROS[i] = 0 end
local function zeros(n)
  local t = n >= 8 and move(ZEROS, 1, n < 256 and n - 1 or 255, 1, {}) or {}
  if n > 0 then t[0] = 0 end
  local have = n >= 8 and (n < 256 and n - 1 or 255) or 0
  if have == 0 then
    for i = 1, n - 1 do t[i] = 0 end
  else
    while have < n - 1 do
      local k = have < n - 1 - have and have or n - 1 - have
      move(t, 1, k, have + 1)
      have = have + k
    end
  end
  t.length = n
  return t
end
local __from
local function __newTyped(name, v, offset, count)
  local mt = Typed[name]
  if type(v) == "number" then return setmetatable(zeros(tointeger(v) or 0), mt) end
  if v == nil then return setmetatable(zeros(0), mt) end
  local n
  if v.bytes then
    -- Bytes seen as wider numbers, or numbers as bytes.
    local s, t = v.bytes, { length = 0 }
    local from = offset or 0
    local size = mt.size
    n = count or (#s - from) // size
    if size == 1 then
      local k = 0
      while k < n do
        local e = k + 4096 < n and k + 4096 or n
        move({ sbyte(s, from + k + 1, from + e) }, 1, e - k, k, t)
        k = e
      end
    else
      local one = ({ Uint32Array = "I4", Int32Array = "i4", Uint16Array = "I2", Int16Array = "i2", Float32Array = "f", Float64Array = "d" })[name]
      local k, pos = 0, from + 1
      local many = "<" .. srep(one, 64)
      while k + 64 <= n do
        move({ sunpack(many, s, pos) }, 1, 64, k, t)
        k, pos = k + 64, pos + 64 * size
      end
      while k < n do
        t[k] = sunpack("<" .. one, s, pos)
        k, pos = k + 1, pos + size
      end
    end
    t.length = n
    return setmetatable(t, mt)
  end
  local from = getmetatable(v)
  if from ~= Arr and not (from and from.typed) then v = __from(v) from = Arr end
  n = v.length
  local t = {}
  if from == mt then
    if n > 0 then move(v, 0, n - 1, 0, t) end
  else
    local store = STORE[name]
    for i = 0, n - 1 do t[i] = store(v[i]) end
  end
  t.length = n
  return setmetatable(t, mt)
end
local PACK = { Uint8Array = "B", Uint8ClampedArray = "B", Int8Array = "b", Uint16Array = "I2", Int16Array = "i2", Uint32Array = "I4", Int32Array = "i4", Float32Array = "f", Float64Array = "d" }
-- A typed array's bytes as a string.
local function bytesOf(t)
  if t.bytes then return t.bytes end
  local one = PACK[getmetatable(t).name]
  local parts, n, k = {}, t.length, 0
  if one == "B" then
    while k < n do
      local e = k + 4096 < n and k + 4096 or n
      parts[#parts + 1] = schar(unpack(t, k, e - 1))
      k = e
    end
    return concat(parts)
  end
  local many = "<" .. srep(one, 64)
  while k + 64 <= n do
    parts[#parts + 1] = spack(many, unpack(t, k, k + 63))
    k = k + 64
  end
  if k < n then parts[#parts + 1] = spack("<" .. srep(one, n - k), unpack(t, k, n - 1)) end
  return concat(parts)
end
-- (A copy: nothing in the engine writes through a buffer.)
local function __buffer(t) return { bytes = bytesOf(t) } end
local function __byteLength(t) return t.length * getmetatable(t).size end

-- Bytes from outside, read one at a time or all at once without a table.
local Bytes = { typed = true, name = "Uint8Array", size = 1, __index = function(t, i)
  return type(i) == "number" and sbyte(rawget(t, "bytes"), tointeger(i) + 1) or nil
end }
local function fromBytes(s) return setmetatable({ bytes = s, length = #s }, Bytes) end

local function __newArray(n, ...)
  if type(n) == "number" and select("#", ...) == 0 then return __arr({}, tointeger(n)) end
  return __arr({ [0] = n, ... }, 1 + select("#", ...))
end
local function __pack(...)
  local n = select("#", ...)
  local t = { select(2, ...) }
  if n > 0 then t[0] = (...) end
  return __arr(t, n)
end
local function __unpack(t) return unpack(t, 0, t.length - 1) end

local function __put(t, i, v)
  t[i] = v
  if getmetatable(t) == Arr and i >= t.length then t.length = i + 1 end
end
local function __setlen(t, n)
  for i = n, t.length - 1 do t[i] = nil end
  t.length = n
end

-- Map and Set entries in the order they went in: for _, key, value in __each, map, 0.
local function __each(m, i)
  local keys, n = m.list, m.n
  repeat i = i + 1 until i > n or keys[i] ~= nil
  if i > n then return nil end
  local k = keys[i]
  return i, k, m.vals and m.vals[k]
end

local __chars
function __from(v, fn)
  if type(v) == "string" then v = __chars(v) end
  if v == nil then return __arr({}, 0) end
  local mt = getmetatable(v)
  local t, n = {}, 0
  if mt == Map then
    for _, k, x in __each, v, 0 do
      t[n] = __arr({ [0] = k, x }, 2)
      n = n + 1
    end
  elseif mt == Set then
    for _, k in __each, v, 0 do
      t[n] = k
      n = n + 1
    end
  else
    n = tointeger(v.length) or 0
    if mt == Bytes then for i = 0, n - 1 do t[i] = v[i] end
    elseif mt and n > 0 then move(v, 0, n - 1, 0, t) end
  end
  if fn then for i = 0, n - 1 do t[i] = fn(t[i], i) end end
  return __arr(t, n)
end
local __iter
local function __spread(...)
  local out, n = {}, 0
  for k = 1, select("#", ...) do
    local v = (select(k, ...))
    if type(v) == "string" then v = __from(v) else v = __iter(v) end
    if v.length > 0 then move(v, 0, v.length - 1, n, out) end
    n = n + v.length
  end
  return __arr(out, n)
end
-- What a spread goes over, as an array.
function __iter(v)
  local mt = getmetatable(v)
  if type(v) ~= "string" and mt == Arr or (mt and mt.typed) then return v end
  return __from(v)
end
local function __push(t, v)
  local n = t.length
  t[n] = v
  t.length = n + 1
  return n + 1
end
local function __pushAll(t, v)
  local mt = getmetatable(v)
  if mt == Map or mt == Set then v = __from(v) end
  local n = t.length
  if v.length > 0 then move(v, 0, v.length - 1, n, t) end
  t.length = n + v.length
  return t.length
end
local function __pop(t)
  local n = t.length
  if n == 0 then return nil end
  local v = t[n - 1]
  t[n - 1] = nil
  t.length = n - 1
  return v
end
local function __shift(t)
  local n = t.length
  if n == 0 then return nil end
  local v = t[0]
  move(t, 1, n - 1, 0)
  t[n - 1] = nil
  t.length = n - 1
  return v
end
local function __splice(t, at, count, ...)
  local n = t.length
  if at < 0 then at = at + n if at < 0 then at = 0 end elseif at > n then at = n end
  if count == nil then count = n - at end
  if count < 0 then count = 0 elseif count > n - at then count = n - at end
  local gone = count > 0 and move(t, at, at + count - 1, 0, {}) or {}
  local add = select("#", ...)
  if add ~= count then
    move(t, at + count, n - 1, at + add)
    for i = n - count + add, n - 1 do t[i] = nil end
  end
  for i = 1, add do t[at + i - 1] = (select(i, ...)) end
  t.length = n - count + add
  return __arr(gone, count)
end
local function __unshift(t, ...)
  __splice(t, 0, 0, ...)
  return t.length
end
local function range(n, a, b)
  a, b = a or 0, b or n
  if a < 0 then a = a + n if a < 0 then a = 0 end end
  if b < 0 then b = b + n elseif b > n then b = n end
  return tointeger(a) or __trunc(a), tointeger(b) or __trunc(b)
end
local function __slice(t, a, b)
  a, b = range(t.length, a, b)
  local n = b > a and b - a or 0
  local mt = getmetatable(t)
  if mt == Bytes then return fromBytes(t.bytes:sub(a + 1, a + n)) end
  local out = n > 0 and move(t, a, b - 1, 0, {}) or {}
  out.length = n
  return setmetatable(out, mt.view or mt)
end
-- Part of a typed array, the same numbers: writes go through.
local function __subarray(t, a, b)
  local n = t.length
  a, b = range(n, a, b)
  if a == 0 and b == n then return t end
  local mt = getmetatable(t)
  local base = rawget(t, "base")
  -- (`base` and `from`: where the numbers are, for copying many at once.)
  return setmetatable({ length = b > a and b - a or 0, base = base or t, from = (base and rawget(t, "from") or 0) + a }, {
    typed = true, name = mt.name, size = mt.size, view = mt.view or mt,
    __index = function(_, i) return type(i) == "number" and i >= 0 and i < b - a and t[i + a] or nil end,
    __newindex = function(_, i, v) if i >= 0 and i < b - a then t[i + a] = v end end,
  })
end
local function __set(t, v, at)
  at = at or 0
  local mt, from = getmetatable(t), getmetatable(v)
  if v.length == 0 then return end
  if v.length + at > t.length then error({ message = "offset is out of bounds" }, 0) end
  if from == mt or (from.view or from) == (mt.view or mt) then
    local base, first, n = rawget(v, "base"), 0, v.length
    if base then v, first = base, rawget(v, "from") end
    move(v, first, first + n - 1, at, t)
  else
    local store = STORE[mt.name]
    for i = 0, v.length - 1 do t[at + i] = store(v[i]) end
  end
end
local function __fill(t, v, a, b)
  a, b = range(t.length, a, b)
  if b - a > 64 and v ~= nil then
    for i = a, a + 31 do t[i] = v end
    local have, n = 32, b - a
    while have < n do
      local k = have < n - have and have or n - have
      move(t, a, a + k - 1, a + have)
      have = have + k
    end
  else
    for i = a, b - 1 do t[i] = v end
  end
  return t
end
local function __copyWithin(t, to, a, b)
  a, b = range(t.length, a, b)
  if b > a then move(t, a, b - 1, to) end
  return t
end
local function __concat(t, ...)
  local out = __slice(t)
  for i = 1, select("#", ...) do
    local v = (select(i, ...))
    if type(v) == "table" and getmetatable(v) == Arr then __pushAll(out, v) else __push(out, v) end
  end
  return out
end
function __join(t, sep)
  local parts = {}
  for i = 0, t.length - 1 do parts[i + 1] = t[i] == nil and "" or __str(t[i]) end
  return concat(parts, sep or ",")
end
local function __reverse(t)
  local i, j = 0, t.length - 1
  while i < j do
    t[i], t[j] = t[j], t[i]
    i, j = i + 1, j - 1
  end
  return t
end
-- A stable merge sort, as JavaScript's.
local function __sort(t, cmp)
  local n = t.length
  if not cmp then
    if getmetatable(t).typed then
      -- Numbers alone: Lua's own sort, unless one isn't a number at all.
      local list, plain = move(t, 0, n - 1, 1, {}), true
      for i = 1, n do if list[i] ~= list[i] then plain = false break end end
      if plain then
        table.sort(list)
        move(list, 1, n, 0, t)
        return t
      end
      cmp = function(a, b) return a - b end
    else cmp = function(a, b) a, b = __str(a), __str(b) return a < b and -1 or a > b and 1 or 0 end end
  end
  -- Short runs by insertion, then merged.
  local RUN = 8
  for lo = 0, n - 1, RUN do
    local hi = lo + RUN - 1 < n - 1 and lo + RUN - 1 or n - 1
    for i = lo + 1, hi do
      local v, j = t[i], i - 1
      while j >= lo and cmp(t[j], v) > 0 do
        t[j + 1] = t[j]
        j = j - 1
      end
      t[j + 1] = v
    end
  end
  local a, b, width = t, {}, RUN
  while width < n do
    __n = __tick()
    for lo = 0, n - 1, width * 2 do
      local mid = lo + width < n and lo + width or n
      local hi = lo + width * 2 < n and lo + width * 2 or n
      local i, j, k = lo, mid, lo
      while i < mid and j < hi do
        if cmp(a[i], a[j]) <= 0 then b[k] = a[i] i = i + 1 else b[k] = a[j] j = j + 1 end
        k = k + 1
      end
      while i < mid do b[k] = a[i] i, k = i + 1, k + 1 end
      while j < hi do b[k] = a[j] j, k = j + 1, k + 1 end
    end
    a, b = b, a
    width = width * 2
  end
  if a ~= t then move(a, 0, n - 1, 0, t) end
  return t
end
local function __map(t, fn)
  local out, n = {}, t.length
  for i = 0, n - 1 do out[i] = fn(t[i], i, t) end
  local mt = getmetatable(t)
  if mt.typed then
    out.length = n
    local store = STORE[mt.name]
    for i = 0, n - 1 do out[i] = store(out[i]) end
    return setmetatable(out, mt.view or Typed[mt.name])
  end
  return __arr(out, n)
end
local function __filter(t, fn)
  local out, n = {}, 0
  for i = 0, t.length - 1 do
    local v = t[i]
    if __truthy(fn(v, i, t)) then
      out[n] = v
      n = n + 1
    end
  end
  out.length = n
  return setmetatable(out, getmetatable(t).typed and Typed[getmetatable(t).name] or Arr)
end
local function __forEach(t, fn)
  local i = 0
  while i < t.length do
    fn(t[i], i, t)
    i = i + 1
  end
end
local function __some(t, fn)
  for i = 0, t.length - 1 do if __truthy(fn(t[i], i, t)) then return true end end
  return false
end
local function __every(t, fn)
  for i = 0, t.length - 1 do if not __truthy(fn(t[i], i, t)) then return false end end
  return true
end
local function __find(t, fn)
  for i = 0, t.length - 1 do if __truthy(fn(t[i], i, t)) then return t[i] end end
end
local function __findIndex(t, fn)
  for i = 0, t.length - 1 do if __truthy(fn(t[i], i, t)) then return i end end
  return -1
end
local function __findLast(t, fn)
  for i = t.length - 1, 0, -1 do if __truthy(fn(t[i], i, t)) then return t[i] end end
end
local function __indexOf(t, v, from)
  for i = from or 0, t.length - 1 do if t[i] == v then return i end end
  return -1
end
local function __lastIndexOf(t, v)
  for i = t.length - 1, 0, -1 do if t[i] == v then return i end end
  return -1
end
local function __includes(t, v)
  for i = 0, t.length - 1 do if t[i] == v or (v ~= v and t[i] ~= t[i]) then return true end end
  return false
end
local function __reduce(t, fn, ...)
  local acc, from = (...), 0
  if select("#", ...) == 0 then acc, from = t[0], 1 end
  for i = from, t.length - 1 do acc = fn(acc, t[i], i, t) end
  return acc
end
local function __flatMap(t, fn)
  local out = __arr({}, 0)
  for i = 0, t.length - 1 do
    local v = fn(t[i], i, t)
    if __isArray(v) then __pushAll(out, v) else __push(out, v) end
  end
  return out
end
local function __flat(t) return __flatMap(t, function(v) return v end) end
local function __at(t, i) return t[i < 0 and i + t.length or i] end

-- ---- strings ------------------------------------------------------------------------
function __chars(s)
  local out, n = {}, 0
  for c in s:gmatch(utf8.charpattern) do
    out[n] = c
    n = n + 1
  end
  return __arr(out, n)
end
local function __s_charAt(s, i)
  if i < 0 or i >= #s then return nil end
  return s:sub(i + 1, i + 1)
end
local function __s_slice(s, a, b)
  a, b = range(#s, a, b)
  return s:sub(a + 1, b)
end
local function __s_split(s, sep)
  local out, n, at = {}, 0, 1
  while true do
    local i, j = s:find(sep, at, true)
    out[n] = s:sub(at, i and i - 1)
    n = n + 1
    if not i then break end
    at = j + 1
  end
  return __arr(out, n)
end
local function __s_trim(s) return (s:match("^%s*(.-)%s*$")) end
local function __s_startsWith(s, x) return s:sub(1, #x) == x end
local function __s_endsWith(s, x) return x == "" or s:sub(-#x) == x end
local function __s_indexOf(s, x) return (s:find(x, 1, true) or 0) - 1 end
local function __s_includes(s, x) return s:find(x, 1, true) ~= nil end
local function __s_padStart(s, n, c) return #s < n and srep(c or " ", tointeger(n) - #s) .. s or s end
local function __s_charCodeAt(s, i) return sbyte(s, i + 1) or __nan end
local function __s_toLowerCase(s) return s:lower() end
local function __char(...) return schar(...) end

-- ---- objects -------------------------------------------------------------------------
-- (In a fixed order: whole numbers up, then names from A to Z.)
local function __keys(o)
  local ints, names = {}, {}
  if __isArray(o) then
    for i = 0, o.length - 1 do ints[i + 1] = i end
  else
    for k in next, o do
      if type(k) == "number" then ints[#ints + 1] = k else names[#names + 1] = k end
    end
    table.sort(ints)
    table.sort(names)
  end
  local out, n = {}, 0
  for _, k in ipairs(ints) do out[n] = k n = n + 1 end
  for _, k in ipairs(names) do out[n] = k n = n + 1 end
  return __arr(out, n)
end
local function __values(o)
  if type(o) == "table" and getmetatable(o) == Arr then return __from(o) end
  if getmetatable(o) and getmetatable(o).typed then return __from(o) end
  local keys = __keys(o)
  for i = 0, keys.length - 1 do keys[i] = o[keys[i]] end
  return keys
end
local function __entries(o)
  local keys = __keys(o)
  for i = 0, keys.length - 1 do keys[i] = __arr({ [0] = keys[i], o[keys[i]] }, 2) end
  return keys
end
local function __fromEntries(list)
  local o = {}
  list = __from(list)
  for i = 0, list.length - 1 do o[list[i][0]] = list[i][1] end
  return o
end
local function __assign(o, ...)
  for i = 1, select("#", ...) do
    local from = (select(i, ...))
    if type(from) == "table" then for k, v in next, from do o[k] = v end end
  end
  return o
end
local function __omit(o, ...)
  local out = __assign({}, o)
  for i = 1, select("#", ...) do out[(select(i, ...))] = nil end
  return out
end

-- An object some of whose fields are worked out when they're read.
local function __getters(o, get)
  return setmetatable(o, { __index = function(_, k)
    local g = get[k]
    if g then return g() end
  end })
end

-- ---- Map and Set -----------------------------------------------------------------------
local NIL = {}
local function __key(k)
  if k == nil then return NIL end
  return k
end
local function __m_set(m, k, v)
  if m.at[k] == nil then
    local n = m.n + 1
    m.n, m.size = n, m.size + 1
    m.list[n], m.at[k] = k, n
  end
  m.vals[k] = v
  return m
end
local function remove(m, k)
  local i = m.at[k]
  if i == nil then return false end
  m.list[i], m.at[k] = nil, nil
  if m.vals then m.vals[k] = nil end
  m.size = m.size - 1
  return true
end
local function __m_clear(m)
  m.list, m.at, m.n, m.size = {}, {}, 0, 0
  if m.vals then m.vals = {} end
end
local __m_delete, __set_delete, __set_clear = remove, remove, __m_clear
local function __newMap(from)
  local m = setmetatable({ list = {}, at = {}, vals = {}, n = 0, size = 0 }, Map)
  if from then
    if getmetatable(from) == Map then for _, k, v in __each, from, 0 do __m_set(m, k, v) end
    else for i = 0, from.length - 1 do __m_set(m, from[i][0], from[i][1]) end end
  end
  return m
end
local function __set_add(s, k)
  if s.at[k] == nil then
    local n = s.n + 1
    s.n, s.size = n, s.size + 1
    s.list[n], s.at[k] = k, n
  end
  return s
end
local function __newSet(from)
  local s = setmetatable({ list = {}, at = {}, n = 0, size = 0 }, Set)
  if from then
    if getmetatable(from) == Set then for _, k in __each, from, 0 do __set_add(s, k) end
    else
      if getmetatable(from) ~= Arr then from = __from(from) end
      for i = 0, from.length - 1 do __set_add(s, from[i]) end
    end
  end
  return s
end
local function __m_keys(m)
  local out, n = {}, 0
  for _, k in __each, m, 0 do out[n] = k n = n + 1 end
  return __arr(out, n)
end
local __set_keys, __set_values = __m_keys, __m_keys
local function __m_values(m)
  local out, n = {}, 0
  for _, _, v in __each, m, 0 do out[n] = v n = n + 1 end
  return __arr(out, n)
end
local function __m_entries(m) return __from(m) end
local function __m_forEach(m, fn) for _, k, v in __each, m, 0 do fn(v, k, m) end end
local function __set_forEach(s, fn) for _, k in __each, s, 0 do fn(k, k, s) end end
local function __newWeak() return setmetatable({}, { __mode = "k" }) end
local function __wset(m, k, v)
  m[k] = v
  return m
end
local function __wdelete(m, k)
  local had = m[k] ~= nil
  m[k] = nil
  return had
end

-- ---- JSON --------------------------------------------------------------------------------
local ESCAPES = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t", ["\b"] = "\\b", ["\f"] = "\\f" }
local function quote(s)
  return '"' .. s:gsub('[%c"\\]', function(c) return ESCAPES[c] or (c == "\127" and c) or string.format("\\u%04x", sbyte(c)) end) .. '"'
end
local function __stringify(v)
  local t = type(v)
  if t == "string" then return quote(v) end
  if t == "number" then return __isFinite(v) and __numText(v) or "null" end
  if t == "boolean" then return tostring(v) end
  if t ~= "table" then return t == "nil" and "null" or nil end
  local parts = {}
  if getmetatable(v) == Arr then
    for i = 0, v.length - 1 do parts[i + 1] = __stringify(v[i]) or "null" end
    return "[" .. concat(parts, ",") .. "]"
  end
  local keys = __keys(v)
  for i = 0, keys.length - 1 do
    local s = __stringify(v[keys[i]])
    if s then parts[#parts + 1] = quote(__str(keys[i])) .. ":" .. s end
  end
  return "{" .. concat(parts, ",") .. "}"
end
local UNESCAPE = { b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }
local function __parse(s)
  local at = 1
  local function bad() error({ message = "Unexpected token in JSON at position " .. (at - 1) }, 0) end
  local value
  local function text()
    local parts = {}
    at = at + 1
    while true do
      local i = s:find('["\\]', at)
      if not i then bad() end
      parts[#parts + 1] = s:sub(at, i - 1)
      if sbyte(s, i) == 34 then
        at = i + 1
        return concat(parts)
      end
      local c = s:sub(i + 1, i + 1)
      if c == "u" then
        local u = tonumber(s:sub(i + 2, i + 5), 16) or bad()
        at = i + 6
        if u >= 0xD800 and u < 0xDC00 and s:sub(at, at + 1) == "\\u" then
          local lo = tonumber(s:sub(at + 2, at + 5), 16) or bad()
          u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00)
          at = at + 6
        end
        parts[#parts + 1] = utf8.char(u)
      else
        parts[#parts + 1] = UNESCAPE[c] or c
        at = i + 2
      end
    end
  end
  local function space() at = s:find("[^ \t\r\n]", at) or #s + 1 end
  function value()
    space()
    local c = s:sub(at, at)
    if c == '"' then return text() end
    if c == "{" then
      local o = {}
      at = at + 1
      space()
      if s:sub(at, at) == "}" then at = at + 1 return o end
      while true do
        space()
        if s:sub(at, at) ~= '"' then bad() end
        local k = text()
        space()
        if s:sub(at, at) ~= ":" then bad() end
        at = at + 1
        -- A whole number as a name is a number here (zone ids).
        o[k:match("^%d+$") and #k < 10 and (k == "0" or k:sub(1, 1) ~= "0") and tointeger(tonumber(k)) or k] = value()
        space()
        c = s:sub(at, at)
        at = at + 1
        if c == "}" then return o elseif c ~= "," then at = at - 1 bad() end
      end
    end
    if c == "[" then
      local o, n = {}, 0
      at = at + 1
      space()
      if s:sub(at, at) == "]" then at = at + 1 return __arr(o, 0) end
      while true do
        o[n] = value()
        n = n + 1
        space()
        c = s:sub(at, at)
        at = at + 1
        if c == "]" then return __arr(o, n) elseif c ~= "," then at = at - 1 bad() end
      end
    end
    for word, v in pairs { ["true"] = true, ["false"] = false } do
      if s:sub(at, at + #word - 1) == word then at = at + #word return v end
    end
    if s:sub(at, at + 3) == "null" then at = at + 4 return nil end
    local d = s:match("^-?%d+%.?%d*[eE]?[+-]?%d*", at)
    local v = d and tonumber(d)
    if not v then bad() end
    at = at + #d
    return tointeger(v) or v
  end
  local v = value()
  space()
  if at <= #s then bad() end
  return v
end

-- What the extension uses of all this.
local __rt = {
  array = function(list)
    local n = #list
    return __arr(n > 0 and move(list, 1, n, 0, {}) or {}, n)
  end,
  list = function(a) return a.length > 0 and move(a, 0, a.length - 1, 1, {}) or {} end,
  fromBytes = fromBytes,
  bytesOf = bytesOf,
  zeros = function(name, n) return __newTyped(name, n) end,
  parse = __parse,
  stringify = __stringify,
  -- A coroutine whose loops pause once `seconds` have passed since each resume.
  start = function(fn)
    local co = coroutine.create(fn)
    return function(seconds)
      __job, __deadline = co, clock() + seconds
      local ok, a = coroutine.resume(co)
      __job, __deadline = nil, math.huge
      if not ok then return "error", type(a) == "table" and a.message or a, co end
      if coroutine.status(co) == "dead" then return "done", a end
      return "more"
    end
  end,
}
