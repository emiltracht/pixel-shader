import { A, B, G, R, blend, pack } from "./util";

/**
 * Layer blend modes, the same set and order as Aseprite's (the position in
 * BLEND_MODES is the id stored in an Aseprite file).
 */
export const BLEND_MODES = [
  { id: "normal", label: "Normal" },
  { id: "multiply", label: "Multiply" },
  { id: "screen", label: "Screen" },
  { id: "overlay", label: "Overlay" },
  { id: "darken", label: "Darken" },
  { id: "lighten", label: "Lighten" },
  { id: "dodge", label: "Color Dodge" },
  { id: "burn", label: "Color Burn" },
  { id: "hardLight", label: "Hard Light" },
  { id: "softLight", label: "Soft Light" },
  { id: "difference", label: "Difference" },
  { id: "exclusion", label: "Exclusion" },
  { id: "hue", label: "Hue" },
  { id: "saturation", label: "Saturation" },
  { id: "color", label: "Color" },
  { id: "luminosity", label: "Luminosity" },
  { id: "addition", label: "Addition" },
  { id: "subtract", label: "Subtract" },
  { id: "divide", label: "Divide" },
] as const;

export type BlendMode = (typeof BLEND_MODES)[number]["id"];

export const isBlendMode = (v: unknown): v is BlendMode => BLEND_MODES.some((m) => m.id === v);

// Channel formulas on 0..1 (b = backdrop, s = source), as in the W3C
// compositing spec, which Aseprite follows too.
const hard = (b: number, s: number) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));
const CHANNEL: Partial<Record<BlendMode, (b: number, s: number) => number>> = {
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => hard(s, b),
  darken: Math.min,
  lighten: Math.max,
  dodge: (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  burn: (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  hardLight: hard,
  softLight: (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
  addition: (b, s) => Math.min(1, b + s),
  subtract: (b, s) => Math.max(0, b - s),
  divide: (b, s) => (b === 0 ? 0 : b >= s ? 1 : b / s),
};

// Hue / saturation / colour / luminosity mix whole colours.
type RGB = [number, number, number];
const lum = (c: RGB) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const sat = (c: RGB) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
function setLum(c: RGB, l: number): RGB {
  const d = l - lum(c);
  const o: RGB = [c[0] + d, c[1] + d, c[2] + d];
  const lo = Math.min(o[0], o[1], o[2]), hi = Math.max(o[0], o[1], o[2]);
  const ll = lum(o);
  for (let i = 0; i < 3; i++) {
    if (lo < 0) o[i] = ll + ((o[i] - ll) * ll) / (ll - lo);
    if (hi > 1) o[i] = ll + ((o[i] - ll) * (1 - ll)) / (hi - ll);
  }
  return o;
}
function setSat(c: RGB, s: number): RGB {
  const lo = Math.min(c[0], c[1], c[2]), hi = Math.max(c[0], c[1], c[2]);
  if (hi === lo) return [0, 0, 0];
  return [((c[0] - lo) * s) / (hi - lo), ((c[1] - lo) * s) / (hi - lo), ((c[2] - lo) * s) / (hi - lo)];
}
const WHOLE: Partial<Record<BlendMode, (b: RGB, s: RGB) => RGB>> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
};

/**
 * Put the layer pixel `src` over `dst` with a blend mode. Where the backdrop
 * is transparent there is nothing to blend with, so the pixel shows as is.
 */
export function composite(dst: number, src: number, mode: BlendMode): number {
  const sa = A(src) / 255;
  if (sa <= 0) return dst;
  const da = A(dst) / 255;
  if (mode === "normal" || da <= 0) return blend(dst, src, sa);
  const b: RGB = [R(dst) / 255, G(dst) / 255, B(dst) / 255];
  const s: RGB = [R(src) / 255, G(src) / 255, B(src) / 255];
  const f = CHANNEL[mode];
  const m: RGB = f ? [f(b[0], s[0]), f(b[1], s[1]), f(b[2], s[2])] : WHOLE[mode]!(b, s);
  const oa = sa + da * (1 - sa);
  const ch = (i: number) => {
    const c = (1 - da) * s[i] + da * m[i]; // blended only as far as the backdrop is there
    return Math.round(Math.min(1, Math.max(0, (c * sa + b[i] * da * (1 - sa)) / oa)) * 255);
  };
  return pack(ch(0), ch(1), ch(2), Math.round(oa * 255));
}
