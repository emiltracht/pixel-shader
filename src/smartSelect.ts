import type { PixelImage } from "./engine/types";
import { A, B, G, R, luma } from "./engine/util";

/**
 * Smart (object) selection for the magic wand, tuned for pixel art.
 *
 * Pixel art objects are flat colour patches joined by shading steps and
 * wrapped in dark outlines. Plain colour distance can't tell "outline next to
 * dark ground" from "shade next to shade", so the growth works with three
 * ideas instead:
 *
 * 1. Step cost between neighbours = hue difference (weighted by how saturated
 *    both colours are) + brightness difference + saturation difference.
 *    Shading ramps keep their hue, so they're cheap; a different material
 *    (orange fox → green grass) is expensive even at similar brightness.
 * 2. Outlines: pixels darker than the pixels on both sides of them (1–2 px
 *    thick lines) are walls. They're added to the selection at the end, and
 *    growth may hop over one only if the same material continues beyond it
 *    (a fox's head and body, the clumps of one canopy).
 * 3. The tolerance is picked automatically per click. Growing cheapest-first
 *    records, for every pixel, the tolerance at which it would join, so one
 *    pass gives the selection for every tolerance. The pick is the most
 *    stable one, the size that holds over the widest tolerance range: the
 *    plateau between "object complete" and "leaking into the background".
 *    A manual tolerance can override it.
 */

interface Features {
  img: PixelImage;
  L: Float32Array;
  C: Float32Array;
  H: Float32Array;
  wall: Uint8Array;
}

let features: Features | null = null;

function getFeatures(img: PixelImage): Features {
  if (features?.img === img) return features;
  const { w, h, data } = img;
  const n = w * h;
  const L = new Float32Array(n);
  const C = new Float32Array(n);
  const H = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c = data[i];
    const r = R(c), g = G(c), b = B(c);
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    L[i] = luma(c);
    C[i] = mx - mn;
    let hh = 0;
    if (mx !== mn) {
      if (mx === r) hh = ((g - b) / (mx - mn)) % 6;
      else if (mx === g) hh = (b - r) / (mx - mn) + 2;
      else hh = (r - g) / (mx - mn) + 4;
    }
    H[i] = (hh * 60 + 360) % 360;
  }
  // Outline pixels: darker than both sides along some direction, allowing
  // lines up to two pixels thick.
  const wall = new Uint8Array(n);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x);
  const outlined = (x: number, y: number) => {
    const p = y * w + x;
    if (A(data[p]) === 0) return false;
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      for (const [a1, a2] of [[1, 1], [1, 2], [2, 1]]) {
        const a = at(x - dx * a1, y - dy * a1);
        const c = at(x + dx * a2, y + dy * a2);
        if (a < 0 || c < 0 || A(data[a]) === 0 || A(data[c]) === 0) continue;
        if (L[p] <= L[a] - 14 && L[p] <= L[c] - 14) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (outlined(x, y)) wall[y * w + x] = 1;
  features = { img, L, C, H, wall };
  return features;
}

const NEUTRAL = 16; // below this saturation, hue is meaningless
const HUE_CAP = 50; // max hue drift from the clicked colour (degrees)
const MAX_KEY = 140;

/** Pixels in order of the tolerance at which they join the clicked object. */
interface Flood {
  img: PixelImage;
  seed: number;
  order: Int32Array;
  keys: Float32Array;
  count: number;
}
let lastFlood: Flood | null = null;

function flood(img: PixelImage, seed: number): Flood {
  if (lastFlood && lastFlood.img === img && lastFlood.seed === seed) return lastFlood;
  const f = getFeatures(img);
  const { w, h, data } = img;
  const n = w * h;
  const { L, C, H, wall } = f;
  const hueDiff = (a: number, b: number) => {
    const d = Math.abs(H[a] - H[b]) % 360;
    return d > 180 ? 360 - d : d;
  };
  const cost = (p: number, q: number) =>
    (hueDiff(p, q) / 180) * 255 * Math.min(1, Math.min(C[p], C[q]) / 45) +
    Math.abs(L[q] - L[p]) * 0.3 +
    Math.abs(C[p] - C[q]) * 0.25;
  const sameMaterial = (q: number) => C[q] < NEUTRAL || C[seed] < NEUTRAL || hueDiff(q, seed) <= HUE_CAP;

  const key = new Float32Array(n).fill(Infinity);
  const done = new Uint8Array(n);
  const heap = new Heap();
  const order = new Int32Array(n);
  const keys = new Float32Array(n);
  let count = 0;
  const limit = Math.floor(n * 0.6);
  key[seed] = 0;
  heap.push(0, seed);
  while (heap.size() > 0 && count < limit) {
    const k = heap.topKey();
    const p = heap.pop();
    if (done[p]) continue;
    done[p] = 1;
    order[count] = p;
    keys[count] = k;
    count++;
    const px = p % w;
    const py = (p - px) / w;
    const relax = (q: number, c: number) => {
      const nk = Math.max(k, c);
      if (nk < key[q] && nk <= MAX_KEY) {
        key[q] = nk;
        heap.push(nk, q);
      }
    };
    for (const [dx, dy] of DIRS) {
      const qx = px + dx;
      const qy = py + dy;
      if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
      const q = qy * w + qx;
      if (done[q] || A(data[q]) === 0) continue;
      if (!wall[q]) {
        if (sameMaterial(q)) relax(q, cost(p, q));
        continue;
      }
      // An outline: hop over it if the same material continues beyond.
      if (wall[p]) continue;
      for (const s of [2, 3]) {
        const rx = px + dx * s;
        const ry = py + dy * s;
        if (rx < 0 || ry < 0 || rx >= w || ry >= h) break;
        const r = ry * w + rx;
        if (A(data[r]) === 0) break;
        if (wall[r]) continue;
        if (!done[r] && sameMaterial(r)) relax(r, cost(p, r));
        break;
      }
    }
  }
  lastFlood = { img, seed, order, keys, count };
  return lastFlood;
}

/** The most stable tolerance: the level whose size holds the longest. */
function autoCut(fl: Flood, n: number): { cut: number; tolerance: number } {
  let best = -1;
  let cut = 1;
  let tolerance = 0;
  for (let i = 0; i < fl.count; i++) {
    if (i + 1 < fl.count && fl.keys[i + 1] === fl.keys[i]) continue; // end of a level
    const size = i + 1;
    if (size > n * 0.3) break;
    const next = i + 1 < fl.count ? fl.keys[i + 1] : MAX_KEY;
    const score = next - fl.keys[i];
    if (score > best) {
      best = score;
      cut = size;
      tolerance = fl.keys[i];
    }
  }
  return { cut, tolerance };
}

export interface ObjectSelection {
  pixels: number[];
  /** Tolerance used (the automatic pick, or the manual value). */
  tolerance: number;
}

/**
 * The object under (x, y). `tolerance` null = automatic. The thin outline
 * hugging the object is included.
 */
export function objectAt(img: PixelImage, x: number, y: number, tolerance: number | null): ObjectSelection {
  const { w, h, data } = img;
  if (x < 0 || y < 0 || x >= w || y >= h) return { pixels: [], tolerance: 0 };
  const seed = y * w + x;
  if (A(data[seed]) === 0) return { pixels: transparentRegion(img, seed), tolerance: 0 };
  const fl = flood(img, seed);
  let cut: number;
  let used: number;
  if (tolerance === null) {
    const auto = autoCut(fl, w * h);
    cut = auto.cut;
    used = auto.tolerance;
  } else {
    cut = 0;
    while (cut < fl.count && fl.keys[cut] <= tolerance) cut++;
    used = tolerance;
  }
  const inObj = new Uint8Array(w * h);
  const pixels: number[] = [];
  for (let i = 0; i < cut; i++) {
    inObj[fl.order[i]] = 1;
    pixels.push(fl.order[i]);
  }
  // Add the outline ring: just outside, darker than the object pixel next
  // to it and not lighter than the pixel beyond (so plain dark background
  // isn't swallowed).
  const { L } = getFeatures(img);
  const ring: number[] = [];
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const px = p % w;
    const py = (p - px) / w;
    for (const [dx, dy] of DIRS) {
      const qx = px + dx;
      const qy = py + dy;
      if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
      const q = qy * w + qx;
      if (inObj[q] || A(data[q]) === 0 || L[q] > L[p] - 12) continue;
      const bx = qx + dx;
      const by = qy + dy;
      if (bx >= 0 && by >= 0 && bx < w && by < h) {
        const b = by * w + bx;
        if (!inObj[b] && A(data[b]) > 0 && L[q] > L[b] - 8) continue;
      }
      inObj[q] = 1;
      ring.push(q);
    }
  }
  return { pixels: pixels.concat(ring), tolerance: Math.round(used) };
}

function transparentRegion(img: PixelImage, seed: number) {
  const { w, h, data } = img;
  const seen = new Uint8Array(w * h);
  const out: number[] = [];
  const stack = [seed];
  seen[seed] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    out.push(p);
    const px = p % w;
    for (const q of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < w * (h - 1) ? p + w : -1]) {
      if (q >= 0 && !seen[q] && A(data[q]) === 0) {
        seen[q] = 1;
        stack.push(q);
      }
    }
  }
  return out;
}

const DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

class Heap {
  private k: number[] = [];
  private v: number[] = [];
  size() {
    return this.k.length;
  }
  topKey() {
    return this.k[0];
  }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}
