import { getBehaviour, param } from "./behaviours";
import type { CompiledZone } from "./compile";
import type { PixelImage, Zone } from "./types";
import { A, clamp, luma, pictureOf, sameAsStamp, stampOf, type PictureStamp } from "./util";
import { plug, plugDepends, plugsKey, plugsReadPicture, zoneCycles } from "./sockets";

/**
 * Wave: instead of moving rigidly, a piece is cut into thin slices and the
 * behaviour's own motion reaches each slice a little later than the one
 * before. The motion rolls through the piece (a leaf whose tip follows its
 * stem, a sign that trails behind its hinge), yet every slice still only
 * moves by whole pixels and the cuts between slices stay where they are.
 *
 * It's the same idea as Breathe's Flow, for every behaviour: any motion that
 * is a function of time can be delayed per slice.
 */
export interface WaveSettings {
  /** Lag from one end of a piece to the other, in cycles of its motion. */
  amount: number;
  /** Slices are rings around the piece's centre instead of bands. */
  outward: boolean;
  /**
   * Slices follow each connected shape from its root along its own path
   * (`CompiledZone.stem`), and the lag runs on from piece to piece: one vine
   * moves as one thing.
   */
  stem: boolean;
  /** Direction the wave travels, degrees (0 = right, 90 = up). */
  dir: number;
  /** The slice where the wave starts doesn't move; the motion grows from there. */
  held: boolean;
  /** Slice thickness in pixels. */
  band: number;
}

/** The zone's wave settings, or null when it moves rigidly. */
export function waveSettings(z: Zone): WaveSettings | null {
  const def = getBehaviour(z.behaviour);
  if (!def.params.some((p) => p.id === "wave")) return null;
  const P = (id: string) => param(z.params, def, id);
  const amount = P("wave");
  if (!(amount > 0)) return null;
  if (z.behaviour === "clouds" && P("mode") === 1) return null;
  return {
    amount,
    outward: P("waveFrom") === 1,
    stem: P("waveFrom") === 2,
    dir: P("waveDir"),
    held: P("waveHold") === 1,
    band: Math.max(1, Math.round(P("waveBand"))),
  };
}

/** A piece never has more slices than this; bigger pieces get thicker ones. */
const MAX_BANDS = 64;

/** Where the slices of one piece lie. */
export interface WaveGeom {
  /** Travel direction and the position of the first slice along it (bands). */
  dx: number;
  dy: number;
  a0: number;
  /**
   * Rings: the cell (see WaveField) of every image pixel, -1 outside the
   * zone, and the number of this piece's first cell. Null for bands.
   */
  cellAt: Int32Array | null;
  first: number;
  w: number;
  /** Slice thickness in pixels, and how many there are. */
  thick: number;
  bands: number;
  /** Per slice: delay in cycles and size of the motion (0..1). */
  lag: Float32Array;
  env: Float32Array;
}

/**
 * The slice a position falls into. Positions outside the piece count as its
 * nearest end (bands) or its rim (rings).
 */
export function bandAt(g: WaveGeom, x: number, y: number) {
  if (g.cellAt) {
    const b = g.cellAt[y * g.w + x] - g.first;
    return b >= 0 && b < g.bands ? b : g.bands - 1;
  }
  // (Rounded like the pieces' own pixels were, so slices cut cleanly.)
  return clamp(Math.floor((Math.fround(x * g.dx + y * g.dy) - g.a0) / g.thick), 0, g.bands - 1);
}

/** Every piece's slices; slices of all pieces are numbered through as "cells". */
export interface WaveField {
  geom: WaveGeom[];
  count: number;
  /** Cell per draw pixel. */
  cell: Int32Array;
  cellPiece: Int32Array;
  lag: Float32Array;
  env: Float32Array;
  /** A plugged Reach that changes over time: read per slice each frame (see atMoment). */
  reachAt?: { fn: (t: number, pl: { x: number; y: number; r: number; p: number }) => number; cx: Float32Array; cy: Float32Array; cr: Float32Array; base: Float32Array; cyc: number };
}

const fields = new WeakMap<CompiledZone, { key: string; field: WaveField | null; from: PictureStamp | null }>();

/**
 * The zone's slices for its current wave settings, or null when the wave is
 * off. Timing and Reach plugged into the zone's sockets (sockets.ts) add to
 * each slice's delay and scale its motion; a Reach that changes over time is
 * worked out for the moment `ph`, each slice at its own (delayed) moment.
 */
export function waveField(img: PixelImage, z: Zone, c: CompiledZone, ph?: number): WaveField | null {
  const timing = plugDepends(z, "@timing");
  const reach = plugDepends(z, "@reach");
  const own = waveSettings(z);
  const s = own ?? (timing || reach ? stillWave(z) : null);
  if (!s || c.pieceCount === 0) return null;
  const plugs = timing || reach ? plugsKey(z) : "";
  const key = `${s.amount}|${s.outward}|${s.stem}|${s.dir}|${s.held}|${s.band}|${plugs}`;
  const hit = fields.get(c);
  // Brightness and Edge nodes read the picture: their results follow it.
  const picture = pictureOf(img);
  let field: WaveField | null;
  if (hit && hit.key === key && (!hit.from || sameAsStamp(picture, hit.from))) field = hit.field;
  else {
    field = s.stem && c.stem && c.stemSpan ? stemField(img, c, c.stem, c.stemSpan, s) : sliceField(img, c, s);
    if (plugs) field = withPlugs(img, z, c, field);
    // Wave off and the plugs changing nothing (a flat Timing, a full Reach):
    // no slices, so the zone moves exactly as it does with nothing plugged in.
    if (!own && !field.reachAt && field.lag.every((v) => v === 0) && field.env.every((v) => v === 1)) field = null;
    fields.set(c, { key, field, from: plugsReadPicture(z, "@timing", "@reach") ? stampOf(picture) : null });
  }
  if (!field) return null;
  return ph !== undefined && field.reachAt ? atMoment(z, field, ph) : field;
}

/** Wave settings for a zone whose wave is off but whose Timing or Reach is plugged: slices that start out in step. */
function stillWave(z: Zone): WaveSettings | null {
  const def = getBehaviour(z.behaviour);
  if (!def.params.some((p) => p.id === "wave")) return null;
  if (z.behaviour === "clouds" && param(z.params, def, "mode") === 1) return null;
  const P = (id: string) => param(z.params, def, id);
  return { amount: 0, outward: P("waveFrom") === 1, stem: P("waveFrom") === 2, dir: P("waveDir"), held: false, band: Math.max(1, Math.round(P("waveBand"))) };
}

/**
 * Timing and a Reach that doesn't change over time, averaged over each
 * slice's pixels; a Reach that does is kept to be read each frame.
 */
function withPlugs(img: PixelImage, z: Zone, c: CompiledZone, f: WaveField): WaveField {
  const timing = plug(z, "@timing", img, c);
  const reach = plug(z, "@reach", img, c);
  const moving = !!plugDepends(z, "@reach")?.time;
  const n = f.count;
  const cx = new Float32Array(n), cy = new Float32Array(n), cr = new Float32Array(n);
  const count = new Int32Array(n);
  const tsum = new Float64Array(n), rsum = new Float64Array(n);
  const pl = { x: 0, y: 0, r: 0, p: 0 };
  for (let i = 0; i < f.cell.length; i++) {
    const k = f.cell[i];
    pl.x = c.xs[i]; pl.y = c.ys[i]; pl.r = c.pieceRand[c.piece[i] * 3] ?? 0.5; pl.p = c.px[i];
    cx[k] += pl.x; cy[k] += pl.y; cr[k] = pl.r;
    count[k]++;
    if (timing) tsum[k] += timing(0, pl);
    if (reach && !moving) rsum[k] += reach(0, pl);
  }
  const lag = f.lag.slice(), env = f.env.slice();
  for (let k = 0; k < n; k++) {
    if (!count[k]) continue;
    cx[k] /= count[k]; cy[k] /= count[k];
    lag[k] += tsum[k] / count[k];
    if (reach && !moving) env[k] *= Math.max(0, rsum[k] / count[k]);
  }
  const out: WaveField = { ...f, lag, env, geom: regeom(f.geom, lag, env) };
  if (reach && moving) out.reachAt = { fn: reach, cx, cy, cr, base: env, cyc: zoneCycles(z) };
  return out;
}

/** Per-piece views onto new lag and env arrays. */
const regeom = (geom: WaveGeom[], lag: Float32Array, env: Float32Array) =>
  geom.map((g) => ({ ...g, lag: lag.subarray(g.first, g.first + g.bands), env: env.subarray(g.first, g.first + g.bands) }));

/** The last frame's Reach, per field (a zone asks several times a frame). */
const moments = new WeakMap<WaveField, { ph: number; field: WaveField }>();

/** The field with Reach read at moment `ph`: each slice at its own delayed moment. */
function atMoment(z: Zone, f: WaveField, ph: number): WaveField {
  const hit = moments.get(f);
  if (hit && hit.ph === ph) return hit.field;
  const r = f.reachAt!;
  const env = new Float32Array(f.count);
  const pl = { x: 0, y: 0, r: 0, p: -1 };
  for (let k = 0; k < f.count; k++) {
    pl.x = r.cx[k]; pl.y = r.cy[k]; pl.r = r.cr[k];
    env[k] = r.base[k] * Math.max(0, r.fn(ph - f.lag[k] / r.cyc, pl));
  }
  const field: WaveField = { ...f, env, geom: regeom(f.geom, f.lag, env) };
  moments.set(f, { ph, field });
  void z;
  return field;
}

/**
 * Timing and Reach per piece, for a zone whose pieces move without slices
 * (Grass, Each blade): each piece at its middle; Reach read at moment `ph`.
 * Null when neither is plugged in.
 */
export function pieceField(img: PixelImage, z: Zone, c: CompiledZone, ph: number): { lag: Float32Array; env: Float32Array } | null {
  const tDep = plugDepends(z, "@timing"), rDep = plugDepends(z, "@reach");
  if (!tDep && !rDep) return null;
  const key = plugsKey(z);
  const picture = pictureOf(img);
  let base = pieceBase.get(c);
  if (!base || base.key !== key || (base.from && !sameAsStamp(picture, base.from))) {
    const timing = plug(z, "@timing", img, c);
    const n = c.pieceCount;
    const lag = new Float32Array(n), count = new Int32Array(n);
    const pl = { x: 0, y: 0, r: 0, p: 0 };
    if (timing) {
      for (let i = 0; i < c.px.length; i++) {
        const k = c.piece[i];
        pl.x = c.xs[i]; pl.y = c.ys[i]; pl.r = c.pieceRand[k * 3] ?? 0.5; pl.p = c.px[i];
        lag[k] += timing(0, pl);
        count[k]++;
      }
      for (let k = 0; k < n; k++) if (count[k]) lag[k] /= count[k];
    }
    base = { key, lag, from: plugsReadPicture(z, "@timing", "@reach") ? stampOf(picture) : null };
    pieceBase.set(c, base);
  }
  const reach = plug(z, "@reach", img, c);
  const env = new Float32Array(c.pieceCount).fill(1);
  if (reach) {
    const cyc = zoneCycles(z);
    const pl = { x: 0, y: 0, r: 0, p: -1 };
    for (let k = 0; k < c.pieceCount; k++) {
      pl.x = c.pieceCx[k]; pl.y = c.pieceCy[k]; pl.r = c.pieceRand[k * 3] ?? 0.5;
      env[k] = Math.max(0, reach(ph - base.lag[k] / cyc, pl));
    }
  }
  return { lag: base.lag, env };
}
const pieceBase = new WeakMap<CompiledZone, { key: string; lag: Float32Array; from: PictureStamp | null }>();

/** Slices across each piece: bands toward the wave's direction, or rings. */
function sliceField(img: PixelImage, c: CompiledZone, s: WaveSettings): WaveField {
  const { w, h } = img;
  const { xs, ys, piece } = c;
  const n = c.pieceCount;
  const rad = (s.dir * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = -Math.sin(rad);
  // Where each pixel sits in its piece, in pixels. Bands: distance along the
  // travel direction from where the wave starts. Rings: how deep inside the
  // piece, following its shape (0 on its edge), so the rim with its outline
  // is always one ring.
  const pos = new Float32Array(xs.length);
  const span = new Float32Array(n).fill(1);
  const start = new Float32Array(n);
  if (s.outward) {
    const at = indexMap(img, c);
    const depth = new Int32Array(xs.length);
    let front: number[] = [];
    for (let i = 0; i < xs.length; i++) {
      const p = c.px[i];
      const mine = (ok: boolean, q: number) => ok && at[q] >= 0 && piece[at[q]] === piece[i];
      if (!(mine(xs[i] > 0, p - 1) && mine(xs[i] < w - 1, p + 1) && mine(ys[i] > 0, p - w) && mine(ys[i] < h - 1, p + w))) {
        depth[i] = 1;
        front.push(i);
      }
    }
    for (let d = 2; front.length; d++) {
      const next: number[] = [];
      for (const i of front) {
        const p = c.px[i];
        for (const q of [xs[i] > 0 ? p - 1 : -1, xs[i] < w - 1 ? p + 1 : -1, p - w, p + w]) {
          const j = q >= 0 && q < w * h ? at[q] : -1;
          if (j >= 0 && !depth[j] && piece[j] === piece[i]) { depth[j] = d; next.push(j); }
        }
      }
      front = next;
    }
    for (let i = 0; i < xs.length; i++) {
      pos[i] = depth[i] - 1;
      span[piece[i]] = Math.max(span[piece[i]], depth[i]);
    }
  } else {
    const lo = new Float32Array(n).fill(Infinity);
    const hi = new Float32Array(n).fill(-Infinity);
    for (let i = 0; i < xs.length; i++) {
      pos[i] = xs[i] * dx + ys[i] * dy;
      lo[piece[i]] = Math.min(lo[piece[i]], pos[i]);
      hi[piece[i]] = Math.max(hi[piece[i]], pos[i]);
    }
    for (let i = 0; i < xs.length; i++) pos[i] -= lo[piece[i]];
    for (let k = 0; k < n; k++) if (hi[k] >= lo[k]) { span[k] = hi[k] - lo[k] + 1; start[k] = lo[k]; }
  }

  const cellAt = s.outward ? new Int32Array(w * h).fill(-1) : null;
  const geom: WaveGeom[] = [];
  let count = 0;
  for (let k = 0; k < n; k++) {
    const thick = Math.max(s.band, span[k] / MAX_BANDS);
    const bands = Math.max(1, Math.ceil(span[k] / thick));
    const lag = new Float32Array(bands);
    const env = new Float32Array(bands);
    for (let b = 0; b < bands; b++) {
      // Centred on the middle slice, so the piece as a whole keeps its timing.
      lag[b] = s.amount * ((b + 0.5) / bands - 0.5);
      // Held: still at the start, most of the piece close to its full motion.
      env[b] = s.held ? (bands === 1 ? 1 : Math.pow(b / (bands - 1), 0.6)) : 1;
    }
    geom.push({ dx, dy, a0: start[k], cellAt, first: count, w, thick, bands, lag, env });
    count += bands;
  }
  const cell = new Int32Array(xs.length);
  for (let i = 0; i < xs.length; i++) {
    const g = geom[piece[i]];
    const b = clamp(Math.floor(pos[i] / g.thick), 0, g.bands - 1);
    // Rings are numbered from the core outward, as the wave travels.
    cell[i] = g.first + (s.outward ? g.bands - 1 - b : b);
    if (cellAt) cellAt[c.px[i]] = cell[i];
  }
  const cellPiece = new Int32Array(count);
  const lag = new Float32Array(count);
  const env = new Float32Array(count);
  for (let k = 0; k < n; k++) {
    cellPiece.fill(k, geom[k].first, geom[k].first + geom[k].bands);
    lag.set(geom[k].lag, geom[k].first);
    env.set(geom[k].env, geom[k].first);
  }
  return { geom, count, cell, cellPiece, lag, env };
}

/**
 * Along the stem: each piece is sliced by how far along its shape it is,
 * and the lag counts from the shape's root, not the piece's: the slices of
 * the next piece along a vine carry on where this one's end. 100% is one
 * whole wave from the root to the farthest tip.
 */
function stemField(img: PixelImage, c: CompiledZone, stem: Float32Array, span: Float32Array, s: WaveSettings): WaveField {
  const { w, h } = img;
  const { piece } = c;
  const n = c.pieceCount;
  const lo = new Float32Array(n).fill(Infinity);
  const hi = new Float32Array(n).fill(-Infinity);
  const len = new Float32Array(n).fill(1);
  for (let i = 0; i < stem.length; i++) {
    const k = piece[i];
    lo[k] = Math.min(lo[k], stem[i]);
    hi[k] = Math.max(hi[k], stem[i]);
    len[k] = Math.max(len[k], span[i]);
  }
  const cellAt = new Int32Array(w * h).fill(-1);
  const geom: WaveGeom[] = [];
  let count = 0;
  for (let k = 0; k < n; k++) {
    const extent = hi[k] >= lo[k] ? hi[k] - lo[k] + 1 : 1;
    const thick = Math.max(s.band, extent / MAX_BANDS);
    const bands = Math.max(1, Math.ceil(extent / thick));
    const lag = new Float32Array(bands);
    const env = new Float32Array(bands);
    for (let b = 0; b < bands; b++) {
      const along = Math.min(1, (lo[k] + (b + 0.5) * thick) / len[k]);
      // Centred on the middle of the shape, so it keeps its timing.
      lag[b] = s.amount * (along - 0.5);
      env[b] = s.held ? Math.pow(along, 0.6) : 1;
    }
    geom.push({ dx: 0, dy: 0, a0: 0, cellAt, first: count, w, thick, bands, lag, env });
    count += bands;
  }
  const cell = new Int32Array(stem.length);
  for (let i = 0; i < stem.length; i++) {
    const k = piece[i];
    const g = geom[k];
    cell[i] = g.first + clamp(Math.floor((stem[i] - lo[k]) / g.thick), 0, g.bands - 1);
    cellAt[c.px[i]] = cell[i];
  }
  const cellPiece = new Int32Array(count);
  const lag = new Float32Array(count);
  const env = new Float32Array(count);
  for (let k = 0; k < n; k++) {
    cellPiece.fill(k, geom[k].first, geom[k].first + geom[k].bands);
    lag.set(geom[k].lag, geom[k].first);
    env.set(geom[k].env, geom[k].first);
  }
  return { geom, count, cell, cellPiece, lag, env };
}

const indexMaps = new WeakMap<CompiledZone, Int32Array>();
/** Image pixel → index into the zone's draw pixels, or -1. */
export function indexMap(img: PixelImage, c: CompiledZone) {
  let m = indexMaps.get(c);
  if (!m) {
    m = new Int32Array(img.w * img.h).fill(-1);
    for (let i = 0; i < c.px.length; i++) m[c.px[i]] = i;
    indexMaps.set(c, m);
  }
  return m;
}

const meshes = new WeakMap<CompiledZone, { w: number; r: Int32Array; d: Int32Array; rd: Int32Array; dl: Int32Array }>();
/**
 * Per draw pixel, its neighbours in the same piece (-1: none): right, down,
 * down-right, and down-left when its left neighbour is missing (with a
 * down neighbour). The mesh paste fills; it never changes between frames.
 */
function meshOf(img: PixelImage, c: CompiledZone) {
  const { w, h } = img;
  let m = meshes.get(c);
  if (m && m.w === w) return m;
  const at = indexMap(img, c);
  const { px, xs, ys, piece } = c;
  const n = px.length;
  m = { w, r: new Int32Array(n), d: new Int32Array(n), rd: new Int32Array(n), dl: new Int32Array(n) };
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    const mate = (ok: boolean, q: number) => (ok && at[q] >= 0 && piece[at[q]] === piece[i] ? at[q] : -1);
    m.r[i] = mate(x < w - 1, px[i] + 1);
    m.d[i] = mate(y < h - 1, px[i] + w);
    m.rd[i] = mate(x < w - 1 && y < h - 1, px[i] + w + 1);
    m.dl[i] = m.d[i] >= 0 && mate(x > 0, px[i] - 1) < 0 ? mate(x > 0, px[i] + w - 1) : -1;
  }
  meshes.set(c, m);
  return m;
}

// Scratch: where each draw pixel goes this frame and in which colour.
export let sdx = new Int16Array(0);
export let sdy = new Int16Array(0);
export let scol = new Uint32Array(0);
export function scratch(n: number) {
  if (sdx.length < n) {
    sdx = new Int16Array(n);
    sdy = new Int16Array(n);
    scol = new Uint32Array(n);
  }
}

// Which paste (one per piece per frame) last put a pixel of its own where.
let owner = new Int32Array(0);
/** Which draw pixel was pasted last at each spot (when pasting with `front`). */
let top = new Int32Array(0);
let pasteId = 0;

/**
 * Paste the zone's pixels at their offsets (sdx, sdy, scol), piece by piece
 * in draw order. Where neighbouring pixels of a piece move apart, the
 * opening is closed with the colours beside it, the way a row is doubled at
 * a seam when stretching by hand. So slices moving at different times never
 * tear a piece open, whatever lies behind it. Where they move together and
 * two pixels land on the same spot, the darker one stays, which keeps
 * outlines from being swallowed; or, given `front` (per draw pixel), the
 * one in front: strands lying over each other instead of a speckle of both.
 */
export function paste(img: PixelImage, c: CompiledZone, out: Uint32Array, clip: Uint8Array | null, front: Float32Array | null = null) {
  const { w, h } = img;
  const { px, xs, ys, piece } = c;
  const mesh = meshOf(img, c);
  const n = px.length;
  if (owner.length < w * h) owner = new Int32Array(w * h);
  if (front && top.length < w * h) top = new Int32Array(w * h);
  // Close one spot with the colour of the nearest of the given pixels. When
  // it's a tie the lighter one: an outline is never doubled.
  const fill = (X: number, Y: number, a: number, b: number, c = -1) => {
    if (X < 0 || Y < 0 || X >= w || Y >= h) return;
    if (clip && !clip[Y * w + X]) return;
    let best = -1, bestD = Infinity;
    for (let j = 0; j < 3; j++) {
      const k = j === 0 ? a : j === 1 ? b : c;
      if (k < 0) break;
      const dist = Math.abs(X - xs[k] - sdx[k]) + Math.abs(Y - ys[k] - sdy[k]);
      if (dist < bestD || (dist === bestD && luma(scol[k]) > luma(scol[best]))) { bestD = dist; best = k; }
    }
    if (bestD > 0) out[Y * w + X] = scol[best];
  };
  // Fill the triangle between three neighbouring pixels (clockwise on
  // screen) where they've been pulled apart. One that got turned inside out
  // (slices pushed past each other) covers nothing.
  const triangle = (a: number, b: number, c: number) => {
    if (sdx[a] === sdx[b] && sdx[a] === sdx[c] && sdy[a] === sdy[b] && sdy[a] === sdy[c]) return;
    const ax = xs[a] + sdx[a], ay = ys[a] + sdy[a];
    const bx = xs[b] + sdx[b], by = ys[b] + sdy[b];
    const cx = xs[c] + sdx[c], cy = ys[c] + sdy[c];
    if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) < 0) return;
    const X1 = Math.max(ax, bx, cx), Y1 = Math.max(ay, by, cy);
    for (let Y = Math.min(ay, by, cy); Y <= Y1; Y++) {
      for (let X = Math.min(ax, bx, cx); X <= X1; X++) {
        if ((bx - ax) * (Y - ay) - (by - ay) * (X - ax) < 0) continue;
        if ((cx - bx) * (Y - by) - (cy - by) * (X - bx) < 0) continue;
        if ((ax - cx) * (Y - cy) - (ay - cy) * (X - cx) < 0) continue;
        fill(X, Y, a, b, c);
      }
    }
  };
  let s0 = 0;
  while (s0 < n) {
    const id = ++pasteId;
    let s1 = s0 + 1;
    while (s1 < n && piece[s1] === piece[s0]) s1++;
    // 1. Openings. The piece is a mesh of its pixels: every square of four
    //    neighbours that got pulled out of shape is filled in again, and so
    //    is the gap between two neighbours along a one-pixel strand.
    for (let i = s0; i < s1; i++) {
      const x = xs[i], y = ys[i];
      const r = mesh.r[i], d = mesh.d[i], rd = mesh.rd[i], dl = mesh.dl[i];
      // Neighbours that moved with this pixel open nothing (the fills and
      // triangles below would all draw nothing).
      const ox = sdx[i], oy = sdy[i];
      if ((r < 0 || (sdx[r] === ox && sdy[r] === oy)) && (d < 0 || (sdx[d] === ox && sdy[d] === oy)) &&
        (rd < 0 || (sdx[rd] === ox && sdy[rd] === oy)) && (dl < 0 || (sdx[dl] === ox && sdy[dl] === oy))) continue;
      if (r >= 0 && sdy[r] === sdy[i]) for (let m = sdx[r] - sdx[i]; m > 0; m--) fill(x + sdx[i] + m, y + sdy[i], i, r);
      if (d >= 0 && sdx[d] === sdx[i]) for (let m = sdy[d] - sdy[i]; m > 0; m--) fill(x + sdx[i], y + sdy[i] + m, i, d);
      // The square with this pixel top left: both triangles, or the one
      // triangle that's there at a corner of the piece.
      if (r >= 0 && rd >= 0 && d >= 0) {
        triangle(i, r, rd);
        triangle(i, rd, d);
      } else if (rd >= 0 && d >= 0) triangle(i, rd, d);
      else if (r >= 0 && d >= 0) triangle(i, r, d);
      else if (r >= 0 && rd >= 0) triangle(i, r, rd);
      // The square with this pixel top right, when its top left is missing.
      if (dl >= 0) triangle(i, d, dl);
    }
    // 2. The pixels themselves.
    for (let i = s0; i < s1; i++) {
      const nx = xs[i] + sdx[i], ny = ys[i] + sdy[i];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (clip && !clip[q] && !c.carried?.[i]) continue;
      if (owner[q] === id && (front ? front[top[q]] >= front[i] : luma(out[q]) <= luma(scol[i]))) continue;
      out[q] = scol[i];
      owner[q] = id;
      if (front) top[q] = i;
    }
    s0 = s1;
  }
}

const lagFields = new WeakMap<CompiledZone, { key: string; lag: Float32Array; from: PictureStamp | null }>();

/**
 * Wave for effects that light or recolour pixels instead of moving pieces
 * (shine, sparkle, glow, palette cycle): how many cycles later the effect
 * reaches each image pixel, or null when the wave is off. The area is cut
 * into the same slices as a piece would be: bands across it toward the wave
 * direction, or rings from the art's core to its edge (Outward). Pixels
 * outside the area (a glow around the art) count as its nearest slice.
 * The lag is centred, so the area as a whole keeps its timing.
 */
export function effectLag(img: PixelImage, z: Zone, c: CompiledZone): Float32Array | null {
  const timing = plugDepends(z, "@timing");
  const s = waveSettings(z) ?? (timing ? stillWave(z) : null);
  if (!s) return null;
  const key = `${s.amount}|${s.outward}|${s.dir}|${s.band}|${timing ? plugsKey(z) : ""}`;
  const hit = lagFields.get(c);
  // Only rings from the outside in, Brightness and Edge look at the picture.
  const picture = pictureOf(img);
  if (hit && hit.key === key && (!hit.from || sameAsStamp(picture, hit.from))) return hit.lag;
  const { w, h } = img;
  const { data } = picture;
  const n = w * h;
  // The shape the wave runs through: the art in the area (or the area, if it's empty).
  const shape = c.px.length ? c.px : c.mask;
  const lag = new Float32Array(n);
  const sliceLag = (b: number, bands: number) => s.amount * ((b + 0.5) / bands - 0.5);
  if (s.outward) {
    const inside = new Uint8Array(n);
    for (const p of shape) inside[p] = 1;
    const depth = new Int32Array(n);
    let front: number[] = [];
    for (const p of shape) {
      const x = p % w, y = (p - x) / w;
      const open = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !inside[p - 1] || !inside[p + 1] || !inside[p - w] || !inside[p + w] || A(data[p]) === 0;
      if (open) { depth[p] = 1; front.push(p); }
    }
    let deepest = 1;
    for (let d = 2; front.length; d++) {
      const next: number[] = [];
      for (const p of front) {
        const x = p % w;
        for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
          if (q >= 0 && q < n && inside[q] && !depth[q]) { depth[q] = d; next.push(q); deepest = d; }
        }
      }
      front = next;
    }
    const thick = Math.max(s.band, deepest / MAX_BANDS);
    const bands = Math.max(1, Math.ceil(deepest / thick));
    // Rings numbered from the core outward, as the wave travels; outside is the rim.
    for (let p = 0; p < n; p++) {
      const b = depth[p] ? clamp(Math.floor((depth[p] - 1) / thick), 0, bands - 1) : 0;
      lag[p] = sliceLag(bands - 1 - b, bands);
    }
  } else {
    const rad = (s.dir * Math.PI) / 180;
    const dx = Math.cos(rad), dy = -Math.sin(rad);
    let lo = Infinity, hi = -Infinity;
    for (const p of shape) {
      const x = p % w;
      const t = x * dx + ((p - x) / w) * dy;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    const span = Math.max(1, hi - lo + 1);
    const thick = Math.max(s.band, span / MAX_BANDS);
    const bands = Math.max(1, Math.ceil(span / thick));
    for (let p = 0; p < n; p++) {
      const x = p % w;
      const b = clamp(Math.floor((x * dx + ((p - x) / w) * dy - lo) / thick), 0, bands - 1);
      lag[p] = sliceLag(b, bands);
    }
  }
  // Timing plugged in: each pixel's own delay on top.
  const at = timing ? plug(z, "@timing", img, c) : null;
  if (at) {
    const own = indexMap(img, c);
    const pl = { x: 0, y: 0, r: 0.5, p: 0 };
    for (let p = 0; p < n; p++) {
      const x = p % w;
      const i = own[p];
      pl.x = x; pl.y = (p - x) / w; pl.p = p;
      pl.r = i >= 0 ? c.pieceRand[c.piece[i] * 3] ?? 0.5 : 0.5;
      lag[p] += at(0, pl);
    }
  }
  lagFields.set(c, { key, lag, from: (s.outward && s.amount !== 0) || plugsReadPicture(z, "@timing") ? stampOf(picture) : null });
  return lag;
}
