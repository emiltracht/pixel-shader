import { getBehaviour, param } from "./behaviours";
import type { CompiledZone } from "./compile";
import { ease, sortKeys, wrap01, zoneTracks } from "./keys";
import type { Key, PixelImage, Zone } from "./types";
import { cycles, hash, luma } from "./util";
import { indexMap, paste, scol, scratch, sdx, sdy, waveField } from "./wave";
import { plug, type Place } from "./sockets";

/**
 * Wind: hair, ribbons, hanging strings and anything else blown about.
 *
 * Every strand (a separate shape in the painted area) is held at its roots
 * and moves more the further along it a pixel sits, measured along the
 * strand itself, so a curl or a diagonal string bends along its own length.
 * The motion is a push in the wind's direction: a gust shoves the ends out,
 * they settle back and rest, with a ripple running down to the tips. Each
 * pixel feels the wind a little later the further it is from the roots, so
 * the ends trail and overshoot like hand-animated follow-through.
 *
 * Keying the Wind direction steers it: each pixel reads the track at its own
 * delayed moment, so a turn of the wind runs down every strand from root to
 * tip instead of swinging it stiffly.
 *
 * Locks (a few pixels across) get their own timing and reach from smooth
 * noise over the picture, so neighbours stay together and the strand never
 * tears; what does open up between them is closed by `paste`.
 */

let landed = new Uint8Array(0);
const LINKS = [[1, 0], [0, 1], [1, 1], [-1, 1]];

/** Where each strand holds: `roots` option values. */
export const ROOTS = { top: 0, bottom: 1, left: 2, right: 3, ends: 4, painted: 5 } as const;

/**
 * How far along its strand each draw pixel is: 0 at the roots, 1 at the
 * farthest end. Distances are counted through the strand (8-connected), so
 * they follow its shape. Both ends: 0 at both ends, 1 in the middle.
 */
export function windAlong(
  img: PixelImage, px: Int32Array, xs: Int32Array, ys: Int32Array, piece: Int32Array, pieceCount: number,
  roots: number, painted: Uint8Array | null,
): [Float32Array, Float32Array] {
  const { w, h } = img;
  const n = px.length;
  const at = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < n; i++) at[px[i]] = i;
  const along = new Float32Array(n);
  // Where on the roots each pixel grows from (a position across the strand):
  // pixels from neighbouring roots form a lock that moves as one bundle.
  const lockAt = new Float32Array(n);
  const dist = new Int32Array(n);
  const queue = new Int32Array(n);
  // Breadth-first distances inside one strand from the seeds already in `queue[0..len)`.
  const spread = (len: number) => {
    for (let head = 0; head < len; head++) {
      const i = queue[head];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = xs[i] + dx, Y = ys[i] + dy;
        if ((!dx && !dy) || X < 0 || Y < 0 || X >= w || Y >= h) continue;
        // Use a diagonal only to cross a genuinely diagonal filament. In a
        // filled lock, diagonal shortcuts fan every root sideways and split
        // straight highlights into unrelated timing groups.
        if (dx && dy && (at[ys[i] * w + X] >= 0 || at[Y * w + xs[i]] >= 0)) continue;
        const j = at[Y * w + X];
        if (j < 0 || piece[j] !== piece[i] || dist[j] >= 0) continue;
        dist[j] = dist[i] + 1;
        lockAt[j] = lockAt[i];
        queue[len++] = j;
      }
    }
    return len;
  };
  // Pixels of each strand (px is ordered by strand).
  const start = new Int32Array(pieceCount + 1).fill(-1);
  const end = new Int32Array(pieceCount);
  for (let i = 0; i < n; i++) {
    if (start[piece[i]] < 0) start[piece[i]] = i;
    end[piece[i]] = i + 1;
  }
  // A root's position across the strand.
  let across = (i: number) => xs[i] + ys[i];
  // Distances from the given seeds; returns the farthest pixel.
  const from = (s0: number, s1: number, seed: (i: number) => boolean) => {
    for (let i = s0; i < s1; i++) dist[i] = -1;
    let len = 0;
    for (let i = s0; i < s1; i++) if (seed(i)) { dist[i] = 0; lockAt[i] = across(i); queue[len++] = i; }
    if (!len) return -1;
    len = spread(len);
    return queue[len - 1];
  };
  for (let k = 0; k < pieceCount; k++) {
    const s0 = start[k], s1 = end[k];
    if (s0 < 0) continue;
    across = (i) => xs[i] + ys[i];
    if (roots === ROOTS.ends) {
      // The two ends of a string: the farthest pixel from anywhere, and the farthest from that.
      const a = from(s0, s1, (i) => i === s0);
      const b = from(s0, s1, (i) => i === a);
      const da = Int32Array.from(dist.subarray(s0, s1));
      from(s0, s1, (i) => i === b);
      let max = 0;
      for (let i = s0; i < s1; i++) max = Math.max(max, Math.min(da[i - s0], dist[i]));
      for (let i = s0; i < s1; i++) along[i] = max > 0 ? Math.min(da[i - s0], dist[i]) / max : 0;
      for (let i = s0; i < s1; i++) lockAt[i] = 0;
      continue;
    }
    let ok = roots === ROOTS.painted && painted ? from(s0, s1, (i) => painted[px[i]] === 1) >= 0 : false;
    if (!ok) {
      // The strand's own edge on the roots' side (Painted with nothing painted on it: the top).
      const side = roots === ROOTS.painted ? ROOTS.top : roots;
      across = side === ROOTS.top || side === ROOTS.bottom ? (i) => xs[i] : (i) => ys[i];
      const key = (i: number) => (side === ROOTS.top ? ys[i] : side === ROOTS.bottom ? -ys[i] : side === ROOTS.left ? xs[i] : -xs[i]);
      let lo = Infinity;
      for (let i = s0; i < s1; i++) lo = Math.min(lo, key(i));
      ok = from(s0, s1, (i) => key(i) === lo) >= 0;
    }
    let max = 0;
    for (let i = s0; i < s1; i++) max = Math.max(max, dist[i]);
    let lo = Infinity, hi = -Infinity;
    for (let i = s0; i < s1; i++) { lo = Math.min(lo, lockAt[i]); hi = Math.max(hi, lockAt[i]); }
    const mid = (lo + hi) / 2;
    // Narrow strands are one bundle; a broad head of hair keeps its roots'
    // spread, so locks across it move on their own timing.
    const width = Math.min(1, Math.max(0, (hi - lo - 8) / 12));
    for (let i = s0; i < s1; i++) along[i] = max > 0 ? Math.max(0, dist[i]) / max : 0;
    // A connected head of hair can fork into several flying locks even
    // when they all grow from one root. Follow cross-sections of geodesic
    // distance, carrying a lock identity through each fork. The new lock's
    // timing eases in over several pixels, so the attachment cannot tear.
    const section = new Int32Array(s1 - s0).fill(-1);
    const sections: { pixels: number[]; parents: Set<number>; children: Set<number>; target: number; offset: number }[] = [];
    for (let i = s0; i < s1; i++) {
      if (section[i - s0] >= 0) continue;
      const id = sections.length, pixels = [i];
      section[i - s0] = id;
      for (let head = 0; head < pixels.length; head++) {
        const a = pixels[head];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = xs[a] + dx, y = ys[a] + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const j = at[y * w + x];
          if (j < s0 || j >= s1 || dist[j] !== dist[i] || section[j - s0] >= 0) continue;
          section[j - s0] = id; pixels.push(j);
        }
      }
      sections.push({ pixels, parents: new Set(), children: new Set(), target: 0, offset: 0 });
    }
    for (let id = 0; id < sections.length; id++) for (const i of sections[id].pixels) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = xs[i] + dx, y = ys[i] + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const j = at[y * w + x];
        if (j < s0 || j >= s1 || dist[j] !== dist[i] - 1) continue;
        const parent = section[j - s0];
        sections[id].parents.add(parent); sections[parent].children.add(id);
      }
    }
    const ordered = sections.map((_, i) => i).sort((a, b) => dist[sections[a].pixels[0]] - dist[sections[b].pixels[0]]);
    for (const id of ordered) {
      const sec = sections[id];
      if (sec.parents.size) {
        for (const parent of sec.parents) { sec.target += sections[parent].target; sec.offset += sections[parent].offset; }
        sec.target /= sec.parents.size; sec.offset /= sec.parents.size;
        // Only durable forks get an accent: tiny isolated edge pixels do
        // not turn into new locks. Coordinate hashing keeps it seeded.
        const fork = [...sec.parents].some((p) => sections[p].children.size > 1);
        if (fork && (sec.children.size > 0 || sec.pixels.length > 2)) {
          const p = sec.pixels[0];
          sec.target += 24 * (hash(xs[p], ys[p], k) - 0.5);
        }
        sec.offset += (sec.target - sec.offset) * 0.22;
      }
      for (const i of sec.pixels) lockAt[i] = mid + (lockAt[i] - mid) * width + sec.offset;
    }
  }
  return [along, lockAt];
}

/** Smooth value noise along a line, -0.5..0.5. */
function noise1(x: number, seed: number, salt: number) {
  const i = Math.floor(x), f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i, seed, salt) * (1 - u) + hash(i + 1, seed, salt) * u - 0.5;
}

/**
 * A keyed angle at loop time `t`, turning the short way between keys
 * (350° to 10° passes through 0°, not 180°).
 */
function angleAt(keys: Key[], t: number) {
  const n = keys.length;
  if (n === 1) return keys[0].v;
  const u = wrap01(t);
  let i = n - 1;
  for (let k = 0; k < n; k++) {
    if (keys[k].t <= u) i = k;
    else break;
  }
  const a = keys[i], b = keys[(i + 1) % n];
  let span = b.t - a.t, into = u - a.t;
  if (span <= 0) span += 1;
  if (into < 0) into += 1;
  const d = ((((b.v - a.v) % 360) + 540) % 360) - 180;
  return a.v + d * ease(a.ease, Math.min(1, into / span));
}

/** Where in its cycle a zone's built-in gust starts (a drawn one starts at 0). */
export const gustLead = (seed: number) => hash(seed, 7, 1);

/**
 * One gust over a cycle (0..1 → push 0..1): a quick shove, a ruffled hold,
 * a slower settle that swings a little past rest, then a calm. Zero at both
 * ends of the cycle, so gusts of different strength join without a jump.
 */
export function gust(f: number, attack = 0.22, turn = 0.42, settle = 0.78, rest = 0.9) {
  const t = f - Math.floor(f);
  if (t < attack) { const u = t / attack; return 1 - (1 - u) ** 2.2; }
  if (t < turn) return 1 - 0.12 * Math.sin((Math.PI * (t - attack)) / (turn - attack));
  if (t < settle) { const u = (t - turn) / (settle - turn); return 1 - u * u * (3 - 2 * u) * 1.12; }
  if (t < rest) { const u = (t - settle) / (rest - settle); return -0.12 * (1 - u * u * (3 - 2 * u)); }
  return 0;
}

/** Flutter swings per gust cycle, and how many pixels of strand one swing spans. */
const RIPPLE = 4, RIPPLE_PX = 12;
/** How far past its parent's whole-pixel step a pixel must be to take its own. */
const STICK = 0.7;
let rx = new Float32Array(0), ry = new Float32Array(0), stick = new Float32Array(0);
const step = (d: number, t: number) => (d >= t ? 1 : d <= -t ? -1 : 0);

/**
 * Uneven swings, -1..1, repeating every `n` (even) knots: alternate sides,
 * each with its own seeded size, joined by smooth eases. Hand-drawn flutter
 * has big and small flaps; a sine has only one size.
 */
function swing(x: number, n: number, seed: number) {
  const i = Math.floor(x), f = x - i;
  const knot = (k: number) => {
    // The last gust swings like the first (as gusts do), so the opening
    // pace doesn't change with the loop length.
    let m = ((k % n) + n) % n;
    if (m >= n - RIPPLE) m -= n - RIPPLE;
    return (m & 1 ? -1 : 1) * (0.5 + 0.5 * hash(m, seed, 11));
  };
  const u = f * f * (3 - 2 * f);
  return knot(i) * (1 - u) + knot(i + 1) * u;
}

interface StrandShape { len: Float32Array; nx: Float32Array; ny: Float32Array; qx: Float32Array; qy: Float32Array; order: Int32Array; parent: Int32Array }
/**
 * A lock's own run of swings: each band of locks has its own sizes, eased
 * into its neighbours' across the hair so locks never tear apart.
 */
function lockSwing(x: number, n: number, seed: number, li: number) {
  const k = Math.floor(li), f = li - k, u = f * f * (3 - 2 * f);
  return swing(x, n, seed + k * 31) * (1 - u) + swing(x, n, seed + k * 31 + 31) * u;
}

interface WindStatic { key: string; li: Float64Array; lock: Float64Array; stick: Float32Array; reachK: Float64Array; lag: Float64Array; wgt: Float64Array }
const statics = new WeakMap<CompiledZone, WindStatic>();
/**
 * Per pixel, the parts of renderWind that only depend on the settings:
 * its lock, timing and reach, worked out once instead of every frame.
 */
function windStatic(c: CompiledZone, seed: number, vari: number, follow: number, stiff: number, trail: Float32Array) {
  const key = `${seed}|${vari}|${follow}|${stiff}|${trail.join(",")}`;
  let r = statics.get(c);
  if (r && r.key === key) return r;
  const along = c.wa!, lockAt = c.wb!, { piece } = c;
  const n = c.px.length;
  r = { key, li: new Float64Array(n), lock: new Float64Array(n), stick: new Float32Array(n), reachK: new Float64Array(n), lag: new Float64Array(n), wgt: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    const s = along[i];
    if (s <= 0) continue;
    const li = lockAt[i] / 14 + piece[i] * 1009;
    const lock = noise1(li, seed, 1);
    r.li[i] = li;
    r.lock[i] = lock;
    r.stick[i] = STICK + 0.3 * noise1(li * 1.7 + 0.5, seed, 5) + 0.12 * (s - 0.5);
    r.reachK[i] = 1 + vari * 0.7 * noise1(li, seed, 2);
    r.lag[i] = follow * trail[piece[i]] * s + vari * 0.5 * lock;
    r.wgt[i] = Math.pow(s, stiff);
  }
  statics.set(c, r);
  return r;
}

const shapes = new WeakMap<CompiledZone, StrandShape>();
/**
 * Per strand: its length in pixels, and the direction across it (from the
 * roots' half to the ends' half, turned a quarter). Cached per compile; the
 * roots option is structural, so it can't change under the cache. Also
 * each pixel's neighbour one step nearer the roots, and the pixels in
 * order from the roots out.
 */
function strandShape(c: CompiledZone, ends: boolean) {
  let r = shapes.get(c);
  if (r) return r;
  const k = c.pieceCount, along = c.wa!;
  const x0 = new Float32Array(k).fill(Infinity), x1 = new Float32Array(k).fill(-Infinity);
  const y0 = new Float32Array(k).fill(Infinity), y1 = new Float32Array(k).fill(-Infinity);
  const sum = new Float64Array(k * 6);
  for (let i = 0; i < c.px.length; i++) {
    const p = c.piece[i], x = c.xs[i], y = c.ys[i];
    x0[p] = Math.min(x0[p], x); x1[p] = Math.max(x1[p], x); y0[p] = Math.min(y0[p], y); y1[p] = Math.max(y1[p], y);
    const o = p * 6 + (along[i] < 0.5 ? 0 : 3);
    sum[o] += x; sum[o + 1] += y; sum[o + 2]++;
  }
  const n = c.px.length;
  const order = new Int32Array(n), parent = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => along[a] - along[b]);
  const W = Math.max(...c.xs) + 2;
  const at = new Map<number, number>();
  for (let i = 0; i < n; i++) at.set(c.ys[i] * W + c.xs[i], i);
  for (let i = 0; i < n; i++) {
    let best = -1, bestA = along[i];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = at.get((c.ys[i] + dy) * W + c.xs[i] + dx);
      if (j === undefined || c.piece[j] !== c.piece[i]) continue;
      // Prefer a straight neighbour on ties: it is the strand, a diagonal may be its neighbour.
      const a = along[j] + (dx && dy ? 1e-6 : 0);
      if (a < bestA) { best = j; bestA = a; }
    }
    parent[i] = best;
  }
  r = { len: new Float32Array(k), nx: new Float32Array(k), ny: new Float32Array(k), qx: new Float32Array(0), qy: new Float32Array(0), order, parent };
  for (let p = 0; p < k; p++) {
    r.len[p] = Math.max(1, x1[p] - x0[p], y1[p] - y0[p]);
    const o = p * 6;
    let dx = 0, dy = 1;
    if (sum[o + 2] && sum[o + 5]) {
      dx = sum[o + 3] / sum[o + 5] - sum[o] / sum[o + 2];
      dy = sum[o + 4] / sum[o + 5] - sum[o + 1] / sum[o + 2];
    }
    const l = Math.hypot(dx, dy) || 1;
    // Tied at both ends, the halves are ends and middle: that already points across.
    r.nx[p] = ends ? dx / l : -dy / l; r.ny[p] = ends ? dy / l : dx / l;
  }
  // Across each pixel's own stretch of strand (a curl flaps across its own
  // curve): the way from a few pixels back toward the roots, turned a
  // quarter, leaning on the whole strand's direction so it never jitters.
  const qx = new Float32Array(n), qy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let a = i, steps = 0;
    while (steps < 6 && parent[a] >= 0) { a = parent[a]; steps++; }
    const p = c.piece[i];
    let x = r.nx[p], y = r.ny[p];
    if (!ends && steps >= 3) {
      const dx = c.xs[i] - c.xs[a], dy = c.ys[i] - c.ys[a], l = Math.hypot(dx, dy) || 1;
      let lx = -dy / l, ly = dx / l;
      if (lx * x + ly * y < 0) { lx = -lx; ly = -ly; }
      x = 0.4 * x + 0.6 * lx; y = 0.4 * y + 0.6 * ly;
      const m = Math.hypot(x, y) || 1;
      x /= m; y /= m;
    }
    qx[i] = x; qy[i] = y;
  }
  r.qx = qx; r.qy = qy;
  shapes.set(c, r);
  return r;
}

export function renderWind(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  const along = c.wa, lockAt = c.wb;
  if (!along || !lockAt || !c.px.length) return;
  const def = getBehaviour("wind");
  const P = (id: string) => param(z.params, def, id);
  const amp = P("strength");
  const cyc = cycles(P("speed"));
  const gusts = P("gusts");
  const flutter = P("flutter");
  const follow = P("follow");
  const vari = P("variation");
  const stiff = P("stiffness");
  const delay = P("delay");
  const track = zoneTracks(z).direction;
  const keys = track ? sortKeys(track) : null;
  const fixed = (P("direction") * Math.PI) / 180;
  const wave = waveField(img, z, c, ph);
  // Gust socket (sockets.ts): one gust drawn by hand, calm 0 to full push 1.
  const drawn = plug(z, "@shape", img, c, 1 / cyc);
  const pl: Place = { x: 0, y: 0, r: 0, p: -1 };
  const { px, piece } = c;
  const n = px.length;
  scratch(n);
  if (rx.length < n) { rx = new Float32Array(n); ry = new Float32Array(n); stick = new Float32Array(n); }
  const seed = z.seed;
  const lead = gustLead(seed);
  const shape = strandShape(c, P("roots") === ROOTS.ends);
  const lenPx = shape.len;
  // A short strand bends in one curve; only a long one has room for an S.
  const knotPx = lenPx.map((l) => Math.max(2 * RIPPLE_PX, 6 * RIPPLE_PX - 2 * l));
  // A short strand has no room to trail: its end follows almost at once.
  const trail = lenPx.map((l) => Math.min(1, Math.max(0.1, (l - 6) / 42)));
  // A swing reaches about a pixel at the default Flutter, whatever the Blow.
  const ripple = flutter * 2.4;
  // What doesn't change from frame to frame, per pixel.
  const st = windStatic(c, seed, vari, follow, stiff, trail);
  const fixedA = Math.cos(fixed), fixedB = -Math.sin(fixed);
  for (let i = 0; i < n; i++) {
    scol[i] = img.data[px[i]];
    const s = along[i];
    if (s <= 0) { rx[i] = 0; ry[i] = 0; continue; }
    // The lock: every pixel grown from the same few roots (about 4 px of
    // them) moves as one bundle, with its own timing and reach.
    const li = st.li[i];
    const lock = st.lock[i];
    // Each lock takes its whole-pixel steps at its own moment, and further
    // out a little later, so a step runs down the lock: a broad mass of hair
    // otherwise crosses half a pixel all at once and jumps as a slab.
    stick[i] = st.stick[i];
    const reachK = st.reachK[i];
    const lx = li;
    const cell = wave ? wave.cell[i] : -1;
    const lag = st.lag[i] + (wave ? wave.lag[cell] : 0);
    const env = wave ? wave.env[cell] : 1;
    const u = cyc * ph + delay + lead - lag;
    // The first/last gust share a phrase across the seam. Extra gusts in
    // longer loops get their own attack, hold and recovery; the opening
    // phrase keeps its pace when a user changes the loop length.
    const eventIndex = ((Math.floor(u) % cyc) + cyc) % cyc;
    const event = eventIndex === cyc - 1 ? 0 : eventIndex;
    let push: number;
    if (drawn) {
      pl.x = c.xs[i]; pl.y = c.ys[i]; pl.r = c.pieceRand[piece[i] * 3]; pl.p = px[i];
      // A gust drawn by hand is the push itself (it takes over from Gusts), on the loop's own clock.
      push = drawn(u - lead, pl);
    } else {
      const n3 = noise1(lx + event * 17, seed, 3);
      const accent = vari * n3;
      const attack = 0.22 + 0.12 * accent;
      const turn = 0.42 + 0.16 * accent;
      const settle = 0.78 + 0.12 * vari * noise1(lx + event * 17, seed, 4);
      const rest = Math.min(0.97, settle + 0.12);
      // The drawn art is the calm pose: a steady wind holds the strands a little out, gusts push further.
      push = 0.6 * (1 - gusts) + gusts * (gust(u, attack, turn, settle, rest) * (1 - 0.35 * gusts * vari * (n3 + 0.5)));
    }
    const reach = amp * env * reachK;
    let ax = fixedA, ay = fixedB;
    if (keys) {
      const a = (angleAt(keys, ph - lag / cyc) * Math.PI) / 180;
      ax = Math.cos(a); ay = -Math.sin(a);
    }
    // Flutter: swings that run down the strand, across it, one after
    // another. Each swing has its own size and length (baked in per lock,
    // repeating with the loop), so it reads drawn rather than a sine.
    const fl = env * ripple * (0.7 + 0.3 * Math.abs(push)) *
      lockSwing(RIPPLE * (u + vari * 0.35 * lock) - lenPx[piece[i]] * s / knotPx[piece[i]], RIPPLE * cyc, seed, li);
    const wgt = st.wgt[i];
    // Across the strand: hanging hair ripples sideways, streaming hair up and down.
    const qx = shape.qx[i], qy = shape.qy[i];
    rx[i] = wgt * (reach * ax * push + qx * fl);
    ry[i] = wgt * (reach * ay * push + qy * fl);
  }
  // Whole pixels, from the roots out: a pixel keeps its parent's step until
  // it is clearly past it. Plain rounding flips single pixels back and forth
  // where the bend is near half a pixel, which reads as a kink in a thin
  // strand; this way a bend is a clean staircase. At most one pixel per
  // pixel of strand, so a strand bent hard stays joined; it catches up further out.
  for (let o = 0; o < n; o++) {
    const i = shape.order[o], p = shape.parent[i];
    if (p < 0 || along[i] <= 0) { sdx[i] = Math.round(rx[i]); sdy[i] = Math.round(ry[i]); continue; }
    sdx[i] = sdx[p] + step(rx[i] - sdx[p], stick[i]);
    sdy[i] = sdy[p] + step(ry[i] - sdy[p], stick[i]);
  }
  // Where hair bunches up, the part further along lies on top, so a lock
  // folds over itself in whole stripes instead of a speckle of both.
  paste(img, c, out, null, along);
  // Keep a drawn line connected when a bend pulls its neighbours apart.
  // The mesh fills surfaces; these links retain one-pixel highlights and
  // diagonal strings using only the colour already shared by their ends.
  const at = indexMap(img, c);
  if (landed.length < out.length) landed = new Uint8Array(out.length);
  landed.fill(0, 0, out.length);
  for (let i = 0; i < n; i++) {
    const x = c.xs[i] + sdx[i], y = c.ys[i] + sdy[i];
    if (x >= 0 && y >= 0 && x < img.w && y < img.h) landed[y * img.w + x] = 1;
  }
  for (let i = 0; i < n; i++) {
    const x = c.xs[i], y = c.ys[i];
    for (const [dx, dy] of LINKS) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= img.w || Y >= img.h) continue;
      const j = at[Y * img.w + X];
      if (j < 0 || piece[j] !== piece[i] || scol[i] !== scol[j]) continue;
      // Diagonal links belong only to a thin filament, not a filled square.
      if (dx && dy && (at[y * img.w + X] >= 0 || at[Y * img.w + x] >= 0)) continue;
      const ax = x + sdx[i], ay = y + sdy[i];
      const bx = X + sdx[j], by = Y + sdy[j];
      const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      for (let k = 1; k < steps; k++) {
        const tx = Math.round(ax + (bx - ax) * k / steps), ty = Math.round(ay + (by - ay) * k / steps);
        if (tx < 0 || ty < 0 || tx >= img.w || ty >= img.h) continue;
        const q = ty * img.w + tx;
        // Connections fill openings; they must never paint over an actual
        // landed pixel (a dark neighbouring link could erase a highlight).
        if (landed[q] === 1 || (landed[q] === 2 && luma(out[q]) >= luma(scol[i]))) continue;
        out[q] = scol[i];
        landed[q] = 2;
      }
    }
  }
}
