import type { PixelImage } from "./engine/types";
import { A, B, G, R } from "./engine/util";

/**
 * The maths around the object finder's model (MobileSAM, a small Segment Anything),
 * kept apart from the model so it can be tested without one.
 *
 * The model reads up to a 1024 px square and answers in 256 px masks of that
 * square. Pixel art is blown up by a whole factor (nearest neighbour, so
 * every art pixel stays a crisp block), and each art pixel then takes the
 * mask's answer at its centre, so a selection never cuts a pixel in half.
 *
 * Pixel art is made of flat patches of one colour. The wand asks the model
 * once per patch (at its middle), so anywhere on a patch gets the same answer,
 * and a patch the model mostly takes (or mostly leaves) goes in (or out) whole.
 * That's what lets it answer ahead of time, for the biggest patches, before
 * anyone hovers (see aiSelect.ts).
 */

export const SIDE = 1024;
export const LOW = 256;
/** What transparent pixels look like to the model: a flat mid grey. */
const BACKDROP = 128;

/** Model pixels per art pixel. */
export function scaleOf(w: number, h: number) {
  const m = Math.max(w, h);
  return m <= SIDE ? Math.floor(SIDE / m) : SIDE / m;
}

/** The model's input: the art scaled up, as rows of RGB 0–255 (the model pads and normalises it itself). */
export function modelInput(img: PixelImage, s: number) {
  const w = Math.max(1, Math.min(SIDE, Math.round(img.w * s)));
  const h = Math.max(1, Math.min(SIDE, Math.round(img.h * s)));
  const data = new Uint8Array(w * h * 3);
  for (let Y = 0; Y < h; Y++) {
    const row = Math.min(img.h - 1, Math.floor(Y / s)) * img.w;
    for (let X = 0; X < w; X++) {
      const c = img.data[row + Math.min(img.w - 1, Math.floor(X / s))];
      const a = A(c) / 255;
      const o = (Y * w + X) * 3;
      data[o] = Math.round(R(c) * a + BACKDROP * (1 - a));
      data[o + 1] = Math.round(G(c) * a + BACKDROP * (1 - a));
      data[o + 2] = Math.round(B(c) * a + BACKDROP * (1 - a));
    }
  }
  return { data, w, h };
}

/** Where the click goes in model space: the centre of the art pixel. */
export const pointOf = (x: number, y: number, s: number): [number, number] => [(x + 0.5) * s, (y + 0.5) * s];

/** The art's flat patches: `of` gives each opaque pixel its patch (-1: transparent); `seeds` the pixel the model is asked at, per patch, biggest patch first. */
export interface Patches { of: Int32Array; seeds: number[]; sizes: number[] }

/** Patches stop at tile edges, so a big area (a sky) is asked about near where it was clicked, not at its far-off middle. */
const TILE = 16;

/** Joins same-colour opaque neighbours (4-connected) within a tile into patches. */
export function patchesOf(img: PixelImage): Patches {
  const { w, h, data } = img;
  const n = w * h;
  const of = new Int32Array(n).fill(-1);
  const found: { pixels: number[]; seed: number }[] = [];
  for (let start = 0; start < n; start++) {
    if (of[start] >= 0 || A(data[start]) === 0) continue;
    const id = found.length;
    const colour = data[start];
    const pixels = [start];
    of[start] = id;
    const tx = Math.floor((start % w) / TILE), ty = Math.floor(start / w / TILE);
    const inTile = (q: number) => Math.floor((q % w) / TILE) === tx && Math.floor(q / w / TILE) === ty;
    let sx = 0, sy = 0;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      const px = p % w, py = (p - px) / w;
      sx += px;
      sy += py;
      for (const q of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, py > 0 ? p - w : -1, py < h - 1 ? p + w : -1]) {
        if (q >= 0 && of[q] < 0 && data[q] === colour && inTile(q)) {
          of[q] = id;
          pixels.push(q);
        }
      }
    }
    // The patch's pixel nearest its middle (a ring's middle isn't on it).
    const cx = sx / pixels.length, cy = sy / pixels.length;
    let seed = start, best = Infinity;
    for (const p of pixels) {
      const d = (p % w - cx) ** 2 + (Math.floor(p / w) - cy) ** 2;
      if (d < best) [best, seed] = [d, p];
    }
    found.push({ pixels, seed });
  }
  const order = found.map((_, i) => i).sort((a, b) => found[b].pixels.length - found[a].pixels.length);
  const rank = new Int32Array(found.length);
  order.forEach((id, r) => (rank[id] = r));
  for (let p = 0; p < n; p++) if (of[p] >= 0) of[p] = rank[of[p]];
  return { of, seeds: order.map((id) => found[id].seed), sizes: order.map((id) => found[id].pixels.length) };
}

/** Mask logit at model point (X, Y), sampled the way SAM upsamples its masks (bilinear, half-pixel centres). */
function logitAt(mask: Float32Array, off: number, X: number, Y: number) {
  const u = Math.min(LOW - 1, Math.max(0, X / 4 - 0.5));
  const v = Math.min(LOW - 1, Math.max(0, Y / 4 - 0.5));
  const u0 = Math.floor(u), v0 = Math.floor(v);
  const u1 = Math.min(LOW - 1, u0 + 1), v1 = Math.min(LOW - 1, v0 + 1);
  const fu = u - u0, fv = v - v0;
  const at = (uu: number, vv: number) => mask[off + vv * LOW + uu];
  return (at(u0, v0) * (1 - fu) + at(u1, v0) * fu) * (1 - fv) + (at(u0, v1) * (1 - fu) + at(u1, v1) * fu) * fv;
}

/** A patch the model gives at least this share of (or at most 1 minus it) goes in (or stays out) whole. */
const WHOLE = 0.7;

/**
 * The model's three guesses (3 × 256 × 256 logits) as one byte per art pixel:
 * bit m set when guess m takes it. Patches the model is clear about go whole;
 * one it splits (an outline shared by two objects) keeps the model's own edge.
 */
export function guessBits(img: PixelImage, s: number, patches: Patches, masks: Float32Array): Uint8Array {
  const n = img.w * img.h;
  const raw = new Uint8Array(n);
  const count = patches.sizes.length;
  const taken = new Int32Array(3 * count);
  for (let p = 0; p < n; p++) {
    const k = patches.of[p];
    if (k < 0) continue;
    const px = p % img.w;
    const [X, Y] = pointOf(px, (p - px) / img.w, s);
    for (let m = 0; m < 3; m++) {
      if (logitAt(masks, m * LOW * LOW, X, Y) > 0) {
        raw[p] |= 1 << m;
        taken[m * count + k]++;
      }
    }
  }
  const bits = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const k = patches.of[p];
    if (k < 0) continue;
    for (let m = 0; m < 3; m++) {
      const share = taken[m * count + k] / patches.sizes[k];
      if (share >= WHOLE || (share > 1 - WHOLE && raw[p] & (1 << m))) bits[p] |= 1 << m;
    }
  }
  return bits;
}

/** Which of the model's three guesses to use: its pick, or by size. */
export type AiSize = "auto" | "small" | "medium" | "large";

/**
 * The selection for a click at (x, y), from `bits` (guessBits) and `scores`,
 * how sure the model is of each guess. Each guess becomes the pixels in it
 * that join up with the clicked one; guesses that miss the click count for
 * nothing. Auto takes the smallest the model is nearly as sure of as its
 * best, skipping specks; the sizes rank them by that area.
 */
export function selectionOf(img: PixelImage, bits: Uint8Array, scores: ArrayLike<number>, x: number, y: number, size: AiSize): number[] {
  const { w, h, data } = img;
  const n = w * h;
  const seed = y * w + x;
  let opaque = 0;
  for (let p = 0; p < n; p++) if (A(data[p]) > 0) opaque++;
  const region = (m: number) => {
    const bit = 1 << m;
    if (!(bits[seed] & bit)) return [];
    const seen = new Uint8Array(n);
    const out = [seed];
    seen[seed] = 1;
    for (let i = 0; i < out.length; i++) {
      const p = out[i];
      const px = p % w;
      for (const q of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < n - w ? p + w : -1]) {
        if (q >= 0 && !seen[q]) {
          seen[q] = 1;
          if (bits[q] & bit) out.push(q);
        }
      }
    }
    return out;
  };
  const guesses = [0, 1, 2]
    .map((m) => ({ pixels: region(m), score: scores[m] }))
    .filter((g) => g.pixels.length)
    .sort((a, b) => a.pixels.length - b.pixels.length);
  if (!guesses.length) return [];
  if (size !== "auto") return guesses[{ small: 0, medium: (guesses.length - 1) >> 1, large: guesses.length - 1 }[size]].pixels;
  const min = Math.min(64, opaque / 50);
  const real = guesses.filter((g) => g.pixels.length >= min);
  const pool = real.length ? real : guesses;
  const best = Math.max(...pool.map((g) => g.score));
  return pool.find((g) => g.score >= best - 0.1)!.pixels;
}
