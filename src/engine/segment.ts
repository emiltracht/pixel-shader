import { colorDist, luma, rng } from "./util";
import type { PixelImage } from "./types";

/** How the pieces of an automatic split are shaped. */
export interface SliceShape {
  /** About how wide and how tall a piece gets, px. */
  w: number;
  h: number;
  /**
   * How much a colour change across the long axis counts as a border, 0..1.
   * Below 1, pieces join along their length first (the shading steps along
   * a blade of grass or a vine), so they follow strokes instead of cutting
   * through them.
   */
  along?: number;
  /**
   * Distance of each input pixel along the shape's own path (see
   * `stemDistance`). A piece spans at most `pathReach` of it, so a vine is
   * cut into consecutive segments along its stem, never across a loop of it.
   */
  path?: Float32Array;
  pathReach?: number;
  /** Art without outlines (a sky): its darkest bands are shapes, not walls between them. */
  noWalls?: boolean;
}

/**
 * Split a set of pixels into "pieces" the way an artist would cut up art in
 * Aseprite: along the outlines and the edges between shading bands, never
 * through the middle of a leaf, a blade or a puff.
 *
 * Region merging on the art's own colours:
 *  1. Atoms: runs of one exact colour (pixel art is flat colour). A big
 *     flat area is cut into blocks of about twice the piece size: cuts
 *     through flat colour barely show, and only where the area ends.
 *  2. Neighbouring regions join, weakest border first (border = how much
 *     the colour changes across it, on average). A region stops taking
 *     neighbours whose border is clearly stronger than the ones it already
 *     grew over (graph segmentation: internal difference + size slack), and
 *     never grows past the target shape. So pieces end where the art draws
 *     an edge: an outline, a gap, the step from a cloud to the sky.
 *  3. Pieces still too small join the neighbour they share the most border
 *     with, weakest border first.
 *
 * Deterministic: `seed` only shifts where big flat areas are cut and breaks
 * ties, so a Reroll gives a different split that still follows the art.
 * Returns a piece id per input pixel plus the piece count.
 */
export function splitPieces(
  img: PixelImage,
  pixels: Int32Array,
  size: number,
  seed: number,
  shape?: SliceShape,
): { piece: Int32Array; count: number } {
  const n = pixels.length;
  const piece = new Int32Array(n).fill(-1);
  if (n === 0) return { piece, count: 0 };

  const { w, data } = img;
  const PW = Math.max(2, shape?.w ?? size);
  const PH = Math.max(2, shape?.h ?? size);
  const along = shape?.along ?? 1;
  const local = new Int32Array(w * img.h).fill(-1);
  for (let i = 0; i < n; i++) local[pixels[i]] = i;

  // ---- 1. atoms ------------------------------------------------------------
  const rand = rng(seed * 7919 + 13);
  const cw = Math.max(2, Math.round(PW * 2));
  const ch = Math.max(2, Math.round(PH * 2));
  const jx = Math.floor(rand() * cw);
  const jy = Math.floor(rand() * ch);
  const cell = (p: number) => {
    const x = p % w;
    return Math.floor((x + jx) / cw) * 65536 + Math.floor(((p - x) / w + jy) / ch);
  };
  const atom = new Int32Array(n).fill(-1);
  let atoms = 0;
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (atom[i] !== -1) continue;
    const col = data[pixels[i]];
    const c0 = cell(pixels[i]);
    atom[i] = atoms;
    stack.push(i);
    while (stack.length) {
      const p = pixels[stack.pop()!];
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q < 0 || q >= local.length) continue;
        const j = local[q];
        if (j >= 0 && atom[j] === -1 && data[q] === col && cell(q) === c0) {
          atom[j] = atoms;
          stack.push(j);
        }
      }
    }
    atoms++;
  }

  // Region stats (indexed by root atom).
  const sizes = new Int32Array(atoms);
  const bx0 = new Int32Array(atoms).fill(1 << 30), by0 = new Int32Array(atoms).fill(1 << 30);
  const bx1 = new Int32Array(atoms).fill(-1), by1 = new Int32Array(atoms).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = atom[i];
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    sizes[a]++;
    if (x < bx0[a]) bx0[a] = x;
    if (x > bx1[a]) bx1[a] = x;
    if (y < by0[a]) by0[a] = y;
    if (y > by1[a]) by1[a] = y;
  }
  // Where each region lies along the path.
  const path = shape?.path;
  const pathReach = shape?.pathReach ?? Infinity;
  const pl = new Float32Array(path ? atoms : 0).fill(Infinity), ph = new Float32Array(path ? atoms : 0).fill(-Infinity);
  if (path) for (let i = 0; i < n; i++) {
    const a = atom[i];
    if (path[i] < pl[a]) pl[a] = path[i];
    if (path[i] > ph[a]) ph[a] = path[i];
  }
  // Largest border a region has grown over so far.
  const inner = new Float32Array(atoms);
  const parent = Int32Array.from({ length: atoms }, (_, k) => k);

  // Darkness 0..1 within this zone, curved so only the darkest pixels
  // (outlines, gaps between leaves or blades) count as real walls.
  let minLum = 255, maxLum = 0;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lum[i] = luma(data[pixels[i]]);
    if (lum[i] < minLum) minLum = lum[i];
    if (lum[i] > maxLum) maxLum = lum[i];
  }
  const lumRange = Math.max(1, maxLum - minLum);
  const dark = (i: number) => Math.pow((maxLum - lum[i]) / lumRange, 2.2);

  // ---- borders between atoms -------------------------------------------------
  const adj: (Map<number, number> | null)[] = Array.from({ length: atoms }, () => new Map());
  const ea: number[] = [], eb: number[] = [], cnt: number[] = [], sum: number[] = [];
  const tall = PH >= PW;
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    const x = p % w;
    // Diagonal contacts count a quarter: enough that a pixel touching the
    // rest only at a corner (common along pixel-art lines) isn't left alone.
    for (const [q, vertical, k] of [
      [x < w - 1 ? p + 1 : -1, false, 1], [p + w, true, 1],
      [x < w - 1 ? p + w + 1 : -1, true, 0.25], [x > 0 ? p + w - 1 : -1, true, 0.25],
    ] as const) {
      if (q < 0 || q >= local.length) continue;
      const j = local[q];
      if (j < 0) continue;
      let a = atom[i], b = atom[j];
      if (a === b) continue;
      if (a > b) [a, b] = [b, a];
      // A step between pixels stacked along the long axis is a border
      // across it: shading along a blade, not the gap between two blades.
      const across = vertical === tall ? along : 1;
      // A step onto a dark outline is a stronger border than one between
      // two shades of the same leaf.
      const d = colorDist(data[p], data[q]) * across * (1 + 1.5 * Math.max(dark(i), dark(j)));
      let e = adj[a]!.get(b);
      if (e === undefined) {
        e = ea.length;
        ea.push(a); eb.push(b); cnt.push(0); sum.push(0);
        adj[a]!.set(b, e);
        adj[b]!.set(a, e);
      }
      cnt[e] += k;
      sum[e] += d * k;
    }
  }
  // Border length of every region all round (to other regions and to
  // outside the zone), counted like the borders above.
  const perim = new Float32Array(atoms);
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    const x = p % w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const X = x + dx, q = p + dy * w + dx;
      const j = X < 0 || X >= w || q < 0 || q >= local.length ? -1 : local[q];
      if (j < 0 || atom[j] !== atom[i]) perim[atom[i]] += dx && dy ? 0.25 : 1;
    }
  }
  // How strong a border is, for joining: the colour step across it, much
  // less where one side is mostly wrapped by the other (a dark speck of
  // texture inside a clump, a highlight on a leaf). So pieces stay compact
  // and keep their details instead of fraying along them.
  // Walls: thin runs of the zone's darkest colours (the darkest fifth of
  // its pixels), the outlines and gaps between clumps or blades. They join
  // nothing on their own; at the end the pieces on either side share them
  // out, so a cut runs down the middle of an outline the way an artist
  // would cut it.
  const wall = new Uint8Array(atoms);
  const darkest = Float32Array.from(lum).sort()[Math.floor(n * 0.2)];
  if (!shape?.noWalls) for (let i = 0; i < n; i++) {
    const a = atom[i];
    if (lum[i] < darkest && (2 * sizes[a]) / Math.max(1, perim[a]) <= 1.6) wall[a] = 1;
  }
  const cost = (e: number) => {
    if (wall[ea[e]] || wall[eb[e]]) return Infinity;
    const wrap = Math.min(1, cnt[e] / Math.max(1, Math.min(perim[ea[e]], perim[eb[e]])));
    return (sum[e] / cnt[e]) * (1 - 0.7 * wrap);
  };
  const edges = ea.length;
  const stamp = new Int32Array(edges);
  const dead = new Uint8Array(edges);
  // Reroll: borders of about the same strength are taken in another order.
  const tie = new Float32Array(edges);
  for (let e = 0; e < edges; e++) tie[e] = 1 + 0.12 * (rand() - 0.5);

  // A piece may get as big as the target area. Its outline may wander
  // further along the long axis (a wisp of cloud, a curved blade), but only
  // so far: no snakes across the whole zone.
  const maxArea = PW * PH;
  const reachW = PW * (tall && PH > PW * 1.5 ? 1.5 : 2.5) + 1;
  const reachH = PH * (!tall && PW > PH * 1.5 ? 1.5 : 2.5) + 1;
  // Weak borders (the gentlest third of the zone's colour steps, e.g.
  // shading inside one round clump) may be crossed by a piece up to 2.5×
  // the target size: better a big piece than a cut through a clump.
  const steps = sum.map((v, e) => v / cnt[e]).filter((v) => v > 0).sort((x, y) => x - y);
  const weak = steps.length ? steps[Math.floor(steps.length / 3)] : 0;
  const fits = (a: number, b: number, slack: number, d = Infinity) =>
    sizes[a] + sizes[b] <= maxArea * slack * (d <= weak ? 2.5 : 1) &&
    Math.max(bx1[a], bx1[b]) - Math.min(bx0[a], bx0[b]) < reachW * slack &&
    Math.max(by1[a], by1[b]) - Math.min(by0[a], by0[b]) < reachH * slack &&
    (!path || Math.max(ph[a], ph[b]) - Math.min(pl[a], pl[b]) < pathReach * slack);

  const heap = new FloodHeap(edges + 16);
  /** Join region `b` into `a` (or the other way round, whichever has fewer neighbours to move). */
  const merge = (a: number, b: number, d: number, requeue: boolean) => {
    if (adj[a]!.size < adj[b]!.size) [a, b] = [b, a];
    perim[a] += perim[b] - 2 * cnt[adj[a]!.get(b)!];
    parent[b] = a;
    sizes[a] += sizes[b];
    bx0[a] = Math.min(bx0[a], bx0[b]); by0[a] = Math.min(by0[a], by0[b]);
    bx1[a] = Math.max(bx1[a], bx1[b]); by1[a] = Math.max(by1[a], by1[b]);
    inner[a] = Math.max(inner[a], inner[b], d);
    if (path) {
      pl[a] = Math.min(pl[a], pl[b]);
      ph[a] = Math.max(ph[a], ph[b]);
    }
    const mineA = adj[a]!;
    for (const [m, e] of adj[b]!) {
      const theirs = adj[m]!;
      theirs.delete(b);
      if (m === a) {
        mineA.delete(b);
        dead[e] = 1;
        continue;
      }
      const e2 = mineA.get(m);
      if (e2 !== undefined) {
        cnt[e2] += cnt[e];
        sum[e2] += sum[e];
        dead[e] = 1;
        stamp[e2]++;
        if (requeue && cost(e2) < Infinity) heap.push(cost(e2) * tie[e2], e2, stamp[e2]);
      } else {
        if (ea[e] === b) ea[e] = a; else eb[e] = a;
        mineA.set(m, e);
        theirs.set(a, e);
        stamp[e]++;
        if (requeue && cost(e) < Infinity) heap.push(cost(e) * tie[e], e, stamp[e]);
      }
    }
    adj[b] = null;
    return a;
  };

  // ---- 2. join along the weakest borders -----------------------------------
  // Slack: a region of about the target size still joins a neighbour whose
  // border is ~30 stronger than its own inside (a shading step, not an outline).
  const K = 25 * PW * PH;
  for (let e = 0; e < edges; e++) if (cost(e) < Infinity) heap.push(cost(e) * tie[e], e, 0);
  while (heap.size > 0) {
    const { idx: e, label: st } = heap.pop();
    if (dead[e] || st !== stamp[e]) continue;
    const a = ea[e], b = eb[e];
    const d = cost(e);
    if (d > Math.min(inner[a] + K / sizes[a], inner[b] + K / sizes[b])) continue;
    if (!fits(a, b, 1, d)) continue;
    merge(a, b, d, true);
  }

  // ---- 3. absorb pieces that are still too small ------------------------------
  const minSize = Math.max(3, Math.round(PW * PH * 0.25));
  const small = new FloodHeap(64);
  for (let a = 0; a < atoms; a++) if (parent[a] === a && !wall[a] && sizes[a] < minSize) small.push(sizes[a], a, 0);
  while (small.size > 0) {
    const { idx: a } = small.pop();
    if (parent[a] !== a || sizes[a] >= minSize || !adj[a]!.size) continue;
    let best = -1, bestScore = -Infinity;
    for (const [m, e] of adj[a]!) {
      if (wall[m]) continue;
      // Long shared borders and weak ones first; within the shape if it can.
      const score = (cnt[e] / (1 + sum[e] / cnt[e] / 25)) * (fits(a, m, 1.25) ? 1 : 0.05);
      if (score > bestScore) { bestScore = score; best = m; }
    }
    if (best < 0) continue;
    const e = adj[a]!.get(best)!;
    const r = merge(a, best, sum[e] / cnt[e], false);
    if (sizes[r] < minSize) small.push(sizes[r], r, 0);
  }

  // Compact ids to 0..count-1, in pixel order.
  const find = (k: number) => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k]];
    return k;
  };
  // ---- 4. share out the walls --------------------------------------------------
  // Each wall pixel goes to the nearest piece, so pieces meet in the middle
  // of an outline.
  const label = new Int32Array(n);
  let front: number[] = [];
  for (let i = 0; i < n; i++) {
    if (wall[atom[i]]) label[i] = -1;
    else { label[i] = find(atom[i]); front.push(i); }
  }
  while (front.length) {
    const next: number[] = [];
    for (const i of front) {
      const p = pixels[i];
      const x = p % w;
      for (const q of [
        x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w,
        x > 0 ? p - w - 1 : -1, x < w - 1 ? p - w + 1 : -1, x > 0 ? p + w - 1 : -1, x < w - 1 ? p + w + 1 : -1,
      ]) {
        const j = q < 0 || q >= local.length ? -1 : local[q];
        if (j >= 0 && label[j] === -1) { label[j] = label[i]; next.push(j); }
      }
    }
    front = next;
  }
  const ids = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    // A wall no piece touches is a piece of its own.
    const r = label[i] >= 0 ? label[i] : find(atom[i]);
    let id = ids.get(r);
    if (id === undefined) ids.set(r, (id = ids.size));
    piece[i] = id;
  }
  return { piece, count: ids.size };
}

/**
 * How far each pixel is from where its shape is rooted, following the shape
 * itself (8-connected), like walking along a vine's stem: around the bends,
 * not across them. Every separate shape is rooted at its lowest row, or its
 * top row when `fromTop` (hanging things). Also the length of each pixel's
 * shape from its root to its farthest tip.
 */
export function stemDistance(img: PixelImage, pixels: Int32Array, fromTop: boolean): { dist: Float32Array; span: Float32Array } {
  const n = pixels.length;
  const dist = new Float32Array(n).fill(-1);
  const span = new Float32Array(n);
  const { w, h } = img;
  const local = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < n; i++) local[pixels[i]] = i;
  const comp = new Int32Array(n).fill(-1);
  const order = Array.from({ length: n }, (_, k) => (fromTop ? k : n - 1 - k));
  const nbrs = (p: number, f: (j: number) => void) => {
    const x = p % w, y = (p - x) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((!dx && !dy) || x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
      const j = local[p + dy * w + dx];
      if (j >= 0) f(j);
    }
  };
  // `pixels` is in image order: walking it from the anchored end, the first
  // pixel not yet reached starts a new shape, rooted along its end row.
  let comps = 0;
  for (const i0 of order) {
    if (comp[i0] !== -1) continue;
    const members: number[] = [i0];
    comp[i0] = comps;
    for (let k = 0; k < members.length; k++) nbrs(pixels[members[k]], (j) => {
      if (comp[j] === -1) { comp[j] = comps; members.push(j); }
    });
    const rootY = Math.floor(pixels[i0] / w);
    let front = members.filter((j) => Math.floor(pixels[j] / w) === rootY);
    for (const j of front) dist[j] = 0;
    let far = 0;
    for (let d = 1; front.length; d++) {
      const next: number[] = [];
      for (const i of front) nbrs(pixels[i], (j) => {
        if (dist[j] < 0) { dist[j] = d; next.push(j); far = d; }
      });
      front = next;
    }
    for (const j of members) span[j] = far;
    comps++;
  }
  return { dist, span };
}

/**
 * Typical length of the upright strokes in the art (blades of grass, vines,
 * strands), px. Follows the side of each stroke up through pixels of about
 * the same colour (a shading step at most), straight or one pixel to the
 * side, and measures the chains from end to end. Weighed by the pixels in
 * them, so a few long stalks in short grass don't count for much.
 */
export function strokeLength(img: PixelImage, pixels: Int32Array): number {
  const n = pixels.length;
  if (n === 0) return 0;
  const { w, data } = img;
  const local = new Int32Array(w * img.h).fill(-1);
  for (let i = 0; i < n; i++) local[pixels[i]] = i;
  // `pixels` is in image order, so the row above is always done first.
  const run = new Int32Array(n);
  const continued = new Uint8Array(n);
  const T = 30;
  const EDGE = 12;
  // Only the sides of strokes count: a pixel with a clearly different colour
  // (or nothing) beside it. Flat ground between the blades is no stroke.
  const side = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    const x = p % w;
    const l = x > 0 ? local[p - 1] : -1, r = x < w - 1 ? local[p + 1] : -1;
    side[i] = l < 0 || r < 0 || colorDist(data[p], data[p - 1]) > EDGE || colorDist(data[p], data[p + 1]) > EDGE ? 1 : 0;
  }
  for (let i = 0; i < n; i++) {
    if (!side[i]) continue;
    const p = pixels[i];
    const x = p % w;
    let best = -1, bestD = T + 1;
    for (const dx of [0, -1, 1]) {
      if (x + dx < 0 || x + dx >= w || p - w + dx < 0) continue;
      const j = local[p - w + dx];
      if (j < 0 || !side[j]) continue;
      // Straight up wins a tie.
      const d = colorDist(data[p], data[p - w + dx]) + (dx ? 0.5 : 0);
      if (d < bestD) { bestD = d; best = j; }
    }
    run[i] = best >= 0 ? run[best] + 1 : 1;
    if (best >= 0) continued[best] = 1;
  }
  // Chains end where nothing below carries on: one length per chain.
  const lengths: number[] = [];
  for (let i = 0; i < n; i++) if (side[i] && !continued[i] && run[i] >= 2) lengths.push(run[i]);
  if (!lengths.length) return 1;
  lengths.sort((a, b) => a - b);
  // The length 70% of the stroke pixels are in a chain no longer than:
  // above the median, as shading breaks cut many blades into parts.
  let total = 0;
  for (const l of lengths) total += l;
  let acc = 0;
  for (const l of lengths) {
    acc += l;
    if (acc >= total * 0.7) return l;
  }
  return lengths[lengths.length - 1];
}

/**
 * Manual split: the artist marked pieces with strokes (`marks`, one id per
 * image pixel, 0 = unmarked). Marked pixels keep their piece; the rest of the
 * zone grows out from the marks with the same outline-following flood as the
 * automatic split, so a quick stroke across each clump is enough. Parts of
 * the zone no mark can reach become pieces of their own.
 */
export function growPieces(
  img: PixelImage,
  pixels: Int32Array,
  marks: Uint8Array,
): { piece: Int32Array; count: number } {
  const n = pixels.length;
  const piece = new Int32Array(n).fill(-1);
  if (n === 0) return { piece, count: 0 };
  const { w, data } = img;
  const local = new Int32Array(w * img.h).fill(-1);
  for (let i = 0; i < n; i++) local[pixels[i]] = i;

  const lum = new Float32Array(n);
  let maxLum = 0, minLum = 255;
  for (let i = 0; i < n; i++) {
    lum[i] = luma(data[pixels[i]]);
    maxLum = Math.max(maxLum, lum[i]);
    minLum = Math.min(minLum, lum[i]);
  }
  const lumRange = Math.max(1, maxLum - minLum);
  const dark = new Float32Array(n);
  for (let i = 0; i < n; i++) dark[i] = Math.pow((maxLum - lum[i]) / lumRange, 2.2);

  // One label per mark id, in id order; seeds are every marked pixel.
  const labelOf = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const m = marks[pixels[i]];
    if (m && !labelOf.has(m)) labelOf.set(m, 0);
  }
  [...labelOf.keys()].sort((a, b) => a - b).forEach((m, k) => labelOf.set(m, k));
  let count = labelOf.size;
  const sx: number[] = [], sy: number[] = [], sc: number[] = [], sr: number[] = [], sg: number[] = [], sb: number[] = [];
  for (let k = 0; k < count; k++) { sx.push(0); sy.push(0); sc.push(0); sr.push(0); sg.push(0); sb.push(0); }
  const heap = new FloodHeap(n * 2);
  for (let i = 0; i < n; i++) {
    const m = marks[pixels[i]];
    if (!m) continue;
    const k = labelOf.get(m)!;
    const p = pixels[i];
    sx[k] += p % w;
    sy[k] += Math.floor(p / w);
    const c = data[p];
    sr[k] += c & 0xff; sg[k] += (c >>> 8) & 0xff; sb[k] += (c >>> 16) & 0xff;
    sc[k]++;
    heap.push(0, i, k);
  }
  const seedX: number[] = [], seedY: number[] = [], seedC: number[] = [];
  for (let k = 0; k < count; k++) {
    seedX.push(sx[k] / sc[k]);
    seedY.push(sy[k] / sc[k]);
    seedC.push((0xff000000 | (Math.round(sb[k] / sc[k]) << 16) | (Math.round(sg[k] / sc[k]) << 8) | Math.round(sr[k] / sc[k])) >>> 0);
  }
  // Typical piece radius, so distance matters about as much as in the auto split.
  const distScale = 45 / Math.max(4, Math.sqrt(n / Math.max(1, count)));

  const flood = () => {
    while (heap.size > 0) {
      const { idx, label } = heap.pop();
      if (piece[idx] !== -1) continue;
      piece[idx] = label;
      const p = pixels[idx];
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q < 0 || q >= local.length) continue;
        const j = local[q];
        if (j < 0 || piece[j] !== -1) continue;
        const dx = (q % w) - seedX[label];
        const dy = Math.floor(q / w) - seedY[label];
        heap.push(dark[j] * 255 + colorDist(data[q], seedC[label]) * 0.3 + Math.sqrt(dx * dx + dy * dy) * distScale, j, label);
      }
    }
  };
  flood();
  // Unreachable islands: one piece each.
  for (let i = 0; i < n; i++) {
    if (piece[i] !== -1) continue;
    const p = pixels[i];
    seedX.push(p % w);
    seedY.push(Math.floor(p / w));
    seedC.push(data[p]);
    heap.push(0, i, count++);
    flood();
  }
  return { piece, count };
}

/**
 * Separate objects: groups of pixels that touch (8-connected). Used by the
 * whole-object behaviours, where Auto means "every object moves on its own".
 */
export function objectPieces(img: PixelImage, pixels: Int32Array): { piece: Int32Array; count: number } {
  const n = pixels.length;
  const piece = new Int32Array(n).fill(-1);
  const { w, h } = img;
  const local = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < n; i++) local[pixels[i]] = i;
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (piece[i] !== -1) continue;
    piece[i] = count;
    stack.push(i);
    while (stack.length) {
      const p = pixels[stack.pop()!];
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const j = local[Y * w + X];
        if (j >= 0 && piece[j] === -1) {
          piece[j] = count;
          stack.push(j);
        }
      }
    }
    count++;
  }
  return { piece, count };
}

/** Binary min-heap of (cost, localIndex, label) triples. */
class FloodHeap {
  private cost: Float64Array;
  private idx: Int32Array;
  private lab: Int32Array;
  size = 0;

  constructor(cap: number) {
    this.cost = new Float64Array(cap);
    this.idx = new Int32Array(cap);
    this.lab = new Int32Array(cap);
  }

  private grow() {
    const cap = this.cost.length * 2;
    const c = new Float64Array(cap); c.set(this.cost); this.cost = c;
    const i = new Int32Array(cap); i.set(this.idx); this.idx = i;
    const l = new Int32Array(cap); l.set(this.lab); this.lab = l;
  }

  push(cost: number, idx: number, label: number) {
    if (this.size === this.cost.length) this.grow();
    let k = this.size++;
    while (k > 0) {
      const parent = (k - 1) >> 1;
      if (this.cost[parent] <= cost) break;
      this.cost[k] = this.cost[parent];
      this.idx[k] = this.idx[parent];
      this.lab[k] = this.lab[parent];
      k = parent;
    }
    this.cost[k] = cost;
    this.idx[k] = idx;
    this.lab[k] = label;
  }

  pop() {
    const out = { idx: this.idx[0], label: this.lab[0] };
    const last = --this.size;
    const c = this.cost[last];
    const i = this.idx[last];
    const l = this.lab[last];
    let k = 0;
    for (;;) {
      let child = 2 * k + 1;
      if (child >= last) break;
      if (child + 1 < last && this.cost[child + 1] < this.cost[child]) child++;
      if (this.cost[child] >= c) break;
      this.cost[k] = this.cost[child];
      this.idx[k] = this.idx[child];
      this.lab[k] = this.lab[child];
      k = child;
    }
    this.cost[k] = c;
    this.idx[k] = i;
    this.lab[k] = l;
    return out;
  }
}

/**
 * The slicer before the shape-following one (`splitPieces`), still used by
 * the modes that weren't moved to it yet (leaves, hanging, flicker).
 *
 * Split a set of pixels into "pieces" the way an artist would cut up foliage
 * in Aseprite: along the dark outlines and shadow gaps between leaves, never
 * through the middle of a bright leaf.
 *
 * Seeded priority flood (marker watershed):
 *  1. Lay a jittered grid of cells `size` px apart; in each cell the brightest
 *     pixel becomes a seed (bright = the lit centre of a leaf/clump).
 *  2. Flood outward from all seeds at once, always expanding the cheapest
 *     frontier pixel first. Cost = darkness + colour difference from the seed
 *     + distance from the seed. Dark outline pixels are expensive, so floods
 *     meet there and the boundaries land in the gaps.
 *  3. Pieces that end up tiny are merged into the neighbour they share the
 *     longest border with.
 *
 * Returns a piece id per input pixel plus the piece count.
 */
export function splitPiecesClassic(
  img: PixelImage,
  pixels: Int32Array,
  size: number,
  seed: number,
): { piece: Int32Array; count: number } {
  const n = pixels.length;
  const piece = new Int32Array(n).fill(-1);
  if (n === 0) return { piece, count: 0 };

  const { w, data } = img;
  // Map image index -> local index for neighbour lookups.
  const local = new Int32Array(w * img.h).fill(-1);
  for (let i = 0; i < n; i++) local[pixels[i]] = i;

  const lum = new Float32Array(n);
  let maxLum = 0;
  let minLum = 255;
  for (let i = 0; i < n; i++) {
    lum[i] = luma(data[pixels[i]]);
    if (lum[i] > maxLum) maxLum = lum[i];
    if (lum[i] < minLum) minLum = lum[i];
  }
  // Darkness 0..1 within this zone, curved so only the darkest pixels (gaps,
  // outlines) act as real walls; mid-tones like leaf veins barely do.
  const lumRange = Math.max(1, maxLum - minLum);
  const dark = new Float32Array(n);
  for (let i = 0; i < n; i++) dark[i] = Math.pow((maxLum - lum[i]) / lumRange, 2.2);

  // ---- 1. seeds ----------------------------------------------------------
  const rand = rng(seed * 7919 + 13);
  const s = Math.max(2, size);
  const jx = rand() * s;
  const jy = rand() * s;
  const best = new Map<number, number>(); // cell -> local index of brightest
  const cellCount = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    const cell = Math.floor((x + jx) / s) * 100003 + Math.floor((y + jy) / s);
    cellCount.set(cell, (cellCount.get(cell) ?? 0) + 1);
    const b = best.get(cell);
    // Tiny random tiebreak so flat-colour cells don't all pick the corner.
    if (b === undefined || lum[i] + rand() * 0.5 > lum[b]) best.set(cell, i);
  }
  const minCell = s * s * 0.12;

  // ---- 2. priority flood ---------------------------------------------------
  const heap = new FloodHeap(n * 2);
  const seedX: number[] = [];
  const seedY: number[] = [];
  const seedC: number[] = [];
  let count = 0;

  const startSeed = (i: number) => {
    const p = pixels[i];
    const x = p % w;
    seedX.push(x);
    seedY.push((p - x) / w);
    seedC.push(data[p]);
    heap.push(0, i, count);
    count++;
  };

  for (const [cell, i] of best) {
    if ((cellCount.get(cell) ?? 0) >= minCell) startSeed(i);
  }
  if (count === 0) startSeed(0);

  const distScale = 45 / s;
  const flood = () => {
    while (heap.size > 0) {
      const { idx, label } = heap.pop();
      if (piece[idx] !== -1) continue;
      piece[idx] = label;
      const p = pixels[idx];
      const x = p % w;
      const nbrs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of nbrs) {
        if (q < 0 || q >= local.length) continue;
        const j = local[q];
        if (j < 0 || piece[j] !== -1) continue;
        const qx = q % w;
        const qy = (q - qx) / w;
        const dx = qx - seedX[label];
        const dy = qy - seedY[label];
        const cost =
          dark[j] * 255 +
          colorDist(data[q], seedC[label]) * 0.3 +
          Math.sqrt(dx * dx + dy * dy) * distScale;
        heap.push(cost, j, label);
      }
    }
  };
  flood();
  // Islands no seed could reach (disconnected bits of the mask) get their own.
  for (let i = 0; i < n; i++) {
    if (piece[i] === -1) {
      startSeed(i);
      flood();
    }
  }

  // ---- 3. merge slivers ----------------------------------------------------
  const minSize = Math.max(3, Math.round(s * s * 0.22));
  for (let pass = 0; pass < 3; pass++) {
    const sizes = new Int32Array(count);
    for (let i = 0; i < n; i++) sizes[piece[i]]++;
    // border[a] = Map<b, sharedEdges>
    const border = new Map<number, Map<number, number>>();
    for (let i = 0; i < n; i++) {
      const a = piece[i];
      if (sizes[a] >= minSize) continue;
      const p = pixels[i];
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        const j = q < 0 || q >= local.length ? -1 : local[q];
        if (j < 0) continue;
        const b = piece[j];
        if (b === a) continue;
        let m = border.get(a);
        if (!m) border.set(a, (m = new Map()));
        m.set(b, (m.get(b) ?? 0) + 1);
      }
    }
    if (border.size === 0) break;
    const remap = new Int32Array(count);
    for (let k = 0; k < count; k++) remap[k] = k;
    for (const [a, m] of border) {
      let bestB = -1;
      let bestN = -1;
      for (const [b, c] of m) if (c > bestN) { bestN = c; bestB = b; }
      if (bestB >= 0) remap[a] = bestB;
    }
    // Resolve chains (a->b->c) and avoid 2-cycles collapsing both ways.
    for (let k = 0; k < count; k++) {
      let r = k;
      for (let guard = 0; guard < 8 && remap[r] !== r; guard++) {
        const nx = remap[r];
        if (remap[nx] === r) { remap[nx] = nx; }
        r = nx;
      }
      remap[k] = r;
    }
    for (let i = 0; i < n; i++) piece[i] = remap[piece[i]];
  }

  // ---- 4. fuse pieces that aren't separated by a dark border -------------
  // Two seeds can land on one big leaf; their border then runs through the
  // leaf's lit interior. Fuse such pairs (weakest border first) as long as
  // the result stays a sensible size.
  fuseWeakBorders(piece, pixels, local, w, dark, count, s);

  // Compact ids to 0..count-1.
  const ids = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    let id = ids.get(piece[i]);
    if (id === undefined) ids.set(piece[i], (id = ids.size));
    piece[i] = id;
  }
  return { piece, count: ids.size };
}

function fuseWeakBorders(
  piece: Int32Array, pixels: Int32Array, local: Int32Array, w: number,
  dark: Float32Array, count: number, size: number,
) {
  const n = pixels.length;
  const sizes = new Float64Array(count);
  for (let i = 0; i < n; i++) sizes[piece[i]]++;

  // Typical darkness in the zone: a border lighter than this is not a gap.
  const sorted = Float32Array.from(dark).sort();
  const threshold = sorted[Math.floor(n * 0.6)];

  // Border strength per adjacent pair = mean darkness of the darker pixel
  // on each side of every boundary edge.
  const sum = new Map<number, number>();
  const cnt = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    const x = p % w;
    for (const q of [x < w - 1 ? p + 1 : -1, p + w]) {
      if (q < 0 || q >= local.length) continue;
      const j = local[q];
      if (j < 0) continue;
      let a = piece[i];
      let b = piece[j];
      if (a === b) continue;
      if (a > b) [a, b] = [b, a];
      const key = a * count + b;
      sum.set(key, (sum.get(key) ?? 0) + Math.max(dark[i], dark[j]));
      cnt.set(key, (cnt.get(key) ?? 0) + 1);
    }
  }
  const pairs = [...sum.keys()]
    .map((key) => ({ key, strength: sum.get(key)! / cnt.get(key)!, len: cnt.get(key)! }))
    .filter((p) => p.strength < threshold && p.len >= 3)
    .sort((a, b) => a.strength - b.strength);

  const parent = Int32Array.from({ length: count }, (_, k) => k);
  const find = (k: number): number => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k]];
    return k;
  };
  const maxSize = size * size * 2.4;
  for (const { key } of pairs) {
    const a = find(Math.floor(key / count));
    const b = find(key % count);
    if (a === b || sizes[a] + sizes[b] > maxSize) continue;
    parent[b] = a;
    sizes[a] += sizes[b];
  }
  for (let i = 0; i < n; i++) piece[i] = find(piece[i]);
}
