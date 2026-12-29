import { CARRIERS, clipBase, getBehaviour, isClipped, isWholeLayer, param, stackBases } from "./behaviours";
import { POCKET, edgeDistance, seedEdgeDistance, type CompiledZone } from "./compile";
import type { BehaviourId, PixelImage, Zone } from "./types";
import { composite } from "./blend";
import {
  A, SPEED_REF, TAU, blend, clamp, colorDist, cycles, darkerShade, hash, hexToPacked, luma, mixColour, pack, repainted, sameAsStamp, setLoopSeconds, slotColour, snap,
  stampOf, standsFor, stepped, type PictureStamp,
} from "./util";
import { applyFades, renderClassic, setLive, startFades } from "./classic";
import { AIR } from "./blades";
import { renderShine } from "./shine";
import { renderLetters } from "./letters";
import { FADE_STEPS, renderRelightClipped } from "./light";
import { zoneAt } from "./keys";
import { centreOf, fadesReach, frameTotal, isMover, plug, plugDepends, plugged, pulsed, retime, wholePixelReach, zoneCycles, type Place } from "./sockets";
import { drawsOverlay, hasMode, renderMode, stateOf } from "./modes";
import { bandTiles, renderParallax } from "./parallax";
import { belowNow } from "./emitter";
import { gustLead, renderWind } from "./wind";
import { effectLag, paste, pieceField, scratch, scol, sdx, sdy, waveField, waveSettings, type WaveField } from "./wave";

const CLASSIC = new Set(["wave", "stretch", "rotate", "lean", "pulse", "turn", "bounce", "dissolve"]);
/** Zones that don't leave gaps for pass 1 to fill: overlays and colour effects (modes.ts), shimmer, and text wave (which closes its own). */
const noGaps = (b: BehaviourId) => hasMode(b) || b === "shimmer" || b === "letters";

/**
 * Render one frame of the loop.
 *
 * `ph` is the loop phase in [0, 1). Every motion is a function of ph with
 * whole-number frequencies, so ph = 0 and ph = 1 produce identical frames and
 * the loop is seamless at any frame count.
 *
 * `loopSeconds` is how long the loop lasts. Speeds are real-time rates, so a
 * longer loop fits more cycles instead of slowing everything down.
 *
 * The approach mirrors hand animation in Aseprite: start from the untouched
 * art, then "paste" each piece back at a whole-pixel offset. Nothing is ever
 * resampled or blurred. A moved piece covers its neighbours by a pixel and
 * uncovers the original behind it.
 *
 * Passes: (1) gap fill under moving zones, (2) splat pieces back to front in
 * zone order, (3) overlays on top: particles, falling leaves, stars, shine, sparkle, glow, light.
 *
 * Moving zones painted over each other, and zones stacked on others
 * (`Zone.on`), add a pass per level, see passOrder and renderStack.
 */
export function renderFrame(
  img: PixelImage,
  zones: Zone[],
  compiled: Map<number, CompiledZone>,
  ph: number,
  out: Uint32Array,
  loopSeconds = SPEED_REF,
) {
  // Before anything reads it: plugged settings count cycles of this loop.
  setLoopSeconds(loopSeconds);
  // Keyframed settings take their value at this point of the loop.
  zones = zones.map((z) => zoneAt(z, ph));
  const soft = zones.filter((z) => z.visible && z.behaviour !== "breathe" && featherOf(z, compiled.get(z.id), loopSeconds) > 0);
  if (soft.length) return renderFeathered(img, zones, compiled, ph, out, loopSeconds, soft);
  renderSharp(img, zones, compiled, ph, out, loopSeconds);
}

function renderSharp(
  img: PixelImage, zones: Zone[], compiled: Map<number, CompiledZone>, ph: number, out: Uint32Array, loopSeconds: number,
) {
  const order = passOrder(zones, compiled);
  if (order.depth.some((d) => d > 0)) renderStack(img, zones, order, compiled, ph, out, loopSeconds);
  else renderPass(img, zones, compiled, ph, out, loopSeconds);
}

/** Which pass each zone animates in, and what each zone that carries others carries. */
export interface PassOrder {
  /** Per zone: deeper passes animate first, 0 is the last. */
  depth: number[];
  /** Carrier id → the zones it carries: stacked on it (`Zone.on`), or painted over it. */
  carried: Map<number, { stacked: boolean; ids: number[] }>;
}

/**
 * Moving zones that share pixels play one on top of the other, the way an
 * animator layers two motions: the zone higher in the list animates first,
 * on the art, and each one lower down moves the picture it left. So a Float
 * at the bottom carries the Breathe painted over it, and both play. Zones
 * stacked on another (`Zone.on`) go the same way. Effects clipped to a zone
 * go with it; other effects play in the last pass, over everything.
 */
export function passOrder(zones: Zone[], compiled: Map<number, CompiledZone>): PassOrder {
  const bases = stackBases(zones);
  const at = new Map(zones.map((z, i) => [z.id, i]));
  const depth: number[] = [];
  const carried: PassOrder["carried"] = new Map();
  const carry = (base: Zone, z: Zone, stacked: boolean) => {
    const e = carried.get(base.id) ?? { stacked: false, ids: [] };
    e.stacked ||= stacked;
    e.ids.push(z.id);
    carried.set(base.id, e);
  };
  // Zones painted over a moving one ride on it: moving ones, and effects that recolour the art's own pixels
  // (a palette cycle), not what's drawn over the picture. Whole-layer ones overlap everything and play alongside.
  const rides = zones.map((z) => z.visible && (CARRIERS.has(z.behaviour) || RECOLOURS.has(z.behaviour)) && !isWholeLayer(z) && !!compiled.get(z.id)?.mask.length);
  const moves = zones.map((z, i) => rides[i] && CARRIERS.has(z.behaviour));
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const clip = isClipped(z) ? clipBase(zones, i) : undefined;
    if (!bases[i] && clip) {
      depth.push(depth[at.get(clip.id)!]);
      continue;
    }
    let d = 0;
    const b = bases[i];
    if (b) d = depth[at.get(b.id)!] + 1, carry(b, z, true);
    if (rides[i]) {
      for (let k = 0; k < i; k++) {
        if (!moves[k] || zones[k] === b || !overlap(compiled.get(zones[k].id)!, compiled.get(z.id)!)) continue;
        d = Math.max(d, depth[k] + 1);
        carry(zones[k], z, false);
      }
    }
    depth.push(d);
  }
  return { depth, carried };
}

/** Effects that recolour the art's own pixels rather than draw over the picture (the store keeps them with the moving zones). */
const RECOLOURS = new Set<BehaviourId>(["shimmer", "cycle"]);

/** Whether two compiled zones share a pixel of the art (not just a clear one), remembered per pair. */
const overlaps = new WeakMap<CompiledZone, WeakMap<CompiledZone, boolean>>();
function overlap(a: CompiledZone, b: CompiledZone): boolean {
  let m = overlaps.get(a);
  if (!m) overlaps.set(a, (m = new WeakMap()));
  let v = m.get(b);
  if (v === undefined) {
    const [small, big] = a.px.length <= b.px.length ? [a, b] : [b, a];
    const { x0, y0, x1, y1 } = big.bbox;
    v = false;
    if (!(small.bbox.x1 < x0 || small.bbox.x0 > x1 || small.bbox.y1 < y0 || small.bbox.y0 > y1)) {
      // `px` are a zone's opaque pixels.
      for (let i = 0; i < small.px.length && !v; i++) v = !!big.inZone[small.px[i]];
    }
    m.set(b, v);
  }
  return v;
}

/**
 * Feather for every behaviour that moves pixels: the frame is drawn at a few
 * moments around this one (only the feathered zones move in time), and a
 * pixel that isn't the same in all of them was mid-step. It shows the mix,
 * or with art colours, the zone's colour nearest the mix: the step fades in
 * over a few frames instead of snapping. Pixels that are empty in most of
 * the moments stay empty.
 */
const FEATHER_SECONDS = 0.5;
const SAMPLES = 6;
const featherOf = (z: Zone, c: CompiledZone | undefined, loopSeconds: number) => {
  const def = getBehaviour(z.behaviour);
  const f = def.params.some((p) => p.id === "feather") ? param(z.params, def, "feather") : 0;
  // Parallax scrolls steadily, often several pixels a frame: feathering
  // more than one pixel's travel would smear the art, so it fades at most
  // one step of its fastest layer.
  if (f > 0 && c?.parallax && param(z.params, def, "mode") === 1) {
    const tiles = bandTiles(c.parallax, param(z.params, def, "pace"), param(z.params, def, "depth"), loopSeconds);
    const fastest = Math.max(1e-6, ...c.parallax.bands.map((b, k) => (tiles[k] * b.tile) / loopSeconds));
    return Math.min(f, 1 / (fastest * FEATHER_SECONDS));
  }
  return f;
};
/** Phase offset per zone while feathering (null: none). */
let shift: Map<number, number> | null = null;
/** The zone's own moment: feathering's offset, then its Time socket (sockets.ts). */
const zph = (z: Zone, ph: number) => retime(z, shift ? ph + (shift.get(z.id) ?? 0) : ph);
/** The moments after the first, each a whole frame (the first is drawn into `out`). */
let samples: Uint32Array[] = [];
/** Feathering with art colours: each mix's nearest own colour (by RGB), its index in col and d. */
let near: { zones: CompiledZone[]; at: Map<number, number>; col: number[]; d: number[] } | null = null;

function renderFeathered(
  img: PixelImage, zones: Zone[], compiled: Map<number, CompiledZone>, ph: number, out: Uint32Array,
  loopSeconds: number, soft: Zone[],
) {
  const n = img.w * img.h;
  if (samples.length === 0 || samples[0].length < n) samples = Array.from({ length: SAMPLES - 1 }, () => new Uint32Array(n));
  try {
    for (let k = 0; k < SAMPLES; k++) {
      const t = (k + 0.5) / SAMPLES - 0.5;
      shift = new Map(soft.map((z) => [z.id, (t * featherOf(z, compiled.get(z.id), loopSeconds) * FEATHER_SECONDS) / loopSeconds]));
      renderSharp(img, zones, compiled, ph, k === 0 ? out : samples[k - 1].subarray(0, n), loopSeconds);
    }
  } finally {
    shift = null;
  }
  const own = new Set<number>();
  const blendBy: { c: CompiledZone; blend: boolean }[] = [];
  for (const z of soft) {
    const c = compiled.get(z.id);
    if (!c) continue;
    for (const col of ownColours(c)) own.add(col);
    blendBy.push({ c, blend: param(z.params, getBehaviour(z.behaviour), "inbetween") === 1 });
  }
  const allBlend = blendBy.length > 0 && blendBy.every((b) => b.blend);
  const anyBlend = blendBy.some((b) => b.blend);
  const ownList = [...own];
  // The nearest own colour of each mix, kept from frame to frame while the
  // same zones feather (their colours are the same).
  const zs = blendBy.map((b) => b.c);
  if (!near || near.zones.length !== zs.length || near.zones.some((c, i) => c !== zs[i]) || near.at.size > 1 << 18) {
    near = { zones: zs, at: new Map(), col: [], d: [] };
  }
  const { at: nearest, col: nearCol, d: nearD } = near;
  const [s1, s2, s3, s4, s5] = samples;
  for (let q = 0; q < n; q++) {
    // Most pixels are the same at every moment: nothing to do.
    const v0 = out[q];
    if (s1[q] === v0 && s2[q] === v0 && s3[q] === v0 && s4[q] === v0 && s5[q] === v0) continue;
    // How many moments show it solid, their colours summed, the last solid
    // and the last clear colour it had.
    let m = 0, sr = 0, sg = 0, sb = 0, shown = 0, clear = 0;
    for (let k = 0; k < SAMPLES; k++) {
      const v = k === 0 ? v0 : samples[k - 1][q];
      if (A(v) >= 128) {
        m++;
        shown = v;
        sr += v & 255;
        sg += (v >>> 8) & 255;
        sb += (v >>> 16) & 255;
      } else clear = v;
    }
    if (m * 2 < SAMPLES) {
      out[q] = A(v0) >= 128 ? clear : v0;
      continue;
    }
    const mix = pack(Math.round(sr / m), Math.round(sg / m), Math.round(sb / m));
    const blend = allBlend || (anyBlend && blendBy.some((b) => b.blend && b.c.inZone[q]));
    if (blend) {
      out[q] = mix;
      continue;
    }
    // Nearest of the zones' own colours and one this pixel showed. Many
    // pixels share a mix: the nearest own colour is looked up once each.
    const start = A(v0) >= 128 ? v0 : shown;
    // (Keyed by its RGB: a mix is always solid.)
    let j = nearest.get(mix & 0xffffff);
    if (j === undefined) {
      let best = -1, bestD = Infinity;
      for (const col of ownList) {
        const d = colorDist(mix, col);
        if (d < bestD) { bestD = d; best = col; }
      }
      j = nearCol.length;
      nearCol.push(best);
      nearD.push(bestD);
      nearest.set(mix & 0xffffff, j);
    }
    out[q] = nearD[j] < colorDist(mix, start) ? nearCol[j] : start;
  }
}

/**
 * Zones on others (painted over them, or stacked on them), the way an
 * animator would layer two motions: the deepest animate first, on the art. Then each level below
 * animates the picture they left (its zones take their colours from it), so
 * a base carries what is stacked on it and both motions play.
 *
 * What a zone on top moved off its base's area (a strand of hair swinging
 * out past the outline) isn't one of the base's pixels, so it would stay
 * behind as a speck. It's lifted off first and put back where the base
 * pixel it hangs off went.
 */
function renderStack(
  img: PixelImage, zones: Zone[], order: PassOrder, compiled: Map<number, CompiledZone>,
  ph: number, out: Uint32Array, loopSeconds: number,
) {
  const { depth: depths, carried } = order;
  const deepest = Math.max(...depths);
  const at = (d: number) => zones.filter((_, i) => depths[i] === d);
  renderPass(img, at(deepest), compiled, ph, out, loopSeconds);
  const frame = frameImage(img);
  const n = img.w * img.h;
  if (held.length < n) held = new Uint8Array(n);
  for (let d = deepest - 1; d >= 0; d--) {
    frame.data.set(out);
    const carriers: [Zone, CompiledZone][] = [];
    for (const z of at(d)) {
      const c = compiled.get(z.id);
      if (z.visible && c && carried.has(z.id)) carriers.push([z, c]);
    }
    held.fill(0, 0, n);
    for (const [, c] of carriers) for (let i = 0; i < c.mask.length; i++) held[c.mask[i]] = 1;
    const loose = carriers.map(([z, c]) => liftLoose(img, frame.data, c, nearCarried(img, frame.data, carried.get(z.id)!, compiled)));
    repainted(frame);
    setLive(new Set(carried.keys()));
    try {
      renderPass(frame, at(d), compiled, ph, out, loopSeconds);
      carriers.forEach(([z], k) => {
        if (loose[k].p.length) putLoose(img, z, loose[k], compiled, zph(z, ph), out, loopSeconds);
      });
    } finally {
      setLive(null);
    }
  }
}

/**
 * Where a carrier may pick up what the zones on it moved off its area: near
 * the zones painted over it, and not their own art (that's theirs to move,
 * not stray pixels) or a hole they left. Null (anywhere) for a stack, as it
 * always was.
 */
function nearCarried(img: PixelImage, frame: Uint32Array, e: { stacked: boolean; ids: number[] }, compiled: Map<number, CompiledZone>) {
  if (e.stacked) return null;
  const { w, data } = img;
  const on = e.ids.map((id) => compiled.get(id)).filter((c) => !!c);
  return (k: number) => {
    if (A(frame[k]) === 0) return false;
    const x = k % w, y = (k - x) / w;
    let near = false;
    for (const c of on) {
      if (c.inZone[k] && A(data[k]) > 0) return false;
      const b = c.bbox;
      near ||= x >= b.x0 - LOOSE_REACH && x <= b.x1 + LOOSE_REACH && y >= b.y0 - LOOSE_REACH && y <= b.y1 + LOOSE_REACH;
    }
    return near;
  };
}

/** Pixels any base on the current level covers. */
let held = new Uint8Array(0);
/** How far (px) off its base a stacked zone's pixel can be and still go along. */
const LOOSE_REACH = 8;

/** The picture a level of a stack animates, per art image (its edges are the art's). */
const frames = new WeakMap<PixelImage, PixelImage>();
function frameImage(img: PixelImage) {
  let f = frames.get(img);
  if (!f) {
    f = { w: img.w, h: img.h, data: new Uint32Array(img.w * img.h) };
    seedEdgeDistance(f, edgeDistance(img));
    frames.set(img, f);
  }
  return f;
}

interface Loose {
  /** Where it is, its colour, and the base pixel it hangs off. */
  p: Int32Array;
  col: Uint32Array;
  q: Int32Array;
}

/**
 * Pixels the levels above changed just outside a base's area, connected to
 * it: taken out of `frame` (the art shows there again) and returned.
 */
function liftLoose(img: PixelImage, frame: Uint32Array, c: CompiledZone, near: ((k: number) => boolean) | null): Loose {
  const { w, h, data } = img;
  const p: number[] = [], col: number[] = [], q: number[] = [], dist: number[] = [];
  const loose = (k: number) => !held[k] && frame[k] !== data[k] && (!near || near(k));
  const visit = (k: number, from: number, d: number) => {
    held[k] = 1;
    p.push(k), col.push(frame[k]), q.push(from), dist.push(d);
    frame[k] = data[k];
  };
  // Neighbours left, right, up, down (-1 off the canvas).
  const side = (s: number, j: number) => {
    const x = s % w;
    return j === 0 ? (x > 0 ? s - 1 : -1) : j === 1 ? (x < w - 1 ? s + 1 : -1) : j === 2 ? (s >= w ? s - w : -1) : s < w * (h - 1) ? s + w : -1;
  };
  for (const s of c.px) {
    for (let j = 0; j < 4; j++) {
      const k = side(s, j);
      if (k >= 0 && loose(k)) visit(k, s, 1);
    }
  }
  for (let i = 0; i < p.length; i++) {
    if (dist[i] >= LOOSE_REACH) continue;
    const s = p[i];
    for (let j = 0; j < 4; j++) {
      const k = side(s, j);
      if (k >= 0 && loose(k)) visit(k, q[i], dist[i] + 1);
    }
  }
  // Each hangs off the base pixel nearest to it (not the one the search came
  // from), so where rows or columns move apart it goes with its own.
  if (p.length) {
    if (isBase.length < w * h) isBase = new Uint8Array(w * h);
    for (const s of c.px) isBase[s] = 1;
    for (let i = 0; i < p.length; i++) {
      const x = p[i] % w, y = (p[i] - x) / w;
      let best = Infinity;
      for (let r = 1; r <= LOOSE_REACH && best > r * r; r++) {
        for (let Y = y - r; Y <= y + r; Y++) for (let X = x - r; X <= x + r; X++) {
          if (X < 0 || Y < 0 || X >= w || Y >= h || Math.max(Math.abs(X - x), Math.abs(Y - y)) !== r) continue;
          const d = (X - x) ** 2 + (Y - y) ** 2;
          if (isBase[Y * w + X] && d < best) best = d, q[i] = Y * w + X;
        }
      }
    }
    for (const s of c.px) isBase[s] = 0;
  }
  return { p: Int32Array.from(p), col: Uint32Array.from(col), q: Int32Array.from(q) };
}
let isBase = new Uint8Array(0);

/**
 * Put lifted pixels back, moved as far as the base pixel each hangs off.
 * Where that went is found by animating the base once more on a picture
 * whose every pixel is its own position.
 */
function putLoose(
  img: PixelImage, z: Zone, loose: Loose, compiled: Map<number, CompiledZone>,
  ph: number, out: Uint32Array, loopSeconds: number,
) {
  const { w, h } = img;
  const n = w * h;
  if (whereTo.length < n) whereTo = new Int32Array(n), spots = new Uint32Array(n);
  whereTo.fill(-1, 0, n);
  // Exactly this picture's size: the buffer may be left over from a bigger one.
  renderPass(positionImage(img), [z], compiled, ph, spots.subarray(0, n), loopSeconds);
  const far = (a: number, b: number) => Math.abs((a % w) - (b % w)) + Math.abs(Math.floor(a / w) - Math.floor(b / w));
  for (let k = 0; k < n; k++) {
    const v = spots[k];
    if (v >>> 24 !== 255) continue;
    const s = (v & 0xffffff) - 1;
    // Gap colours can look like positions: the nearest landing wins.
    if (s >= 0 && s < n && (whereTo[s] < 0 || far(k, s) < far(whereTo[s], s))) whereTo[s] = k;
  }
  // How far a base pixel moved. One drawn over (an outline redrawn along
  // the edge) goes like the nearest one that can be found. None nearby: the
  // base dropped it (water keeps inside its banks), and what hangs off it goes too.
  const moved = (s: number): [number, number] | null => {
    const x = s % w, y = (s - x) / w;
    for (let r = 0; r <= 2; r++) {
      for (let Y = y - r; Y <= y + r; Y++) for (let X = x - r; X <= x + r; X++) {
        if (X < 0 || Y < 0 || X >= w || Y >= h || Math.max(Math.abs(X - x), Math.abs(Y - y)) !== r) continue;
        const t = whereTo[Y * w + X];
        if (t >= 0) return [(t % w) - X, Math.floor(t / w) - Y];
      }
    }
    return null;
  };
  for (let i = 0; i < loose.p.length; i++) {
    const m = moved(loose.q[i]);
    if (!m) continue;
    const [dx, dy] = m;
    const x = (loose.p[i] % w) + dx, y = Math.floor(loose.p[i] / w) + dy;
    if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = loose.col[i];
  }
}

/** Per image pixel: where the base being looked at moved it this frame (-1: not found). */
let whereTo = new Int32Array(0);
let spots = new Uint32Array(0);

/** The art with every opaque pixel's colour replaced by its own position. */
const positions = new WeakMap<PixelImage, { f: PixelImage; from: PictureStamp }>();
function positionImage(img: PixelImage) {
  let e = positions.get(img);
  // A group's picture is repainted every frame (see insideAt in composite.ts).
  if (!e || !sameAsStamp(img, e.from)) {
    const data = new Uint32Array(img.w * img.h);
    for (let i = 0; i < data.length; i++) data[i] = A(img.data[i]) > 0 ? (0xff000000 | (i + 1)) >>> 0 : img.data[i];
    const f = { w: img.w, h: img.h, data };
    seedEdgeDistance(f, edgeDistance(img));
    // Drawn to see where pixels go: the same zones, the same picture as their level.
    standsFor(f, frameImage(img));
    positions.set(img, (e = { f, from: stampOf(img) }));
  }
  return e.f;
}

/** One pass: every zone animates the picture `img`. */
function renderPass(
  img: PixelImage,
  zones: Zone[],
  compiled: Map<number, CompiledZone>,
  ph: number,
  out: Uint32Array,
  loopSeconds: number,
) {
  setLoopSeconds(loopSeconds);
  // Phase 1 is phase 0, exactly: sin(2π·5 + a) isn't bit-identical to sin(a),
  // and a value right at a rounding edge could otherwise differ between the
  // first and the last frame.
  ph -= Math.floor(ph);
  out.set(img.data);
  const active: [Zone, CompiledZone][] = [];
  for (const z of zones) {
    if (!z.visible) continue;
    const c = compiled.get(z.id);
    // Whole-layer stars need no painted area.
    if (c && (c.mask.length > 0 || stateOf(c, "stars")?.whole)) active.push([z, c]);
  }

  // 1. Gaps
  // On a layer with transparency, what a moved piece leaves behind is decided
  // after the pieces are drawn (see resolveGaps): the spot is marked here.
  const edgeDist = active.find(([, c]) => c.edgeDist)?.[1].edgeDist ?? null;
  let deferredGaps = false;
  for (const [z, c] of active) {
    if (noGaps(z.behaviour)) continue;
    const mode = param(z.params, getBehaviour(z.behaviour), "gap");
    // A faded effect must distinguish an untouched gap from an earlier piece of the same colour.
    if (edgeDist || (mode !== 0 && fadesReach(z))) {
      if (pending.length < out.length) pending = new Uint32Array(out.length);
      if (edgeDist && reach.length < out.length) reach = new Uint8Array(out.length);
      const far = edgeDist ? gapReach(z) : 0;
      deferredGaps = true;
      for (let i = 0; i < c.mask.length; i++) {
        const p = c.mask[i];
        if (A(img.data[p]) === 0) continue;
        pending[p] = mode === 1 ? c.shadow[i] : mode === 2 ? 0 : mode === 3 ? c.fill[i] : img.data[p];
        if (edgeDist) reach[p] = far;
        out[p] = UNCOVERED;
      }
      continue;
    }
    if (mode === 1) {
      for (let i = 0; i < c.mask.length; i++) out[c.mask[i]] = c.shadow[i];
    } else if (mode === 2) {
      for (let i = 0; i < c.mask.length; i++) out[c.mask[i]] = 0;
    } else if (mode === 3) {
      for (let i = 0; i < c.mask.length; i++) out[c.mask[i]] = c.fill[i];
    }
  }

  // 2. Pieces (each at its own moment while feathering)
  const phase = ph;
  startFades();
  for (const [z, c] of active) {
    if (drawsOverlay(z.behaviour)) continue;
    const ph = zph(z, phase);
    const thin = fadesReach(z) && keepBefore(out);
    if (thin && deferredGaps && !noGaps(z.behaviour)) restoreFadeGaps(img, c);
    switch (z.behaviour) {
      case "letters":
        if (c.letters) renderLetters(img, z, c, ph, out);
        break;
      case "wind":
        renderWind(img, z, c, ph, out);
        break;
      case "clouds":
        if (param(z.params, getBehaviour("clouds"), "mode") === 1) { if (c.parallax) renderParallax(img, z, c.parallax, c.mask, c.inZone, c.bbox, ph, out); }
        else splat(img, z, c, ph, out);
        break;
      default:
        if (hasMode(z.behaviour)) renderMode(false, img, z, c, ph, out, ph);
        else if (CLASSIC.has(z.behaviour)) renderClassic(img, z, c, ph, out);
        else splat(img, z, c, ph, out);
    }
    if (thin) thinOut(img, z, c, ph, out);
  }

  if (edgeDist && deferredGaps) resolveGaps(img, active, edgeDist, out);
  else if (deferredGaps) {
    for (let p = 0; p < out.length; p++) if (out[p] === UNCOVERED) out[p] = pending[p];
  }
  applyFades(out);

  // 3. Particles
  // Effects clipped to a zone draw right after it, on what it drew.
  const clips = new Map<Zone, [Zone, CompiledZone][]>();
  for (let i = 0; i < zones.length; i++) {
    const base = clipBase(zones, i);
    const c = base && zones[i].visible ? compiled.get(zones[i].id) : undefined;
    if (!base || !c) continue;
    if (!clips.has(base)) clips.set(base, []);
    clips.get(base)!.push([zones[i], c]);
  }
  for (const [z, c] of active) {
    if (isClipped(z)) continue;
    const above = clips.get(z);
    if (above) {
      if (before.length < out.length) before = new Uint32Array(out.length);
      before.set(out);
    }
    // Its own clock (Time socket); feathering doesn't move overlays.
    const t = retime(z, ph);
    const thin = drawsOverlay(z.behaviour) && fadesReach(z) && keepBefore(out);
    const mixed = keepUnmixed(z, out);
    if (hasMode(z.behaviour)) renderMode(true, img, z, c, t, out, zph(z, ph));
    if (mixed) mixOver(z, out);
    if (thin) thinOut(img, z, c, t, out);
    if (above) renderClipped(img, above, ph, out);
  }
}

let unmixed = new Uint32Array(0);
/** Before an effect with its own Opacity or Blend draws: what was there (false: it has neither). */
const plainMix = (z: Zone) => (z.opacity ?? 255) >= 255 && (z.blend ?? "normal") === "normal";
function keepUnmixed(z: Zone, out: Uint32Array) {
  if (plainMix(z)) return false;
  if (unmixed.length < out.length) unmixed = new Uint32Array(out.length);
  unmixed.set(out);
  return true;
}
/**
 * What the effect drew, in its Blend mode over what was there (keeping the
 * effect's own see-through, a star's tip going out), then that far from what
 * was there by its Opacity.
 */
function mixOver(z: Zone, out: Uint32Array) {
  const mix = mixer(z, out.length);
  for (let p = 0; p < out.length; p++) if (out[p] !== unmixed[p]) out[p] = mix(unmixed[p], out[p], p);
}
function mixer(z: Zone, size: number) {
  const op = (z.opacity ?? 255) / 255, mode = z.blend ?? "normal";
  // Where this layer is see-through, the mode works on what the layers below show there.
  const b = belowNow(), under = b?.length === size ? b : null;
  return (was: number, now: number, p: number) => {
    if (now === was) return now;
    // The mode on its colour alone: its own see-through then counts once, below.
    if (mode !== "normal" && A(now) > 0) {
      const back = under && A(was) < 255 ? composite(under[p], was, "normal") : was;
      now = ((composite(back, (now | 0xff000000) >>> 0, mode) & 0xffffff) | (A(now) << 24)) >>> 0;
    }
    // Premultiplied, so a pixel going see-through fades out rather than keeping its colour.
    const a = A(was) + (A(now) - A(was)) * op;
    const ch = (s: number) => (a > 0 ? Math.round((((was >> s) & 255) * A(was) * (1 - op) + ((now >> s) & 255) * A(now) * op) / a) : 0);
    return a > 0 ? pack(ch(0), ch(8), ch(16), Math.round(a)) : 0;
  };
}

/** What `out` held before an effect with a plugged Reach drew. */
let unthinned = new Uint32Array(0);
function keepBefore(out: Uint32Array) {
  if (unthinned.length < out.length) unthinned = new Uint32Array(out.length);
  unthinned.set(out);
  return true;
}
function restoreFadeGaps(img: PixelImage, c: CompiledZone) {
  for (const p of c.mask) if (unthinned[p] === UNCOVERED) unthinned[p] = img.data[p];
}

/**
 * Reach on an effect: what the zone drew shows in full where (and when) its
 * plugged Reach is high, and fades back to the picture before it where it's
 * low, in a few even steps.
 */
function thinOut(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  const level = thinGate(img, z, c, ph);
  if (!level) return;
  const n = img.w * img.h, whole = wholePixelReach(z.behaviour), gapped = !noGaps(z.behaviour);
  for (let p = 0; p < n; p++) {
    const now = out[p], was = unthinned[p];
    if (now === was) continue;
    const k = level(p);
    if (k >= 1) continue;
    if (k <= 0) { out[p] = was; continue; }
    if (whole || (gapped && (A(now) === 0 || A(was) === 0))) {
      if (hash(p, z.seed) >= k) out[p] = was;
      continue;
    }
    // Premultiplied, as mixOver: a see-through pixel fades rather than keeping its colour.
    const a = A(was) + (A(now) - A(was)) * k;
    const ch = (s: number) => (a > 0 ? Math.round((((was >> s) & 255) * A(was) * (1 - k) + ((now >> s) & 255) * A(now) * k) / a) : 0);
    out[p] = a > 0 ? pack(ch(0), ch(8), ch(16), Math.round(a)) : 0;
  }
}

/** How much of the effect shows at pixel p (0..1, in FADE_STEPS) by its plugged Reach and Pulse (null: all of it everywhere). */
function thinGate(img: PixelImage, z: Zone, c: CompiledZone, ph: number): ((p: number) => number) | null {
  const reachFn = isMover(z.behaviour) ? null : plug(z, "@reach", img, c);
  const cyc = zoneCycles(z);
  // Pulse: over one cycle of the effect, each pixel at its own (Wave-delayed) moment.
  const pulse = pulsed(z.behaviour) ? plug(z, "@shape", img, c, 1 / cyc) : null;
  if (!reachFn && !pulse) return null;
  const lag = effectLag(img, z, c);
  const moving = !!plugDepends(z, "@reach")?.time;
  const { w } = img;
  const pl = { x: 0, y: 0, r: 0.5, p: 0 };
  return (p) => {
    const x = p % w, y = (p - x) / w;
    pl.x = x; pl.y = y; pl.p = p;
    const l = lag ? lag[p] : 0;
    let v = reachFn ? reachFn(moving ? ph - l / cyc : ph, pl) : 1;
    if (pulse) v *= pulse(cyc * ph - l, pl);
    return Math.round(Math.min(1, Math.max(0, v)) * FADE_STEPS) / FADE_STEPS;
  };
}

/** What `out` held before a zone with clipped effects drew, to find what it drew. */
let before = new Uint32Array(0);
let drawnFlags = new Uint8Array(0);

/** Effects clipped to a zone, on the pixels it just drew (those that changed). */
function renderClipped(img: PixelImage, above: [Zone, CompiledZone][], ph: number, out: Uint32Array) {
  const n = img.w * img.h;
  if (drawnFlags.length < n) drawnFlags = new Uint8Array(n);
  else drawnFlags.fill(0, 0, n);
  const list: number[] = [];
  for (let p = 0; p < n; p++) if (out[p] !== before[p]) drawnFlags[p] = 1, list.push(p);
  if (list.length === 0) return;
  const drawn = Int32Array.from(list);
  // Relights go together, so their lamps share the dark; each keeps its own
  // clock (Time), and its Reach and Pulse say where it may light.
  const lamp = ([z, c]: [Zone, CompiledZone]) => {
    const t = retime(z, ph);
    return { z, lit: stateOf(c, "relight")!, lag: effectLag(img, z, c), ph: t, keep: fadesReach(z) ? thinGate(img, z, c, t) : null, mix: (z.blend ?? "normal") === "normal" ? null : mixer({ ...z, opacity: 255 }, n), share: (z.opacity ?? 255) / 255 };
  };
  const lamps = above.filter(([z, c]) => z.behaviour === "relight" && stateOf(c, "relight"));
  let lampsDone = false;
  for (const [z, c] of above) {
    const sh = stateOf(c, "shine");
    if (z.behaviour === "relight" && !lampsDone && lamps.length) {

      renderRelightClipped(img, lamps.map(lamp), drawn, out);
      lampsDone = true;
    } else if (z.behaviour === "shine" && sh) {
      const t = retime(z, ph);
      const thin = fadesReach(z) && keepBefore(out);
      const mixed = keepUnmixed(z, out);
      renderShine(img, z, sh, c.mask, t, out, effectLag(img, z, c), drawnFlags);
      if (mixed) mixOver(z, out);
      if (thin) thinOut(img, z, c, t, out);
    }
  }
}

/** Marks a zone pixel nothing has been drawn on yet (never a real colour: pieces only draw opaque pixels). */
const UNCOVERED = 0x00000001;
/** What an uncovered pixel shows if it stays inside the art, and how deep transparency may reach there. */
let pending = new Uint32Array(0);
let reach = new Uint8Array(0);

/** How far (px) a zone's motion can pull the art's edge inward. */
function gapReach(z: Zone) {
  const def = getBehaviour(z.behaviour);
  // Turning things can uncover any part of themselves.
  if (def.params.some((p) => p.id === "angle") || z.behaviour === "dissolve") return 255;
  let m = 1;
  for (const id of ["strength", "depth", "widen", "lick", "squash", "jitter"]) {
    if (def.params.some((p) => p.id === id)) m = Math.max(m, param(z.params, def, id));
  }
  return Math.min(255, Math.ceil(m) + 1);
}

/**
 * Layers with transparency: decide what shows where the art moved away.
 *
 * At the layer's edge the art should really move, so an uncovered pixel turns
 * transparent (and shows the layer below) when it is open to the transparent
 * outside and lies within the motion's reach of the original edge. Everything
 * else keeps the zone's "Gap fill" choice: holes enclosed by the art, and
 * one-pixel cracks between pieces (a pixel with art on both sides), so
 * nothing opens up inside, e.g. the seam row of a breathing body. Bits of the
 * outside that the moving pieces pinch shut are closed too.
 */
function resolveGaps(img: PixelImage, active: [Zone, CompiledZone][], edgeDist: Uint8Array, out: Uint32Array) {
  const w = img.w, h = img.h;
  const n = w * h;
  const originallyOutside = edgeDistance(img).outside;
  const moving = active.filter(([z]) => !noGaps(z.behaviour));
  // A pixel's four neighbours (-1 off the canvas), into a buffer of their
  // own for each place that asks, so none is allocated per pixel.
  const nb4 = (p: number, into: Int32Array) => {
    const x = p % w;
    into[0] = x > 0 ? p - 1 : -1;
    into[1] = x < w - 1 ? p + 1 : -1;
    into[2] = p >= w ? p - w : -1;
    into[3] = p < n - w ? p + w : -1;
    return into;
  };
  const solid = (q: number) => out[q] !== UNCOVERED && A(out[q]) > 0;

  // 1. Which transparent regions are the outside right now? A region is the
  //    outside if it is big or reaches the canvas border; a small enclosed one
  //    is a pocket. Regions are only looked at where they touch the zones.
  if (region.length < n) region = new Uint8Array(n);
  const touched: number[] = [];
  const pockets: number[][] = [];
  const classify = (q0: number) => {
    if (region[q0]) return region[q0];
    const list = [q0];
    region[q0] = 3; // being explored
    touched.push(q0);
    let outside = false;
    for (let k = 0; k < list.length && !outside; k++) {
      const p = list[k];
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || list.length >= POCKET) { outside = true; break; }
      const nb = nb4(p, NB_CLASSIFY);
      for (let j = 0; j < 4; j++) {
        const q = nb[j];
        if (q < 0 || out[q] === UNCOVERED || A(out[q]) > 0) continue;
        if (region[q] === 1) { outside = true; break; }
        if (!region[q]) { region[q] = 3; touched.push(q); list.push(q); }
      }
    }
    for (const p of list) region[p] = outside ? 1 : 2;
    if (!outside) pockets.push(list);
    return region[q0];
  };
  const isOutside = (q: number) => q >= 0 && out[q] !== UNCOVERED && A(out[q]) === 0 && classify(q) === 1;

  // May this uncovered pixel turn transparent? Not deeper than the motion
  // reaches, and not a one-pixel crack with art on both sides.
  const free = (p: number) => {
    if (edgeDist[p] > reach[p]) return false;
    const x = p % w;
    const l = x > 0 && solid(p - 1), r = x < w - 1 && solid(p + 1);
    const u = p >= w && solid(p - w), d = p < n - w && solid(p + w);
    return !((l && r) || (u && d));
  };

  // 2. Uncovered pixels open to the outside turn transparent, spreading inward.
  const stack: number[] = [];
  for (const [, c] of moving) {
    for (let i = 0; i < c.mask.length; i++) {
      const p = c.mask[i];
      if (out[p] !== UNCOVERED) continue;
      const x = p % w;
      if (((x > 0 && isOutside(p - 1)) || (x < w - 1 && isOutside(p + 1)) || (p >= w && isOutside(p - w)) || (p < n - w && isOutside(p + w))) && free(p)) {
        out[p] = 0;
        region[p] = 1;
        touched.push(p);
        stack.push(p);
      }
    }
  }
  while (stack.length) {
    const p = stack.pop()!;
    const nb = nb4(p, NB_SPREAD);
    for (let j = 0; j < 4; j++) {
      const q = nb[j];
      if (q >= 0 && out[q] === UNCOVERED && free(q)) {
        out[q] = 0;
        region[q] = 1;
        touched.push(q);
        stack.push(q);
      }
    }
  }

  // 3. Everything else keeps the zone's "Gap fill" choice.
  for (const [, c] of moving) {
    for (let i = 0; i < c.mask.length; i++) {
      const p = c.mask[i];
      if (out[p] === UNCOVERED) out[p] = pending[p];
    }
  }

  // 4. Pockets: a bit of the outside that moving pieces pinched shut would
  //    show as a speck inside the art. Close it with the colour around it.
  //    (Small holes that are part of the original art are left alone.)
  for (const [, c] of moving) {
    const { x0, y0, x1, y1 } = c.bbox;
    for (let y = Math.max(1, y0 - 2); y <= Math.min(h - 2, y1 + 2); y++) {
      for (let x = Math.max(1, x0 - 2); x <= Math.min(w - 2, x1 + 2); x++) {
        const p = y * w + x;
        if (A(out[p]) === 0 && !region[p] && originallyOutside[p] && (solid(p - 1) || solid(p + 1) || solid(p - w) || solid(p + w))) classify(p);
      }
    }
  }
  for (const list of pockets) {
    // Still closed off (step 2 may have opened it), and pinched from the outside?
    if (!list.every((p) => A(out[p]) === 0 && originallyOutside[p])) continue;
    if (list.some((p) => nb4(p, NB_SPREAD).some((q) => q >= 0 && region[q] === 1))) continue;
    const votes = new Map<number, number>();
    for (const p of list) for (const q of nb4(p, NB_SPREAD)) if (q >= 0 && A(out[q]) > 0) votes.set(out[q], (votes.get(out[q]) ?? 0) + 1);
    let best = 0, top = 0;
    for (const [col, v] of votes) if (v > top) { top = v; best = col; }
    if (best) for (const p of list) out[p] = best;
  }
  for (const p of touched) region[p] = 0;
}

/** Per frame: 1 = transparent pixel that is the outside, 2 = pocket. */
let region = new Uint8Array(0);
const NB_CLASSIFY = new Int32Array(4);
const NB_SPREAD = new Int32Array(4);

/**
 * Per-piece offset (px) and palette shift, recomputed every frame. With Wave
 * on, it's per slice of a piece instead (see wave.ts).
 */
interface PieceMotion {
  ox: Float32Array;
  oy: Float32Array;
  shift: Int8Array;
  /** Grass, hanging: the offset at the free end, which trails the anchor (null: same as ox/oy). */
  tx: Float32Array | null;
  ty: Float32Array | null;
}

/**
 * `stepped`, for a motion that travels from the anchor (`d0`) to the free
 * end (`d1`): each of the M fixed seams engages by the motion where it sits.
 * The seams stay where they are and each moves what's past it by one pixel
 * at most, so a bending blade never tears, even when its tip swings back
 * while its root is still going.
 */
export function steppedLag(d0: number, d1: number, w: number, M: number) {
  let out = 0;
  for (let j = 1; j <= M; j++) {
    const at = (j - 0.5) / M;
    if (at > w) break;
    const d = d0 + (d1 - d0) * at;
    if (j > M - Math.min(M, Math.round(Math.abs(d)))) out += d < 0 ? -1 : 1;
  }
  return out;
}

/**
 * Grass with Each blade: how far (whole px) a blade pixel at bend
 * weight `w` moves when the motion travels from `d0` at the root to `d1` at
 * the tip: the blade's bend, summed up from the root. Across the blade
 * (`whole`), it's scaled so its furthest point moves a whole number of
 * pixels, then rounded: a blade that moves one pixel shifts its upper half,
 * two pixels bend it in two places, never just the last row or two of it.
 * Along it (the slight dip of a bent tip), it's just rounded. Rows next to
 * each other along a blade differ by a pixel at most (the motion is kept
 * within the blade's length, see `pieceMotion`), so it never tears.
 */
export function bladeBend(d0: number, d1: number, w: number, whole = true) {
  return bladeAt(d0, d1, w, whole, whole ? bladeMost(d0, d1) : 0);
}

/** The furthest a blade bent from `d0` to `d1` goes: at the tip, or where the bend turns back. Once per piece. */
function bladeMost(d0: number, d1: number) {
  const a = d1 - d0;
  let most = d0 + a / 2;
  const turn = d1 !== d0 ? -d0 / a : -1;
  if (turn > 0 && turn < 1) {
    const back = d0 * turn + (a * turn * turn) / 2;
    if (Math.abs(back) > Math.abs(most)) most = back;
  }
  return most;
}

/** `bladeBend` at one pixel, with the blade's `bladeMost` already known. */
function bladeAt(d0: number, d1: number, w: number, whole: boolean, most: number) {
  // The bend at u is d0·u + (d1 − d0)·u²/2.
  const at = d0 * w + ((d1 - d0) * w * w) / 2;
  if (!whole) return snap(at);
  const n = snap(most);
  if (n === 0) return 0;
  // Bent into an S (the tip trailing the other way): the smaller bend only
  // shows once it's a whole pixel, so no tip flicks on its own.
  const v = (at * n) / most;
  return Math.sign(v) === Math.sign(n) ? snap(v) : Math.trunc(v);
}

function splat(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  if (z.behaviour === "breathe") return breathe(img, z, c, ph, out);
  if (z.behaviour === "fire") return fire(img, z, c, ph, out);
  const { w, h } = img;
  // Each blade: the wave runs along every blade as one bend (see pieceMotion), not in slices.
  const wave = c.pieceReach ? null : waveField(img, z, c, ph);
  const m = pieceMotion(img, z, c, ph, wave);
  const { px, xs, ys, wa } = c;
  // What moves together: a piece, or one slice of it.
  const piece = wave ? wave.cell : c.piece;
  if (wave) scratch(px.length);
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);

  // Per-pixel colour effects (water glints, shimmer).
  let pixelShift: ((i: number) => number) | null = null;
  /** The colour pixelShift wants for this pixel instead of a step along the ramp (a glint in a picked colour); -1: none. */
  let painted = -1;
  if (z.behaviour === "water") {
    const amount = P("glints");
    const rings = ripples(z, c, ph);
    if (amount > 0 || rings) {
      const gs = cycles(P("glintSpeed"));
      const dash = Math.max(1, Math.round(P("glintSize")));
      const gold = P("glintColours") === 1 ? hexToPacked(z.color) : -1;
      // Glints are short horizontal dashes (2–3 px share one key) that wink
      // on briefly. Only a sparse subset of the brighter half takes part,
      // and the very brightest pixels may dip instead.
      pixelShift = (i) => {
        if (rings) {
          const r = rings(xs[i], ys[i]);
          if (r) return r;
        }
        if (amount <= 0 || c.lumRank[i] < 0.5) return 0;
        const x = xs[i];
        const y = ys[i];
        const key = hash(Math.floor((x + y * 5) / dash), y, z.seed);
        if (key > amount * 0.35) return 0;
        const s = Math.sin(TAU * (gs * ph + key * 97.0));
        if (s > 0.6) {
          painted = gold;
          return 1;
        }
        if (s < -0.85 && c.lumRank[i] > 0.9) return -1;
        return 0;
      };
    }
  } else if (z.behaviour === "shimmer") {
    const I = Math.round(P("intensity"));
    const cyc = cycles(P("speed"));
    const a = (P("direction") * Math.PI) / 180;
    const dx = Math.cos(a);
    const dy = -Math.sin(a);
    const lambda = Math.max(1, P("waveLength"));
    const vari = P("variation");
    const delay = P("delay");
    const way = P("shift");
    pixelShift = (i) => {
      const s = Math.sin(TAU * (cyc * ph + delay - (xs[i] * dx + ys[i] * dy) / lambda + vari * 0.6 * hash(px[i], z.seed)));
      return snap(I * (way === 0 ? s : (way === 1 ? 0.5 : -0.5) * (1 + s)));
    };
  }

  const clip = z.behaviour === "water";

  // Each blade: where a blade bends away, the ground beside it shows (with
  // Gap fill Original), not the blade a second time.
  // Against open air (a layer with transparency) it's cleared, so the layer below shows.
  if (c.under && P("gap") === 0) for (let i = 0; i < px.length; i++) {
    const u = c.under[i];
    if (u >= 0) out[px[i]] = img.data[u];
    else if (u === AIR) out[px[i]] = 0;
  }

  // Bending zones (grass, hanging): number of possible one-pixel steps.
  const steps = wa ? Math.max(1, Math.ceil(P("strength") * c.bendScale * (1 + 0.35 * P("variation")) - 0.25)) : 0;
  // Each blade: whether the wind blows across the blades (or along them).
  const across = Math.abs(Math.cos((P("direction") * Math.PI) / 180)) >= Math.SQRT1_2;
  // Each blade: how far each blade bends at most, worked out once per blade.
  let mostX: Float64Array | null = null;
  let mostY: Float64Array | null = null;
  if (wa && c.pieceReach) {
    mostX = new Float64Array(m.ox.length);
    mostY = new Float64Array(m.ox.length);
    for (let k = 0; k < m.ox.length; k++) {
      mostX[k] = bladeMost(m.ox[k], m.tx ? m.tx[k] : m.ox[k]);
      mostY[k] = bladeMost(m.oy[k], m.ty ? m.ty[k] : m.oy[k]);
    }
  }

  // Pieces that move whole: how far, worked out once per piece.
  const wholeX = wa ? null : Int32Array.from(m.ox, (v) => snap(v));
  const wholeY = wa ? null : Int32Array.from(m.oy, (v) => snap(v));

  for (let i = 0; i < px.length; i++) {
    const k = piece[i];
    let dx: number;
    let dy: number;
    if (wa) {
      if (mostX && mostY) {
        // Each blade: the bend itself, to the nearest whole pixel. A small
        // sway shifts the upper half of a blade, a bigger one bends it in
        // two or three places, so the whole blade moves, not just its tip.
        dx = bladeAt(m.ox[k], m.tx ? m.tx[k] : m.ox[k], wa[i], across, mostX[k]);
        dy = bladeAt(m.oy[k], m.ty ? m.ty[k] : m.oy[k], wa[i], !across, mostY[k]);
      } else if (m.tx && m.ty) {
        // The bend travels from the anchor to the free end.
        dx = steppedLag(m.ox[k], m.tx[k], wa[i], steps);
        dy = steppedLag(m.oy[k], m.ty[k], wa[i], steps);
      } else {
        dx = stepped(m.ox[k], wa[i], steps);
        dy = stepped(m.oy[k], wa[i], steps);
      }
    } else {
      dx = wholeX![k];
      dy = wholeY![k];
    }
    const nx = xs[i] + dx;
    const ny = ys[i] + dy;
    if (!wave) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      // Water stays inside its banks instead of sliding over the shoreline
      // (what's stacked on it, like a boat, needn't).
      if (clip && !c.inZone[ny * w + nx] && !c.carried?.[i]) continue;
    }

    let s = m.shift[k];
    painted = -1;
    if (pixelShift) s += pixelShift(i);
    const col = painted >= 0 ? painted : shade(c, img.data[px[i]], s, i);
    if (wave) {
      sdx[i] = dx;
      sdy[i] = dy;
      scol[i] = col;
    } else out[ny * w + nx] = col;
  }
  if (wave) paste(img, c, out, clip ? c.inZone : null);
  const under = c.under;
  // Each blade: a blade pixel left see-through (cleared for the open air,
  // or by the gap fill along the art's edge) that ended up enclosed by art
  // (parts of a flower swaying apart) is a pinhole, not air: it keeps its colour.
  // (Mostly surrounded by art; twice, for a gap two pixels wide.)
  if (under && P("gap") === 0) for (let round = 0; round < 2; round++) for (let i = 0; i < px.length; i++) {
    const p = px[i];
    if (under[i] === -1 || A(out[p]) > 0 || A(img.data[p]) === 0) continue;
    const x = xs[i], y = ys[i];
    let art = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy;
      if ((dx || dy) && X >= 0 && Y >= 0 && X < w && Y < h && A(out[Y * w + X]) > 0) art++;
    }
    if (art >= 4) out[p] = img.data[p];
  }
}

/**
 * Water, Ripples: rings spreading on the surface where drops land, a step
 * lighter than the water, flattened like a pond seen from the side. A drop
 * lands as a bright speck, its ring widens and breaks up as it fades. Each
 * drop lands once per cycle at its own spot, so the loop is seamless and a
 * longer loop shows the same rings at the same moments.
 */
function ripples(z: Zone, c: CompiledZone, ph: number) {
  const def = getBehaviour("water");
  const count = Math.round(param(z.params, def, "ripples"));
  if (count <= 0 || c.px.length === 0) return null;
  const size = param(z.params, def, "rippleSize");
  const cyc = cycles(param(z.params, def, "rippleSpeed"));
  // Ring pixels this frame (x, y packed) and how many steps lighter they go.
  const lit = new Map<number, number>();
  const set = (x: number, y: number, k: number) => {
    const key = y * 65536 + x;
    if ((lit.get(key) ?? 0) < k) lit.set(key, k);
  };
  const FLAT = param(z.params, def, "ringShape") === 1 ? 1 : 0.4;
  const far = param(z.params, def, "perspective");
  for (let j = 0; j < count; j++) {
    const u = cyc * ph + j / count + (0.5 * hash(z.seed, j, 11)) / count;
    const t = (u - Math.floor(u)) / 0.8;
    // Each drop has a quiet spell after its ring is gone.
    if (t >= 1) continue;
    const i = Math.floor(hash(z.seed, j, 12) * c.px.length);
    const x0 = c.xs[i], y0 = c.ys[i];
    if (t < 0.12) {
      set(x0, y0, 2);
      continue;
    }
    // A clean one-pixel ellipse, brighter while young, breaking up as it fades.
    const r = Math.max(1, size * (1 - hash(z.seed, j, 13) * 0.4) * t * (far > 0 ? nearness(c, y0, far) : 1));
    const k = t < 0.45 ? 2 : 1;
    const steps = Math.max(8, Math.ceil(TAU * r * 1.5));
    for (let a = 0; a < steps; a++) {
      const x = Math.round(x0 + r * Math.cos((TAU * a) / steps));
      const y = Math.round(y0 + r * FLAT * Math.sin((TAU * a) / steps));
      if (t > 0.6 && hash(x, y, j * 7 + Math.floor(t * 6)) < (t - 0.6) / 0.4) continue;
      set(x, y, k);
    }
  }
  if (!lit.size) return null;
  return (x: number, y: number) => lit.get(y * 65536 + x) ?? 0;
}

/** Water, Perspective: how close to you row `y` is, from the area's far edge (1 - 0.8 of Perspective) to its near one (1). */
function nearness(c: CompiledZone, y: number, far: number) {
  return 1 - 0.8 * far * (1 - (y - c.bbox.y0) / Math.max(1, c.bbox.y1 - c.bbox.y0));
}

/** Whether a swaying zone's wave runs along each plant's stem (pieceMotion). */
const rollsAlongStem = (z: Zone, c: CompiledZone, wave: WaveField | null) =>
  !!(wave && c.pieceStem && c.pieceStemSpan && param(z.params, getBehaviour(z.behaviour), "waveFrom") === 2);

/**
 * How far along the wind each piece of a swaying zone sits (or along its
 * stem), in shares of the picture: drives the travelling wave.
 */
function windAlong(img: PixelImage, c: CompiledZone, angle: number, stemFlow: boolean) {
  const ref = Math.max(img.w, img.h);
  const dx = Math.cos(angle), dy = -Math.sin(angle);
  return (k: number) => (stemFlow ? c.pieceStem![k] / ref : (c.pieceCx[k] * dx + c.pieceCy[k] * dy) / ref);
}

/** Where the travelling wave starts: the first piece it reaches. */
function rollFrom(c: CompiledZone, alongOf: (k: number) => number) {
  let from = Infinity;
  for (let k = 0; k < c.pieceCount; k++) from = Math.min(from, alongOf(k));
  return Number.isFinite(from) ? from : 0;
}

/**
 * How far into its shape a mode's built-in Swing, Gust or Gust rhythm is
 * when a node plugged into that socket starts: plugged in, it plays on the
 * loop's own clock from where the wind first reaches the zone (see
 * pieceMotion, renderWind), so a built-in unfolded into a curve is drawn
 * this much on to look as it did (at the zone's settings now: a keyed
 * Spread or Wind may drift a little from it).
 */
export function builtInLead(z: Zone, socket: string, img: PixelImage | null, c: CompiledZone | null): number {
  if (z.behaviour === "wind") return socket === "@shape" ? gustLead(z.seed) : 0;
  if (!img || !c || (socket !== "@shape" && socket !== "@swell")) return 0;
  if (z.behaviour !== "leaves" && z.behaviour !== "grass" && z.behaviour !== "hanging") return 0;
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);
  const wave = c.pieceReach ? null : waveField(img, z, c);
  const from = rollFrom(c, windAlong(img, c, (P("direction") * Math.PI) / 180, rollsAlongStem(z, c, wave)));
  return -P("spread") * from * (socket === "@swell" ? 0.75 : 1.5);
}

/** Compute every piece's (or slice's) offset for this frame. */
function pieceMotion(img: PixelImage, z: Zone, c: CompiledZone, ph: number, wave: WaveField | null): PieceMotion {
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);
  const pieces = c.pieceCount;
  // With Wave, every slice of a piece runs the piece's motion a little late.
  const n = wave ? wave.count : pieces;
  const pieceOf = (j: number) => (wave ? wave.cellPiece[j] : j);
  // Without slices, Timing and Reach plugged in still reach each piece.
  const own = wave ? null : pieceField(img, z, c, ph);
  const lagOf = (j: number) => (wave ? wave.lag[j] : own ? own.lag[j] : 0);
  const envOf = (j: number) => (wave ? wave.env[j] : own ? own.env[j] : 1);
  const ox = new Float32Array(n);
  const oy = new Float32Array(n);
  const shift = new Int8Array(n);
  const delay = P("delay");
  let tx: Float32Array | null = null;
  let ty: Float32Array | null = null;

  switch (z.behaviour) {
    case "leaves":
    case "grass":
    case "hanging":
    case "bob":
    case "clouds": {
      const amp = P("strength");
      const cyc = cycles(P("speed"));
      const baseA = (P("direction") * Math.PI) / 180;
      // Float moves as one, unless split: then each piece floats on its own.
      const bobSplit = z.behaviour === "bob" && pieces > 1;
      const vari = z.behaviour === "bob" ? (bobSplit ? P("variation") : 0) : P("variation");
      const stagger = bobSplit ? P("stagger") : 0;
      const spanX = Math.max(1, c.bbox.x1 - c.bbox.x0);
      const gust = z.behaviour === "bob" || z.behaviour === "clouds" ? 0 : P("gusts");
      const spr = z.behaviour === "bob" || z.behaviour === "clouds" ? 0 : P("spread");
      const gustCyc = cycles(1);
      const dwell = P("dwell") || 1;
      const depth = z.behaviour === "leaves" ? P("depth") : 0;
      // Path: 0 sway (line), 1 arc (pendulum lift), 2 orbit (small loop).
      const path =
        z.behaviour === "leaves" || z.behaviour === "bob" ? P("path")
        : z.behaviour === "grass" ? 3 // sway with a slight dip at the tips
        : z.behaviour === "hanging" ? 1
        : 0;
      // Grass and hanging strands behave as one field: neighbours share
      // nearly the same timing (smooth noise across the field, a little
      // per-tuft jitter), they bend only along the wind, and amplitude
      // varies gently. Leaves and clouds stay individually varied. With the
      // wave along the stem (grass), the pieces of one plant keep in step
      // with their neighbours along it, and the ones further out from the
      // root swing more.
      const stemFlow = rollsAlongStem(z, c, wave);
      const field = z.behaviour === "grass" || z.behaviour === "hanging" || stemFlow;
      // Grass doesn't sway like a metronome: a second, quicker swing joins
      // in, its timing drifting along the shape, so no two places (and no
      // two halves of a swing) look quite alike. Whole cycles only, still seamless.
      const organic = z.behaviour === "grass";
      // Its tips trail the root a little, and the wind pushes it over
      // further than it swings back.
      // With Each blade, Wave lets the tip trail further: the bend rolls up
      // the blade from its root. (Never so far that a blade would bend both
      // ways at once.)
      const tipLag = Math.min(0.3, (z.behaviour === "grass" ? 0.12 : 0) +
        (c.pieceReach ? 0.25 * (waveSettings(z)?.amount ?? 0) : 0));
      // How far over it leans (0..1 of the swing's reach): a steady wind
      // swings it further downwind than back; a gust holds it over, so the
      // gust shows whatever part of the swing it meets (see `held`).
      const lean = z.behaviour === "grass" ? 0.3 : 0;
      // Sockets (sockets.ts): one swing drawn by hand, gusts on a rhythm of
      // its own. Each piece reads them at its own place and moment.
      const swing = plug(z, "@shape", img, c, 1 / cyc);
      const rhythm = gust || plugged(z, "@swell") ? plug(z, "@swell", img, c) : null;
      const alongOf = windAlong(img, c, baseA, stemFlow);
      // The wind's lull and peak over the loop: Gusts', or the rhythm's
      // plugged in (unfolded, it's the same), read at every frame the loop shows.
      let lull = 1 - gust, peak = 1;
      if (lean && rhythm) {
        // shortcut: read at the zone's middle; a rhythm that gusts differently across the zone (a Gradient times it) takes the middle's lull and peak, so where it's stronger a lull may not swing back past rest, and where weaker a gust holds less.
        const mid = centreOf(c);
        const F = frameTotal();
        lull = Infinity;
        peak = -Infinity;
        for (let i = 0; i < F; i++) {
          const v = Math.max(0, rhythm(i / F, mid));
          if (v < lull) lull = v;
          if (v > peak) peak = v;
        }
      }
      // Plugged in, they roll from the first piece the wind reaches: there
      // each plays as its node shows it at the playhead, wherever the zone
      // sits in the picture.
      const from = swing || rhythm ? rollFrom(c, alongOf) : 0;
      // (The built-in's own phase, an orbit's lift too, stays as it was.)
      const ahead = swing ? spr * from * 1.5 : 0;
      const pl: Place = { x: 0, y: 0, r: 0, p: -1 };
      if (tipLag) {
        tx = new Float32Array(n);
        ty = new Float32Array(n);
      }
      for (let j = 0; j < n; j++) {
        const k = pieceOf(j);
        const r1 = c.pieceRand[k * 3];
        const r2 = c.pieceRand[k * 3 + 1];
        const r3 = c.pieceRand[k * 3 + 2];
        const along = alongOf(k);
        const where = stemFlow ? c.pieceStem![k] : c.pieceCx[k];
        const jitter = field
          ? 0.55 * (smoothNoise(where / 14, z.seed) - 0.5) + (stemFlow ? 0.08 : 0.2) * (r1 - 0.5)
          : (r1 - 0.5) * 0.9;
        const twist = organic ? TAU * smoothNoise(where / 20 + k * (field ? 0 : 0.37), z.seed + 11) : 0;
        const out = stemFlow ? 0.6 + 0.4 * Math.sqrt(Math.min(1, c.pieceStem![k] / Math.max(1, c.pieceStemSpan![k]))) : 1;
        const phase = cyc * ph + delay - spr * along * 1.5 + vari * jitter -
          stagger * ((c.pieceCx[k] - c.bbox.x0) / spanX) - lagOf(j);
        pl.x = c.pieceCx[k]; pl.y = c.pieceCy[k]; pl.r = r1;
        // Gusts: a slow swell that rolls across the zone (or the rhythm plugged in, rolling the same way).
        const env = rhythm
          ? Math.max(0, rhythm(ph + (delay - spr * (along - from) * 0.75) / gustCyc, pl))
          : 1 - gust * (0.5 + 0.5 * Math.cos(TAU * (gustCyc * ph + delay - spr * along * 0.75)));
        // Depth: outer, lit clumps move fully; deep shadowed ones less.
        const reach = 1 - depth * 0.75 * (1 - c.pieceOuter[k]);
        const own = 1 + vari * (r2 - 0.5) * (field ? 0.35 : 0.7);
        let ampK: number;
        // Each blade: tips move by the blade's length, and never so far that
        // one row of it would part from the next. The gust and Reach scale
        // what's left, so a strong Bend still swells and lulls with them.
        if (c.pieceReach && c.pieceStemSpan) {
          const most = c.pieceStemSpan[k] / (2 * Math.max(1, P("stiffness")));
          ampK = Math.min(Math.min(amp * reach * out * own * c.pieceReach[k], most) * env * envOf(j), most);
        } else ampK = amp * env * reach * out * envOf(j) * own;
        // Leaning: a steady wind holds it `lean` over; a gust that rises half
        // the wind over the lull, or to the loop's peak (at least a quarter of
        // the wind; smaller ones hold less), holds it at least 65% and 0.6 px
        // over, so it never rounds away on the back-swing; the swing gets the rest.
        const held = lean ? lean + (clamp(Math.max(0.65, 0.5 + 0.3 / Math.max(1e-6, ampK)), lean, 1) - lean) * clamp((env - lull) / clamp(peak - lull, 0.25, 0.5), 0, 1) : 0;
        const ang = field ? baseA : baseA + vari * (r3 - 0.5) * 0.9;
        const dx = Math.cos(ang);
        const dy = -Math.sin(ang);
        // "Up" relative to the motion direction: rotate (dx,dy) by -90°.
        const ux = dy;
        const uy = -dx;
        const at = (lag: number, outX: Float32Array, outY: Float32Array) => {
          const th = TAU * (phase - lag);
          // (Clamped, not scaled down: the full reach stays, with a brief
          // hold at the far end of some swings.)
          let s = swing ? swing(phase - lag + ahead, pl) : organic ? Math.sin(th) + 0.3 * Math.sin(2 * th + twist) : Math.sin(th);
          if (s > 1) s = 1;
          else if (s < -1) s = -1;
          if (dwell !== 1) s = Math.sign(s) * Math.pow(Math.abs(s), dwell);
          // Leaning with the wind: the full swing downwind, less back.
          const a = s * (1 - held) + held;
          let b = 0; // along the "up" perpendicular
          if (path === 1) b = (field ? 0.2 : 0.45) * s * s;
          else if (path === 2) b = 0.5 * (1 - Math.cos(th));
          else if (path === 3) b = -0.2 * a * a;
          outX[j] = ampK * (dx * a + ux * b);
          outY[j] = ampK * (dy * a + uy * b);
        };
        at(0, ox, oy);
        if (tx && ty) at(tipLag, tx, ty);
      }
      break;
    }
    case "water": {
      const ripple = plug(z, "@shape", img, c, 1 / cycles(P("speed")));
      const pl: Place = { x: 0, y: 0, r: 0, p: -1 };
      const amp = P("strength");
      const cyc = cycles(P("speed"));
      const lambda = Math.max(1, P("waveLength"));
      const vari = P("variation");
      const band = Math.max(1, Math.round(P("band")));
      const far = P("perspective"), H = Math.max(1, c.bbox.y1 - c.bbox.y0);
      for (let j = 0; j < n; j++) {
        const k = pieceOf(j);
        const y = c.bbox.y0 + k * band;
        // Perspective: crests bunch up toward the far edge (the row's distance with each row as deep as it looks), and move less.
        const near = far > 0 ? nearness(c, y, far) : 1;
        const crest = far > 0 ? (H * Math.log(near / (1 - 0.8 * far))) / (0.8 * far * lambda) : y / lambda;
        const phase = cyc * ph + delay - crest + vari * (c.pieceRand[(k * 3) % c.pieceRand.length] - 0.5) * 0.6 - lagOf(j);
        if (ripple) {
          pl.x = (c.bbox.x0 + c.bbox.x1) / 2; pl.y = y; pl.r = c.pieceRand[(k * 3) % c.pieceRand.length];
        }
        ox[j] = amp * near * envOf(j) * (ripple ? ripple(phase, pl) : Math.sin(TAU * phase));
      }
      break;
    }
    case "flicker": {
      const I = Math.round(P("intensity"));
      const steps = cycles(P("speed"));
      const jitter = P("jitter");
      const vari = P("variation");
      const way = P("shift");
      for (let j = 0; j < n; j++) {
        const k = pieceOf(j);
        // Wave: each flicker sweeps through the piece, slice after slice.
        const step = (((Math.floor(ph * steps - lagOf(j)) % steps) + steps) % steps);
        // Pieces either follow a shared beat or their own, mixed by variation.
        const own = c.pieceRand[k * 3] < vari;
        const key = own ? k + 1 : 0;
        const r = hash(z.seed, key, step);
        shift[j] = way === 0 ? clamp(Math.round((r * 2 - 1) * (I + 0.49)), -I, I) : (way === 1 ? 1 : -1) * clamp(Math.round(r * (I + 0.98) - 0.49), 0, I);
        oy[j] = -jitter * envOf(j) * hash(z.seed + 17, key, step);
      }
      break;
    }
  }
  return { ox, oy, shift, tx, ty };
}

/**
 * Breathe, the way it's done by hand: the body stretches at fixed seam rows
 * (around the stretch point) and widens at fixed seam columns. Seams never
 * move; only how many are engaged changes with the breath.
 *
 * Flow: a seam doesn't engage across the whole body on one frame. Each
 * column steps up at its own moment (see `breatheTimes`), the middle first
 * and rolling outward, spread evenly so a column or two steps every frame.
 *
 * Feather: a column doesn't snap; for a few frames around its step, the
 * pixels that change show a colour in between the two, like a smooth edge
 * crossing a pixel. Art colours picks the nearest colour the art already
 * has; Blend mixes a new one.
 */
function breathe(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  const { w, h } = img;
  const def = getBehaviour("breathe");
  const P = (id: string) => param(z.params, def, id);
  const { px, xs, ys, wa, wb, breath } = c;
  if (!wa || !wb || !breath) return;
  const depth = P("depth");
  const widen = P("widen");
  const cyc = cycles(P("speed"));
  const hold = P("hold");
  const pivot = P("pivot");
  const spread = P("softness");
  const flow = P("flow");
  const feather = P("feather");
  const mixNew = P("inbetween") === 1;
  const delay = P("delay");
  const a = (P("direction") * Math.PI) / 180;
  const ax = Math.cos(a), ay = -Math.sin(a); // rise
  const sx = -ay, sy = ax; // sideways

  // Fixed rise seams spread around the stretch point. A fractional Rise
  // engages the last seam on only some of the columns.
  const M = Math.min(3, Math.max(0, Math.ceil(depth - 0.05)));
  const seams: number[] = [];
  for (let k = 0; k < M; k++) seams.push(M === 1 ? pivot : pivot + spread * (k / (M - 1) - 0.5));
  const lowest = M > 0 ? seams[0] : pivot;
  // Fixed widen seams on each side, inside to out.
  const Mw = Math.min(3, Math.max(0, Math.ceil(widen - 0.05)));
  const wseams: number[] = [];
  for (let k = 0; k < Mw; k++) wseams.push(Mw === 1 ? 0.45 : 0.3 + (0.4 * k) / (Mw - 1));

  // Breath amount per piece. Split into pieces, each creature breathes with
  // its own timing and depth.
  const wave = waveField(img, z, c, ph);
  // With Wave, every slice of a piece (see wave.ts) breathes a little later.
  const unit = wave ? wave.cell : c.piece;
  const n = wave ? wave.count : c.pieceCount;
  const split = c.pieceCount > 1;
  const vari = split ? P("variation") : 0;
  const stagger = split ? P("stagger") : 0;
  const spanX = Math.max(1, c.bbox.x1 - c.bbox.x0);
  const amount = new Float32Array(n);
  // Breath socket (sockets.ts): one breath drawn by hand, 0 rest to 1 full.
  const drawn = plug(z, "@shape", img, c, 1 / cyc);
  const pl: Place = { x: 0, y: 0, r: 0, p: -1 };
  for (let j = 0; j < n; j++) {
    const k = wave ? wave.cellPiece[j] : j;
    const dt = vari * (c.pieceRand[k * 3] - 0.5) * 0.9 - stagger * ((c.pieceCx[k] - c.bbox.x0) / spanX) -
      (wave ? wave.lag[j] : 0);
    // only shallower: seams stay within M
    const deep = (1 - vari * c.pieceRand[k * 3 + 1] * 0.4) * (wave ? wave.env[j] : 1);
    if (drawn) {
      pl.x = c.pieceCx[k]; pl.y = c.pieceCy[k]; pl.r = c.pieceRand[k * 3];
      amount[j] = deep * clamp(drawn(cyc * ph + delay + dt, pl), 0, 1);
    } else amount[j] = deep * breathCurve(cyc * ph + delay + dt, hold);
  }

  // How far a column is through its step on a seam, 0..1. Flow 0 steps every
  // column halfway through; Feather widens each step into a fade, kept
  // inside the breath so the rest pose stays exact.
  const fade = feather * 0.4;
  const sharpAt = (e: number, t: number) => e + fade / 2 + (1 - fade) * (0.5 + flow * 0.98 * (t - 0.5));
  // Feathered, each column moves through all its steps back to back (no
  // pause after each pixel), the columns' runs staggered by Flow. A
  // fractional Rise gives the last step only to the columns that would have
  // reached it.
  const gap = Math.max(fade, 1 - 1.3 * feather);
  const step = (A: number, D: number, count: number, e: number, t: number, t0: number) => {
    if (fade === 0) return A >= sharpAt(e, t) ? 1 : 0;
    const r = sharpAt(count - 1, t0) <= D ? count : count - 1;
    if (e >= r) return 0;
    const g = r > 1 ? gap : 1;
    const R = r - fade - (r - 1) * g;
    const at = e * g + fade / 2 + R * (0.5 + flow * 0.98 * (t0 - 0.5));
    return clamp(((A / D) * r - at) / fade + 0.5, 0, 1);
  };

  const N = px.length;
  if (mid.length < N) {
    moveLo = new Int16Array(N * 2);
    moveHi = new Int16Array(N * 2);
    mid = new Float32Array(N);
  }
  let fading = false;
  for (let i = 0; i < N; i++) {
    const u = wa[i];
    const sv = wb[i];
    const b = amount[unit[i]];
    let riseLo = 0, riseHi = 0, sideLo = 0, sideHi = 0, part = 0;
    // Rise: the top seams engage first; count the engaged ones below this pixel.
    const A = depth * b;
    for (let e = 0; e < M; e++) {
      if (u < seams[M - 1 - e]) continue;
      const s = step(A, depth, M, e, breath[i * 6 + e], breath[i * 6]);
      if (s >= 1) riseLo++;
      if (s > 0) riseHi++;
      if (s > 0 && s < 1) part = Math.max(part, s);
    }
    // Widen: outermost seams engage first; only above the stretch line.
    if (Mw > 0 && u >= lowest) {
      const W = widen * b;
      const as = Math.abs(sv);
      for (let e = 0; e < Mw; e++) {
        if (as < wseams[Mw - 1 - e]) continue;
        const s = step(W, widen, Mw, e, breath[i * 6 + 3 + e], breath[i * 6 + 3]);
        if (s >= 1) sideLo++;
        if (s > 0) sideHi++;
        if (s > 0 && s < 1) part = Math.max(part, s);
      }
      if (sv < 0) {
        sideLo = -sideLo;
        sideHi = -sideHi;
      }
    }
    moveLo[i * 2] = Math.round(ax * riseLo + sx * sideLo);
    moveLo[i * 2 + 1] = Math.round(ay * riseLo + sy * sideLo);
    moveHi[i * 2] = Math.round(ax * riseHi + sx * sideHi);
    moveHi[i * 2 + 1] = Math.round(ay * riseHi + sy * sideHi);
    mid[i] = part;
    if (part > 0) fading = true;
  }

  const place = (move: Int16Array, into: Uint32Array) => {
    if (wave) {
      scratch(N);
      for (let i = 0; i < N; i++) {
        sdx[i] = move[i * 2];
        sdy[i] = move[i * 2 + 1];
        scol[i] = img.data[px[i]];
      }
      paste(img, c, into, null);
      return;
    }
    for (let i = 0; i < N; i++) {
      const nx = xs[i] + move[i * 2];
      const ny = ys[i] + move[i * 2 + 1];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      into[ny * w + nx] = img.data[px[i]];
    }
  };
  if (!fading) return place(moveLo, out);

  // Both whole-pixel poses, before and after the steps under way, then the
  // pixels that differ take a colour in between.
  if (lo.length < w * h) {
    lo = new Uint32Array(w * h);
    fadeAt = new Float32Array(w * h);
  }
  lo.set(out);
  place(moveLo, lo);
  place(moveHi, out);
  const marks: number[] = [];
  for (let i = 0; i < N; i++) {
    if (mid[i] === 0) continue;
    for (const move of [moveLo, moveHi]) {
      const nx = xs[i] + move[i * 2], ny = ys[i] + move[i * 2 + 1];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (fadeAt[q] === 0) marks.push(q);
      fadeAt[q] = Math.max(fadeAt[q], mid[i]);
    }
  }
  for (const q of marks) {
    const s = fadeAt[q];
    fadeAt[q] = 0;
    const p = lo[q], r = out[q];
    if (p === r) continue;
    out[q] = between(c, p, r, s, mixNew);
  }
}
/** The zone's own colours, without those of zones stacked on it. */
function ownColours(c: CompiledZone) {
  let own = owned.get(c);
  if (!own) {
    own = new Set();
    for (let i = 0; i < c.px.length; i++) if (!c.carried?.[i]) own.add(c.palette[c.pal[i]]);
    owned.set(c, own);
  }
  return own;
}
const owned = new WeakMap<CompiledZone, Set<number>>();
let moveLo = new Int16Array(0);
let moveHi = new Int16Array(0);
let mid = new Float32Array(0);
let lo = new Uint32Array(0);
let fadeAt = new Float32Array(0);

/**
 * The colour a pixel shows `s` of the way from `p` to `r`: their mix, or with
 * art colours only, the zone's colour nearest the mix (often one of the two,
 * or the shade between them on a ramp). Empty pixels can't be half there:
 * those switch halfway.
 */
function between(c: CompiledZone, p: number, r: number, s: number, mixNew: boolean) {
  const own = ownColours(c);
  if (p === UNCOVERED || r === UNCOVERED || A(p) < 255 || A(r) < 255 || !own.has(p) || !own.has(r)) return s < 0.5 ? p : r;
  const mix = blend(p, r, s);
  if (mixNew) return mix;
  let best = s < 0.5 ? p : r, bestD = colorDist(mix, best);
  for (const q of own) {
    const d = colorDist(mix, q);
    if (d < bestD) { bestD = d; best = q; }
  }
  return best;
}

/**
 * Fire: rows sway in a wave that travels upward, tongues stretch up from the
 * tips, and hot pockets rise through the palette. The base stays planted.
 */
function fire(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  const { w, h } = img;
  const def = getBehaviour("fire");
  const P = (id: string) => param(z.params, def, id);
  const { px, xs, ys, wa } = c;
  if (!wa) return;
  const sway = P("strength");
  const lick = P("lick");
  const cyc = cycles(P("speed"));
  const lambda = Math.max(2, P("waveLength"));
  const I = Math.round(P("intensity"));
  const vari = P("variation");
  const width = Math.max(1, Math.round(P("tongue")));
  const recolour = P("colours") === 1 ? flameColours(z, c) : null;
  if (recolour) {
    // What the flame uncovers is flame too (Gap fill: Original).
    for (const p of c.mask) {
      out[p] = recolour.get(out[p]) ?? out[p];
      if (out[p] === UNCOVERED && p < pending.length) pending[p] = recolour.get(pending[p]) ?? pending[p];
    }
  }
  for (let i = 0; i < px.length; i++) {
    const hgt = wa[i]; // 0 at the base, 1 at the tips
    const x = xs[i];
    const y = ys[i];
    // Sway: phase increases downward, so crests travel up as time runs.
    const dx = snap(sway * hgt * Math.sin(TAU * (cyc * ph + y / lambda)));
    // Tongues: columns grouped by `width` stretch upward at their own beat.
    const g = Math.floor(x / width);
    const beat = 0.5 + 0.5 * Math.sin(TAU * (cyc * ph + hash(g, z.seed)));
    const dy = -snap(lick * hgt * hgt * beat);
    // Hot pockets drifting up through the colours.
    let s = 0;
    if (I > 0) {
      const heat = Math.sin(TAU * (cyc * ph + y / (lambda * 0.8) + x / 7 + vari * hash(px[i], z.seed)));
      s = snap(I * heat * (0.35 + 0.65 * hgt));
    }
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
    const col = shade(c, img.data[px[i]], s, i);
    out[ny * w + nx] = recolour?.get(col) ?? col;
  }
}

/** Fire in colours of your own: each of the flame's colours, by its brightness, on a ramp from the edge colour through the middle one to the core. */
function flameColours(z: Zone, c: CompiledZone) {
  const core = hexToPacked(z.color);
  const edge = slotColour(z, "edge") ?? darkerShade(core, 3), middle = slotColour(z, "middle") ?? mixColour(edge, core, 0.55);
  let lo = Infinity, hi = -Infinity;
  for (const i of c.pal) {
    lo = Math.min(lo, luma(c.palette[i]));
    hi = Math.max(hi, luma(c.palette[i]));
  }
  const map = new Map<number, number>();
  for (const col of c.palette) {
    if (A(col) < 255) continue;
    const t = hi > lo ? clamp((luma(col) - lo) / (hi - lo), 0, 1) : 1;
    map.set(col, t < 0.5 ? mixColour(edge, middle, t * 2) : mixColour(middle, core, t * 2 - 1));
  }
  return map;
}

/**
 * A colour `s` steps brighter (or darker) along the zone's ramps. It starts
 * from the colour in the picture, not the art: on a stack that's what the
 * zones above did. A colour the zone doesn't have stays as it is.
 */
function shade(c: CompiledZone, col: number, s: number, i: number) {
  if (s === 0) return col;
  // Usually the art's own colour at draw pixel i, whose palette entry is known.
  let ci: number | undefined = c.pal[i];
  if (c.palette[ci] !== col) {
    let at = palIndex.get(c);
    if (!at) palIndex.set(c, (at = new Map(Array.from(c.palette, (p, k) => [p, k]))));
    ci = at.get(col);
  }
  if (ci === undefined) return col;
  if (s > 0) for (let t = 0; t < s; t++) ci = c.palUp[ci];
  else for (let t = 0; t > s; t--) ci = c.palDown[ci];
  return c.palette[ci];
}
const palIndex = new WeakMap<CompiledZone, Map<number, number>>();

/** Smooth 1-D value noise in [0, 1): neighbours get similar values. */
function smoothNoise(x: number, seed: number) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i, seed, 71) * (1 - u) + hash(i + 1, seed, 71) * u;
}

/**
 * Breath curve over one cycle, 0..1: ease in, pause at the top, ease out,
 * pause at the bottom. `hold` is the total fraction of time spent paused.
 */
export function breathCurve(t: number, hold: number) {
  const u = t - Math.floor(t);
  const h = clamp(hold, 0, 0.9);
  const move = (1 - h) / 2;
  const rest = h / 2;
  if (u < move) return 0.5 - 0.5 * Math.cos((Math.PI * u) / move);
  if (u < move + rest) return 1;
  if (u < 2 * move + rest) return 0.5 + 0.5 * Math.cos((Math.PI * (u - move - rest)) / move);
  return 0;
}
