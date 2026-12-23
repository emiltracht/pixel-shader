// Mode icons as one editable sheet.
//
//   npm run icons:sheet   writes src/assets/mode-icons/templates/sheet.png:
//                         every mode's icon in a grid of 16×16 cells, 6 across
//                         (your PNG if there is one, else the built-in one).
//   npm run icons:split   cuts the sheet back into <mode id>.png files, one
//                         per non-empty cell (an empty cell keeps the
//                         built-in icon).
//
// Cells are read left to right, top to bottom, in the order of ORDER below.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";

const DIR = new URL("../src/assets/mode-icons/", import.meta.url).pathname;
const SHEET = DIR + "templates/sheet.png";
const CELL = 16;
const COLS = 6;
const ORDER = [
  "leaves", "grass", "hanging", "breathe", "bob", "water",
  "clouds", "flicker", "fire", "shimmer", "shine", "sparkle",
  "glow", "letters", "cycle", "stars", "particles", "wave",
  "stretch", "rotate", "lean", "pulse", "turn", "bounce",
  "falling", "boil", "light", "relight", "rain", "snow",
  "wander", "emit", "lightning", "shadows", "caustics", "rays",
  "dissolve", "drip", "wind",
];

// ---- minimal PNG (8-bit, non-interlaced) ----------------------------------
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = ~0;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return ~c >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encode({ w, h, px }) {
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (1 + w * 4) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function decode(buf) {
  let o = 8, w = 0, h = 0, depth = 0, type = 0, plte = null, trns = null;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), t = buf.toString("latin1", o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (t === "IHDR") {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9];
      if (depth !== 8 || d[12]) throw new Error("Save the PNG as 8-bit, non-interlaced (Aseprite's default)");
    } else if (t === "PLTE") plte = d;
    else if (t === "tRNS") trns = d;
    else if (t === "IDAT") idat.push(d);
    o += 12 + len;
  }
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, data = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? data[y * stride + x - bpp] : 0, b = y ? data[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y ? data[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      data[y * stride + x] = (src[x] + pred) & 255;
    }
  }
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = data.subarray(i * bpp, i * bpp + bpp);
    const rgba =
      type === 6 ? [...s] : type === 2 ? [...s, 255] : type === 0 ? [s[0], s[0], s[0], 255] :
      type === 4 ? [s[0], s[0], s[0], s[1]] : [plte[s[0] * 3], plte[s[0] * 3 + 1], plte[s[0] * 3 + 2], trns && s[0] < trns.length ? trns[s[0]] : 255];
    px.set(rgba, i * 4);
  }
  return { w, h, px };
}

// ---- sheet ------------------------------------------------------------------
const rows = Math.ceil(ORDER.length / COLS);
const blank = (w, h) => ({ w, h, px: new Uint8Array(w * h * 4) });
function blit(dst, src, dx, dy) {
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < src.w; x++) {
      const tx = dx + x, ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= dst.w || ty >= dst.h) continue;
      dst.px.set(src.px.subarray((y * src.w + x) * 4, (y * src.w + x) * 4 + 4), (ty * dst.w + tx) * 4);
    }
}
// What a cell holds when nobody has edited it: the icon, centred.
function cellFor(id) {
  const own = DIR + id + ".png";
  const icon = decode(readFileSync(existsSync(own) ? own : DIR + "templates/" + id + ".png"));
  const cell = blank(CELL, CELL);
  blit(cell, icon, Math.floor((CELL - icon.w) / 2), Math.floor((CELL - icon.h) / 2));
  return cell;
}

const cmd = process.argv[2];
if (cmd === "sheet") {
  const sheet = blank(COLS * CELL, rows * CELL);
  ORDER.forEach((id, i) => blit(sheet, cellFor(id), (i % COLS) * CELL, Math.floor(i / COLS) * CELL));
  writeFileSync(SHEET, encode(sheet));
  console.log(`Wrote ${SHEET}\n${COLS * CELL}×${rows * CELL}, ${CELL}×${CELL} cells, in this order:`);
  for (let r = 0; r < rows; r++) console.log("  " + ORDER.slice(r * COLS, r * COLS + COLS).join(", "));
} else if (cmd === "split") {
  const sheet = decode(readFileSync(SHEET));
  const written = [];
  ORDER.forEach((id, i) => {
    const cell = blank(CELL, CELL);
    blit(cell, sheet, -(i % COLS) * CELL, -Math.floor(i / COLS) * CELL);
    if (!cell.px.some((v, j) => j % 4 === 3 && v)) return;
    writeFileSync(DIR + id + ".png", encode(cell));
    written.push(id);
  });
  console.log(written.length ? `Wrote ${written.map((id) => id + ".png").join(", ")}` : "The sheet is empty");
} else {
  console.log("Usage: node scripts/mode-icons.mjs sheet|split");
}
