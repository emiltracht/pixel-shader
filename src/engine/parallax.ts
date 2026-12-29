import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { SPEED_REF, loopScale } from "./util";

/**
 * Sky, Parallax: a painted strip scrolls sideways and wraps around itself,
 * in layers that move at different speeds, like a side-scroller's
 * background: the sky at the top slowest, the ground at the bottom fastest.
 *
 * The strip is cut into horizontal bands. Cuts go where the fewest pixels
 * differ from the one below (between the clouds and the mountains, along a
 * flat horizon), near equal heights, so a shape is rarely cut through.
 *
 * Each band wraps at its own tile width: the smallest shift that leaves it
 * unchanged (a row of 16 px hills repeats every 16 px), else the strip's
 * width. A band moves a whole number of tiles over the loop, so the loop is
 * seamless and a tiling band can move slowly. Speeds are snapped to that, as
 * close to the depth ratios as they can get.
 */
export interface Parallax {
  /** Per band, back (top) to front (bottom): first and last row, and tile width. */
  bands: { y0: number; y1: number; tile: number }[];
}

export function compileParallax(
  img: PixelImage, inZone: Uint8Array, bbox: { x0: number; y0: number; x1: number; y1: number }, layers: number,
): Parallax {
  const { w, data } = img;
  const { x0, x1, y0, y1 } = bbox;
  const W = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  const count = Math.max(1, Math.min(rows, Math.round(layers)));
  // How many of a row's pixels differ from the row below: low = a good cut.
  const cost = new Float32Array(rows);
  for (let y = y0; y < y1; y++) {
    let d = 0;
    for (let x = x0; x <= x1; x++) {
      const p = y * w + x;
      if (inZone[p] && inZone[p + w] && data[p] !== data[p + w]) d++;
    }
    cost[y - y0] = d / W;
  }
  // Cut k sits below row `cut`, searched around the equal split.
  const cuts: number[] = [];
  for (let k = 1; k < count; k++) {
    const aim = Math.round((rows * k) / count) - 1;
    const reach = Math.max(1, Math.floor(rows / count / 3));
    let best = aim, bestCost = Infinity;
    const lo = Math.max(cuts.length ? cuts[cuts.length - 1] + 1 : 0, aim - reach);
    for (let r = lo; r <= Math.min(rows - 2, aim + reach); r++) {
      // Mostly the cost, a little the distance from the equal split.
      const c = cost[r] + Math.abs(r - aim) / (rows * 4);
      if (c < bestCost) { bestCost = c; best = r; }
    }
    cuts.push(Math.max(best, lo));
  }
  const bands: Parallax["bands"] = [];
  let top = y0;
  for (const c of [...cuts, rows - 1]) {
    const bottom = y0 + c;
    bands.push({ y0: top, y1: bottom, tile: tileWidth(img, inZone, x0, W, top, bottom) });
    top = bottom + 1;
  }
  return { bands };
}

/** The smallest shift that leaves the band unchanged, wrapping within the strip. */
function tileWidth(img: PixelImage, inZone: Uint8Array, x0: number, W: number, y0: number, y1: number) {
  const { w, data } = img;
  for (let t = 1; t < W; t++) {
    if (W % t) continue;
    let ok = true;
    for (let y = y0; y <= y1 && ok; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * w + x0 + x, q = y * w + x0 + ((x + t) % W);
        if (inZone[p] && inZone[q] && data[p] !== data[q]) { ok = false; break; }
      }
    }
    if (ok) return t;
  }
  return W;
}

/**
 * Tiles each band moves over the whole loop. The front band goes Pace px a
 * second, the others their share of that by depth, each snapped to whole
 * tiles (at least one, unless its share is nothing). A band that doesn't
 * tile has to cross its whole width every loop: a longer loop lets it go
 * slower. No band ever outruns the one in front of it. `topFirst`: the top
 * band is the front one (clouds passing overhead).
 */
export function bandTiles(px: Parallax, pace: number, depth: number, loopSeconds: number, topFirst = false): number[] {
  if (topFirst) return bandTiles({ bands: [...px.bands].reverse() }, pace, depth, loopSeconds).reverse();
  const n = px.bands.length;
  const share = (k: number) => (n === 1 ? 1 : 1 - (depth * (n - 1 - k)) / (n - 1));
  const out: number[] = [];
  let before = 0;
  px.bands.forEach((b, k) => {
    const want = pace * share(k) * loopSeconds;
    let tiles = want <= 0 ? 0 : Math.max(1, Math.round(want / b.tile));
    if (tiles * b.tile < before) tiles = Math.ceil(before / b.tile);
    before = tiles * b.tile;
    out.push(tiles);
  });
  return out;
}

/** Pixels a second the front band really scrolls (Pace, snapped to whole tiles per loop). */
export function realPace(px: Parallax, pace: number, depth: number, loopSeconds: number, topFirst: boolean) {
  const tiles = bandTiles(px, pace, depth, loopSeconds, topFirst);
  const front = topFirst ? 0 : px.bands.length - 1;
  return (tiles[front] * px.bands[front].tile) / loopSeconds;
}

export function renderParallax(img: PixelImage, z: Zone, px: Parallax, mask: Int32Array, inZone: Uint8Array,
  bbox: { x0: number; y0: number; x1: number; y1: number }, ph: number, out: Uint32Array,
) {
  const def = getBehaviour("clouds");
  const P = (id: string) => param(z.params, def, id);
  const dir = P("reverse") === 1 ? -1 : 1;
  const tiles = bandTiles(px, P("pace"), P("depth"), loopScale() * SPEED_REF, P("order") === 1);
  const delay = P("delay");
  const { x0, x1, y0 } = bbox;
  const W = x1 - x0 + 1;
  const { w, data } = img;
  // Which band each row is in, and how far it has moved.
  const bandOf = new Int32Array(bbox.y1 - y0 + 1);
  px.bands.forEach((b, k) => bandOf.fill(k, b.y0 - y0, b.y1 - y0 + 1));
  // The delay is a fixed head start in time, whatever the loop length.
  const lead = (delay * SPEED_REF) / (loopScale() * SPEED_REF);
  const shifts = px.bands.map((b, k) => Math.round((ph + lead) * tiles[k] * b.tile) * dir);
  for (let i = 0; i < mask.length; i++) {
    const p = mask[i];
    const x = p % w;
    const y = (p - x) / w;
    let sx = (x - x0 - shifts[bandOf[y - y0]]) % W;
    if (sx < 0) sx += W;
    const q = y * w + x0 + sx;
    if (inZone[q]) out[p] = data[q];
  }
}
