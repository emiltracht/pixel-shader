import type { PixelImage } from "./engine/types";
import { A, colorDist } from "./engine/util";

/**
 * Magic wand: pixels whose colour is within `tolerance` of the clicked one.
 * Contiguous mode floods 4-connected neighbours (one leaf, one cloud);
 * global mode grabs every similar pixel in the image (all the grass greens).
 */
export function magicWand(img: PixelImage, x: number, y: number, tolerance: number, contiguous: boolean): number[] {
  const { w, h, data } = img;
  if (x < 0 || y < 0 || x >= w || y >= h) return [];
  const seed = data[y * w + x];
  const seedClear = A(seed) === 0;
  const match = (c: number) => (seedClear ? A(c) === 0 : A(c) > 0 && colorDist(c, seed) <= tolerance);
  const out: number[] = [];
  if (!contiguous) {
    for (let i = 0; i < data.length; i++) if (match(data[i])) out.push(i);
    return out;
  }
  const seen = new Uint8Array(w * h);
  const stack = [y * w + x];
  seen[y * w + x] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    out.push(p);
    const px = p % w;
    const nb = [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < w * (h - 1) ? p + w : -1];
    for (const q of nb) {
      if (q < 0 || seen[q]) continue;
      seen[q] = 1;
      if (match(data[q])) stack.push(q);
    }
  }
  return out;
}

/** Pixel offsets for a round brush of the given diameter. */
const brushCache = new Map<number, [number, number][]>();
export function brushOffsets(size: number): [number, number][] {
  let o = brushCache.get(size);
  if (o) return o;
  o = [];
  const c = (size - 1) / 2;
  const r2 = (size / 2) * (size / 2) + (size > 2 ? 0.35 : 0.6);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x - c) ** 2 + (y - c) ** 2 <= r2) o.push([x - Math.floor(size / 2), y - Math.floor(size / 2)]);
    }
  }
  brushCache.set(size, o);
  return o;
}

/** Brush pixels along a line from (x0,y0) to (x1,y1), deduplicated. */
export function strokeIndices(w: number, h: number, x0: number, y0: number, x1: number, y1: number, size: number) {
  const offs = brushOffsets(size);
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const set = new Set<number>();
  for (let s = 0; s <= steps; s++) {
    const cx = Math.round(x0 + ((x1 - x0) * s) / steps);
    const cy = Math.round(y0 + ((y1 - y0) * s) / steps);
    for (const [dx, dy] of offs) {
      const x = cx + dx;
      const y = cy + dy;
      if (x >= 0 && y >= 0 && x < w && y < h) set.add(y * w + x);
    }
  }
  return [...set];
}

export function rectIndices(w: number, h: number, x0: number, y0: number, x1: number, y1: number) {
  const out: number[] = [];
  const ax = Math.max(0, Math.min(x0, x1));
  const bx = Math.min(w - 1, Math.max(x0, x1));
  const ay = Math.max(0, Math.min(y0, y1));
  const by = Math.min(h - 1, Math.max(y0, y1));
  for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) out.push(y * w + x);
  return out;
}

/**
 * Lasso: every pixel inside the freehand outline `points` (image pixel
 * coordinates, closed automatically), plus the pixels the outline itself
 * passes through, so a thin loop still selects what it was drawn over.
 */
export function lassoIndices(w: number, h: number, points: [number, number][]): number[] {
  const set = new Set<number>();
  const n = points.length;
  if (n === 0) return [];
  // The outline, pixel by pixel.
  for (let i = 0; i < n; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % n];
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s++) {
      const x = Math.round(x0 + ((x1 - x0) * s) / steps);
      const y = Math.round(y0 + ((y1 - y0) * s) / steps);
      if (x >= 0 && y >= 0 && x < w && y < h) set.add(y * w + x);
    }
  }
  // The inside: for each row, pixels between pairs of edge crossings
  // (even-odd rule), sampled at pixel centres.
  let yMin = Infinity, yMax = -Infinity;
  for (const [, y] of points) { yMin = Math.min(yMin, y); yMax = Math.max(yMax, y); }
  for (let y = Math.max(0, yMin); y <= Math.min(h - 1, yMax); y++) {
    const cy = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const ax = points[i][0] + 0.5, ay = points[i][1] + 0.5;
      const bx = points[(i + 1) % n][0] + 0.5, by = points[(i + 1) % n][1] + 0.5;
      // Half-open so a vertex shared by two edges counts once.
      if ((ay <= cy && by > cy) || (by <= cy && ay > cy)) xs.push(ax + ((cy - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k] - 0.5));
      const to = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = from; x <= to; x++) set.add(y * w + x);
    }
  }
  return [...set];
}
