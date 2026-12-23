-- ChaCha20-Poly1305 (RFC 8439) in plain Lua 5.4, for end-to-end encryption
-- between Aseprite and the web app. The browser side uses @noble/ciphers;
-- scripts/test-bridge-crypto checks both against the RFC vectors and each
-- other. Lua 5.4 integers are 64-bit, so 32-bit words are kept masked.

local M = {}

local MASK = 0xffffffff
local unpack, pack, concat = string.unpack, string.pack, table.concat

-- One 64-byte keystream block as 16 words.
local function block(k, counter, n0, n1, n2)
  local x0, x1, x2, x3 = 0x61707865, 0x3320646e, 0x79622d32, 0x6b206574
  local x4, x5, x6, x7, x8, x9, x10, x11 = k[1], k[2], k[3], k[4], k[5], k[6], k[7], k[8]
  local x12, x13, x14, x15 = counter, n0, n1, n2
  local t
  for _ = 1, 10 do
    -- column rounds
    x0 = (x0 + x4) & MASK; t = x12 ~ x0; x12 = ((t << 16) | (t >> 16)) & MASK
    x8 = (x8 + x12) & MASK; t = x4 ~ x8; x4 = ((t << 12) | (t >> 20)) & MASK
    x0 = (x0 + x4) & MASK; t = x12 ~ x0; x12 = ((t << 8) | (t >> 24)) & MASK
    x8 = (x8 + x12) & MASK; t = x4 ~ x8; x4 = ((t << 7) | (t >> 25)) & MASK

    x1 = (x1 + x5) & MASK; t = x13 ~ x1; x13 = ((t << 16) | (t >> 16)) & MASK
    x9 = (x9 + x13) & MASK; t = x5 ~ x9; x5 = ((t << 12) | (t >> 20)) & MASK
    x1 = (x1 + x5) & MASK; t = x13 ~ x1; x13 = ((t << 8) | (t >> 24)) & MASK
    x9 = (x9 + x13) & MASK; t = x5 ~ x9; x5 = ((t << 7) | (t >> 25)) & MASK

    x2 = (x2 + x6) & MASK; t = x14 ~ x2; x14 = ((t << 16) | (t >> 16)) & MASK
    x10 = (x10 + x14) & MASK; t = x6 ~ x10; x6 = ((t << 12) | (t >> 20)) & MASK
    x2 = (x2 + x6) & MASK; t = x14 ~ x2; x14 = ((t << 8) | (t >> 24)) & MASK
    x10 = (x10 + x14) & MASK; t = x6 ~ x10; x6 = ((t << 7) | (t >> 25)) & MASK

    x3 = (x3 + x7) & MASK; t = x15 ~ x3; x15 = ((t << 16) | (t >> 16)) & MASK
    x11 = (x11 + x15) & MASK; t = x7 ~ x11; x7 = ((t << 12) | (t >> 20)) & MASK
    x3 = (x3 + x7) & MASK; t = x15 ~ x3; x15 = ((t << 8) | (t >> 24)) & MASK
    x11 = (x11 + x15) & MASK; t = x7 ~ x11; x7 = ((t << 7) | (t >> 25)) & MASK

    -- diagonal rounds
    x0 = (x0 + x5) & MASK; t = x15 ~ x0; x15 = ((t << 16) | (t >> 16)) & MASK
    x10 = (x10 + x15) & MASK; t = x5 ~ x10; x5 = ((t << 12) | (t >> 20)) & MASK
    x0 = (x0 + x5) & MASK; t = x15 ~ x0; x15 = ((t << 8) | (t >> 24)) & MASK
    x10 = (x10 + x15) & MASK; t = x5 ~ x10; x5 = ((t << 7) | (t >> 25)) & MASK

    x1 = (x1 + x6) & MASK; t = x12 ~ x1; x12 = ((t << 16) | (t >> 16)) & MASK
    x11 = (x11 + x12) & MASK; t = x6 ~ x11; x6 = ((t << 12) | (t >> 20)) & MASK
    x1 = (x1 + x6) & MASK; t = x12 ~ x1; x12 = ((t << 8) | (t >> 24)) & MASK
    x11 = (x11 + x12) & MASK; t = x6 ~ x11; x6 = ((t << 7) | (t >> 25)) & MASK

    x2 = (x2 + x7) & MASK; t = x13 ~ x2; x13 = ((t << 16) | (t >> 16)) & MASK
    x8 = (x8 + x13) & MASK; t = x7 ~ x8; x7 = ((t << 12) | (t >> 20)) & MASK
    x2 = (x2 + x7) & MASK; t = x13 ~ x2; x13 = ((t << 8) | (t >> 24)) & MASK
    x8 = (x8 + x13) & MASK; t = x7 ~ x8; x7 = ((t << 7) | (t >> 25)) & MASK

    x3 = (x3 + x4) & MASK; t = x14 ~ x3; x14 = ((t << 16) | (t >> 16)) & MASK
    x9 = (x9 + x14) & MASK; t = x4 ~ x9; x4 = ((t << 12) | (t >> 20)) & MASK
    x3 = (x3 + x4) & MASK; t = x14 ~ x3; x14 = ((t << 8) | (t >> 24)) & MASK
    x9 = (x9 + x14) & MASK; t = x4 ~ x9; x4 = ((t << 7) | (t >> 25)) & MASK
  end
  return (x0 + 0x61707865) & MASK, (x1 + 0x3320646e) & MASK, (x2 + 0x79622d32) & MASK, (x3 + 0x6b206574) & MASK,
    (x4 + k[1]) & MASK, (x5 + k[2]) & MASK, (x6 + k[3]) & MASK, (x7 + k[4]) & MASK,
    (x8 + k[5]) & MASK, (x9 + k[6]) & MASK, (x10 + k[7]) & MASK, (x11 + k[8]) & MASK,
    (x12 + counter) & MASK, (x13 + n0) & MASK, (x14 + n1) & MASK, (x15 + n2) & MASK
end

local W16 = "<I4I4I4I4I4I4I4I4I4I4I4I4I4I4I4I4"

-- XOR `data` with the keystream starting at block `counter`.
local function chacha20(key, counter, nonce, data)
  local k = { unpack("<I4I4I4I4I4I4I4I4", key) }
  local n0, n1, n2 = unpack("<I4I4I4", nonce)
  local out, len, pos = {}, #data, 1
  while pos <= len do
    local s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15 = block(k, counter, n0, n1, n2)
    counter = counter + 1
    if len - pos + 1 >= 64 then
      local d0, d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, d11, d12, d13, d14, d15 = unpack(W16, data, pos)
      out[#out + 1] = pack(W16, d0 ~ s0, d1 ~ s1, d2 ~ s2, d3 ~ s3, d4 ~ s4, d5 ~ s5, d6 ~ s6, d7 ~ s7,
        d8 ~ s8, d9 ~ s9, d10 ~ s10, d11 ~ s11, d12 ~ s12, d13 ~ s13, d14 ~ s14, d15 ~ s15)
      pos = pos + 64
    else
      local ks = pack(W16, s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15)
      local tail = {}
      for i = 0, len - pos do
        tail[#tail + 1] = string.char(data:byte(pos + i) ~ ks:byte(i + 1))
      end
      out[#out + 1] = concat(tail)
      pos = len + 1
    end
  end
  return concat(out)
end

-- Poly1305 with 26-bit limbs (as in poly1305-donna-32).
local function poly1305(key, msg)
  local t0, t1, t2, t3 = unpack("<I4I4I4I4", key)
  local r0 = t0 & 0x3ffffff
  local r1 = ((t0 >> 26) | (t1 << 6)) & 0x3ffff03
  local r2 = ((t1 >> 20) | (t2 << 12)) & 0x3ffc0ff
  local r3 = ((t2 >> 14) | (t3 << 18)) & 0x3f03fff
  local r4 = (t3 >> 8) & 0x00fffff
  local s1, s2, s3, s4 = r1 * 5, r2 * 5, r3 * 5, r4 * 5
  local h0, h1, h2, h3, h4 = 0, 0, 0, 0, 0
  local len, pos = #msg, 1
  while pos <= len do
    local hibit = 1 << 24
    local m0, m1, m2, m3
    if len - pos + 1 >= 16 then
      m0, m1, m2, m3 = unpack("<I4I4I4I4", msg, pos)
    else
      local tail = msg:sub(pos) .. "\1" .. string.rep("\0", 15 - (len - pos + 1))
      m0, m1, m2, m3 = unpack("<I4I4I4I4", tail)
      hibit = 0
    end
    pos = pos + 16
    h0 = h0 + (m0 & 0x3ffffff)
    h1 = h1 + (((m0 >> 26) | (m1 << 6)) & 0x3ffffff)
    h2 = h2 + (((m1 >> 20) | (m2 << 12)) & 0x3ffffff)
    h3 = h3 + (((m2 >> 14) | (m3 << 18)) & 0x3ffffff)
    h4 = h4 + ((m3 >> 8) | hibit)
    local d0 = h0 * r0 + h1 * s4 + h2 * s3 + h3 * s2 + h4 * s1
    local d1 = h0 * r1 + h1 * r0 + h2 * s4 + h3 * s3 + h4 * s2
    local d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s4 + h4 * s3
    local d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s4
    local d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0
    local c = d0 >> 26; h0 = d0 & 0x3ffffff
    d1 = d1 + c; c = d1 >> 26; h1 = d1 & 0x3ffffff
    d2 = d2 + c; c = d2 >> 26; h2 = d2 & 0x3ffffff
    d3 = d3 + c; c = d3 >> 26; h3 = d3 & 0x3ffffff
    d4 = d4 + c; c = d4 >> 26; h4 = d4 & 0x3ffffff
    h0 = h0 + c * 5; c = h0 >> 26; h0 = h0 & 0x3ffffff
    h1 = h1 + c
  end
  local c = h1 >> 26; h1 = h1 & 0x3ffffff
  h2 = h2 + c; c = h2 >> 26; h2 = h2 & 0x3ffffff
  h3 = h3 + c; c = h3 >> 26; h3 = h3 & 0x3ffffff
  h4 = h4 + c; c = h4 >> 26; h4 = h4 & 0x3ffffff
  h0 = h0 + c * 5; c = h0 >> 26; h0 = h0 & 0x3ffffff
  h1 = h1 + c
  -- h - p, kept if it didn't go negative
  local g0 = h0 + 5; c = g0 >> 26; g0 = g0 & 0x3ffffff
  local g1 = h1 + c; c = g1 >> 26; g1 = g1 & 0x3ffffff
  local g2 = h2 + c; c = g2 >> 26; g2 = g2 & 0x3ffffff
  local g3 = h3 + c; c = g3 >> 26; g3 = g3 & 0x3ffffff
  local g4 = h4 + c - (1 << 26)
  if g4 >= 0 then h0, h1, h2, h3, h4 = g0, g1, g2, g3, g4 end
  h0 = (h0 | (h1 << 26)) & MASK
  h1 = ((h1 >> 6) | (h2 << 20)) & MASK
  h2 = ((h2 >> 12) | (h3 << 14)) & MASK
  h3 = ((h3 >> 18) | (h4 << 8)) & MASK
  local p0, p1, p2, p3 = unpack("<I4I4I4I4", key, 17)
  local f = h0 + p0; h0 = f & MASK
  f = h1 + p1 + (f >> 32); h1 = f & MASK
  f = h2 + p2 + (f >> 32); h2 = f & MASK
  f = h3 + p3 + (f >> 32); h3 = f & MASK
  return pack("<I4I4I4I4", h0, h1, h2, h3)
end

local function pad16(n)
  return string.rep("\0", (16 - n % 16) % 16)
end

local function macData(aad, ct)
  return aad .. pad16(#aad) .. ct .. pad16(#ct) .. pack("<I8I8", #aad, #ct)
end

local function polyKey(key, nonce)
  return chacha20(key, 0, nonce, string.rep("\0", 32))
end

--- Encrypt: returns ciphertext .. 16-byte tag.
function M.seal(key, nonce, plain, aad)
  aad = aad or ""
  local ct = chacha20(key, 1, nonce, plain)
  return ct .. poly1305(polyKey(key, nonce), macData(aad, ct))
end

--- Decrypt and verify: returns the plaintext, or nil if it was tampered with.
function M.open(key, nonce, sealed, aad)
  aad = aad or ""
  if #sealed < 16 then return nil end
  local ct, tag = sealed:sub(1, -17), sealed:sub(-16)
  local want = poly1305(polyKey(key, nonce), macData(aad, ct))
  -- Compare without stopping at the first difference.
  local diff = 0
  for i = 1, 16 do diff = diff | (want:byte(i) ~ tag:byte(i)) end
  if diff ~= 0 then return nil end
  return chacha20(key, 1, nonce, ct)
end

M._chacha20, M._poly1305 = chacha20, poly1305
return M
