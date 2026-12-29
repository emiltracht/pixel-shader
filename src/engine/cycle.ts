import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { cycles, luma } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Palette cycle: the classic colour-cycling trick for lava, neon, energy
 * and waterfalls. The zone's colours, dark to bright, form a ramp, and every
 * pixel steps along it. Loop wraps from the brightest back to the darkest;
 * Ping-pong runs up and back down, so there is never a jump. With a band
 * size the steps roll across the area in a direction, so the colours flow;
 * without, everything changes together. Only the art's own colours are used,
 * and every rotation is a whole number per loop.
 *
 * To cycle only some colours (the glow of a sign, not its frame), paint just
 * those: the magic wand in colour mode picks them all at once.
 */
export interface Cycle {
  /** The zone's colours, darkest first. */
  ramp: Uint32Array;
  /** Per draw pixel: its colour's place on the ramp. */
  rank: Uint16Array;
}

export function compileCycle(img: PixelImage, px: Int32Array): Cycle {
  const colours = [...new Set(Array.from(px, (p) => img.data[p]))];
  colours.sort((a, b) => luma(a) - luma(b) || a - b);
  const at = new Map(colours.map((c, i) => [c, i]));
  return { ramp: Uint32Array.from(colours), rank: Uint16Array.from(px, (p) => at.get(img.data[p])!) };
}

export function renderCycle(
  img: PixelImage, z: Zone, c: Cycle, px: Int32Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the colours get there. */
  lag: Float32Array | null = null,
) {
  const def = getBehaviour("cycle");
  const P = (id: string) => param(z.params, def, id);
  // The colours taking part: all of them, or the brightest or darkest few.
  const pick = P("pick"), all = c.ramp.length;
  const R = pick === 0 ? all : Math.min(all, Math.max(2, Math.round(all * P("share"))));
  const first = pick === 1 ? all - R : 0;
  if (R < 2) return;
  const pong = P("ramp") === 1;
  // Steps in one full pass: up and back down for ping-pong.
  const period = pong ? 2 * R - 2 : R;
  const t0 = cycles(P("speed")) * ph + P("delay");
  const stepAt = (l: number) => {
    const t = t0 - l;
    return Math.floor((t - Math.floor(t)) * period);
  };
  const step0 = stepAt(0);
  const band = Math.round(P("band"));
  const a = (P("direction") * Math.PI) / 180;
  const dx = Math.cos(a), dy = -Math.sin(a);
  const { w } = img;
  for (let i = 0; i < px.length; i++) {
    const p = px[i];
    const own = c.rank[i] - first;
    if (own < 0 || own >= R) continue;
    // Colours flow toward the direction: further along is further behind.
    let k = own + (lag ? stepAt(lag[p]) : step0);
    if (band > 0) {
      const x = p % w;
      k -= Math.floor((x * dx + ((p - x) / w) * dy) / band);
    }
    k %= period;
    if (k < 0) k += period;
    if (pong && k >= R) k = period - k;
    out[p] = c.ramp[first + k];
  }
}

export const cycleMode: Mode<Cycle> = {
  overlay: false,
  compile: (img, _zone, c) => compileCycle(img, c.px),
  render: (img, z, c, s, t, out) => renderCycle(img, z, s, c.px, t, out, effectLag(img, z, c)),
};
