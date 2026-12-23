-- Messages between Aseprite and the app; the same format as src/bridge/wire.ts.
--   message: u32 headerLength | JSON header (with "blobs": [lengths]) | blobs…
--   chunk:   u32 messageId | u32 index | u32 count | bytes   (192 KiB at most)
--   packet:  nonce (u32 sender, u64 counter) | ChaCha20-Poly1305(chunk)
-- Aseprite's nonces count up from 1 and never repeat within a session; the
-- desktop app's handoff, sealed with a key all sessions share, gets its own.

local W = {}

local FROM_ASEPRITE, FROM_APP = 1, 2
local CHUNK = 192 * 1024
-- Most a message may grow to while its chunks arrive, and how many may be on
-- the way at once (an export is one message).
local MAX_MESSAGE = 320 * 1024 * 1024
local MAX_PARTIAL = 4
local pack, unpack = string.pack, string.unpack

-- nonce(): when given, the last 8 bytes of each nonce, unique across sessions,
-- for a key many sessions share (the desktop app's token).
function W.channel(crypto, key, nonce)
  return { crypto = crypto, key = key, nonce = nonce, counter = 0, nextId = 1, partial = {}, seen = {}, started = 0 }
end

function W.encode(header, blobs)
  blobs = blobs or {}
  local lengths = {}
  for i, b in ipairs(blobs) do lengths[i] = #b end
  header.blobs = lengths
  local text = json.encode(header)
  -- An empty table encodes as {} or []; the app only reads it as a list.
  if #blobs == 0 then text = text:gsub('"blobs":%s*{}', '"blobs":[]') end
  return pack("<I4", #text) .. text .. table.concat(blobs)
end

function W.decode(bytes)
  local n = unpack("<I4", bytes)
  assert(4 + n <= #bytes, "bad header length")
  -- json.decode gives a userdata object (indexable like a table); numbers come back as floats.
  local header = json.decode(bytes:sub(5, 4 + n))
  assert(header and header.t, "bad header")
  local blobs, pos = {}, 5 + n
  for _, len in ipairs(header.blobs or {}) do
    len = math.tointeger(len)
    assert(len and len >= 0 and pos + len - 1 <= #bytes, "bad attachment")
    blobs[#blobs + 1] = bytes:sub(pos, pos + len - 1)
    pos = pos + len
  end
  return header, blobs
end

-- Socket messages for one message.
function W.seal(ch, message)
  local id = ch.nextId
  ch.nextId = id + 1
  local count = math.max(1, (#message + CHUNK - 1) // CHUNK)
  local out = {}
  for i = 0, count - 1 do
    local part = message:sub(i * CHUNK + 1, (i + 1) * CHUNK)
    ch.counter = ch.counter + 1
    local nonce = ch.nonce and pack("<I4", FROM_ASEPRITE) .. ch.nonce() or pack("<I4I8", FROM_ASEPRITE, ch.counter)
    out[#out + 1] = nonce .. ch.crypto.seal(ch.key, nonce, pack("<I4I4I4", id, i, count) .. part)
  end
  return out
end

-- One socket message in; the whole message once its last chunk arrived.
-- Errors on anything not sealed with the session key.
function W.open(ch, packet)
  assert(#packet >= 12 + 16 + 12, "short packet")
  local nonce = packet:sub(1, 12)
  assert(unpack("<I4", nonce) == FROM_APP, "wrong direction")
  assert(not ch.seen[nonce], "replayed packet")
  local plain = ch.crypto.open(ch.key, nonce, packet:sub(13))
  assert(plain, "not sealed with this session's key")
  ch.seen[nonce] = true
  local id, index, count = unpack("<I4I4I4", plain)
  assert(count >= 1 and count <= 65536 and index < count, "bad chunk")
  local data = plain:sub(13)
  if count == 1 then return data end
  local p = ch.partial[id]
  if not p then
    -- Unfinished messages are dropped, oldest first, rather than piling up.
    -- (The app's ids start anywhere, so the order they started in counts.)
    local n, oldest = 0, nil
    for k, q in pairs(ch.partial) do
      n = n + 1
      if not oldest or q.started < ch.partial[oldest].started then oldest = k end
    end
    if n >= MAX_PARTIAL then ch.partial[oldest] = nil end
    ch.started = ch.started + 1
    p = { parts = {}, got = 0, count = count, bytes = 0, started = ch.started }
    ch.partial[id] = p
  end
  assert(p.count == count, "bad chunk count")
  if not p.parts[index + 1] then p.got = p.got + 1 end
  p.bytes = p.bytes + #data - #(p.parts[index + 1] or "")
  if p.bytes > MAX_MESSAGE then
    ch.partial[id] = nil
    error("message too large")
  end
  p.parts[index + 1] = data
  if p.got < count then return nil end
  ch.partial[id] = nil
  return table.concat(p.parts)
end

local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

function W.base64url(s)
  local out = {}
  for i = 1, #s, 3 do
    local a, b, c = s:byte(i, i + 2)
    local n = (a << 16) | ((b or 0) << 8) | (c or 0)
    local chars = 2 + (b and 1 or 0) + (c and 1 or 0)
    for k = 1, chars do
      local v = (n >> (18 - 6 * (k - 1))) & 63
      out[#out + 1] = B64:sub(v + 1, v + 1)
    end
  end
  return table.concat(out)
end

return W
