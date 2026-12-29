import { BEHAVIOURS, getBehaviour, param, type ParamDef } from "./behaviours";
import type { CompiledZone } from "./compile";
import type { BehaviourId, PixelImage, Zone } from "./types";
import { A, SPEED_REF, TAU, clamp, cycles, hash, loopScale, luma, pictureOf, sameAsStamp, stampOf, type PictureStamp } from "./util";

/**
 * Sockets: the inside of a zone, opened up.
 *
 * A mode is no black box: its settings and the parts of its motion that
 * decide its rhythm (how one swing goes, when gusts come, which places move
 * first and how far) are sockets. A socket with nothing plugged in plays the
 * mode's own built-in way, exactly as before. Plug a node into it and that
 * part of the motion follows the node instead: a curve you drew, a wave, a
 * painted map, a signal the whole scene shares.
 *
 * Every wire carries one thing: a number that may change over time and from
 * place to place. Nodes are small functions of (time, place).
 *
 * Kinds of sockets:
 * - a setting (every keyable slider): its value over the loop, read once per
 *   frame (where the zone sits);
 * - Timing: how much later each place moves, in cycles of the motion (a map);
 * - Reach: how much of the motion each place gets (0..1), over time too;
 * - Time: the zone's clock (which moment of the loop it shows);
 * - the family's own: Swing, Motion, Breath, Gust, Pulse… one cycle of the
 *   motion; Gusts (when the wind swells); Amount (how much spawns when).
 */

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

export type NodeType =
  // sources over time
  | "value" | "curve" | "wave" | "noise"
  // sources over the art
  | "random" | "gradient" | "radial" | "bright" | "edge" | "map"
  // shared
  | "signal"
  // math
  | "add" | "mul" | "mix" | "remap" | "invert" | "steps"
  // time
  | "delay" | "hold" | "ease" | "pause"
  // editor only: a bend in a wire, passing its input on
  | "reroute";

export interface SNode {
  id: string;
  type: NodeType;
  x: number;
  y: number;
  /** value */
  v?: number;
  /** Output range of sources (0..1 maps onto lo..hi); remap's target. */
  lo?: number;
  hi?: number;
  /**
   * curve, noise: points (t 0..1, v 0..1, and how it eases out of the point
   * toward the next, as keys do: EASE_CODES), sorted by t; periodic over its
   * span. Noise without them uses its random knots.
   */
  pts?: CurvePt[];
  /** curve, noise: eases between points (true) or straight lines. */
  smooth?: boolean;
  /** wave: 0 sine, 1 triangle, 2 square, 3 saw, 4 blip. */
  form?: number;
  /** wave, noise: whole cycles per span (so loops stay seamless). */
  cycles?: number;
  /** wave: where in its cycle it starts (0..1). */
  phase?: number;
  /** wave, noise, curve: each piece runs this much (0..1 of a span) out of step, at random. */
  vary?: number;
  /** noise, random: seed. */
  seed?: number;
  /** gradient: direction it rises toward, degrees (0 right, 90 up). */
  angle?: number;
  /** radial: centre, 0..1 across the zone. */
  cx?: number;
  cy?: number;
  /** map: painted values, one byte per pixel of the layer, run-length coded. */
  map?: string;
  /** signal: the scene signal it plays. */
  signal?: string;
  /** mix: how much of B (when F isn't wired); delay: how far back (0..1 of a span); ease: how strong. */
  amount?: number;
  /** steps: levels; hold: frames each drawing is held. */
  n?: number;
  /** ease: 0 over the whole loop, 1 every cycle of the motion. */
  per?: number;
  /** pause: where it stops (0..1 of the loop) and for how long. */
  at?: number;
  len?: number;
  /** Inputs: port → node id. */
  in?: Partial<Record<Port, string>>;
  /** A name of its own (shown on the box). */
  name?: string;
  /** Muted: passes its first wired input straight through (with none, it's as if unplugged). */
  mute?: boolean;
  /** Folded to its title and ports in the editor (no effect on the motion). */
  fold?: boolean;
  /** Its width in the editor, when resized (no effect on the motion). */
  w?: number;
}

/** A labelled box drawn behind nodes in the editor, to group them (no effect on the motion). */
export interface GraphFrame {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Port = "a" | "b" | "f" | "in" | "by";

/** A curve point: time, value, and (optionally) its way out to the next point. */
export type CurvePt = [t: number, v: number, ease?: number];

/** A point's ease, as keys name them (keys.ts): a curve unfolded from keys keeps each key's. */
export const EASE_CODES = ["smooth", "linear", "in", "out", "hold"] as const;

/** keys.ts `ease`, by code. */
function easeBy(code: number, u: number) {
  switch (code) {
    case 1: return u;
    case 2: return u * u * u;
    case 3: return 1 - (1 - u) ** 3;
    case 4: return 0;
    default: return u * u * (3 - 2 * u);
  }
}

/** A zone's nodes, and which node feeds which socket. */
export interface ZoneGraph {
  nodes: SNode[];
  plugs: Record<string, string>;
  /** Frames grouping nodes in the editor. */
  frames?: GraphFrame[];
}

/** A signal the whole scene shares (Scene wind): its own little graph, `plugs.out` its result. */
export interface SceneSignal {
  id: string;
  name: string;
  graph: ZoneGraph;
}

export const PORTS: Record<NodeType, Port[]> = {
  value: [], curve: [], wave: [], noise: [], random: [], gradient: [], radial: [], bright: [], edge: [], map: [], signal: [],
  add: ["a", "b"], mul: ["a", "b"], mix: ["a", "b", "f"], remap: ["in"], invert: ["in"], steps: ["in"],
  delay: ["in", "by"], hold: ["in"], ease: ["in"], pause: ["in"], reroute: ["in"],
};

/** Nodes whose input, left unwired, is time itself: on their own they retime. */
export const TIME_IN = new Set<NodeType>(["delay", "hold", "ease", "pause"]);
/** Nodes that differ from place to place. */
export const SPATIAL = new Set<NodeType>(["random", "gradient", "radial", "bright", "edge", "map"]);

export const NODE_LABEL: Record<NodeType, string> = {
  value: "Value", curve: "Curve", wave: "Wave", noise: "Noise",
  random: "Random", gradient: "Gradient", radial: "Radial", bright: "Brightness", edge: "Edge", map: "Painted map",
  signal: "Scene signal",
  add: "Add", mul: "Multiply", mix: "Mix", remap: "Range", invert: "Invert", steps: "Steps",
  delay: "Delay", hold: "Hold", ease: "Ease", pause: "Pause", reroute: "Reroute",
};

let seq = 0;
export const newNodeId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

// ---------------------------------------------------------------------------
// Where and when a node is asked
// ---------------------------------------------------------------------------

/**
 * A place in the zone: pixel position, the random number of the piece it
 * belongs to (0..1), and the pixel index (-1 when it isn't one pixel, like
 * the zone as a whole).
 */
export interface Place {
  x: number;
  y: number;
  r: number;
  p: number;
}

/** What spatial nodes measure against: the zone, its art. */
export interface Env {
  img: PixelImage;
  c: CompiledZone | null;
  /** Cycles of the zone's motion per loop (Ease per cycle). */
  cyc: number;
  /** Frames in the loop (Hold). */
  frames: number;
  /** The span `t` covers, in loops (1, or 1/cyc for a socket over one cycle). */
  span: number;
}

type Fn = (t: number, pl: Place, env: Env) => number;

/** The zone's middle: where a setting is read (once per frame). */
export function centreOf(c: CompiledZone | null): Place {
  if (!c) return { x: 0, y: 0, r: 0.5, p: -1 };
  const { x0, y0, x1, y1 } = c.bbox;
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, r: 0.5, p: -1 };
}

/** Frames in the loop, set by whoever renders (Hold counts frames). */
let frames = 0;
export function setFrames(n: number) {
  frames = n > 0 ? Math.round(n) : 0;
}
export const frameTotal = () => frames || Math.max(1, Math.round(loopScale() * SPEED_REF * 12));

/** The scene's signals, set by whoever renders. */
let signals = new Map<string, SceneSignal>();
let signalList: SceneSignal[] | undefined;
/** Goes up each time the scene's signals change (cache keys of whatever reads them). */
let signalRev = 0;
export function setSignals(list: SceneSignal[] | undefined) {
  if (list === signalList) return;
  signalList = list;
  signals = new Map((list ?? []).map((s) => [s.id, s]));
  signalRev++;
}

/** The signals a graph's Scene signal nodes read. */
const readsOf = (g: ZoneGraph) => g.nodes.filter((n) => n.type === "signal" && n.signal).map((n) => n.signal!);

/** Whether signal `from` reads signal `to`, itself or through others (wiring it in would loop). */
export function signalReaches(list: SceneSignal[] | undefined, from: string, to: string): boolean {
  const by = new Map((list ?? []).map((s) => [s.id, s]));
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    if (id === to) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const s = by.get(id);
    return !!s && readsOf(s.graph).some(walk);
  };
  return walk(from);
}

const wrap = (t: number) => t - Math.floor(t);

// ---------------------------------------------------------------------------
// Spatial measures, worked out once per compiled zone
// ---------------------------------------------------------------------------

interface Measure {
  /** Normalised brightness (darkest 0, brightest 1 of the zone's art) per pixel. */
  bright: Float32Array;
  /** 0 on the zone's edge, 1 at its deepest point, per pixel. */
  edge: Float32Array;
}
const measures = new WeakMap<CompiledZone, { m: Measure; from: PictureStamp }>();

function measure(img: PixelImage, c: CompiledZone): Measure {
  const picture = pictureOf(img);
  const hit = measures.get(c);
  if (hit && sameAsStamp(picture, hit.from)) return hit.m;
  const { w, h } = img;
  const { data } = picture;
  const n = w * h;
  const shape = c.px.length ? c.px : c.mask;
  const bright = new Float32Array(n).fill(0.5);
  let lo = 255, hi = 0;
  for (const p of shape) {
    const v = luma(data[p]);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi > lo) for (const p of shape) bright[p] = (luma(data[p]) - lo) / (hi - lo);
  // Edge: rings in from the outside of the shape.
  const inside = new Uint8Array(n);
  for (const p of shape) if (shape === c.mask || A(data[p])) inside[p] = 1;
  const depth = new Int32Array(n);
  let front: number[] = [];
  for (const p of shape) {
    if (!inside[p]) continue;
    const x = p % w, y = (p - x) / w;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !inside[p - 1] || !inside[p + 1] || !inside[p - w] || !inside[p + w]) {
      depth[p] = 1;
      front.push(p);
    }
  }
  let deepest = 1;
  for (let d = 2; front.length; d++) {
    const next: number[] = [];
    for (const p of front) {
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < n && inside[q] && !depth[q]) {
          depth[q] = d;
          deepest = d;
          next.push(q);
        }
      }
    }
    front = next;
  }
  const edge = new Float32Array(n);
  if (deepest > 1) for (const p of shape) edge[p] = depth[p] ? (depth[p] - 1) / (deepest - 1) : 0;
  const m = { bright, edge };
  measures.set(c, { m, from: stampOf(picture) });
  return m;
}

/** Painted maps, decoded once. */
const maps = new Map<string, Uint8Array>();
function mapOf(rle: string, n: number): Uint8Array | null {
  const key = `${n}:${rle}`;
  const hit = maps.get(key);
  if (hit) return hit;
  const out = unrleMap(rle, n);
  if (!out) return null;
  if (maps.size > 32) maps.clear();
  maps.set(key, out);
  return out;
}

/** Run-length code for a painted map: "value:count,value:count…". */
export function rleMap(data: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < data.length;) {
    let j = i;
    while (j < data.length && data[j] === data[i]) j++;
    parts.push(`${data[i]}:${j - i}`);
    i = j;
  }
  return parts.join(",");
}

export function unrleMap(rle: string, n: number): Uint8Array | null {
  const out = new Uint8Array(n);
  let at = 0;
  for (const part of rle.split(",")) {
    if (!part) continue;
    const [v, k] = part.split(":").map(Number);
    if (!Number.isFinite(v) || !Number.isFinite(k) || k < 0) return null;
    out.fill(clamp(v | 0, 0, 255), at, Math.min(n, at + k));
    at += k;
    if (at >= n) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/** A curve's value at t (periodic: after the last point it eases back to the first). */
export function curveAt(pts: CurvePt[] | undefined, t: number, smooth = true): number {
  if (!pts || !pts.length) return 0;
  if (pts.length === 1) return pts[0][1];
  t = wrap(t);
  let i = pts.length - 1;
  for (let k = 0; k < pts.length; k++) if (pts[k][0] <= t) i = k;
  // Before the first point: still on the stretch from the last one, round the seam.
  const a = t < pts[0][0] ? pts[pts.length - 1] : pts[i];
  const bi = t < pts[0][0] ? 0 : (i + 1) % pts.length;
  const b = pts[bi];
  let span = b[0] - a[0];
  let into = t - a[0];
  if (span <= 0) span += 1;
  if (into < 0) into += 1;
  let f = clamp(into / span, 0, 1);
  if (a[2] !== undefined) f = easeBy(a[2], f);
  else if (smooth) f = f * f * (3 - 2 * f);
  return a[1] + (b[1] - a[1]) * f;
}

/** One cycle of a wave (0..1 in, 0..1 out). */
export function waveAt(form: number, u: number): number {
  u = wrap(u);
  switch (form) {
    case 1: return u < 0.5 ? 2 * u : 2 - 2 * u;
    case 2: return u < 0.5 ? 1 : 0;
    case 3: return u;
    case 4: return u < 0.15 ? Math.sin((Math.PI * u) / 0.15) : 0;
    default: return 0.5 - 0.5 * Math.cos(TAU * u);
  }
}

/** Noise's random knots as curve points: `k` evenly spaced levels per span (the curve through them is `loopNoise`). */
export function noiseKnots(k: number, seed: number): CurvePt[] {
  k = Math.max(1, Math.round(k));
  return Array.from({ length: k }, (_, i) => [i / k, hash(seed, i, 77)] as CurvePt);
}

/** A noise node's points: the ones drawn on it, or its random knots. */
export const noisePoints = (n: SNode) => (n.pts?.length ? n.pts : noiseKnots(n.cycles ?? 4, n.seed ?? 1));

/** Seamless value noise: `k` knots per span, eased between them. */
export function loopNoise(t: number, k: number, seed: number, smooth = true): number {
  k = Math.max(1, Math.round(k));
  const x = wrap(t) * k;
  const i = Math.floor(x);
  let f = x - i;
  if (smooth) f = f * f * (3 - 2 * f);
  const a = hash(seed, i % k, 77);
  const b = hash(seed, (i + 1) % k, 77);
  return a + (b - a) * f;
}

const range = (n: SNode, u: number, lo = 0, hi = 1) => (n.lo ?? lo) + ((n.hi ?? hi) - (n.lo ?? lo)) * u;

/** Each piece out of step: a random share of a span, from its piece's number. */
const outOfStep = (n: SNode, pl: Place) => ((n.vary ?? 0) ? (n.vary ?? 0) * hash(Math.floor(pl.r * 1e6), n.seed ?? 3, 11) : 0);

// ---------------------------------------------------------------------------
// Compiling a graph
// ---------------------------------------------------------------------------

interface Compiled {
  fn: Fn;
  /** The graph it's asked from outside of (sets the work one ask may take). */
  graph?: ZoneGraph;
  /** A Scene signal node: the signal it plays. */
  reads?: string;
  /** Whether it changes over time / from place to place (for caching). */
  time: boolean;
  space: boolean;
}

const compiled = new WeakMap<ZoneGraph, Map<string, Compiled | null>>();
/** Signals being read right now (a signal that loops back to itself stops there). */
const reading = new Set<string>();

/**
 * Nodes built so far in a graph: a node feeding several others is built
 * once, and remembers its last answer, so shared branches cost once per ask
 * instead of once per path through them.
 */
const builtNodes = new WeakMap<ZoneGraph, Map<string, Compiled | null>>();

/** What a node computes, with what it depends on. */
function build(g: ZoneGraph, id: string, seen: Set<string>): Compiled | null {
  let done = builtNodes.get(g);
  if (!done) builtNodes.set(g, (done = new Map()));
  if (done.has(id)) return done.get(id)!;
  if (seen.has(id) || seen.size > 64) return null;
  const c = remember(buildNode(g, id, new Set(seen).add(id)));
  // A node cut short by a loop around it isn't kept: it may build whole from elsewhere.
  if (!seen.size || c) done.set(id, c);
  return c;
}

/** The node's function, answering a repeated ask (same moment, place and setting) from its last answer. */
function remember(c: Compiled | null): Compiled | null {
  if (!c) return c;
  const f = c.fn;
  let lt = NaN, lx = NaN, ly = NaN, lr = NaN, lp = NaN, lenv: Env | null = null, lrev = -1, lv = 0;
  c.fn = (t, pl, env) => {
    if (t === lt && pl.x === lx && pl.y === ly && pl.r === lr && pl.p === lp && env === lenv && lrev === signalRev) return lv;
    // Out of work for this ask (a graph built to blow up): the rest reads 0.
    if (--budget < 0) return 0;
    const v = f(t, pl, env);
    // An answer the work ran out under (here or below) isn't kept: the next ask works it out whole.
    if (budget < 0) {
      lt = NaN;
      return v;
    }
    lv = v;
    lt = t; lx = pl.x; ly = pl.y; lr = pl.r; lp = pl.p; lenv = env; lrev = signalRev;
    return lv;
  };
  return c;
}

/**
 * Node evaluations one ask may take: eight per node of the graph and of the
 * scene signals it reads. A graph without time nodes asks each node once; a
 * few Delays or Holds ask some a few times. Only a graph built to split the
 * clock again and again runs out.
 */
const works = new WeakMap<ZoneGraph, { rev: number; work: number }>();
function workFor(g: ZoneGraph): number {
  const hit = works.get(g);
  if (hit && hit.rev === signalRev) return hit.work;
  let nodes = g.nodes.length;
  const seen = new Set<string>();
  const add = (gr: ZoneGraph) => {
    for (const id of readsOf(gr)) {
      const sg = signals.get(id);
      if (!sg || seen.has(id)) continue;
      seen.add(id);
      nodes += sg.graph.nodes.length;
      add(sg.graph);
    }
  };
  add(g);
  const work = clamp(8 * nodes, 256, 16384);
  works.set(g, { rev: signalRev, work });
  return work;
}
let budget = 0;

/** Asks a compiled node, with a fresh work budget. */
function run(c: Compiled, t: number, pl: Place, env: Env): number {
  budget = c.graph ? workFor(c.graph) : 256;
  return c.fn(t, pl, env);
}

function buildNode(g: ZoneGraph, id: string, inner: Set<string>): Compiled | null {
  const n = g.nodes.find((x) => x.id === id);
  if (!n) return null;
  const input = (port: Port): Compiled | null => (n.in?.[port] ? build(g, n.in[port]!, inner) : null);
  const T: Compiled = { fn: (t) => t, time: true, space: false };
  const K = (v: number): Compiled => ({ fn: () => v, time: false, space: false });
  if (n.mute) {
    // Muted: what comes into its first wired port goes straight out; a retime node with
    // nothing wired passes the clock on unchanged; anything else reads as unplugged.
    const first = PORTS[n.type].find((p) => n.in?.[p]);
    // Its own object: the input's is cached, and remembering this one mustn't wrap that one again.
    const through = first ? input(first) : null;
    if (through) return { ...through };
    if (first) return null;
    return TIME_IN.has(n.type) ? T : null;
  }
  switch (n.type) {
    case "value":
      return K(Number.isFinite(n.v) ? n.v! : 0);
    case "curve": {
      const pts = n.pts, smooth = n.smooth !== false;
      // One point (or none) is a flat line: the same at every moment and place.
      const flat = (pts?.length ?? 0) < 2;
      return { fn: (t, pl) => range(n, curveAt(pts, t - outOfStep(n, pl), smooth)), time: !flat, space: !flat && !!n.vary };
    }
    case "wave": {
      const k = Math.max(1, Math.round(n.cycles ?? 1)), form = n.form ?? 0, ph = n.phase ?? 0;
      return { fn: (t, pl) => range(n, waveAt(form, k * (t - outOfStep(n, pl)) + ph)), time: true, space: !!n.vary };
    }
    case "noise": {
      // Its random knots, or the points drawn over them: the same curve either way.
      const pts = noisePoints(n), smooth = n.smooth !== false;
      return { fn: (t, pl) => range(n, curveAt(pts, t - outOfStep(n, pl), smooth)), time: true, space: !!n.vary };
    }
    case "random": {
      const seed = n.seed ?? 1;
      return { fn: (_t, pl) => range(n, hash(Math.floor(pl.r * 1e6), seed, 5)), time: false, space: true };
    }
    case "gradient": {
      const a = ((n.angle ?? 90) * Math.PI) / 180, dx = Math.cos(a), dy = -Math.sin(a);
      return {
        fn: (_t, pl, env) => {
          const b = env.c?.bbox;
          if (!b) return range(n, 0.5);
          let lo = Infinity, hi = -Infinity;
          for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]]) {
            const v = x * dx + y * dy;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
          return range(n, hi > lo ? clamp((pl.x * dx + pl.y * dy - lo) / (hi - lo), 0, 1) : 0.5);
        },
        time: false, space: true,
      };
    }
    case "radial": {
      const fx = n.cx ?? 0.5, fy = n.cy ?? 0.5;
      return {
        fn: (_t, pl, env) => {
          const b = env.c?.bbox;
          if (!b) return range(n, 0);
          const cx = b.x0 + fx * (b.x1 - b.x0), cy = b.y0 + fy * (b.y1 - b.y0);
          const far = Math.max(1, Math.hypot(Math.max(cx - b.x0, b.x1 - cx), Math.max(cy - b.y0, b.y1 - cy)));
          return range(n, clamp(Math.hypot(pl.x - cx, pl.y - cy) / far, 0, 1));
        },
        time: false, space: true,
      };
    }
    case "bright":
    case "edge": {
      const key = n.type;
      return {
        fn: (_t, pl, env) => {
          if (!env.c) return range(n, 0.5);
          const p = pl.p >= 0 ? pl.p : Math.round(pl.y) * env.img.w + Math.round(pl.x);
          const m = measure(env.img, env.c)[key];
          return range(n, p >= 0 && p < m.length ? m[p] : 0.5);
        },
        time: false, space: true,
      };
    }
    case "map": {
      const rle = n.map ?? "";
      // Decoded once per image size, kept here: a sample only indexes it.
      let m: Uint8Array | null = null, size = -1;
      return {
        fn: (_t, pl, env) => {
          const want = env.img.w * env.img.h;
          if (size !== want) (m = rle ? mapOf(rle, want) : null), (size = want);
          if (!m) return range(n, 0);
          const p = pl.p >= 0 ? pl.p : Math.round(pl.y) * env.img.w + Math.round(pl.x);
          return range(n, p >= 0 && p < m.length ? m[p] / 255 : 0);
        },
        time: false, space: true,
      };
    }
    case "signal": {
      const id = n.signal;
      // Looked up when asked: editing the scene's signal changes every zone using it.
      return {
        reads: id ?? "",
        fn: (t, pl, env) => {
          // A signal that reads itself (through others too) reads 0 the second time round.
          if (!id || reading.has(id)) return 0;
          const s = signals.get(id);
          const c = s ? compile(s.graph, "out") : null;
          if (!c) return 0;
          reading.add(id);
          try {
            return c.fn(t, pl, env);
          } finally {
            reading.delete(id);
          }
        },
        time: true, space: true,
      };
    }
    case "add":
    case "mul": {
      const a = input("a"), b = input("b");
      const unit = n.type === "mul" ? 1 : 0;
      const fa = a?.fn, fb = b?.fn;
      return {
        fn: n.type === "mul"
          ? (t, pl, env) => (fa ? fa(t, pl, env) : unit) * (fb ? fb(t, pl, env) : unit)
          : (t, pl, env) => (fa ? fa(t, pl, env) : unit) + (fb ? fb(t, pl, env) : unit),
        time: !!(a?.time || b?.time), space: !!(a?.space || b?.space),
      };
    }
    case "mix": {
      const a = input("a"), b = input("b"), f = input("f");
      const k = n.amount ?? 0.5;
      return {
        fn: (t, pl, env) => {
          const va = a ? a.fn(t, pl, env) : 0, vb = b ? b.fn(t, pl, env) : 0;
          const m = f ? clamp(f.fn(t, pl, env), 0, 1) : k;
          return va + (vb - va) * m;
        },
        time: !!(a?.time || b?.time || f?.time), space: !!(a?.space || b?.space || f?.space),
      };
    }
    case "remap": {
      const i = input("in");
      return i ? { fn: (t, pl, env) => range(n, i.fn(t, pl, env)), time: i.time, space: i.space } : K(range(n, 0));
    }
    case "reroute": {
      // Passes on what comes in (its own object: the input's is cached).
      const i = input("in");
      return i ? { ...i } : null;
    }
    case "invert": {
      const i = input("in");
      return i ? { fn: (t, pl, env) => 1 - i.fn(t, pl, env), time: i.time, space: i.space } : K(1);
    }
    case "steps": {
      const i = input("in");
      const k = Math.max(1, Math.round(n.n ?? 4));
      return i ? { fn: (t, pl, env) => Math.round(i.fn(t, pl, env) * k) / k, time: i.time, space: i.space } : K(0);
    }
    case "delay": {
      const i = input("in") ?? T, by = input("by");
      const k = n.amount ?? 0.25;
      return {
        fn: (t, pl, env) => i.fn(t - k * (by ? by.fn(t, pl, env) : 1), pl, env),
        time: true, space: !!(i.space || by?.space),
      };
    }
    case "hold": {
      const i = input("in") ?? T;
      const k = Math.max(1, Math.round(n.n ?? 2));
      return {
        fn: (t, pl, env) => {
          // Frames this span holds; each drawing stays k of them.
          const f = Math.max(1, Math.round(env.frames * env.span));
          return i.fn(Math.floor(wrap(t) * f / k + 1e-6) * k / f + Math.floor(t), pl, env);
        },
        time: true, space: i.space,
      };
    }
    case "ease": {
      const i = input("in") ?? T;
      const k = clamp(n.amount ?? 1, 0, 1);
      return {
        fn: (t, pl, env) => {
          const m = n.per === 1 ? Math.max(1, Math.round(env.cyc * env.span)) : 1;
          const x = t * m, base = Math.floor(x), u = x - base;
          const s = u * u * u * (u * (u * 6 - 15) + 10);
          return i.fn((base + u + k * (s - u)) / m, pl, env);
        },
        time: true, space: i.space,
      };
    }
    case "pause": {
      const i = input("in") ?? T;
      const at = wrap(n.at ?? 0), len = clamp(n.len ?? 0.25, 0, 0.95);
      return {
        fn: (t, pl, env) => {
          const base = Math.floor(t);
          // Measured from the pause: still for `len`, then the whole loop in what's left.
          const u = wrap(t - at);
          const v = u < len ? 0 : (u - len) / (1 - len);
          return i.fn(base + at + v, pl, env);
        },
        time: true, space: i.space,
      };
    }
  }
  return null;
}

/**
 * What the node plugged into `socket` computes, or null. Cached per graph.
 * A Scene signal plugged straight in whose signal is gone counts as nothing
 * plugged in: the mode's built-in plays.
 */
export function compile(g: ZoneGraph | undefined, socket: string): Compiled | null {
  if (!g) return null;
  let m = compiled.get(g);
  if (!m) compiled.set(g, (m = new Map()));
  if (!m.has(socket)) m.set(socket, compileNew(g, socket));
  const c = m.get(socket)!;
  return c?.reads !== undefined && !signals.has(c.reads) ? null : c;
}

function compileNew(g: ZoneGraph, socket: string): Compiled | null {
  const id = g.plugs[socket];
  const built = id ? build(g, id, new Set()) : null;
  // Its own object: the same node in two sockets shares its function, not its budget.
  return built && { ...built, graph: g };
}

/** Any node of a graph as a function (previews in the editor). */
export function nodeFn(g: ZoneGraph, id: string): Compiled | null {
  const c = build(g, id, new Set());
  if (!c) return null;
  const k = { ...c, graph: g };
  return { ...k, fn: (t, pl, env) => run(k, t, pl, env) };
}

/** What a zone's nodes measure against, for previews. */
export function envFor(z: Zone | null, img: PixelImage, c: CompiledZone | null, span = 1): Env {
  return { img, c, cyc: z ? zoneCycles(z) : 1, frames: frameTotal(), span };
}

/** Whether `socket` has something plugged in that works. */
export const plugged = (z: Pick<Zone, "graph">, socket: string) => !!compile(z.graph, socket);

/**
 * The plugged node as a plain function of (time, place), bound to the zone,
 * or null when nothing is plugged in. `span` is how much of the loop one unit
 * of `t` is (1, or 1/cycles for a socket over one cycle of the motion).
 */
export function plug(z: Zone, socket: string, img: PixelImage, c: CompiledZone | null, span = 1): ((t: number, pl: Place) => number) | null {
  const k = compile(z.graph, socket);
  if (!k) return null;
  const env: Env = { img, c, cyc: zoneCycles(z), frames: frameTotal(), span };
  return (t, pl) => {
    const v = run(k, t, pl, env);
    return Number.isFinite(v) ? v : 0;
  };
}

/** Whether the plugged node depends on time / place (a map is computed once). */
export function plugDepends(z: Zone, socket: string): { time: boolean; space: boolean } | null {
  const k = compile(z.graph, socket);
  return k ? { time: k.time, space: k.space } : null;
}

/** Cycles per loop of the zone's motion (its Speed), 1 when it has none. */
export function zoneCycles(z: Zone): number {
  const def = getBehaviour(z.behaviour);
  return def.params.some((p) => p.id === "speed") ? cycles(param(z.params, def, "speed")) : 1;
}

/** A stable number for a graph object, for cache keys. */
const ids = new WeakMap<object, number>();
let idSeq = 1;
export function graphKey(g: object | undefined): number {
  if (!g) return 0;
  let k = ids.get(g);
  if (!k) ids.set(g, (k = idSeq++));
  return k;
}

/**
 * A cache key for what a zone's graph computes: the graph, the scene's
 * signals when it reads any, and what `plug` hands its nodes (the zone's
 * cycles per loop, the frames in the loop: Hold and Ease read them).
 */
export function plugsKey(z: Zone): string {
  const g = z.graph;
  if (!g) return "0";
  const base = g.nodes.some((n) => n.type === "signal") ? `${graphKey(g)}~${signalRev}` : `${graphKey(g)}`;
  return `${base}@${zoneCycles(z)}/${frameTotal()}`;
}

/** Whether what's plugged into these sockets can look at the picture (Brightness, Edge), directly or through a Scene signal. */
export function plugsReadPicture(z: Zone, ...sockets: string[]): boolean {
  const zg = z.graph;
  if (!zg) return false;
  const seen = new Set<SNode>();
  const reads = (g: ZoneGraph, id: string | undefined): boolean => {
    const n = id ? g.nodes.find((x) => x.id === id) : undefined;
    if (!n || seen.has(n)) return false;
    seen.add(n);
    if (n.type === "bright" || n.type === "edge") return true;
    const s = n.type === "signal" && n.signal ? signals.get(n.signal) : undefined;
    if (s && reads(s.graph, s.graph.plugs.out)) return true;
    return Object.values(n.in ?? {}).some((from) => reads(g, from));
  };
  return sockets.some((s) => reads(zg, zg.plugs[s]));
}

// ---------------------------------------------------------------------------
// Which sockets a mode has
// ---------------------------------------------------------------------------

export type SocketKind = "setting" | "timing" | "reach" | "time" | "shape" | "swell" | "amount";

export interface SocketDef {
  id: string;
  label: string;
  kind: SocketKind;
  /** loop: t over the whole loop; cycle: over one cycle of the motion; space: a map (time 0). */
  domain: "loop" | "cycle" | "space";
  /** The range its value lives in (what a new node is set up for). */
  lo: number;
  hi: number;
  /** The setting it belongs next to in the inspector. */
  near?: string;
  /** The setting it takes over from when plugged in (shown in its place in the inspector). */
  over?: string;
  hint: string;
  /** What it does when nothing is plugged in (shown on the box). */
  builtIn?: string;
  /** The built-in shape over its domain, to start a curve from (shape, swell); P reads the zone's settings. */
  sample?: (u: number, P: (id: string) => number) => number;
}

/** Modes whose pieces move (Reach scales how far). */
const MOVERS = new Set<BehaviourId>([
  "leaves", "grass", "hanging", "bob", "clouds", "water", "breathe", "wind", "letters",
  "wave", "stretch", "rotate", "lean", "pulse", "turn", "bounce",
]);

const sine = (u: number) => Math.sin(TAU * u);
const swell01 = (u: number) => 0.5 - 0.5 * Math.cos(TAU * u);

/**
 * Whether Reach or Pulse reduces the zone's rendered effect. Movers scale
 * the motion by Reach while drawing their pieces.
 */
export function fadesReach(z: Zone): boolean {
  if (!z.graph) return false;
  return (!MOVERS.has(z.behaviour) && plugged(z, "@reach")) || (pulsed(z.behaviour) && plugged(z, "@shape"));
}

/** Light and colour modes whose family socket is Pulse (a fade over one cycle). */
export const pulsed = (b: BehaviourId) => FAMILIES[b]?.shape === PULSE;

export const isMover = (b: BehaviourId) => MOVERS.has(b);

export const wholePixelReach = (b: BehaviourId) => b === "boil" || b === "dissolve";

/** Sockets that barely show on a mode (its picture hardly changes with time or place there). */
const QUIET: Partial<Record<BehaviourId, string[]>> = {
  relight: ["@timing", "@time"],
  emit: ["@timing", "@time"],
  wander: ["@timing", "@time"],
};
/**
 * Sockets a mode keeps (old graphs still play) but doesn't offer until
 * something's plugged in: quiet ones, and Pulse on effects, which fades them
 * just as Reach does.
 */
export const unlisted = (b: BehaviourId, sk: SocketDef) => !!QUIET[b]?.includes(sk.id) || (sk.kind === "shape" && pulsed(b));

/** Each family's own sockets. */
interface Family {
  shape?: { label: string; lo: number; hi: number; hint: string; builtIn: string; over?: string; sample: (u: number, P: (id: string) => number) => number };
  swell?: { label: string; near: string; over: string; hint: string; builtIn: string; sample: (u: number, P: (id: string) => number) => number };
  amount?: { label: string; hint: string };
}

const SWING = {
  label: "Swing", lo: -1, hi: 1, builtIn: "Sine",
  hint: "One swing, back and forth: -1 is one side, 1 the other. Draw a lazy drift, a quick flick, a double bounce.",
  sample: sine,
};
const GUSTS = {
  label: "Gust rhythm", near: "gusts", over: "gusts", builtIn: "Rolling swell",
  hint: "When the wind blows, over the whole loop: 1 full wind, 0 still. It reaches the zone's upwind edge as drawn, then rolls across like the built-in gusts (Spread: 0 blows everywhere at once). Plugged in, it takes over from the Gusts slider.",
  // Starts as the built-in swell at the zone's Gusts.
  sample: (u: number, P: (id: string) => number) => 1 - P("gusts") * (0.5 + 0.5 * Math.cos(TAU * u)),
};
const MOTION = (builtIn: string, sample: (u: number, P: (id: string) => number) => number, lo = -1, hi = 1) => ({
  label: "Motion", lo, hi, builtIn, sample,
  hint: "One cycle of the motion, start to end. The shape you draw is how it moves: snappy, lazy, held, doubled.",
});
const PULSE = {
  label: "Pulse", lo: 0, hi: 1, builtIn: "Full", sample: () => 1,
  hint: "How much of the effect shows over one cycle of it: 1 all, 0 none. Draw flickers, slow breaths, sudden flashes.",
};
/** Particles (Emitter): how bright one is at `u` through its life: in over the first FADE_IN of it, then out over the Fade setting's share of the rest. */
export const FADE_IN = 0.25;
export function builtInFade(u: number, fade: number) {
  if (u < FADE_IN) return u / FADE_IN;
  const v = (u - FADE_IN) / (1 - FADE_IN);
  return v < 1 - fade ? 1 : (1 - v) / Math.max(1e-6, fade);
}

const AMOUNT = {
  label: "Amount",
  hint: "How much starts at each moment of the loop: 1 all of it, 0 none. Bursts, lulls, a shower that builds up.",
};

const FAMILIES: Partial<Record<BehaviourId, Family>> = {
  leaves: { shape: SWING, swell: GUSTS },
  grass: { shape: SWING, swell: GUSTS },
  hanging: { shape: SWING, swell: GUSTS },
  bob: { shape: { ...SWING, label: "Float" } },
  clouds: { shape: SWING },
  water: { shape: { ...SWING, label: "Ripple", hint: "One ripple passing: -1 one way, 1 the other. Sharper crests, slow troughs." } },
  wind: {
    shape: {
      label: "Gust", lo: 0, hi: 1, builtIn: "Shove and settle", over: "gusts",
      hint: "One gust from calm (0) to the full push (1) and back. Draw a long hold, a stutter, a double shove. Plugged in, it takes over from the Gusts slider: draw the steady wind between gusts into it too.",
      // The built-in at the zone's Gusts: a steady wind holding the strands out, the gust on top (wind.ts).
      sample: (u, P) => 0.6 * (1 - P("gusts")) + P("gusts") * gustShape(u),
    },
  },
  breathe: {
    shape: {
      label: "Breath", lo: 0, hi: 1, builtIn: "In, hold, out",
      hint: "One breath from rest (0) to full (1). Draw a quick gasp, a long hold, a sigh.",
      sample: (u, P) => {
        const h = clamp(P("hold"), 0, 0.9), move = (1 - h) / 2, rest = h / 2;
        if (u < move) return 0.5 - 0.5 * Math.cos((Math.PI * u) / move);
        if (u < move + rest) return 1;
        if (u < 2 * move + rest) return 0.5 + 0.5 * Math.cos((Math.PI * (u - move - rest)) / move);
        return 0;
      },
    },
  },
  letters: {
    shape: {
      label: "Rise", lo: 0, hi: 1, builtIn: "Smooth bump",
      hint: "How a letter rises and falls over one cycle: 0 resting, 1 at the top.",
      sample: (u) => 0.5 - 0.5 * Math.cos(TAU * u),
    },
  },
  wave: { shape: MOTION("Sine", sine) },
  stretch: { shape: MOTION("Ease in and out", (u, P) => (P("shape") === 1 ? sine(u) : swell01(u)), 0, 1) },
  pulse: { shape: MOTION("Ease in and out", (u, P) => (P("beat") === 1 ? heartbeat(u) : swell01(u)), 0, 1) },
  lean: { shape: MOTION("Sine", sine) },
  rotate: {
    shape: {
      ...MOTION("Sine", (u, P) => (P("mode") === 1 ? u : sine(u))),
      hint: "One cycle of the motion. Swinging: -1 one way, 1 the other. Spinning: how far round it is, 0 to 1, so you can make it hesitate, rush or tick.",
    },
  },
  turn: {
    shape: {
      ...MOTION("Sine", (u, P) => (P("mode") === 1 ? Math.cos(TAU * u) : sine(u))),
      hint: "One cycle of the turn. Turning: -1 one way, 1 the other. Spinning: how wide it is, 1 face on, 0 edge on, -1 its back.",
    },
  },
  bounce: { shape: MOTION("Hop", (u) => (u < 0.28 ? 0 : Math.sin((Math.PI * (u - 0.28)) / 0.72)), 0, 1) },
  dissolve: {
    shape: {
      ...MOTION("Fade out, back in", (u, P) => {
        const fade = clamp(P("fade"), 0.05, 0.5), gone = clamp(P("gone"), 0, 1 - 2 * fade), outAt = 1 - gone - 2 * fade;
        return u < outAt ? 0 : u < outAt + fade ? (u - outAt) / fade : u < outAt + fade + gone ? 1 : 1 - (u - outAt - fade - gone) / fade;
      }, 0, 1),
      hint: "How far gone it is over one cycle: 0 whole, 1 vanished. Draw a flicker out, a slow fade, a blink.",
    },
  },
  glow: { shape: PULSE },
  light: { shape: PULSE },
  relight: { shape: PULSE },
  shine: { shape: PULSE },
  sparkle: { shape: PULSE },
  stars: { shape: PULSE },
  cycle: { shape: PULSE },
  emit: { shape: PULSE },
  lightning: { shape: PULSE },
  shadows: { shape: PULSE },
  caustics: { shape: PULSE },
  rays: { shape: PULSE },
  wander: { shape: PULSE },
  fire: { shape: PULSE },
  particles: {
    shape: {
      label: "Brightness", lo: 0, hi: 1, builtIn: "Fade / blink",
      hint: "Emitter: one particle's life, from coming out (left) to gone (right): up from 0 through the fading colours to 1, full colour, then back down to 0, gone. Draw a flicker, a flash before it dies, a sudden pop. Fireflies: one blink.",
      sample: (u, P) => (P("style") === 1 ? builtInFade(u, P("fade")) : 1 - P("blink") * (0.5 - 0.5 * Math.sin(TAU * u))),
    },
    amount: AMOUNT,
  },
  falling: { amount: AMOUNT },
  rain: { amount: AMOUNT },
  snow: { amount: AMOUNT },
  drip: { amount: AMOUNT },
  smoke: { amount: AMOUNT },
  boil: { shape: PULSE },
};

/** Two quick beats, then rest (see classic.ts). */
function heartbeat(u: number) {
  const bump = (c: number, w: number) => {
    const v = (u - c) / w;
    return v <= 0 || v >= 1 ? 0 : Math.sin(Math.PI * v);
  };
  return Math.max(bump(0, 0.16), 0.65 * bump(0.2, 0.16));
}

/** Wind's gust: quick shove, ruffled hold, slow settle a little past rest (as wind.ts `gust`). */
function gustShape(t: number) {
  const attack = 0.22, turn = 0.42, settle = 0.78, rest = 0.9;
  if (t < attack) { const u = t / attack; return 1 - (1 - u) ** 2.2; }
  if (t < turn) return 1 - 0.12 * Math.sin((Math.PI * (t - attack)) / (turn - attack));
  if (t < settle) { const u = (t - turn) / (settle - turn); return 1 - u * u * (3 - 2 * u) * 1.12; }
  if (t < rest) { const u = (t - settle) / (rest - settle); return -0.12 * (1 - u * u * (3 - 2 * u)); }
  return 0;
}

/** Settings that can take a node: the ones that can be keyframed. */
export function settingSocket(p: ParamDef) {
  return (p.kind === undefined || p.kind === "slider" || p.kind === "angle") && !p.structural && p.format !== "cycles";
}

const socketCache = new Map<BehaviourId, SocketDef[]>();

/** Every socket a mode has, in the order its box lists them. */
export function socketsOf(b: BehaviourId): SocketDef[] {
  const hit = socketCache.get(b);
  if (hit) return hit;
  const def = getBehaviour(b);
  const fam = FAMILIES[b] ?? {};
  const out: SocketDef[] = [];
  if (fam.shape) out.push({ id: "@shape", kind: "shape", domain: "cycle", near: "speed", ...fam.shape });
  if (fam.swell) out.push({ id: "@swell", kind: "swell", domain: "loop", lo: 0, hi: 1, ...fam.swell });
  if (fam.amount) out.push({ id: "@amount", kind: "amount", domain: "loop", lo: 0, hi: 1, near: "speed", builtIn: "Even", ...fam.amount });
  const hasWave = def.params.some((p) => p.id === "wave");
  if (hasWave) {
    out.push({
      id: "@timing", label: "Timing", kind: "timing", domain: "space", lo: 0, hi: 1, near: "wave", builtIn: "Wave",
      hint: "How much later each place moves, in cycles of the motion (1 = a whole cycle later). Plug in a gradient, a painted map or Random: the motion runs through the art in that order. Adds to Wave. Read once per place: a curve or wave over time gives its value at the start of the loop.",
    });
    out.push({
      id: "@reach", label: "Reach", kind: "reach", domain: "loop", lo: 0, hi: 1, near: MOVERS.has(b) ? "strength" : undefined, builtIn: "Full",
      hint: MOVERS.has(b)
        ? "How much of the motion each place gets: 1 all of it, 0 none. A map makes some parts still; a curve over time swells it; both together let a gust run through in your order."
        : wholePixelReach(b)
          ? "How many pixels change: 1 all, 0 none. Paint the areas it reaches, or vary the amount over time."
          : "Where and when the effect shows: 1 everywhere, 0 nowhere, in between it fades. Paint where it reaches, or fade it in and out.",
    });
  }
  out.push({
    id: "@time", label: "Time", kind: "time", domain: "loop", lo: 0, hi: 1, near: "speed", builtIn: "Steady",
    hint: "The zone's own clock: which moment of its loop it shows. Hold makes it step on twos or threes, Ease slows it at the ends, Pause stops it a while, Delay shifts it.",
  });
  for (const p of def.params) {
    if (!settingSocket(p)) continue;
    out.push({ id: p.id, label: p.label, kind: "setting", domain: "loop", lo: p.min, hi: p.max, hint: p.hint ?? "" });
  }
  socketCache.set(b, out);
  return out;
}

export const socketOf = (b: BehaviourId, id: string) => socketsOf(b).find((s) => s.id === id);

// ---------------------------------------------------------------------------
// Settings: read once per frame
// ---------------------------------------------------------------------------

/**
 * The zone's plugged settings at loop time `ph`, on top of `params`. Read in
 * the zone's middle (nothing to measure against here: c is null), so a
 * spatial node gives its middle value.
 */
export function plugSettings(z: Zone, ph: number, params: Record<string, number>): Record<string, number> | null {
  const g = z.graph;
  if (!g) return null;
  let out: Record<string, number> | null = null;
  const def = getBehaviour(z.behaviour);
  for (const id of Object.keys(g.plugs)) {
    if (id.startsWith("@")) continue;
    const p = def.params.find((x) => x.id === id);
    if (!p || !settingSocket(p)) continue;
    const k = compile(g, id);
    if (!k) continue;
    const env: Env = { img: DUMMY, c: null, cyc: zoneCycles(z), frames: frameTotal(), span: 1 };
    const v = run(k, ph, MIDDLE, env);
    out ??= { ...params };
    // Within the slider's range, as keys are: past it some modes stall (Depth 2 stops Falling).
    out[id] = Number.isFinite(v) ? clamp(v, p.min, p.max) : params[id];
  }
  return out;
}
const DUMMY: PixelImage = { w: 0, h: 0, data: new Uint32Array(0) };
const MIDDLE: Place = { x: 0, y: 0, r: 0.5, p: -1 };
/** Sockets read once, at MIDDLE with no picture (plugSettings, retime): a node that only varies from place to place is a constant there. */
export const readsOnePlace = (kind: SocketKind) => kind === "setting" || kind === "time";

// ---------------------------------------------------------------------------
// Amount: how much of a particle mode starts when
// ---------------------------------------------------------------------------

/**
 * The plugged Amount as a gate: a particle with this rank (0..1, its own
 * stable random number) starting at loop moment `born` shows when its rank
 * is below the Amount then and there. Null: everything shows.
 */
export function amountGate(z: Zone, img: PixelImage, c: CompiledZone | null): ((rank: number, born: number, x?: number, y?: number) => boolean) | null {
  const fn = plug(z, "@amount", img, c);
  if (!fn) return null;
  const mid = centreOf(c);
  const pl: Place = { x: 0, y: 0, r: 0.5, p: -1 };
  return (rank, born, x, y) => {
    pl.x = x ?? mid.x;
    pl.y = y ?? mid.y;
    return rank < fn(born, pl);
  };
}

// ---------------------------------------------------------------------------
// Time: the zone's clock
// ---------------------------------------------------------------------------

/** The moment of the loop the zone shows at loop time `ph` (ph itself when nothing is plugged). */
export function retime(z: Zone, ph: number): number {
  const k = z.graph ? compile(z.graph, "@time") : null;
  if (!k) return ph;
  const env: Env = { img: DUMMY, c: null, cyc: zoneCycles(z), frames: frameTotal(), span: 1 };
  const v = run(k, ph, MIDDLE, env);
  return Number.isFinite(v) ? v - Math.floor(v) : ph;
}

// ---------------------------------------------------------------------------
// Saving and loading
// ---------------------------------------------------------------------------

const TYPES = new Set<string>(Object.keys(PORTS));
export const isNodeType = (type: string) => TYPES.has(type);
const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : undefined);

function sanitizeNode(raw: unknown): SNode | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.id !== "string" || !v.id || v.id.length > 40 || !TYPES.has(String(v.type))) return null;
  const type = v.type as NodeType;
  const n: SNode = { id: v.id, type, x: num(v.x, -1e5, 1e5) ?? 0, y: num(v.y, -1e5, 1e5) ?? 0 };
  const BIG = 1e4;
  for (const k of ["v", "lo", "hi", "phase", "vary", "angle", "cx", "cy", "amount", "at", "len"] as const) {
    const x = num(v[k], -BIG, BIG);
    if (x !== undefined) n[k] = x;
  }
  for (const k of ["form", "cycles", "seed", "n", "per"] as const) {
    const x = num(v[k], -(2 ** 31), 2 ** 31);
    if (x !== undefined) n[k] = Math.round(x);
  }
  if (n.cycles !== undefined) n.cycles = clamp(n.cycles, 1, 64);
  if (n.n !== undefined) n.n = clamp(n.n, 1, 64);
  if (typeof v.smooth === "boolean") n.smooth = v.smooth;
  if (v.mute === true) n.mute = true;
  if (v.fold === true) n.fold = true;
  const w = num(v.w, 140, 480);
  if (w !== undefined) n.w = Math.round(w);
  if (typeof v.name === "string") n.name = v.name.slice(0, 60);
  if (typeof v.signal === "string") n.signal = v.signal.slice(0, 40);
  if (typeof v.map === "string" && v.map.length < 4e6 && /^[\d:,]*$/.test(v.map)) n.map = v.map;
  if (Array.isArray(v.pts)) {
    const pts = v.pts
      .filter((p): p is CurvePt => Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every((x) => typeof x === "number" && Number.isFinite(x)))
      .map(([t, y, e]): CurvePt => {
        const pt: CurvePt = [clamp(t, 0, 0.999999), clamp(y, -4, 5)];
        if (e !== undefined) pt.push(clamp(Math.round(e), 0, EASE_CODES.length - 1));
        return pt;
      })
      // Room for a key track unfolded whole (tracks have a key per frame at most).
      .slice(0, 4096)
      .sort((a, b) => a[0] - b[0]);
    if (pts.length) n.pts = pts;
  }
  if (v.in && typeof v.in === "object") {
    const ins: Partial<Record<Port, string>> = {};
    for (const p of PORTS[type]) {
      const from = (v.in as Record<string, unknown>)[p];
      if (typeof from === "string") ins[p] = from;
    }
    if (Object.keys(ins).length) n.in = ins;
  }
  return n;
}

/** A graph as this version understands it, or undefined (junk dropped, wires to missing nodes cut). */
export function sanitizeGraph(raw: unknown): ZoneGraph | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const v = raw as Record<string, unknown>;
  const list = Array.isArray(v.nodes) ? v.nodes.slice(0, 200) : [];
  const nodes: SNode[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    const n = sanitizeNode(r);
    if (n && !seen.has(n.id)) {
      seen.add(n.id);
      nodes.push(n);
    }
  }
  for (const n of nodes) {
    if (!n.in) continue;
    for (const [p, from] of Object.entries(n.in)) if (!seen.has(from!) || from === n.id) delete n.in[p as Port];
    if (!Object.keys(n.in).length) delete n.in;
  }
  const plugs: Record<string, string> = {};
  if (v.plugs && typeof v.plugs === "object") {
    for (const [s, id] of Object.entries(v.plugs as Record<string, unknown>)) {
      if (typeof id === "string" && seen.has(id) && s.length <= 40) plugs[s] = id;
    }
  }
  const frames: GraphFrame[] = [];
  if (Array.isArray(v.frames)) {
    for (const r of v.frames.slice(0, 50)) {
      if (!r || typeof r !== "object") continue;
      const f = r as Record<string, unknown>;
      // An id of its own: not a node's, the box's, or another frame's.
      if (typeof f.id !== "string" || !f.id || f.id.length > 40 || seen.has(f.id) || f.id === "box" || frames.some((x) => x.id === f.id)) continue;
      frames.push({
        id: f.id,
        label: typeof f.label === "string" ? f.label.slice(0, 60) : "",
        x: Math.round(num(f.x, -1e5, 1e5) ?? 0),
        y: Math.round(num(f.y, -1e5, 1e5) ?? 0),
        w: Math.round(num(f.w, 80, 1e4) ?? 300),
        h: Math.round(num(f.h, 60, 1e4) ?? 200),
      });
    }
  }
  if (!nodes.length && !Object.keys(plugs).length && !frames.length) return undefined;
  return frames.length ? { nodes, plugs, frames } : { nodes, plugs };
}

export function sanitizeSignals(raw: unknown): SceneSignal[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SceneSignal[] = [];
  for (const s of raw.slice(0, 32)) {
    if (!s || typeof s !== "object") continue;
    const v = s as Record<string, unknown>;
    if (typeof v.id !== "string" || !v.id) continue;
    out.push({ id: v.id.slice(0, 40), name: typeof v.name === "string" ? v.name.slice(0, 60) : "Signal", graph: sanitizeGraph(v.graph) ?? { nodes: [], plugs: {} } });
  }
  // A signal that reads itself, directly or through others, loses that read.
  for (const s of out) {
    for (const n of s.graph.nodes) if (n.type === "signal" && n.signal && signalReaches(out, n.signal, s.id)) delete n.signal;
  }
  return out.length ? out : undefined;
}

/**
 * A zone's graph after its mode changes from `from` to `to`: plugs whose
 * socket means the same in the new mode stay (Time, Timing, a setting with
 * the same range…), the others are pulled out. The nodes stay, unplugged.
 */
export function graphForMode(g: ZoneGraph | undefined, from: BehaviourId, to: BehaviourId): ZoneGraph | undefined {
  if (!g || from === to) return g;
  const a = new Map(socketsOf(from).map((s) => [s.id, s]));
  const b = new Map(socketsOf(to).map((s) => [s.id, s]));
  const fits = (id: string) => {
    const was = a.get(id), now = b.get(id);
    if (!was || !now || was.kind !== now.kind || was.lo !== now.lo || was.hi !== now.hi || was.label !== now.label) return false;
    // Reach scales motion in a moving mode but fades an effect.
    return now.kind !== "reach" || isMover(from) === isMover(to);
  };
  const plugs = Object.fromEntries(Object.entries(g.plugs).filter(([id]) => fits(id)));
  return g.nodes.length || Object.keys(plugs).length || g.frames?.length ? { ...g, plugs } : undefined;
}

/** Behaviours whose sockets exist (for tests and the UI). */
export const SOCKET_BEHAVIOURS = BEHAVIOURS.map((b) => b.id);
