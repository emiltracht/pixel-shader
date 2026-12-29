// Small deterministic helpers shared by the engine.
import type { PixelImage, Stamp } from "./types";

export const TAU = Math.PI * 2;

/**
 * Speeds are stored as cycles per SPEED_REF seconds, so a motion keeps its
 * pace when the loop gets longer or shorter. The frame being rendered sets
 * the loop length; `cycles` then turns a speed into the nearest whole number
 * of cycles for that loop (at least one), which is what keeps it seamless.
 */
export const SPEED_REF = 4;
let loopSeconds = SPEED_REF;

export function setLoopSeconds(seconds: number) {
  loopSeconds = seconds > 0 ? seconds : SPEED_REF;
}

/** Loop length relative to SPEED_REF. */
export const loopScale = () => loopSeconds / SPEED_REF;

export function cycles(speed: number, loop = loopSeconds) {
  return Math.max(1, Math.round((speed * loop) / SPEED_REF));
}

/** Deterministic PRNG (mulberry32). Returns a function yielding [0, 1). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Working pictures --------------------------------------------------
// A level of a stack animates a picture repainted as it goes, not the art.
// What's worked out from a picture and kept is good only while the picture
// is the same: otherwise it would depend on which frame was drawn first.

/** Pictures repainted while rendering, and how many times so far. */
const repaints = new WeakMap<PixelImage, number>();
const standIns = new WeakMap<PixelImage, PixelImage>();
export const repainted = (picture: PixelImage) => void repaints.set(picture, (repaints.get(picture) ?? 0) + 1);
/** Marks `img` as drawn for `picture`: what's kept per compile is read from that one. */
export const standsFor = (img: PixelImage, picture: PixelImage) => void standIns.set(img, picture);
export const pictureOf = (img: PixelImage) => standIns.get(img) ?? img;

/** What a kept result was worked out from. */
export interface PictureStamp { data: Uint32Array; rev: number }
export function stampOf(img: PixelImage): PictureStamp {
  const rev = repaints.get(img);
  return rev === undefined ? { data: img.data, rev: 0 } : { data: img.data.slice(), rev };
}
/** Whether `img` still shows what `s` was taken from. */
export function sameAsStamp(img: PixelImage, s: PictureStamp) {
  const rev = repaints.get(img);
  if (rev === undefined) return s.data === img.data;
  if (s.rev === rev) return true;
  const d = img.data;
  if (s.data.length !== d.length) return false;
  for (let i = 0; i < d.length; i++) if (s.data[i] !== d[i]) return false;
  s.rev = rev;
  return true;
}

/** Stateless hash of integers to [0, 1). */
export function hash(a: number, b = 0, c = 0) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * `fn`, remembering its last answer. Per-pixel work that only depends on
 * time runs once per Wave slice (they share a delay) instead of per pixel.
 */
export function lastOf<T>(fn: (x: number) => T): (x: number) => T {
  let k = NaN;
  let v!: T;
  return (x) => (x === k ? v : ((k = x), (v = fn(x))));
}

/**
 * `fn`, remembering its answers for up to `size` distinct inputs. Wave gives
 * each slice its own delay, and a row of pixels crosses slices, so one
 * remembered answer (lastOf) misses at every crossing. When there are more
 * inputs than that (a Timing that differs per pixel), the rest aren't kept:
 * `fn` gets its previous such answer back to fill in again, so an answer is
 * only good until the next call.
 */
export function memoOf<T>(fn: (x: number, reuse?: T) => T, size = 128): (x: number) => T {
  let k = NaN;
  let v!: T;
  let spare: T | undefined;
  const seen = new Map<number, T>();
  return (x) => {
    if (x === k) return v;
    let r = seen.get(x);
    // Map treats 0 and -0 as one key; only reuse the exact same number.
    if (r === undefined || Object.is(x, -0)) {
      if (seen.size < size && !Object.is(x, -0)) seen.set(x, (r = fn(x)));
      else r = spare = fn(x, spare);
    }
    k = x;
    return (v = r);
  };
}

/** Round half away from zero, so +0.5 and -0.5 snap symmetrically. */
export function snap(v: number) {
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

// ---- Colour --------------------------------------------------------------
// Pixels are packed 0xAABBGGRR (little-endian RGBA bytes viewed as Uint32).

export const R = (c: number) => c & 0xff;
export const G = (c: number) => (c >>> 8) & 0xff;
export const B = (c: number) => (c >>> 16) & 0xff;
export const A = (c: number) => c >>> 24;

export function pack(r: number, g: number, b: number, a = 255) {
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export function luma(c: number) {
  return 0.299 * R(c) + 0.587 * G(c) + 0.114 * B(c);
}

export function colorDist(a: number, b: number) {
  const dr = R(a) - R(b);
  const dg = G(a) - G(b);
  const db = B(a) - B(b);
  // Weighted toward green like the eye; cheap and good enough for palettes.
  return Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11);
}

export function hexToPacked(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return pack(255, 255, 255);
  const n = parseInt(m[1], 16);
  return pack((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
}

/** The colour picked for one of a zone's extra slots (see Zone.colors), or null when it's left to the mode. */
export function slotColour(z: { colors?: Record<string, string> }, slot: string): number | null {
  const hex = z.colors?.[slot];
  return hex ? hexToPacked(hex) : null;
}

/** Every name an extra colour goes by. */
export const COLOUR_SLOTS = ["far", "c2", "c3", "c4", "middle", "edge", "shadow", "outer", "motes", "end"];

/** The colour Shadow tint mixes in until another is picked. */
export const NIGHT = "#22356e";

/** A shade of a colour someone picked, `k` steps darker, for where the art's own colours would have a next one. */
export function darkerShade(c: number, k = 1) {
  const f = Math.pow(0.76, k);
  return pack(Math.round(R(c) * f), Math.round(G(c) * f), Math.round(B(c) * Math.min(1, f * 1.06)), A(c));
}

/** The colour `t` of the way from `a` to `b` (opaque). */
export function mixColour(a: number, b: number, t: number) {
  return pack(Math.round(R(a) + (R(b) - R(a)) * t), Math.round(G(a) + (G(b) - G(a)) * t), Math.round(B(a) + (B(b) - B(a)) * t));
}

/** The shapes picked from the art for this zone (whole ones only). */
export function pickedShapes(z: { stamps?: Stamp[] }): Stamp[] {
  return (z.stamps ?? []).filter((s) => s && s.w > 0 && s.h > 0 && s.data?.length === s.w * s.h);
}

/** 4×4 ordered dither thresholds. */
export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

const DISCS = new Map<number, [number, number][]>();
/** The pixels of a dot `d` across, around its middle: a square up to 2, then with its corners off. */
export function disc(d: number): [number, number][] {
  let list = DISCS.get(d);
  if (!list) {
    list = [];
    const from = -Math.floor((d - 1) / 2);
    for (let y = 0; y < d; y++) for (let x = 0; x < d; x++) {
      if (d > 2 && (x === 0 || x === d - 1) && (y === 0 || y === d - 1)) continue;
      list.push([from + x, from + y]);
    }
    DISCS.set(d, list);
  }
  return list;
}

/** The pixels of a flat or round ring, `rx` and `ry` out from its middle. */
export function ringPixels(rx: number, ry: number): [number, number][] {
  const seen = new Set<string>();
  const list: [number, number][] = [];
  const steps = Math.max(8, Math.ceil(TAU * Math.max(rx, ry) * 1.5));
  for (let a = 0; a < steps; a++) {
    const x = snap(rx * Math.cos((TAU * a) / steps)), y = snap(ry * Math.sin((TAU * a) / steps));
    const key = `${x},${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push([x, y]);
  }
  return list;
}

export function packedToHex(c: number) {
  const h = (v: number) => v.toString(16).padStart(2, "0");
  return `#${h(R(c))}${h(G(c))}${h(B(c))}`;
}

/** Source-over blend of `src` with coverage `a` (0..1) onto `dst`. */
export function blend(dst: number, src: number, a: number) {
  if (a <= 0) return dst;
  if (a >= 1) return (src | 0xff000000) >>> 0;
  const da = A(dst) / 255;
  const oa = a + da * (1 - a);
  if (oa <= 0) return 0;
  const mix = (s: number, d: number) => Math.round((s * a + d * da * (1 - a)) / oa);
  return pack(mix(R(src), R(dst)), mix(G(src), G(dst)), mix(B(src), B(dst)), Math.round(oa * 255));
}

/**
 * Whole-pixel displacement with FIXED seams.
 *
 * A pixel with weight `w` (0 at the anchor, 1 at the free end) is moved by
 * the continuous amount `d`, but snapped the way an animator would: the M
 * possible one-pixel steps sit at fixed weights (j - 0.5)/M, and when only n
 * of them are needed it's the n nearest the free end that engage. So a seam
 * never slides through the art as the motion grows and shrinks, and only the
 * number of shifted rows changes.
 */
export function stepped(d: number, w: number, M: number) {
  const n = Math.min(M, Math.round(Math.abs(d)));
  if (n === 0 || w <= 0) return 0;
  const count = Math.min(n, Math.max(0, Math.floor(w * M + 0.5) - (M - n)));
  return d < 0 ? -count : count;
}
