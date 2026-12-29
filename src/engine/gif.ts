// Minimal, exact-palette animated GIF encoder.
//
// Pixel art rarely uses more than 255 colours, so frames are written with the
// art's real palette: no dithering, no colour drift. Only if a loop really
// has more colours is the palette reduced (median cut).
//
// Size: when the art is fully opaque, every frame after the first stores only
// the rectangle that changed, with unchanged pixels marked transparent. Calm
// loops move a few pixels per frame, so files stay small.

import { A, B, G, R } from "./util";

export interface GifOptions {
  w: number;
  h: number;
  /** Total loop duration in seconds. Per-frame delays are distributed so the
   *  loop length is exact despite GIF's 1/100 s resolution. */
  loopSeconds: number;
  /** Integer upscale applied while writing (frames stay at 1×, low memory). */
  scale?: number;
}

export function encodeGif(frames: Uint32Array[], opts: GifOptions): Uint8Array {
  const { w, h } = opts;
  const S = Math.max(1, Math.round(opts.scale ?? 1));
  const n = frames.length;

  // ---- palette -----------------------------------------------------------
  let hasAlpha = false;
  const counts = new Map<number, number>();
  for (const f of frames) {
    for (let i = 0; i < f.length; i++) {
      const c = f[i];
      if (A(c) < 128) { hasAlpha = true; continue; }
      const key = c & 0xffffff;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  // The transparent slot is always reserved: opaque art uses it for "unchanged".
  const maxColors = 255;
  let palette: number[] = [...counts.keys()];
  let lookup: (c: number) => number;
  if (palette.length <= maxColors) {
    const idx = new Map<number, number>();
    palette.forEach((c, i) => idx.set(c, i + 1));
    lookup = (c) => idx.get(c & 0xffffff)!;
  } else {
    palette = medianCut([...counts.entries()], maxColors);
    const cache = new Map<number, number>();
    lookup = (c) => {
      const key = c & 0xffffff;
      let v = cache.get(key);
      if (v === undefined) {
        v = nearest(palette, key) + 1;
        cache.set(key, v);
      }
      return v;
    };
  }
  const TRANSPARENT = 0;
  const colorCount = palette.length + 1;
  let bits = 1;
  while (1 << bits < colorCount) bits++;
  const tableSize = 1 << bits;

  // ---- frame delays (centiseconds), error-diffused ---------------------------
  const delays: number[] = [];
  const total = Math.round(opts.loopSeconds * 100);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const target = Math.round(((i + 1) * total) / n);
    delays.push(Math.max(2, target - acc));
    acc = target;
  }

  const out = new ByteWriter();
  // Header + logical screen descriptor.
  out.str("GIF89a");
  out.u16(w * S);
  out.u16(h * S);
  out.byte(0x80 | ((bits - 1) << 4) | (bits - 1)); // global table, colour res, size
  out.byte(TRANSPARENT); // background index
  out.byte(0);
  // Global colour table. Slot 0 = transparent (black).
  for (let i = 0; i < tableSize; i++) {
    if (i === 0 || i > palette.length) { out.byte(0); out.byte(0); out.byte(0); continue; }
    const c = palette[i - 1];
    out.byte(R(c));
    out.byte(G(c));
    out.byte(B(c));
  }
  // Loop forever (NETSCAPE2.0).
  out.bytes([0x21, 0xff, 0x0b]);
  out.str("NETSCAPE2.0");
  out.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);

  const indexed = frames.map((f) => {
    const a = new Uint8Array(w * h);
    for (let i = 0; i < f.length; i++) a[i] = A(f[i]) < 128 ? TRANSPARENT : lookup(f[i]);
    return a;
  });

  const dict = new Int16Array(1 << 20);
  for (let fi = 0; fi < n; fi++) {
    const cur = indexed[fi];
    let rx = 0, ry = 0, rw = w, rh = h;
    let pixels = cur;
    // Disposal 1 (keep) lets diff frames build on the previous one. With real
    // transparency every frame must be complete, so use disposal 2 (clear).
    let disposal = hasAlpha ? 2 : 1;
    if (!hasAlpha && fi > 0) {
      const prev = indexed[fi - 1];
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (cur[i] !== prev[i]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) { x0 = 0; y0 = 0; x1 = 0; y1 = 0; }
      rx = x0; ry = y0; rw = x1 - x0 + 1; rh = y1 - y0 + 1;
      pixels = new Uint8Array(rw * rh);
      for (let y = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++) {
          const i = (y + ry) * w + x + rx;
          pixels[y * rw + x] = cur[i] === prev[i] ? TRANSPARENT : cur[i];
        }
      }
      disposal = 1;
    }
    // Graphic control extension.
    out.bytes([0x21, 0xf9, 0x04, (disposal << 2) | 1]);
    out.u16(delays[fi]);
    out.byte(TRANSPARENT);
    out.byte(0);
    // Image descriptor (scaled).
    out.byte(0x2c);
    out.u16(rx * S);
    out.u16(ry * S);
    out.u16(rw * S);
    out.u16(rh * S);
    out.byte(0);
    lzw(out, S === 1 ? pixels : scaleIndices(pixels, rw, rh, S), Math.max(2, bits), dict);
  }
  out.byte(0x3b);
  return out.result();
}

function scaleIndices(src: Uint8Array, w: number, h: number, s: number) {
  const W = w * s;
  const out = new Uint8Array(W * h * s);
  for (let y = 0; y < h; y++) {
    const row = out.subarray(y * s * W, (y * s + 1) * W);
    for (let x = 0; x < w; x++) row.fill(src[y * w + x], x * s, x * s + s);
    for (let r = 1; r < s; r++) out.copyWithin((y * s + r) * W, y * s * W, (y * s + 1) * W);
  }
  return out;
}

/**
 * GIF-flavoured LZW with variable code size, written in 255-byte sub-blocks.
 * `dict` holds the code of each (prefix code << 8 | next pixel), 0 for none. It comes in empty and
 * is left empty: only what was used is cleared, as clearing all of it each time would be slow.
 */
function lzw(out: ByteWriter, pixels: Uint8Array, minCode: number, dict: Int16Array) {
  out.byte(minCode);
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let codeSize = minCode + 1;
  let next = eoi + 1;
  const used: number[] = [];
  const clearDict = () => {
    for (const key of used) dict[key] = 0;
    used.length = 0;
  };

  const block: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  const emit = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      block.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
      if (block.length === 255) {
        out.byte(255);
        out.bytes(block);
        block.length = 0;
      }
    }
  };

  emit(clear);
  if (pixels.length === 0) {
    emit(eoi);
  } else {
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const k = pixels[i];
      const key = (prefix << 8) | k;
      const found = dict[key];
      if (found !== 0) {
        prefix = found;
        continue;
      }
      emit(prefix);
      if (next < 4096) {
        dict[key] = next++;
        used.push(key);
        if (next > 1 << codeSize && codeSize < 12) codeSize++;
      } else {
        emit(clear);
        clearDict();
        codeSize = minCode + 1;
        next = eoi + 1;
      }
      prefix = k;
    }
    emit(prefix);
    emit(eoi);
    clearDict();
  }
  if (bitCount > 0) {
    block.push(bitBuf & 0xff);
    if (block.length === 255) {
      out.byte(255);
      out.bytes(block);
      block.length = 0;
    }
  }
  if (block.length) {
    out.byte(block.length);
    out.bytes(block);
  }
  out.byte(0);
}

function nearest(palette: number[], c: number) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = R(p) - R(c), dg = G(p) - G(c), db = B(p) - B(c);
    const d = dr * dr * 3 + dg * dg * 6 + db * db;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/** Weighted median-cut palette reduction. Entries are [rgb, count]. */
function medianCut(entries: [number, number][], max: number): number[] {
  type Box = [number, number][];
  const boxes: Box[] = [entries];
  const range = (b: Box, ch: (c: number) => number) => {
    let lo = 255, hi = 0;
    for (const [c] of b) { const v = ch(c); if (v < lo) lo = v; if (v > hi) hi = v; }
    return hi - lo;
  };
  while (boxes.length < max) {
    let bi = -1, bestR = 0, bestCh = R;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].length < 2) continue;
      for (const ch of [R, G, B]) {
        const r = range(boxes[i], ch);
        if (r > bestR) { bestR = r; bi = i; bestCh = ch; }
      }
    }
    if (bi < 0) break;
    const box = boxes[bi].sort((a, b) => bestCh(a[0]) - bestCh(b[0]));
    const total = box.reduce((s, e) => s + e[1], 0);
    let acc = 0, cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i][1];
      if (acc >= total / 2) { cut = i + 1; break; }
    }
    boxes.splice(bi, 1, box.slice(0, cut), box.slice(cut));
  }
  return boxes.map((b) => {
    let r = 0, g = 0, bl = 0, t = 0;
    for (const [c, k] of b) { r += R(c) * k; g += G(c) * k; bl += B(c) * k; t += k; }
    return (Math.round(r / t) | (Math.round(g / t) << 8) | (Math.round(bl / t) << 16)) >>> 0;
  });
}

class ByteWriter {
  private buf = new Uint8Array(1 << 16);
  private len = 0;
  private ensure(n: number) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const b = new Uint8Array(cap);
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }
  byte(v: number) { this.ensure(1); this.buf[this.len++] = v & 0xff; }
  u16(v: number) { this.byte(v); this.byte(v >> 8); }
  bytes(a: ArrayLike<number>) {
    this.ensure(a.length);
    for (let i = 0; i < a.length; i++) this.buf[this.len++] = a[i];
  }
  str(s: string) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  result() { return this.buf.slice(0, this.len); }
}
