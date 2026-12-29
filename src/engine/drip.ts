import type { CompiledZone } from "./compile";
import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { A, cycles, darkerShade, disc, hash, hexToPacked, luma, ringPixels } from "./util";
import { amountGate } from "./sockets";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Drip: drops swell on the underside of something (a cave ceiling, a tap, an
 * icicle, wet leaves), let go, fall and splash, as an overlay.
 *
 * Paint the column the drops fall through, from the ledge down to where they
 * land. Drops form along the area's top edge, fall straight down with
 * gravity and splash on the area's bottom edge in that column: two specks
 * thrown up to the sides. With Drips from: Painted, they form under the
 * ledges painted with the ledge tool (K) instead, and land on the next
 * painted thing below (a puddle, a rock). Everything is whole pixels in the lightest colour
 * in and around the area (the art's lightest if that doesn't stand out), or
 * one you pick.
 *
 * Every drip forms once per cycle, so the loop is seamless; Variation gives
 * each its own moment.
 */
export interface Drip {
  /** Where drops can form (top edge of the area, or under painted ledges), left to right. */
  spots: Int32Array;
  /** Per spot: the row it lands on. */
  land: Int32Array;
  /** The area's lightest colour and the next darker one. */
  light: number;
  shade: number;
}

export function compileDrip(
  img: PixelImage, mask: Int32Array, inZone: Uint8Array, palette: Uint32Array, palDown: Uint16Array,
  /** Painted: 1 on the ledges (and what drops land on) painted inside the area. */
  ledge: Uint8Array | null = null,
): Drip {
  const { w, h } = img;
  const free = (q: number) => inZone[q] === 1 && !ledge?.[q];
  let top: number[] = [];
  if (ledge) {
    // Under a painted ledge: the first free pixel below a painted run that
    // has no open air of the area above it (it hangs from the top). A
    // painted run with air above it (a puddle, a rock) is what drops land on.
    for (const p of mask) {
      if (!free(p) || p < w || !ledge[p - w]) continue;
      let q = p - w;
      while (q >= w && ledge[q - w]) q -= w;
      if (q < w || !free(q - w)) top.push(p);
    }
  }
  if (!top.length) {
    // One spot per column: the highest.
    const byCol = new Map<number, number>();
    for (const p of mask) {
      if (p >= w && inZone[p - w]) continue;
      if (!byCol.has(p % w) || p < byCol.get(p % w)!) byCol.set(p % w, p);
    }
    top = [...byCol.values()];
  }
  top.sort((a, b) => (a % w) - (b % w) || a - b);
  // Each lands on the last free pixel before something painted, or the area's bottom.
  const land = top.map((p) => {
    let y = Math.floor(p / w);
    const x = p % w;
    while (y + 1 < h && free((y + 1) * w + x)) y++;
    return y;
  });
  // The lightest colour in and around the area (the wet ledge), unless that
  // barely stands out from the area: then the art's lightest.
  const near = new Set<number>(), looked = new Uint8Array(w * h);
  let bgL = 0;
  for (const p of mask) {
    bgL += luma(img.data[p]);
    const x = p % w, y = (p - x) / w;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const q = Y * w + X;
      if (looked[q]) continue;
      looked[q] = 1;
      near.add(img.data[q]);
    }
  }
  bgL /= Math.max(1, mask.length);
  const lightest = (cols: Iterable<number>) => {
    let best = -1;
    for (const c of cols) if (A(c) === 255 && (best < 0 || luma(c) > luma(best))) best = c;
    return best;
  };
  let light = lightest(near);
  if (light < 0 || luma(light) - bgL < 40) light = lightest(img.data);
  const k = palette.indexOf(light);
  return {
    spots: Int32Array.from(top),
    land: Int32Array.from(land),
    light: light < 0 ? 0xffffffff : light,
    // Its next darker shade, where the area's ramps know one.
    shade: light < 0 ? 0xffffffff : k >= 0 ? palette[palDown[k]] : light,
  };
}

/** The phases of one drip, as fractions of its cycle. */
const SWELL = 0.5;
const FALL = 0.2;
const SPLASH = 0.08;
/** A ring spreads for longer than specks fly. */
const RING = 0.18;

export function renderDrip(
  img: PixelImage, z: Zone, d: Drip, inZone: Uint8Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later a drop forms there. */
  lag: Float32Array | null = null,
  /** The zone, for an Amount that reads where things are (Gradient, Brightness…). */
  c: CompiledZone | null = null,
) {
  if (!d.spots.length) return;
  const def = getBehaviour("drip");
  const P = (id: string) => param(z.params, def, id);
  const { w, h } = img;
  const count = Math.min(d.spots.length, Math.max(1, Math.round(P("count"))));
  const cyc = cycles(P("speed"));
  const vari = P("variation");
  const splash = P("splash");
  const size = Math.max(1, Math.round(P("dropSize")));
  const trail = Math.round(P("trail"));
  const picked = P("colours") === 1;
  const light = picked ? (hexToPacked(z.color) | 0xff000000) >>> 0 : d.light;
  const shade = picked ? (P("shaded") === 1 ? darkerShade(light) : light) : d.shade;
  const plot = (x: number, y: number, col: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h || !inZone[y * w + x]) return;
    out[y * w + x] = col;
  };
  /** A drop thicker than a pixel, its lowest row at (x, y) and its top one darker. */
  const drop = (x: number, y: number) => {
    const px = disc(size);
    const top = px[0][1], bottom = px[px.length - 1][1];
    for (const [dx, dy] of px) plot(x + dx, y - bottom + dy, dy === top ? shade : light);
  };
  // Amount socket (sockets.ts): how many drops let go at each moment.
  const gate = amountGate(z, img, c);
  for (let j = 0; j < count; j++) {
    // Spread over the edge, a little off the even spacing.
    const at = Math.floor(((j + 0.5 + (hash(z.seed, j, 1) - 0.5) * 0.8) / count) * d.spots.length);
    const k = Math.min(d.spots.length - 1, Math.max(0, at));
    const spot = d.spots[k];
    const x = spot % w, y0 = (spot - x) / w, y1 = d.land[k];
    const off = j / count + vari * (hash(z.seed, j, 2) - 0.5);
    let u = cyc * ph + off - (lag ? lag[spot] : 0);
    if (gate) {
      // Its cycle this time round, and when in the loop it began.
      const round = ((Math.floor(u) % cyc) + cyc) % cyc;
      if (!gate(hash(z.seed, j, round + 93), ph - (u - Math.floor(u)) / cyc, x, y0)) continue;
    }
    u -= Math.floor(u);
    if (u < SWELL) {
      // A bead that grows, then hangs two pixels long just before it goes.
      if (u < SWELL * 0.25) continue;
      if (size > 1) {
        // A bigger bead swells out of the ledge a row at a time.
        const rows = Math.min(size, 1 + Math.floor(((u / SWELL - 0.25) / 0.6) * size));
        for (const [dx, dy] of disc(size)) {
          const row = dy - disc(size)[0][1] - (size - rows);
          if (row >= 0) plot(x + dx, y0 + row, light);
        }
        continue;
      }
      plot(x, y0, light);
      if (u > SWELL * 0.7 && y1 > y0) { plot(x, y0, shade); plot(x, y0 + 1, light); }
      continue;
    }
    const dist = y1 - y0;
    if (u < SWELL + FALL) {
      // Gravity: slow off the ledge, fast at the bottom; a short streak when fast.
      const s = (u - SWELL) / FALL;
      const y = Math.min(y1, y0 + 1 + Math.round((dist - 1) * s * s));
      // Its trail, thinning to nothing: every other pixel in its last third.
      for (let k = trail; k >= 1; k--) {
        const Y = y - size + 1 - k;
        if (Y > y0 && (k <= Math.ceil((trail * 2) / 3) || (Y & 1) === 0)) plot(x, Y, shade);
      }
      if (size > 1) { drop(x, y); continue; }
      plot(x, y, light);
      if (s > 0.4 && y - 1 > y0) plot(x, y - 1, shade);
      continue;
    }
    if (!splash) continue;
    if (splash === 2) {
      const s = (u - SWELL - FALL) / RING;
      if (s >= 1) continue;
      const stage = Math.floor(s * 4), r = 1 + stage * Math.max(1, size - 0.5);
      ringPixels(r, stage ? Math.max(0.6, r * 0.3) : 0).forEach(([dx, dy], i) => {
        if (stage < 3 || i % 3) plot(x + dx, y1 + dy, stage < 2 ? light : shade);
      });
      continue;
    }
    if (u >= SWELL + FALL + SPLASH) continue;
    // Two specks thrown up and out, then a little further.
    const s = (u - SWELL - FALL) / SPLASH;
    const r = (s < 0.5 ? 1 : 2) + size - 1;
    plot(x - r, y1 - r + 1, light);
    plot(x + r, y1 - r + 1, light);
  }
}

export const dripMode: Mode<Drip> = {
  overlay: true,
  compile: (img, _zone, c, tree) => compileDrip(img, c.mask, c.inZone, c.palette, c.palDown, tree),
  render: (img, z, c, s, t, out) => renderDrip(img, z, s, c.inZone, t, out, effectLag(img, z, c), c),
};
