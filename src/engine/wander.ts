import { getBehaviour, param } from "./behaviours";
import { compileLit, shader, type Lit } from "./light";
import { oklab } from "./normals";
import type { PixelImage, Zone } from "./types";
import { A, TAU, clamp, cycles } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Wandering light: the highlights' colours band to and fro, like light
 * drifting over a scene at dusk, while the rest stays exactly as painted.
 *
 * It's Relight's banding (bands, dither or smooth, in the art's own
 * palette), but instead of a lamp it's a soft line of light across the
 * scene that drifts from side to side: near it a highlight keeps its
 * colour or steps up, away from it it steps down by up to Darkness, so the
 * bands slide across the highlights and back. Only the highlights take it:
 * the pixels that are among the brightest in the area and stand out from
 * what's around them. Nothing moves and nothing is drawn on top.
 */
export interface Wander {
  /** Per image pixel: how much it reads as a highlight (its lightness, plus how far it stands out from its neighbourhood). */
  score: Float32Array;
  /** The area's scores, sorted, for picking the brightest share. */
  sorted: Float32Array;
}

/** Neighbourhood radius for "stands out from its surroundings". */
const AROUND = 3;
/** How much standing out counts next to plain lightness. */
const CONTRAST = 1.5;
/** Score range over which a pixel fades from not lit to fully lit, so the edge of the highlights isn't hard. */
const SOFT = 0.04;

export function compileWander(img: PixelImage, px: Int32Array, inZone: Uint8Array): Wander {
  const { w, h, data } = img;
  // Lightness of every opaque pixel in the area, and box sums for the mean around each.
  const L = new Float32Array(w * h);
  const on = new Uint8Array(w * h);
  const cache = new Map<number, number>();
  for (const p of px) {
    const c = data[p];
    if (A(c) === 0 || !inZone[p]) continue;
    let l = cache.get(c);
    if (l === undefined) cache.set(c, (l = oklab(c)[0]));
    L[p] = l;
    on[p] = 1;
  }
  const W = w + 1;
  const sum = new Float64Array(W * (h + 1));
  const cnt = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y + 1) * W + x + 1, p = y * w + x;
      sum[i] = L[p] + sum[i - 1] + sum[i - W] - sum[i - W - 1];
      cnt[i] = on[p] + cnt[i - 1] + cnt[i - W] - cnt[i - W - 1];
    }
  }
  const box = (a: Float64Array, x0: number, y0: number, x1: number, y1: number) => a[y1 * W + x1] - a[y0 * W + x1] - a[y1 * W + x0] + a[y0 * W + x0];
  const score = new Float32Array(w * h).fill(-Infinity);
  const list: number[] = [];
  for (const p of px) {
    if (!on[p]) continue;
    const x = p % w, y = (p - x) / w;
    const x0 = Math.max(0, x - AROUND), y0 = Math.max(0, y - AROUND), x1 = Math.min(w, x + AROUND + 1), y1 = Math.min(h, y + AROUND + 1);
    const mean = box(sum, x0, y0, x1, y1) / Math.max(1, box(cnt, x0, y0, x1, y1));
    score[p] = L[p] + CONTRAST * (L[p] - mean);
    list.push(score[p]);
  }
  return { score, sorted: Float32Array.from(list).sort() };
}

/** Where the light's middle is at time `t` (in cycles), along the drift, in image pixels from the image's middle. */
export function wanderFront(img: PixelImage, z: Zone, t: number) {
  const def = getBehaviour("wander");
  const P = (id: string) => param(z.params, def, id);
  const size = Math.max(img.w, img.h);
  return (P("centre") - 0.5) * size + P("drift") * size * Math.sin(TAU * t);
}

export function renderWander(
  img: PixelImage, z: Zone, wd: Wander, lit: Lit, mask: Int32Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the light gets there. */
  lag: Float32Array | null = null,
) {
  const def = getBehaviour("wander");
  const P = (id: string) => param(z.params, def, id);
  const n = wd.sorted.length;
  const dark = P("darkness");
  const bright = P("brighten");
  const range = dark + bright;
  if (n === 0 || (range <= 0 && (P("tint") !== 1 || !P("tintAlone")))) return;
  // The brightest share of the area takes the light.
  const thr = wd.sorted[clamp(Math.floor((1 - P("highlights")) * n), 0, n - 1)];
  const t0 = cycles(P("speed")) * ph + P("delay");
  // Directions are screen angles (90° = up); image y runs down.
  const a = (P("direction") * Math.PI) / 180;
  const ux = Math.cos(a), uy = -Math.sin(a);
  const height = Math.max(1, P("height"));
  const reach = Math.max(1, P("reach") * Math.max(img.w, img.h));
  const { w, h } = img;
  const mx = (w - 1) / 2, my = (h - 1) / 2;
  const front0 = wanderFront(img, z, t0);
  const sh = shader(img, z, lit, out);
  for (const p of mask) {
    if (A(out[p]) === 0) continue;
    const k = clamp((wd.score[p] - thr) / SOFT + 0.5, 0, 1);
    if (k <= 0) continue;
    const x = p % w, y = (p - x) / w;
    // How far along the drift the light's middle is from this pixel.
    const d = (lag ? wanderFront(img, z, t0 - lag[p]) : front0) - ((x - mx) * ux + (y - my) * uy);
    const len = Math.sqrt(d * d + height * height);
    sh.face(p);
    // As in Relight: lit by how much it faces the light, and less the further away.
    const facing = Math.max(0, sh.dot((d * ux) / len, (d * uy) / len, height / len));
    let f = clamp(1 - Math.abs(d) / reach, 0, 1);
    f = f * f * (3 - 2 * f);
    const light = facing * f;
    // Highlights step down into the dark away from the light, up near it; the rest stays as painted.
    sh.apply(p, k * (-dark + range * light), k * (bright > 0 ? (range * light - dark) / bright : light * light));
  }
}

export const wanderMode: Mode<{ lit: Lit; wander: Wander }> = {
  overlay: true,
  compile: (img, _zone, c) => ({ lit: compileLit(img, c.px), wander: compileWander(img, c.px, c.inZone) }),
  render: (img, z, c, s, t, out) => renderWander(img, z, s.wander, s.lit, c.mask, t, out, effectLag(img, z, c)),
};
