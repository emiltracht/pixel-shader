// The app's icons: the logo's mark (src/assets/logo.png, its first 14×11
// pixels) on a dark rounded tile, at every size the systems ask for. Each size
// is drawn here, nearest neighbour, because a system that scales an icon
// itself blurs it. Writes desktop/icons/:
//   icon.icns  macOS, 16 to 1024 px
//   icon.ico   Windows, 16 to 256 px
//   linux/     NxN.png, 16 to 512 px
// The tile is on Apple's grid (824 px in 1024), so macOS shows it as drawn
// instead of shrinking it into a tile of its own.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));

/** At 1024 px: the tile, each pixel of the mark, and where the mark sits. */
const SIZE = 1024;
const TILE = 824;
const RADIUS = TILE * 0.225;
const PIXEL = 52;
const MARK = { w: 14, h: 11 };
// Centred on the strokes (columns 2–12, rows 1–9), then 10 px right: the
// scanlines reach further left than right.
const LEFT = SIZE / 2 - 7.5 * PIXEL + 10;
const TOP = SIZE / 2 - 5.5 * PIXEL;
const GROUND = [10, 11, 14];

function decodePng(buf) {
  let p = 8, w = 0, h = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString("latin1", p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (kind === "IHDR") {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4);
      if (d[8] !== 8 || d[9] !== 6 || d[12] !== 0) throw new Error("logo.png: expected 8-bit RGBA, not interlaced");
    }
    if (kind === "IDAT") idat.push(d);
    p += 12 + len;
  }
  const stride = w * 4, raw = inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? px[y * stride + x - 4] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= 4 && y ? px[(y - 1) * stride + x - 4] : 0;
      let v = raw[y * (stride + 1) + 1 + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = v;
    }
  }
  return { w, h, px };
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(kind, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(kind, 4, "latin1"); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The 1024 px picture, opaque: the mark's pixels laid over the tile's colour. */
export function master(logo = join(here, "../src/assets/logo.png")) {
  const { w, px } = decodePng(readFileSync(logo));
  const out = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const mx = Math.floor((x - LEFT) / PIXEL), my = Math.floor((y - TOP) / PIXEL), o = (y * SIZE + x) * 4;
    const inMark = mx >= 0 && my >= 0 && mx < MARK.w && my < MARK.h;
    const s = (my * w + mx) * 4, a = inMark ? px[s + 3] / 255 : 0;
    for (let k = 0; k < 3; k++) out[o + k] = Math.round(GROUND[k] * (1 - a) + (inMark ? px[s + k] : 0) * a);
    out[o + 3] = 255;
  }
  return out;
}

/** The icon at `size` px: colours by nearest neighbour from the master; only the tile's edge is smoothed. */
export function render(art, size) {
  const k = size / SIZE, tile = TILE * k, off = (size - tile) / 2, r = RADIUS * k;
  const inside = (x, y) => {
    const dx = Math.max(r - x, x - (tile - r), 0), dy = Math.max(r - y, y - (tile - r), 0);
    return x >= 0 && y >= 0 && x <= tile && y <= tile && dx * dx + dy * dy <= r * r;
  };
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let n = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) n += inside(x - off + (sx + 0.5) / 4, y - off + (sy + 0.5) / 4);
    if (!n) continue;
    const o = (y * size + x) * 4, m = (Math.floor((y + 0.5) / k) * SIZE + Math.floor((x + 0.5) / k)) * 4;
    art.copy(out, o, m, m + 3);
    out[o + 3] = Math.round((255 * n) / 16);
  }
  return encodePng(size, out);
}

// PNG entries by icns type: 16, 32, 64, 128, 256, 512, 1024 px and the @2x ones.
const ICNS = [["icp4", 16], ["ic11", 32], ["icp5", 32], ["ic12", 64], ["icp6", 64], ["ic07", 128], ["ic13", 256], ["ic08", 256], ["ic14", 512], ["ic09", 512], ["ic10", 1024]];
function icns(png) {
  const entries = ICNS.map(([kind, size]) => {
    const head = Buffer.alloc(8);
    head.write(kind, 0, "latin1"); head.writeUInt32BE(8 + png(size).length, 4);
    return Buffer.concat([head, png(size)]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "latin1"); head.writeUInt32BE(8 + entries.reduce((n, e) => n + e.length, 0), 4);
  return Buffer.concat([head, ...entries]);
}

function ico(png) {
  const sizes = [16, 24, 32, 48, 64, 128, 256], pngs = sizes.map(png);
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    head[e] = s & 255; head[e + 1] = s & 255; // 256 is written as 0
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += pngs[i].length;
  });
  return Buffer.concat([head, ...pngs]);
}

export function writeIcons(dir = join(here, "icons")) {
  const art = master();
  const cache = new Map();
  const png = (size) => cache.get(size) ?? cache.set(size, render(art, size)).get(size);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "linux"), { recursive: true });
  writeFileSync(join(dir, "icon.icns"), icns(png));
  writeFileSync(join(dir, "icon.ico"), ico(png));
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) writeFileSync(join(dir, "linux", `${s}x${s}.png`), png(s));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeIcons();
