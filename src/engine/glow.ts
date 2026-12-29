import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { BAYER, TAU, blend, cycles, hexToPacked, mixColour, slotColour } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Pulse glow: light rings around the art's silhouette, as an overlay.
 *
 * The silhouette is the art inside the painted area. Around it, every pixel
 * within reach gets its distance to the silhouette, measured round
 * (Euclidean) or square (chessboard), once at compile time. Then:
 * - Ripple: thin rings leave the edge and travel outward, fading as they go,
 *   like a "tap here" highlight.
 * - Breathe: a halo grows out from the edge and shrinks back.
 * - Steady: a halo stays, swelling a little stronger and fainter.
 * The glow spreads beyond the painted area by its reach and never covers
 * the art itself. Over transparency it leaves see-through pixels, so it
 * exports cleanly onto any background.
 */
export interface Glow {
  /** Pixels around the silhouette and their distance to it (1 = touching). */
  pixels: Int32Array;
  dist: Uint8Array;
}

export const GLOW_REACH = 16;

export function compileGlow(img: PixelImage, z: Zone, px: Int32Array): Glow {
  const square = param(z.params, getBehaviour("glow"), "corners") === 1;
  const { w, h } = img;
  const n = w * h;
  // Nearest silhouette pixel per pixel, spread outward ("dead reckoning"):
  // close to the true round distance, cheap for a few pixels of reach.
  const seed = new Int32Array(n).fill(-1);
  const best = new Float64Array(n).fill(Infinity);
  let queue: number[] = [];
  for (const p of px) { seed[p] = p; best[p] = 0; queue.push(p); }
  // Which wave last queued a pixel, so it's queued once per wave.
  const queued = new Int32Array(n).fill(-1);
  let wave = 0;
  const far = (p: number, s: number) => {
    const dx = Math.abs((p % w) - (s % w)), dy = Math.abs(Math.floor(p / w) - Math.floor(s / w));
    return square ? Math.max(dx, dy) : Math.hypot(dx, dy);
  };
  while (queue.length) {
    const next: number[] = [];
    wave++;
    for (const p of queue) {
      const s = seed[p];
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if ((!dx && !dy) || X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        const d = far(q, s);
        if (d >= best[q] || d > GLOW_REACH + 0.5) continue;
        best[q] = d;
        seed[q] = s;
        if (queued[q] !== wave) { queued[q] = wave; next.push(q); }
      }
    }
    queue = next;
  }
  const pixels: number[] = [];
  const dist: number[] = [];
  for (let p = 0; p < n; p++) {
    if (best[p] > 0 && best[p] <= GLOW_REACH + 0.5) {
      pixels.push(p);
      dist.push(Math.max(1, Math.round(best[p])));
    }
  }
  return { pixels: Int32Array.from(pixels), dist: Uint8Array.from(dist) };
}

export function renderGlow(
  z: Zone, g: Glow, w: number, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the glow gets there. */
  lag: Float32Array | null = null,
) {
  const def = getBehaviour("glow");
  const P = (id: string) => param(z.params, def, id);
  const pause = Math.min(0.95, Math.max(0, P("pause")));
  const cyc = cycles(P("speed"));
  const progAt = (l: number) => {
    let t = cyc * ph + P("delay") - l;
    t -= Math.floor(t);
    return t < 1 - pause ? t / (1 - pause) : -1;
  };
  const prog0 = progAt(0);
  const steady = P("mode") === 2;
  if (prog0 < 0 && !lag && !steady) return;
  const reach = Math.max(1, Math.min(GLOW_REACH, Math.round(P("reach"))));
  const thick = Math.max(1, Math.round(P("thickness")));
  const fade = P("fade") === 1;
  const dither = P("fade") === 2;
  const color = hexToPacked(z.color);
  // Its colour far from the outline, reached in the same three steps.
  const outer = slotColour(z, "outer");
  const shades = [color, color, color];
  if (outer !== null) { shades[1] = mixColour(color, outer, 0.5); shades[2] = outer; }
  const opacity = P("opacity");
  const breathe = P("mode") === 1;
  // Fading in crisp steps rather than a smooth ramp.
  const step = (f: number) => (!fade ? 1 : f < 0.34 ? 1 : f < 0.67 ? 0.6 : 0.3);
  /** The glow at `p`, `f` of the way (0..1) from the outline to where it ends. */
  const paint = (p: number, f: number, strength = 1) => {
    const col = shades[f < 0.34 ? 0 : f < 0.67 ? 1 : 2];
    if (dither) {
      const x = p % w, y = (p - x) / w;
      if (Math.min(1, opacity * strength * 1.18) * (1 - f) > BAYER[(y & 3) * 4 + (x & 3)]) out[p] = (col | 0xff000000) >>> 0;
      return;
    }
    out[p] = blend(out[p], col, opacity * strength * step(f));
  };
  // Ripple: rings leave the edge one after another and travel to `reach`.
  // Each ring takes `span` of the glow time, the next starting `gap` later.
  const rings = Math.max(1, Math.round(P("rings")));
  const gap = 0.5 / rings;
  const span = 1 - (rings - 1) * gap;

  for (let i = 0; i < g.pixels.length; i++) {
    const p = g.pixels[i];
    const d = g.dist[i];
    if (d > reach) continue;
    const prog = lag ? progAt(lag[p]) : prog0;
    if (steady) {
      // How far it has dimmed, in quarters: its steps draw in toward the outline.
      const dim = prog < 0 ? 1 : Math.round(4 * (0.5 + 0.5 * Math.cos(TAU * prog))) / 4;
      const f = (d - 1) / reach + 0.25 * dim;
      if (fade || dither) { if (f < 1) paint(p, f); }
      else paint(p, (d - 1) / reach, 1 - 0.35 * dim);
      continue;
    }
    if (prog < 0) continue;
    if (breathe) {
      // A halo out to `r` and back.
      const r = Math.round((1 - Math.abs(2 * prog - 1)) * reach);
      if (d <= r) paint(p, (d - 1) / r);
      continue;
    }
    for (let k = 0; k < rings; k++) {
      const f = (prog - k * gap) / span;
      if (f < 0 || f >= 1) continue;
      const r = 1 + Math.floor(f * reach);
      if (d < r || d >= r + thick) continue;
      paint(p, (r - 1) / reach);
      break;
    }
  }
}

export const glowMode: Mode<Glow> = {
  overlay: true,
  compile: (img, zone, c) => compileGlow(img, zone, c.px),
  render: (img, z, c, s, t, out) => renderGlow(z, s, img.w, t, out, effectLag(img, z, c)),
};
