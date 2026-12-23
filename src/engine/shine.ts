import { getBehaviour, param } from "./behaviours";
import { composite } from "./blend";
import type { PixelImage, Zone } from "./types";
import { A, blend, cycles, hexToPacked } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Shine: light passing over UI, items and anything glossy, as an overlay.
 *
 * Three ways it moves:
 * - Sweep: a band of light crosses the painted area, the way a glint runs
 *   over a button or a sword. It travels in any direction, can lean, and can
 *   trail a thin second stripe. Bands are whole pixel lines: a 45° band is a
 *   clean staircase, never a blurred edge.
 * - Outline: lights run around the art's edge like marquee bulbs. The edge
 *   is traced once at compile time, so each light follows the outline pixel
 *   by pixel, round corners and all.
 * - Flash: the whole area lights up briefly, then rests.
 *
 * How it lights a pixel:
 * - Solid: the shine colour on top (flat, the classic white glint)
 * - Brighten: one or more steps up the art's own palette, no new colours
 * - Overlay: the shine colour mixed in with the Overlay blend mode
 *
 * As an overlay it lights whatever is in the painted area in that frame, so
 * it can go over a zone that moves (a floating sword that also glints).
 * Transparent pixels are never lit. Every shine is a whole number of cycles
 * per loop, and between shines the art rests untouched.
 */
export interface Shine {
  /** Per mask pixel: on the art's edge (an opaque pixel next to transparency or the zone's border). */
  rim: Uint8Array;
  /** Per mask pixel: position along its traced outline, or -1 when not on one. */
  ringPos: Int32Array;
  /** Per mask pixel: which outline, or -1. */
  ringOf: Int32Array;
  /** Length of each traced outline. */
  ringLen: number[];
  /** Each colour of the art and the next brighter one in its own palette. */
  brighter: Map<number, number>;
}

/** 8 neighbours, 4-neighbours first: E, S, W, N, SE, SW, NW, NE. */
const NB: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

export function compileShine(
  img: PixelImage, mask: Int32Array, inZone: Uint8Array, palette: Uint32Array, palUp: Uint16Array,
): Shine {
  const { w, h, data } = img;
  const n = mask.length;
  const rim = new Uint8Array(n);
  const isRim = new Uint8Array(w * h);
  const at = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const p = mask[i];
    if (A(data[p]) === 0) continue;
    const x = p % w;
    const y = (p - x) / w;
    let edge = false;
    for (let k = 0; k < 4 && !edge; k++) {
      const X = x + NB[k][0], Y = y + NB[k][1];
      edge = X < 0 || Y < 0 || X >= w || Y >= h || !inZone[Y * w + X] || A(data[Y * w + X]) === 0;
    }
    if (edge) {
      rim[i] = 1;
      isRim[p] = 1;
      at.set(p, i);
    }
  }

  // Trace each outline: start at its top-left pixel and walk to an
  // unvisited neighbour, the one with the fewest ways onward first (so the
  // walk hugs thin lines instead of stranding pixels), 4-neighbours before
  // diagonals, rightward first. From the top-left that goes clockwise.
  const ringPos = new Int32Array(n).fill(-1);
  const ringOf = new Int32Array(n).fill(-1);
  const ringLen: number[] = [];
  const seen = new Uint8Array(w * h);
  const free = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && isRim[y * w + x] === 1 && !seen[y * w + x];
  const onward = (x: number, y: number) => {
    let c = 0;
    for (const [dx, dy] of NB) if (free(x + dx, y + dy)) c++;
    return c;
  };
  const starts = [...at.keys()].sort((a, b) => a - b);
  for (const start of starts) {
    if (seen[start]) continue;
    const ring = ringLen.length;
    const walk: number[] = [start];
    seen[start] = 1;
    let cur = start;
    for (;;) {
      const x = cur % w, y = (cur - x) / w;
      let best = -1, bestScore = Infinity;
      for (let k = 0; k < 8; k++) {
        const X = x + NB[k][0], Y = y + NB[k][1];
        if (!free(X, Y)) continue;
        const score = onward(X, Y) * 16 + k;
        if (score < bestScore) { bestScore = score; best = Y * w + X; }
      }
      if (best < 0) break;
      seen[best] = 1;
      walk.push(best);
      cur = best;
    }
    walk.forEach((p, pos) => {
      const i = at.get(p)!;
      ringPos[i] = pos;
      ringOf[i] = ring;
    });
    // Pixels the walk passed by (thick bits of outline) light with the
    // walked pixel next to them.
    const queue = [...walk];
    for (let q = 0; q < queue.length; q++) {
      const p = queue[q];
      const x = p % w, y = (p - x) / w;
      for (const [dx, dy] of NB) {
        if (!free(x + dx, y + dy)) continue;
        const r = (y + dy) * w + x + dx;
        seen[r] = 1;
        const i = at.get(r)!;
        ringPos[i] = ringPos[at.get(p)!];
        ringOf[i] = ring;
        queue.push(r);
      }
    }
    ringLen.push(walk.length);
  }

  const brighter = new Map<number, number>();
  for (let k = 0; k < palette.length; k++) brighter.set(palette[k], palette[palUp[k]]);
  return { rim, ringPos, ringOf, ringLen, brighter };
}

/**
 * Where in its cycle the shine is: 0..1 while shining, -1 while resting.
 * `lag`: how many cycles later the shine gets here (Wave).
 */
function progress(z: Zone, ph: number, lag = 0) {
  const def = getBehaviour("shine");
  const P = (id: string) => param(z.params, def, id);
  const pause = Math.min(0.95, Math.max(0, P("pause")));
  let t = cycles(P("speed")) * ph + P("delay") - lag;
  t -= Math.floor(t);
  return t < 1 - pause ? t / (1 - pause) : -1;
}

export function renderShine(
  img: PixelImage, z: Zone, sh: Shine, mask: Int32Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the shine gets there. */
  lag: Float32Array | null = null,
  /**
   * Clipped to the zone below: per image pixel, whether that zone drew it
   * this frame. Only those are lit; the band still sweeps the whole area.
   */
  only: Uint8Array | null = null,
) {
  const def = getBehaviour("shine");
  const P = (id: string) => param(z.params, def, id);
  const prog = progress(z, ph);
  if ((prog < 0 && !lag) || mask.length === 0) return;
  const progAt = (p: number) => (lag ? progress(z, ph, lag[p]) : prog);
  // Clipped, the art's outline means nothing: Outline sweeps instead.
  const mode = only && P("mode") === 1 ? 0 : P("mode");
  const light = P("light");
  const soft = P("edges") === 1;
  const color = hexToPacked(z.color);
  const opacity = P("opacity");
  const steps = Math.round(P("steps"));
  const area = only ? 0 : P("area");
  const { w } = img;

  const lit = (p: number, level: number) => {
    if (only && !only[p]) return;
    const c = out[p];
    const a = A(c);
    if (a === 0 || level <= 0) return;
    let v = c;
    if (light === 1) {
      const n = Math.round(steps * level - 0.01);
      for (let s = 0; s < n; s++) v = sh.brighter.get(v) ?? v;
      // A colour that came from somewhere else (a moving piece of another
      // layer's art) isn't in the palette: it stays as it is.
    } else if (light === 2) {
      v = composite(c | 0xff000000, ((Math.round(255 * opacity * level) << 24) | (color & 0xffffff)) >>> 0, "overlay");
    } else {
      v = blend(c | 0xff000000, color, opacity * level);
    }
    out[p] = ((a << 24) | (v & 0xffffff)) >>> 0;
  };
  const inArea = (i: number) => area === 0 || (area === 1 ? !sh.rim[i] : sh.rim[i] === 1);

  if (mode === 1) {
    // Outline: lights run around each traced edge.
    const lights = Math.max(1, Math.round(P("lights")));
    const tail = Math.max(1, Math.round(P("tail")));
    const ccw = P("turn") === 1;
    for (let i = 0; i < mask.length; i++) {
      const r = sh.ringOf[i];
      if (r < 0) continue;
      const pr = progAt(mask[i]);
      if (pr < 0) continue;
      const L = sh.ringLen[r];
      const pos = ccw ? L - 1 - sh.ringPos[i] : sh.ringPos[i];
      let best = Infinity;
      for (let k = 0; k < lights; k++) {
        const head = Math.floor(pr * L + (k * L) / lights);
        let d = (head - pos) % L;
        if (d < 0) d += L;
        if (d < best) best = d;
      }
      if (best >= Math.min(tail, L)) continue;
      // Soft: the tail fades in three steps behind the head.
      const level = soft ? (best < tail / 3 ? 1 : best < (2 * tail) / 3 ? 0.6 : 0.3) : 1;
      lit(mask[i], level);
    }
    return;
  }

  if (mode === 2) {
    // Flash: up and back down, in crisp steps.
    const levelAt = (pr: number) => {
      if (pr < 0) return 0;
      const tri = 1 - Math.abs(2 * pr - 1);
      return soft ? (tri > 0.75 ? 1 : tri > 0.45 ? 0.6 : tri > 0.15 ? 0.3 : 0) : tri > 0.35 ? 1 : 0;
    };
    for (let i = 0; i < mask.length; i++) if (inArea(i)) lit(mask[i], levelAt(progAt(mask[i])));
    return;
  }

  // Sweep. The band's lines run across the normal `n`: the travel direction
  // turned by the slant. Positions are measured in pixel lines along the
  // dominant axis, so a band `width` wide is `width` pixels wide on screen.
  const a = ((P("direction") - P("slant")) * Math.PI) / 180;
  let nx = Math.cos(a), ny = -Math.sin(a);
  const m = Math.max(Math.abs(nx), Math.abs(ny));
  nx /= m;
  ny /= m;
  const line = (p: number) => {
    const x = p % w;
    return Math.round(x * nx + ((p - x) / w) * ny);
  };
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < mask.length; i++) {
    const k = line(mask[i]);
    if (k < lo) lo = k;
    if (k > hi) hi = k;
  }
  const width = Math.max(1, Math.round(P("width")));
  const thin = Math.max(1, Math.floor(width / 3));
  const double = P("stripes") === 1;
  // Band, from its leading line backwards: [soft] main [gap thin] [soft].
  const span = width + (double ? 2 * thin : 0);
  const pad = soft ? 1 : 0;
  // From fully before the area to fully past it.
  const first = lo - pad;
  const last = hi + span + pad;
  const front = (pr: number) => first + Math.min(last - first, Math.floor(pr * (last - first + 1)));
  const s0 = front(prog);
  for (let i = 0; i < mask.length; i++) {
    if (!inArea(i)) continue;
    let s = s0;
    if (lag) {
      const pr = progAt(mask[i]);
      if (pr < 0) continue;
      s = front(pr);
    }
    const d = s - line(mask[i]);
    let level = 0;
    if (d >= 0 && d < width) level = 1;
    else if (double && d >= width + thin && d < width + 2 * thin) level = 1;
    else if (soft && (d === -1 || d === span)) level = 0.5;
    if (level > 0) lit(mask[i], level);
  }
}

export const shineMode: Mode<Shine> = {
  overlay: true,
  compile: (img, _zone, c) => compileShine(img, c.mask, c.inZone, c.palette, c.palUp),
  render: (img, z, c, s, t, out) => renderShine(img, z, s, c.mask, t, out, effectLag(img, z, c)),
};
