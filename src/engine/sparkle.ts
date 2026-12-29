import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { A, SPEED_REF, blend, cycles, hash, hexToPacked } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Sparkle: little four-point twinkles that pop up on an item, as an overlay.
 *
 * Unlike Stars (which twinkle stars that stay put), each sparkle appears at
 * a new spot every cycle, on the art: its bright spots, anywhere on it, or
 * along its edge. A sparkle grows from a dot to a plus with arms `size`
 * long and shrinks back in crisp steps; at its peak it can flash short
 * diagonal rays. It's drawn in a colour of your choice or in the art's own
 * brightest colours. The spots are picked by cycle number, so the loop repeats
 * exactly. Arms are drawn only inside the painted area: paint a little past
 * the art to let them reach out over its edge.
 */
export interface Sparkle {
  /** Image pixels a sparkle can be centred on. */
  spots: Int32Array;
}

export function compileSparkle(
  img: PixelImage, z: Zone, inZone: Uint8Array, px: Int32Array, lumRank: Float32Array,
): Sparkle {
  const where = param(z.params, getBehaviour("sparkle"), "where");
  const { w, h, data } = img;
  const spots: number[] = [];
  for (let i = 0; i < px.length; i++) {
    const p = px[i];
    if (where === 0 && lumRank[i] < 0.6) continue;
    if (where === 2) {
      const x = p % w, y = (p - x) / w;
      let edge = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h || !inZone[Y * w + X] || A(data[Y * w + X]) === 0) edge = true;
      }
      if (!edge) continue;
    }
    spots.push(p);
  }
  return { spots: Int32Array.from(spots) };
}

export function renderSparkle(
  img: PixelImage, z: Zone, sp: Sparkle, inZone: Uint8Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later a sparkle there appears. */
  lag: Float32Array | null = null,
) {
  const n = sp.spots.length;
  if (!n) return;
  const def = getBehaviour("sparkle");
  const P = (id: string) => param(z.params, def, id);
  const count = Math.max(1, Math.round(P("count")));
  const size = Math.max(1, Math.round(P("size")));
  const life = Math.min(1, Math.max(0.05, P("life")));
  const shape = P("shape");
  const rays = P("rays") === 1 && shape === 0;
  const soft = P("edges") === 1;
  const brighten = P("light") === 1;
  const color = hexToPacked(z.color);
  const opacity = P("opacity");
  const cyc = cycles(P("speed"));
  // The spots repeat every reference loop when the loop is a multiple of it,
  // so a longer loop shows the same sparkles at the same moments; any other
  // length repeats them once per loop, which keeps it seamless.
  const ref = cycles(P("speed"), SPEED_REF);
  const period = cyc % ref === 0 ? ref : cyc;
  const { w, h, data } = img;

  const plot = (x: number, y: number, level: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (!inZone[p]) return;
    if (brighten) {
      // From the art: its brightest colour, the next one on soft tips.
      if (A(out[p]) === 0) return;
      out[p] = level >= 1 ? top : second;
      return;
    }
    out[p] = blend(out[p], color, opacity * level);
  };
  // "From the art": the two brightest colours where sparkles can appear.
  let top = 0, second = 0;
  if (brighten) {
    let l1 = -1, l2 = -1;
    for (let i = 0; i < n; i++) {
      const c = data[sp.spots[i]];
      const l = (c & 0xff) * 0.3 + ((c >>> 8) & 0xff) * 0.59 + ((c >>> 16) & 0xff) * 0.11;
      if (l > l1) { if (c !== top) { l2 = l1; second = top; } l1 = l; top = c; }
      else if (l > l2 && c !== top) { l2 = l; second = c; }
    }
    if (!second) second = top;
  }

  const spotOf = (k: number, c: number) => sp.spots[Math.floor(hash(k, ((c % period) + period) % period, z.seed + 1) * n) % n];
  for (let k = 0; k < count; k++) {
    // Each sparkle has its own place in the cycle; a new cycle, a new spot.
    // With a wave, a sparkle shows up later the further along its spot is,
    // so the one from a neighbouring cycle may be the one showing now.
    const u = cyc * ph + hash(k, 7, z.seed);
    const c0 = Math.floor(u);
    let p = -1, t = 0;
    for (const c of lag ? [c0 - 1, c0, c0 + 1] : [c0]) {
      const q = spotOf(k, c);
      const tt = u - c - (lag ? lag[q] : 0);
      if (tt >= 0 && tt < life) { p = q; t = tt; break; }
    }
    if (p < 0) continue;
    const s = t / life;
    // Grow, peak, shrink: dot → arms → full → arms → dot.
    const tri = 1 - Math.abs(2 * s - 1);
    const arm = Math.round(tri * size);
    const x = p % w, y = (p - x) / w;
    plot(x, y, 1);
    if (shape === 1 || shape === 3) {
      // Diamond and Dot: filled, their outermost ring soft.
      for (let dy = -arm; dy <= arm; dy++) for (let dx = -arm; dx <= arm; dx++) {
        const d = shape === 1 ? Math.abs(dx) + Math.abs(dy) : Math.round(Math.hypot(dx, dy) - 0.1);
        if (d > 0 && d <= arm) plot(x + dx, y + dy, soft && d === arm && arm > 1 ? 0.5 : 1);
      }
      continue;
    }
    if (shape === 2) {
      for (let a = 1; a <= arm; a++) {
        const level = soft && a === arm && arm > 1 ? 0.5 : 1;
        plot(x + a, y + a, level);
        plot(x - a, y + a, level);
        plot(x + a, y - a, level);
        plot(x - a, y - a, level);
      }
      continue;
    }
    for (let a = 1; a <= arm; a++) {
      const level = soft && a === arm && arm > 1 ? 0.5 : 1;
      plot(x + a, y, level);
      plot(x - a, y, level);
      plot(x, y + a, level);
      plot(x, y - a, level);
    }
    if (rays && arm === size && size >= 2) {
      const r = Math.max(1, Math.floor(size / 2));
      for (let a = 1; a <= r; a++) {
        const level = soft ? 0.5 : 1;
        plot(x + a, y + a, level);
        plot(x - a, y + a, level);
        plot(x + a, y - a, level);
        plot(x - a, y - a, level);
      }
    }
  }
}

export const sparkleMode: Mode<Sparkle> = {
  overlay: true,
  compile: (img, zone, c) => compileSparkle(img, zone, c.inZone, c.px, c.lumRank),
  render: (img, z, c, s, t, out) => renderSparkle(img, z, s, c.inZone, t, out, effectLag(img, z, c)),
};
