// Engine checks, run in node (no DOM): one contract every mode keeps, on a
// small scene, then each mode's own behaviour, the compiler, the store and
// the file formats. Writes test.gif next to this file.
// `npm test` (scripts/test.mjs) runs this file in SHARDS processes at once:
//   SHARDS=2 SHARD=1  this process's share of the blocks (packed by cost)
//   QUICK=1           loop length and compile-key checks on half the modes
//   ONLY=smoke,rain   the per-mode contract for these, no blocks about others
//   TIMES=1           how long each block took (keep the costs below honest)

import { writeFileSync } from "node:fs";
import savedDefaults from "./defaults.json";
import { isAse, parseAse } from "../src/ase";
import { betweenOf, betweenPatch, boxLayout, freshNode, keyFieldsOf, RECIPES, unfold } from "../src/components/nodesUI";
import { BLEND_MODES, composite } from "../src/engine/blend";
import { CARRIERS, EFFECTS, LIGHT_MODES, BEHAVIOURS, clipBase, defaultParams, getBehaviour, param, paramVisible, soloGroup, stackBases, stackDepths, stackRiders } from "../src/engine/behaviours";
import { compileKey, compileZone, type CompiledZone } from "../src/engine/compile";
import { encodeGif } from "../src/engine/gif";
import { keyable, trackValue, zoneAt, zoneTracks } from "../src/engine/keys";
import { stateOf } from "../src/engine/modes";
import { passOrder, renderFrame } from "../src/engine/render";
import { compile, curveAt, envFor, graphForMode, isMover, loopNoise, nodeFn, readsOnePlace, retime, setFrames, setSignals, socketsOf, type Place, type SceneSignal, type SNode, type ZoneGraph } from "../src/engine/sockets";
import type { BehaviourId, PixelImage, Zone } from "../src/engine/types";
import { A, SPEED_REF, cycles, hexToPacked, luma, pack as P, rng } from "../src/engine/util";
import { waveField } from "../src/engine/wave";
import { cloneFx, packFx } from "../src/fx";
import { detectUpscale, encodedSize, upscale } from "../src/io";
import { fade, isGroup, layerMotion, matchArt, opacityOf } from "../src/layers";
import { spotPixel, spotShare } from "../src/overlay";
import { ADDED_PARAMS, DEFAULT_CHANGES, DEFAULTS_REV, packedFx, rle, sanitize, sanitizeSettings, storedSettings, unpackedFx, unrle, upgradeOf } from "../src/persist";
import { ALL_PRESETS } from "../src/presets";
import { artFrame, belowOf, compiledFor, compiledZones, exportFrames, flatten, latestDrawn, layerStack, previewFrame, renderAllFrames, renderComposite, shapeAt } from "../src/runtime";
import { makeSampleDoc } from "../src/sample";
import { lassoIndices } from "../src/selection";
import { objectAt } from "../src/smartSelect";
import { singleLayer, useStore, zoneCounts, type Doc } from "../src/store";
import { usePrefs } from "../src/shortcuts";
import { suggestModes } from "../src/suggest";
import { canColour, colourSlots, usesColour, withColour, withShape, withoutColour, withoutShape } from "../src/zoneUI";

const SHARDS = Math.max(1, Number(process.env.SHARDS) || 1);
const SHARD = Number(process.env.SHARD) || 0;
const QUICK = process.env.QUICK === "1";
const ONLY = (process.env.ONLY ?? "").split(",").filter(Boolean);
const TIMES = process.env.TIMES === "1";
const focus = (id: string) => !ONLY.length || ONLY.some((o) => id.includes(o));

// ---- checks ------------------------------------------------------------------
// A block's checks print as one line; a failing one lists each failed check.
let failed = 0;
const line = (name: string, ok: boolean, info = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${info ? `  (${info})` : ""}`);
  if (!ok) failed++;
};
let group: [name: string, ok: boolean, info: string][] = [];
const check = (name: string, ok: boolean, info = "") => void group.push([name, ok, info]);
type Block = { name: string; cost: number; about: string[]; run: () => unknown };
const blocks: Block[] = [];
/** Checks about `about` (modes or topics; none: always run). `cost`: ms on one core, to share the work out. */
const block = (name: string, cost: number, about: string[], run: () => unknown) => void blocks.push({ name, cost, about, run });

// ---- helpers -----------------------------------------------------------------
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const sameAll = (a: Uint32Array[], b: Uint32Array[]) => a.every((f, i) => same(f, b[i]));
const changed = (f: ArrayLike<number>, base: ArrayLike<number>) => {
  const out: number[] = [];
  for (let p = 0; p < f.length; p++) if (f[p] !== base[p]) out.push(p);
  return out;
};
const zoneOf = (behaviour: BehaviourId, params: Record<string, number> = {}, extra: Partial<Zone> = {}): Zone =>
  ({ id: 1, name: behaviour, behaviour, visible: true, seed: 4, color: "#ffffff", ...extra, params: { ...defaultParams(behaviour), ...params } });
const tags = new WeakMap<object, number>();
let tagged = 0;
const tag = (o: object) => tags.get(o) ?? (tags.set(o, ++tagged), tagged);
const compiles = new Map<string, CompiledZone>(), byZone = new WeakMap<Zone, Map<string, CompiledZone>>();
/** Compiled again only when the compile key changes, as the app does (zones are never changed in place). */
function compiled(img: PixelImage, labels: Uint8Array, z: Zone, marks?: Uint8Array, riders: number[] = []) {
  const on = `${tag(img)} ${tag(labels)} ${marks ? tag(marks) : 0} ${riders}`;
  let mine = byZone.get(z), c = mine?.get(on);
  if (c) return c;
  const key = `${on} ${z.id} ${compileKey(z, 1, riders)}`;
  if (!(c = compiles.get(key))) compiles.set(key, (c = compileZone(img, labels, z, 1, marks, riders)));
  if (!mine) byZone.set(z, (mine = new Map()));
  mine.set(on, c);
  return c;
}
const compiledAll = (img: PixelImage, labels: Uint8Array, zs: Zone[]) => new Map(zs.map((z) => [z.id, compiled(img, labels, z)]));
/** A frame of the zones over the picture. */
function draw(img: PixelImage, labels: Uint8Array, zones: Zone | Zone[], ph: number, seconds = SPEED_REF, map?: Map<number, CompiledZone>) {
  const zs = [zones].flat(), out = new Uint32Array(img.w * img.h);
  renderFrame(img, zs, map ?? compiledAll(img, labels, zs), ph, out, seconds);
  return out;
}
const frames = (img: PixelImage, labels: Uint8Array, zones: Zone | Zone[], phases: number[], seconds = SPEED_REF) => {
  const zs = [zones].flat(), map = compiledAll(img, labels, zs);
  return phases.map((ph) => draw(img, labels, zs, ph, seconds, map));
};
const evenly = (n: number) => Array.from({ length: n }, (_, i) => i / n);
const image = (w: number, h: number, f: (x: number, y: number) => number): PixelImage =>
  ({ w, h, data: Uint32Array.from({ length: w * h }, (_, p) => f(p % w, Math.floor(p / w))) });
const ones = (n: number) => new Uint8Array(n).fill(1);
/** Transparent pixels that can't reach the border through transparency. */
function holes(f: Uint32Array, W: number, count = (_p: number) => true) {
  const H = f.length / W, seen = new Uint8Array(f.length), stack: number[] = [];
  for (let p = 0; p < f.length; p++) {
    const x = p % W, y = (p - x) / W;
    if ((x === 0 || y === 0 || x === W - 1 || y === H - 1) && !A(f[p])) seen[p] = 1, stack.push(p);
  }
  while (stack.length) {
    const p = stack.pop()!, x = p % W;
    for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) if (q >= 0 && q < f.length && !seen[q] && !A(f[q])) seen[q] = 1, stack.push(q);
  }
  let n = 0;
  for (let p = 0; p < f.length; p++) if (!A(f[p]) && !seen[p] && count(p)) n++;
  return n;
}
/** Pieces of pixels that `is` picks, 8- or 4-connected. */
function pieces(f: Uint32Array, W: number, is: (c: number, p: number) => boolean, eight = true) {
  const seen = new Uint8Array(f.length);
  let n = 0;
  for (let s = 0; s < f.length; s++) {
    if (seen[s] || !is(f[s], s)) continue;
    n++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const p = stack.pop()!, x = p % W, y = (p - x) / W;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || (!eight && dx && dy)) continue;
        const X = x + dx, Y = y + dy, q = Y * W + X;
        if (X >= 0 && Y >= 0 && X < W && q < f.length && !seen[q] && is(f[q], q)) seen[q] = 1, stack.push(q);
      }
    }
  }
  return n;
}

// The small scene: banded sky, star specks, a hill and two outlined clumps
// with a shared green ramp (mask: the clumps).
const FIX = (() => {
  const rows = [
    "s.......s.......",
    "...........s....",
    ".s...XX..XX.....",
    "....XhhXXhhX....",
    "...XhgghhhggX...",
    "...XggddggggdX..",
    "...XgdddgdddqX..",
    "....XdqqdqqqX...",
    ".....XXXqXXX..s.",
    "########t#######",
    "########t#######",
    "################",
  ];
  const leaves: Record<string, number> = { h: P(214, 240, 160), g: P(98, 166, 74), d: P(61, 126, 60), q: P(27, 65, 40) };
  const colours: Record<string, number> = { ...leaves, X: P(10, 24, 14), t: P(107, 74, 49), s: P(216, 224, 240) };
  const sky = [P(20, 28, 48), P(36, 51, 84), P(62, 84, 120)], ground = [P(44, 68, 80), P(34, 54, 63), P(26, 43, 49)];
  const img = image(16, 12, (x, y) => colours[rows[y][x]] ?? (rows[y][x] === "#" ? ground[y - 9] : sky[Math.floor(y / 3)]));
  const mask = Uint8Array.from(img.data, (_, p) => Number(rows[Math.floor(p / 16)][p % 16] in leaves));
  return { img, mask, full: ones(img.data.length), palette: new Set(img.data) };
})();

// A small document with the demo's zone identities. With `lit`, FIX's
// picture and ramps (for light), otherwise an 8×6 corner of it.
const makeTinyDoc = (lit = false): Doc => {
  const img = lit ? FIX.img : image(8, 6, (x, y) => FIX.img.data[x + 4 + (y + 4) * 16]);
  const W = img.w, n = W * img.h;
  const labels = new Uint8Array(n), flies = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const x = p % W, y = (p - x) / W;
    labels[p] = FIX.mask[p] ? 4 : y < 4 ? 1 : y >= 9 ? (x < 6 ? 3 : x < 11 ? 2 : 5) : 0;
    if (y >= 8) flies[p] = 7;
  }
  if (lit) labels[0] = labels[W + 11] = 6;
  else {
    labels.set([6, 1, 1, 2, 2, 3, 0, 0]);
    labels.fill(4, W, W * 4);
    labels.fill(5, W * 4, n);
    flies.fill(7, W * 4, n);
    flies[6] = flies[7] = 7;
  }
  const zone = (id: number, name: string, behaviour: BehaviourId, params: Record<string, number> = {}, color = "#fff3a8"): Zone =>
    ({ id, name, behaviour, visible: true, seed: id * 101, color, params: { ...defaultParams(behaviour), ...params } });
  return {
    image: { ...img, data: img.data.slice() }, imageName: "Small scene", nativeScale: 1, labels, fx: { 7: flies }, pieces: new Uint8Array(n),
    ...singleLayer("Scene"), settings: { loopSeconds: 1, fps: 4 },
    zones: [
      zone(1, "Clouds", "clouds", { strength: 2 }), zone(2, "Pond", "water"), zone(3, "Meadow", "grass"), zone(4, "Tree", "leaves", { pieceSize: 8 }),
      zone(5, "Sleeping fox", "breathe", { pivot: 0.35 }), zone(6, "Lantern", "flicker", { jitter: 0 }),
      zone(7, "Fireflies", "particles", { style: 0, count: 12, speed: 1, distance: 6 }, "#d9ff8c"),
    ],
  };
};
const st = () => useStore.getState();
const stroke = (pixels: number[], id: number, erase = false) => { st().beginStroke(); st().paint(pixels, id, erase); st().endStroke(); };

// ---- every behaviour -----------------------------------------------------------
// The same contract for every mode on FIX: it keeps to the art's colours,
// loops, a worker's copy of its compile draws the same, and its Wave,
// sockets, keys, loop length and compile key all do what they say.
const SWEEP = {
  wave: ["wave: turning it up changes every behaviour that has it, seamlessly", [] as string[]],
  basic: ["every behaviour: art colours, loops, worker clone, keys, loop length, compile key", [] as string[]],
  sockets: ["sockets: every behaviour's sockets play, unplugged ones don't, values stay in range", [] as string[]],
} as const;
let swept = 0;
const WHOLE = new Set(["smoke", "boil", "letters", "stars", "rain", "snow"]);
const TUNED: Partial<Record<BehaviourId, Record<string, number>>> = {
  grass: { blades: 0, strength: 4, stiffness: 0.6, gusts: 0 },
  smoke: { size: 3, fade: 0, density: 0.3, puffRate: 0.5 },
  boil: { amount: 1, rate: 3, drawings: 3 },
  rain: { count: 4, fall: 40, length: 3, depth: 0 },
  snow: { count: 8, colours: 1 },
  falling: { count: 3, depth: 0, leafSize: 3 },
  rays: { count: 1, shimmer: 0.9, sway: 1 },
  stars: { source: 0, sparkle: 0, sensitivity: 0.25, twinkle: 1, shooting: 0 },
  particles: { count: 10, travel: 6, pxSize: 0, look: 2, fade: 0.9 },
  lightning: { count: 1 },
  breathe: { depth: 2, widen: 2 },
  flicker: { jitter: 2, speed: 2 },
  rotate: { angle: 18 },
  letters: { strength: 4 },
  leaves: { strength: 3, speed: 1 },
  water: { strength: 3, speed: 2, ripples: 0 },
};
/** Modes that may draw colours of their own with these settings. */
const ownColour = ({ behaviour: id, params: p }: Zone) =>
  id === "stars" || id === "glow" || (id === "particles" && (p.style !== 1 || p.colours !== 0)) ||
  (LIGHT_MODES.includes(id) && (p.tint === 1 || p.blend === 2)) || ((id === "shine" || id === "sparkle") && p.light !== 1) ||
  (id === "falling" && (p.colours === 1 || p.depth > 0)) || (id === "dissolve" && p.pattern === 3 && p.glow !== 1) ||
  ((id === "rain" || id === "snow") && p.colours === 2) || (id === "drip" && p.colours === 1) || (id === "smoke" && p.colours === 3) ||
  (p.feather > 0 && p.inbetween === 1);
const SA = new Uint32Array(FIX.img.data.length), SB = new Uint32Array(SA.length);
const inPalette = (f: Uint32Array) => f.every((c) => c === 0 || FIX.palette.has(c));
type Def = (typeof BEHAVIOURS)[number];
type Draw = (ph: number, out: Uint32Array, seconds?: number) => Uint32Array;
const loops = (d: Draw, seconds = SPEED_REF) => same(d(0, SA, seconds), d(1, SB, seconds));

function sweep(def: Def, index: number) {
  swept++;
  const id = def.id, { img } = FIX, area = WHOLE.has(id) ? FIX.full : FIX.mask;
  const bad = (kind: keyof typeof SWEEP, ok: boolean, what: string) => void (ok || SWEEP[kind][1].push(`${id} ${what}`));
  const map = new Map<number, CompiledZone>();
  const drawer = (z: Zone, cz = compiled(img, area, z)): Draw => (ph, out, seconds = SPEED_REF) => {
    map.set(1, cz);
    renderFrame(img, [z], map, ph, out, seconds);
    return out;
  };
  const base = zoneOf(id, { pause: 0, life: 1, count: 8, strength: 2, split: 0, wave: 0, feather: 0, ...TUNED[id] });
  const at = (params: Record<string, number>) => ({ ...base, params: { ...base.params, ...params } });
  // The settings the compile reads, for the compile-key check below.
  const read = new Set<string>(), watched = new Proxy(base.params, { get: (t, k: string) => (read.add(k), t[k]), ownKeys: (t) => (read.add("every setting"), Reflect.ownKeys(t)) });
  const cz = compiled(img, area, { ...base, params: watched });
  const plain = drawer(base, cz), seen = new Map<number, Uint32Array>();
  const at0 = (ph: number) => seen.get(ph) ?? (seen.set(ph, plain(ph, new Uint32Array(SA.length))), seen.get(ph)!);
  const mid = at0(0.37);
  /** Differs from the plain zone at 0.37, or else at 0.63. */
  const changes = (d: Draw) => !same(d(0.37, SA), mid) || !same(d(0.63, SA), at0(0.63));
  bad("basic", ownColour(base) || inPalette(mid), "draws colours that aren't in the art");

  const hasWave = def.params.some((p) => p.id === "wave");
  const sockets = socketsOf(id), has = (s: string) => sockets.some((k) => k.id === s);
  bad("sockets", has("@time") && (!hasWave || (has("@timing") && has("@reach"))), "is missing a socket");
  // A worker's copy of the compile, drawn after other frames, with a node plugged into nothing: the same frame.
  const loose = drawer({ ...base, graph: { nodes: [{ id: "q", type: "wave", x: 0, y: 0 }], plugs: {} } }, structuredClone(cz));
  bad("basic", same(loose(0.37, SA), mid), "draws differently from a worker's copy, after other frames, or with a node plugged into nothing");
  const motionNode: SNode = hasWave ? { id: "m", type: "value", x: 0, y: 0, v: 0.1 } : { id: "m", type: "delay", x: 0, y: 0, amount: 0.19 };
  const motionGraph = { nodes: [motionNode], plugs: { [hasWave ? "@reach" : "@time"]: "m" } };
  bad("sockets", changes(drawer({ ...base, graph: motionGraph }, cz)) && (!isMover(id) || inPalette(SA)), `${hasWave ? "@reach" : "@time"} plays nothing, or leaves the palette`);
  const shown = sockets.filter((s) => s.kind === "setting" && def.params.some((p) => p.id === s.id && paramVisible(p, base.params, def)));
  const setting = shown.find((s) => s.id === ({ rain: "bright", snow: "fall", lightning: "darkness" }[id as string] ?? "strength")) ?? shown[0];
  bad("sockets", !!setting, "has no setting to plug into");
  // Every setting socket plugged past one end of its range (below on even
  // modes, above on odd) is held at that end. Frames read settings this way
  // (renderFrame → zoneAt), and keying a setting below shows it changes the frame.
  const settings = sockets.filter((s) => s.kind === "setting"), end = index % 2 ? "hi" : "lo";
  const nodes = settings.map((sk, i): SNode => ({ id: `v${i}`, type: "value", x: 0, y: 0, v: end === "lo" ? sk.lo - 1 : sk.hi + 1 }));
  const held = zoneAt({ ...base, graph: { nodes, plugs: Object.fromEntries(settings.map((sk, i) => [sk.id, `v${i}`])) } }, 0.37).params;
  for (const sk of settings) bad("sockets", held[sk.id] === sk[end], `${sk.id} plugged past its range isn't held to ${sk[end]}`);

  // A setting keyed from its lowest to its highest value changes the frame.
  const keyables = def.params.filter((p) => keyable(p) && paramVisible(p, base.params, def));
  const keyed = [...keyables.filter((p) => p.id === setting?.id), ...keyables.filter((p) => p.id !== setting?.id)].find((p) => changes(drawer({ ...base, keys: { [p.id]: [{ t: 0, v: p.min }, { t: 0.5, v: p.max }] } }, cz)));
  bad("basic", !!keyed, "has no setting to key that changes it");
  const keys = keyed && { [keyed.id]: [{ t: 0, v: keyed.min }, { t: 0.5, v: keyed.max }] };
  // Wave turned up changes the frame. The mode loops with all of it at once:
  // Wave, the key and the motion node.
  if (hasWave) {
    const wave = drawer(at({ wave: 0.8, waveBand: 2 }));
    bad("wave", changes(wave) || !same(wave(0.17, SA), at0(0.17)), "changes nothing");
  }
  const combo = drawer({ ...(hasWave ? at({ wave: 0.8, waveBand: 2 }) : base), keys, graph: motionGraph });
  if (!loops(combo)) for (const kind of hasWave ? (["basic", "wave"] as const) : (["basic"] as const)) bad(kind, false, `isn't seamless (${hasWave ? "Wave, " : ""}keyed ${keyed?.id}, ${motionNode.type} plugged)`);

  if (QUICK && index % 2) return;
  // Loop length, half the modes each: speed is per second (frame 3 of 48 at
  // 4 s is frame 3 of 96 at 8 s), and a 1.5 s loop is still seamless.
  if (index % 2) bad("basic", same(plain(3 / 48, SA, 4), plain(3 / 96, SB, 8)), "plays at another pace in a longer loop");
  else bad("basic", loops(plain, 1.5), "isn't seamless in a 1.5 s loop");
  // Settings that don't change the compile key must not change the compile:
  // it never reads them, so no value of theirs can.
  const free = def.params.filter((p) => compileKey({ ...base, params: { ...base.params, [p.id]: base.params[p.id] !== p.max ? p.max : p.min } }, 1) === cz.key);
  const missed = [...read].filter((k) => k === "every setting" || free.some((p) => p.id === k));
  bad("basic", !missed.length, `compile reads ${missed.join(", ")}, which its key leaves out`);
  // Every eighth mode with random settings: still seamless, in the art's colours.
  if (index % 8 === 0) {
    const rand = rng(1234 + index), params = { ...base.params };
    for (const p of def.params) if (rand() < 0.6) params[p.id] = p.min + Math.round(rand() * Math.min(p.id === "count" ? 11 : p.id === "fall" ? 80 : Infinity, Math.round((p.max - p.min) / p.step))) * p.step;
    const z = { ...base, params, seed: 17 }, d = drawer(z, compileZone(img, area, z, 1));
    bad("basic", loops(d) && (ownColour(z) || inPalette(d(0.37, SA))), "breaks with random settings (seed 17)");
  }
}
// ms per mode on one core (TIMES=1), to share the modes out evenly.
const SWEEP_COST: Partial<Record<string, number>> = {
  leaves: 58,
  falling: 64,
  rain: 33,
  snow: 17,
  drip: 13,
  grass: 26,
  hanging: 11,
  wind: 27,
  breathe: 19,
  bob: 6,
  water: 8,
  clouds: 12,
  flicker: 12,
  fire: 10,
  smoke: 63,
  shimmer: 6,
  shine: 17,
  sparkle: 8,
  glow: 16,
  light: 35,
  relight: 30,
  wander: 18,
  emit: 26,
  lightning: 14,
  shadows: 14,
  caustics: 8,
  rays: 44,
  letters: 24,
  cycle: 9,
  boil: 50,
  stars: 20,
  particles: 23,
  wave: 33,
  stretch: 17,
  rotate: 21,
  lean: 14,
  pulse: 12,
  turn: 10,
  bounce: 7,
  dissolve: 10,
};
BEHAVIOURS.forEach((def, i) => block(`every behaviour: ${def.id}`, SWEEP_COST[def.id] ?? 8, [def.id], () => sweep(def, i)));

block("wave: every behaviour has the Wave setting", 1, [], () => {
  // Older behaviours without it yet, and why. Don't add new ones here.
  const WAVE_EXEMPT: Record<string, string> = {
    wave: "is a wave already",
    fire: "has its own licking wave (Lick, Length)",
    shimmer: "already travels as a wave (Flow, Length)",
  };
  const missing = BEHAVIOURS.filter((b) => !b.params.some((p) => p.id === "wave") && !WAVE_EXEMPT[b.id]).map((b) => b.id);
  const stale = Object.keys(WAVE_EXEMPT).filter((id) => getBehaviour(id as BehaviourId).params.some((p) => p.id === "wave"));
  check("wave: every behaviour has the Wave setting", missing.length === 0 && stale.length === 0,
    missing.length ? `missing: ${missing.join(", ")}` : stale.length ? `has it now, drop from WAVE_EXEMPT: ${stale.join(", ")}` : "");
});

// Presets only use settings their mode has, in range.
block("presets", 24, [], () => {
  const bad: string[] = [];
  for (const p of ALL_PRESETS) {
    const def = getBehaviour(p.behaviour);
    for (const [k, v] of Object.entries(p.params)) {
      const pd = def.params.find((d) => d.id === k);
      if (!pd) bad.push(`${p.id}: unknown "${k}"`);
      else if (v < pd.min || v > pd.max) bad.push(`${p.id}: ${k}=${v} outside ${pd.min}..${pd.max}`);
      else if (pd.kind === "select" && !pd.options!.some((o) => o.value === v)) bad.push(`${p.id}: ${k}=${v} not an option`);
    }
  }
  check(`presets valid (${ALL_PRESETS.length})`, bad.length === 0, bad.slice(0, 4).join(" | "));
});

// ---- the demo scene, its smart wand and suggestions ------------------------------
block("demo scene", 68, [], () => {
  const doc = makeSampleDoc(), img = doc.image!, W = img.w;
  const painted = doc.zones.filter((z) => doc.labels.includes(z.id) || doc.fx[z.id]?.includes(z.id)).length;
  check("demo scene: 192×120 with seven painted zones", img.w === 192 && img.h === 120 && doc.zones.length === 7 && painted === 7);
  // One click selects the fox, its outline ring too, not the meadow around it
  // (the fox and 8 px of meadow round it: the whole picture selects the same).
  const fox = 5, truth = new Set<number>(), CX = 59, CY = 87, CW = 54, crop = image(CW, 30, (x, y) => img.data[(y + CY) * W + x + CX]);
  const inCrop = (p: number) => (Math.floor(p / CW) + CY) * W + (p % CW) + CX;
  doc.labels.forEach((v, i) => v === fox && truth.add(i));
  const core = truth.size;
  for (const p of [...truth]) for (const q of [p - 1, p + 1, p - W, p + W]) if (doc.labels[q] === 0) truth.add(q);
  const { pixels, tolerance } = objectAt(crop, 84 - CX, 102 - CY, null);
  const precision = pixels.filter((p) => truth.has(inCrop(p))).length / Math.max(1, pixels.length);
  const recall = pixels.filter((p) => doc.labels[inCrop(p)] === fox).length / core;
  check("smart wand: the fox from one click", precision >= 0.98 && recall >= 0.9, `precision ${precision.toFixed(2)}, recall ${recall.toFixed(2)}, tolerance ${tolerance}`);
  // Suggested modes fit the art: three real ones, none twice.
  const known = new Set(BEHAVIOURS.map((b) => b.id)), ids = (im: PixelImage) => suggestModes(im).map((s) => s.id);
  const day = ids(image(32, 24, (x, y) => (y < 12 ? P(150, 190, 230) : P(60, 150 + (x % 3) * 10, 50))));
  const r = rng(3), sky = image(32, 24, (_, y) => (y < 15 ? P(12, 14, 30) : P(20, 40, 110)));
  for (let i = 0; i < 10; i++) sky.data[Math.floor(r() * 12 + 2) * 32 + Math.floor(r() * 28 + 2)] = P(250, 250, 240);
  const night = ids(sky);
  const sprite = ids(image(16, 16, (x, y) => (y >= 4 && y < 14 && x >= 5 && x < 11 ? P(200, 80, 90) : 0)));
  const blank = ids({ w: 8, h: 8, data: new Uint32Array(64) });
  check("suggestions: modes that fit the art",
    day.includes("clouds") && day.includes("grass") && !day.includes("flicker") && !day.includes("stars") &&
    night.includes("stars") && night.includes("water") && sprite.length > 0 && !sprite.some((id) => id === "clouds" || id === "grass" || id === "water") &&
    [day, night, sprite].every((l) => l.length === 3) && [day, night, sprite, blank].every((l) => l.every((id) => known.has(id)) && new Set(l).size === l.length),
    `day ${day}, night ${night}, sprite ${sprite}`);
});

// ---- classic transforms, Wave and split ----------------------------------------
// Outlined sprites over transparency with Gaps: Clear, so a frame is exactly
// the transformed object: no holes, art colours, outline in one piece.
const OUT = P(32, 16, 24);
const sprite = (W: number, H: number, inside: (x: number, y: number) => boolean, colour: (x: number, y: number, rel: number) => number) => {
  let y0 = H, y1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x, y)) y0 = Math.min(y0, y), y1 = Math.max(y1, y);
  const img = image(W, H, (x, y) => inside(x, y) ? colour(x, y, (y - y0) / (y1 - y0 + 1)) :
    [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => inside(x + dx, y + dy)) ? OUT : 0);
  return { img, labels: Uint8Array.from(img.data, (c) => Number(A(c) > 0)) };
};
const bands = (cols: number[]) => (_x: number, _y: number, rel: number) => cols[Math.min(cols.length - 1, Math.floor(rel * cols.length))];
const histogram = (f: Uint32Array) => {
  const m = new Map<number, number>();
  for (const c of f) if (A(c)) m.set(c, (m.get(c) ?? 0) + 1);
  return m;
};
const outline = (f: Uint32Array, W: number) => pieces(f, W, (c) => c === OUT);

block("classic", 76, ["wave", "stretch", "rotate"], () => {
  const board = sprite(16, 16, (x, y) => x >= 4 && x < 12 && y >= 6 && y < 10, bands([0xff4a8bc5, 0xff3a70a8, 0xff2e5a8a]));
  const blob = sprite(16, 16, (x, y) => ((x - 7.5) / 4) ** 2 + ((y - 8) / 4) ** 2 <= 1, bands([0xff8af09e, 0xff5ac962, 0xff459a3f]));
  const bbox = (f: Uint32Array) => {
    let x0 = 99, y0 = 99, x1 = -1, y1 = -1;
    f.forEach((c, i) => { if (A(c)) { const x = i % 16, y = (i - x) / 16; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } });
    return [x0, y0, x1, y1];
  };
  const cases: [string, typeof board, BehaviourId, Record<string, number>, { rest?: boolean; exact?: boolean }][] = [
    ["wave (flag)", board, "wave", { pin: 1, strength: 2 }, {}],
    ["squash & stretch", blob, "stretch", { strength: 2 }, { rest: true }],
    // Three rounded shears move every pixel one to one.
    ["rotate swing (shear)", board, "rotate", { angle: 12, quality: 3 }, { rest: true, exact: true }],
  ];
  for (const [name, { img, labels }, b, params, opt] of cases) {
    if (!focus(b)) continue;
    const zone = zoneOf(b, { gap: 2, ...params }, { seed: 5 });
    const pal = new Set(img.data), h0 = histogram(img.data), n0 = [...h0.values()].reduce((a, v) => a + v, 0), pieces0 = outline(img.data, 16);
    const fr = frames(img, labels, zone, [0, 1 / 3, 2 / 3, 1]);
    const problems: string[] = [];
    let prev = bbox(fr[0]), moved = 0;
    fr.slice(0, 3).forEach((f, i) => {
      const box = bbox(f);
      if (Math.max(...box.map((v, k) => Math.abs(v - prev[k]))) > 5) problems.push(`jumped at frame ${i}`);
      prev = box;
      if (!same(f, img.data)) moved++;
      if (holes(f, 16)) problems.push(`hole at frame ${i}`);
      if (f.some((c) => A(c) && !pal.has(c))) problems.push("invented colour");
      const hh = histogram(f), n = [...hh.values()].reduce((a, v) => a + v, 0);
      let recoloured = 0;
      for (const [c, v] of h0) recoloured += Math.abs((hh.get(c) ?? 0) - v);
      if (opt.exact && (n > n0 || n < n0 - 2 || recoloured / 2 > 2)) problems.push(`pixels not preserved at frame ${i}`);
      if (n < n0 * 0.75 || n > n0 * 1.5 || [...h0.keys()].some((c) => !hh.has(c))) problems.push(`size or colours off at frame ${i}`);
      if (outline(f, 16) > pieces0) problems.push(`outline broke at frame ${i}`);
    });
    if (!same(fr[0], fr[3])) problems.push("not seamless");
    if (opt.rest && !same(fr[0], img.data)) problems.push("rest pose isn't the art");
    if (!moved) problems.push("never moves");
    check(`classic: ${name}`, problems.length === 0, [...new Set(problems)].slice(0, 3).join(" | "));
  }
  if (focus("rotate")) {
    // A shear quarter turn about the box centre (8, 8) is an exact 90° rotation.
    const zone = zoneOf("rotate", { mode: 1, pivot: 0, gap: 2, quality: 3 }, { seed: 1 });
    const o = draw(board.img, board.labels, zone, 0.25);
    const off = changed(board.img.data, new Uint32Array(256)).filter((p) => {
      const vx = (p % 16) + 0.5 - 8, vy = Math.floor(p / 16) + 0.5 - 8;
      return o[Math.floor(8 + vx) * 16 + Math.floor(8 - vy)] !== board.img.data[p];
    }).length;
    check("classic: shear quarter turn is exact", off === 0, `${off} px off`);
  }
});

// The motion rolls through each piece in slices: no holes, art colours,
// seamless; Wave 0 is the rigid motion; the far end lags by the set amount.
block("wave", 98, ["bob", "breathe", "leaves"], () => {
  const W = 20;
  const shade = (x: number, y: number) => (x + 2 * y) % 7 === 0 ? 0xff8af09e : y % 6 < 3 ? 0xff5ac962 : 0xff459a3f;
  const board = sprite(W, W, (x, y) => x >= 4 && x < 16 && y >= 8 && y < 14, shade);
  const blob = sprite(W, W, (x, y) => ((x - 9.5) / 5) ** 2 + ((y - 11) / 4) ** 2 <= 1, shade);
  // One mark: the zone is one piece, so a transparent pixel inside is a hole.
  const marks = new Uint8Array(W * W);
  marks[14 * W + 14] = 1;
  const run = (sp: typeof board, b: BehaviourId, params: Record<string, number>, phases = [0, 0.375]) => {
    const zone = zoneOf(b, { gap: 2, ...(getBehaviour(b).params.some((p) => p.id === "pieceSize") ? { split: 1 } : {}), ...params }, { seed: 5 });
    const map = new Map([[1, compiled(sp.img, sp.labels, zone, marks)]]);
    return [...phases, 1].map((ph) => draw(sp.img, sp.labels, zone, ph, SPEED_REF, map));
  };
  const effects = new Set<string>(["shine", "sparkle", "glow", "cycle", "falling", "rain", "snow", "drip", "smoke", "particles", "boil", "dissolve", "stars", ...LIGHT_MODES]);
  const waved = BEHAVIOURS.filter((d) => d.params.some((p) => p.id === "wave") && !effects.has(d.id));
  check("wave: offered by every mode that moves pieces", waved.length === 16, waved.map((d) => d.id).join(" "));
  const bad: string[] = [];
  for (const b of (["bob", "breathe"] as const).filter(focus)) {
    const strong: Record<string, number> = b === "breathe" ? { depth: 2, widen: 2, feather: 0 } : { strength: 2 };
    const sp = b === "breathe" ? blob : board, pal = new Set(sp.img.data);
    const rigid = run(sp, b, strong), size = (f: Uint32Array) => f.filter(A).length;
    const [lo, hi] = [Math.min(...rigid.map(size)), Math.max(...rigid.map(size))];
    if (!sameAll(run(sp, b, { ...strong, wave: 0, waveFrom: 1, waveHold: 1, waveDir: 200, waveBand: 7 }, [0.375]), rigid.slice(1))) bad.push(`${b}: Wave 0 isn't the rigid motion`);
    const fr = run(sp, b, { ...strong, wave: 0.6, waveBand: 2 });
    if (!same(fr[0], fr[2])) bad.push(`${b}: not seamless`);
    if (fr.some((f) => holes(f, W))) bad.push(`${b}: hole`);
    if (fr.some((f) => f.some((c) => c !== 0 && !pal.has(c)))) bad.push(`${b}: invented colour`);
    if (b !== "breathe" && fr.some((f) => size(f) < lo * 0.75 || size(f) > hi * 1.4)) bad.push(`${b}: size changes too much`);
    if (fr.every((f, i) => same(f, rigid[i]))) bad.push(`${b}: same as without Wave`);
  }
  check("wave: no holes, art colours only, seamless, Wave 0 is rigid", bad.length === 0, bad.slice(0, 4).join(" | "));
  if (!focus("bob")) return;
  // Bob on the board, the wave travelling right: the top edge of a column is its lift.
  const lift = (f: Uint32Array, x: number) => { for (let y = 0; y < W; y++) if (A(f[y * W + x])) return 7 - y; return NaN; };
  const fr = run(board, "bob", { strength: 3, wave: 7 / 12, waveDir: 0, waveBand: 2 }, evenly(6));
  let late = 0, inStep = 0, slices = true;
  for (let i = 0; i < 6; i++) {
    if (lift(fr[(i + 3) % 6], 15) === lift(fr[i], 4)) late++;
    if (lift(fr[i], 15) === lift(fr[i], 4)) inStep++;
    for (let x = 5; x < 15; x += 2) if (lift(fr[i], x) !== lift(fr[i], x + 1)) slices = false;
  }
  const reach = Math.max(...fr.map((f) => lift(f, 13))) - Math.min(...fr.map((f) => lift(f, 13)));
  check("wave: the far end follows by the set lag, every slice the full motion", late >= 5 && inStep < 3 && slices && reach === 6, `${late}/6 late, ${inStep} in step, reach ${reach}`);
  const def = getBehaviour("leaves");
  const shown = (params: Record<string, number>) => def.params.filter((p) => p.id.startsWith("wave") && paramVisible(p, params, def)).map((p) => p.id).join();
  check("wave: settings fold away when off", shown(defaultParams("leaves")) === "wave" && shown({ wave: 0.3 }) === "wave,waveFrom,waveDir,waveHold,waveBand" &&
    shown({ wave: 0.3, waveFrom: 1 }) === "wave,waveFrom,waveHold,waveBand");
});

block("split", 92, [], () => {
  // Manual: five clumps touching through dark gaps, one mark each: five pieces, one per clump.
  {
    const W = 28, H = 16, centres = [[3, 9], [8, 6], [13, 10], [19, 6], [24, 9]];
    const clumpOf = new Int8Array(W * H).fill(-1);
    const img = image(W, H, (x, y) => {
      const k = centres.findIndex(([cx, cy]) => (x - cx) ** 2 / 4 + (y - cy) ** 2 / 9 <= 1);
      if (k < 0) return 0xff123018;
      clumpOf[y * W + x] = k;
      return y - centres[k][1] < -1 ? 0xff60d080 : 0xff40a058;
    });
    const labels = ones(W * H), marks = new Uint8Array(W * H);
    centres.forEach(([cx, cy], k) => marks.fill(10 + k, cy * W + cx - 1, cy * W + cx + 2));
    const zone = zoneOf("leaves", { split: 1, pieceSize: 6 }, { seed: 2 });
    const manual = compileZone(img, labels, zone, 1, marks), owner = new Map<number, number>();
    let impure = 0;
    manual.px.forEach((p, i) => {
      const k = clumpOf[p];
      if (k < 0) return;
      if (!owner.has(manual.piece[i])) owner.set(manual.piece[i], k);
      else if (owner.get(manual.piece[i]) !== k) impure++;
    });
    const auto = compileZone(img, labels, { ...zone, params: { ...zone.params, split: 0 } }, 1, marks);
    const unmarked = compileZone(img, labels, zone, 1, new Uint8Array(W * H));
    check("manual split: five marks, the five clumps", manual.pieceCount === 5 && impure === 0 && owner.size === 5, `${manual.pieceCount} pieces, ${impure} impure`);
    check("manual split: without marks it's the auto split, and the mode is in the compile key",
      unmarked.pieceCount === auto.pieceCount && same(unmarked.piece, auto.piece) && compileKey(zone, 1) !== compileKey({ ...zone, params: { ...zone.params, split: 0 } }, 1));
  }
  // Opt-in split for whole-object modes: three outlined objects in one zone.
  // Auto with no variation draws exactly like three zones.
  const W = 24, H = 12;
  const shapes = [(x: number, y: number) => x >= 2 && x < 6 && y >= 4 && y < 8, (x: number, y: number) => ((x - 11.5) / 2.5) ** 2 + ((y - 6) / 2.5) ** 2 <= 1, (x: number, y: number) => x >= 18 && x < 22 && y >= 4 && y < 8];
  const own = new Uint8Array(W * H);
  const img = image(W, H, (x, y) => {
    const k = shapes.findIndex((f) => f(x, y)), e = shapes.findIndex((f) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => f(x + dx, y + dy)));
    own[y * W + x] = k >= 0 ? k + 1 : e >= 0 ? e + 1 : 0;
    return k >= 0 ? (y % 6 < 3 ? 0xff4a8bc5 : 0xff3a70a8) : e >= 0 ? OUT : 0;
  });
  const together = Uint8Array.from(own, (v) => Number(v > 0)), bad: string[] = [];
  for (const [b, extra] of [["rotate", { angle: 12 }]] as [BehaviourId, Record<string, number>][]) {
    if (!focus(b)) continue;
    const split = zoneOf(b, { gap: 2, ...extra, split: 2, variation: 0, stagger: 0 }, { seed: 9 });
    const off = { ...split, params: { ...split.params, split: 0 } };
    if (compiled(img, together, split).pieceCount !== 3 || compiled(img, together, off).pieceCount !== 1) bad.push(`${b}: Auto isn't 3 pieces or Off isn't 1`);
    const sep = [1, 2, 3].map((id) => ({ ...off, id }));
    if (![0.18, 0.625].every((ph) => same(draw(img, together, split, ph), draw(img, own, sep, ph)))) bad.push(`${b}: pieces don't move like zones`);
  }
  const marks = new Uint8Array(W * H);
  marks[7 * W + 4] = 1;
  marks[7 * W + 20] = 2;
  const touching = Uint8Array.from(own, (v) => Number(v === 1 || v === 3));
  check("opt-in split: pieces move like separate zones, marks separate", bad.length === 0 &&
    compileZone(img, touching, zoneOf("rotate", { split: 1 }, { seed: 1 }), 1, marks).pieceCount === 2, bad.join(" | "));
  // Pieces drifting apart get no outline along their inner borders.
  const box = image(24, 18, (x, y) => x >= 3 && x < 21 && y >= 4 && y < 14 ? (x === 3 || x === 20 || y === 4 || y === 13 ? OUT : y % 8 < 4 ? 0xff4a8bc5 : 0xff3a70a8) : 0);
  const four = new Uint8Array(24 * 18);
  for (let k = 0; k < 4; k++) four[9 * 24 + 5 + k * 4] = k + 1;
  const flag = zoneOf("wave", { split: 1, variation: 1, stagger: 0.5, strength: 2, direction: 90, waveLength: 10 });
  const cz = compileZone(box, Uint8Array.from(box.data, (c) => Number(A(c) > 0)), flag, 1, four);
  const before = box.data.filter((c) => c === OUT).length;
  const extra = Math.max(...evenly(4).map((ph) => draw(box, new Uint8Array(0), flag, ph, SPEED_REF, new Map([[1, cz]])).filter((c) => c === OUT).length - before));
  // A stretch of FIX's sky is a region of the scene, not an outlined object.
  const sky = Uint8Array.from(FIX.mask, (_, p) => (p % 16 < 8 && p >= 32 && p < 112 ? 2 : 0));
  check("split wave: no outline along piece borders; a background region has none to repair",
    cz.pieceCount === 4 && extra <= 6 && cz.outline === OUT && compileZone(FIX.img, sky, zoneOf("wave", {}, { id: 2 }), 1).outline === null, `${cz.pieceCount} pieces, ${extra} extra outline px`);
});

// ---- grass, fire, breathe, wind ---------------------------------------------------
block("grass", 46, ["grass"], () => {
  // Long blades bend from a fixed root without tearing (no row a pixel off the next).
  {
    const w = 24, len = 13, base = 16;
    const blades = [3, 10, 17].map((x, i) => ({ x, shades: [0, 1, 2].map((s) => P(60 + 12 * i, 110 + 30 * s, 50)) }));
    const shadeAt = (shades: number[], row: number) => shades[Math.floor((row * 3) / len)];
    const img = image(w, 20, (x, y) => {
      const b = blades.find((b) => x === b.x || x === b.x + 1);
      return y > base ? P(32, 48, 24) : b && base - y < len ? shadeAt(b.shades, base - y) : 0;
    });
    const zone = zoneOf("grass", { strength: 3, gusts: 0, gap: 2 });
    let tears = 0, roots = 0, tips = 0;
    for (const f of frames(img, ones(w * 20), zone, [0.125, 0.25, 0.625, 0.75])) for (const { x, shades } of blades) {
      let previous = -1;
      for (let row = 0; row < len; row++) {
        const c = shadeAt(shades, row), at = f.subarray((base - row) * w, (base - row + 1) * w).findIndex((v, i, r) => v === c && r[i + 1] === c);
        if ((at < 0 && row < len - 2) || (at >= 0 && previous >= 0 && Math.abs(at - previous) > 1)) tears++;
        if (row === 0 && at !== x) roots++;
        if (row >= len - 2 && at >= 0 && at !== x) tips++;
        previous = at;
      }
    }
    check("grass: whole blades bend from a fixed root", tears === 0 && roots === 0 && tips >= 3, `${tears} tears, ${roots} root moves, ${tips} tip moves`);
  }
  // An arching plant is cut into segments along its stem, and the wave's delay grows from the root without jumps.
  {
    const W = 24, data = new Uint32Array(W * 20), stem = P(60, 90, 40);
    let last = [-9, -9];
    for (let t = 0; t <= 1; t += 0.005) {
      const x = Math.round(12 - 9 * Math.cos(Math.PI * t)), y = Math.round(17 - 13 * Math.sin(Math.PI * t));
      data[y * W + x] = stem;
      if (Math.hypot(x - last[0], y - last[1]) < 4) continue;
      last = [x, y];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx + (t < 0.5 ? 2 : -2), Y = y + dy - 2;
        if (X >= 0 && Y >= 0 && X < W) data[Y * W + X] = dx || dy ? P(20, 40, 30) : P(110, 170, 60);
      }
    }
    const img = { w: W, h: 20, data }, zone = zoneOf("grass", { wave: 0.5, waveFrom: 2, pieceSize: 4, blades: 0 }, { seed: 3 });
    const cz = compileZone(img, ones(W * 20), zone, 1), field = waveField(img, zone, cz);
    let worst = 0, ok = !!cz.stem && !!field && cz.pieceCount >= 3;
    if (ok) {
      const at = new Int32Array(W * 20).fill(-1);
      cz.px.forEach((p, i) => (at[p] = i));
      for (let i = 0; i < cz.px.length; i++) for (const q of [cz.px[i] + 1, cz.px[i] + W, cz.px[i] + W + 1, cz.px[i] + W - 1]) {
        const j = q < W * 20 ? at[q] : -1;
        if (j >= 0) worst = Math.max(worst, Math.abs(field!.lag[field!.cell[i]] - field!.lag[field!.cell[j]]));
      }
      const span = Math.max(...cz.stemSpan!), root = cz.px.findIndex((_, i) => cz.stem![i] === 0), tip = cz.stem!.indexOf(span);
      ok = worst <= 2.5 / span && field!.lag[field!.cell[tip]] > field!.lag[field!.cell[root]] + 0.4;
    }
    check("grass: along the stem, one vine whose delay runs on from piece to piece", ok, `${cz.pieceCount} pieces, worst jump ${worst.toFixed(3)}`);
  }
  const gd = getBehaviour("grass");
  const waveShown = (blades: number, split = 0) => gd.params.filter((p) => p.id.startsWith("wave") && paramVisible(p, { ...defaultParams("grass"), wave: 0.5, waveFrom: 0, blades, split }, gd)).map((p) => p.id).join();
  check("grass: Each blade offers only the Wave amount (Manual split, the whole wave)", waveShown(2) === "wave" && waveShown(0) === "wave,waveFrom,waveDir,waveHold,waveBand" && waveShown(2, 1) === waveShown(0));
});

block("fire", 6, ["fire"], () => {
  const W = 20, H = 16, cols = [0xff1040e0, 0xff2080ff, 0xff60c0ff, 0xffb0f0ff];
  const img = image(W, H, (x, y) => (y >= 3 && x >= 5 && x < 15 ? cols[Math.min(3, Math.floor((H - y) / 4))] : 0));
  let tips = 0, base = 0;
  for (const o of frames(img, Uint8Array.from(img.data, (c) => Number(A(c) > 0)), zoneOf("fire", {}, { seed: 9 }), [0.15, 0.35, 0.55, 0.8])) {
    tips += changed(o.subarray(0, 8 * W), img.data.subarray(0, 8 * W)).length;
    for (let x = 0; x < W; x++) if (o[(H - 1) * W + x] !== img.data[(H - 1) * W + x] && !A(o[(H - 1) * W + x])) base++;
  }
  check("fire: tips flicker, the base stays planted", tips > 30 && base === 0, `${tips} tip px, ${base} base px lost`);
});

// Breathe, Flow: the outline rises a column or two at a time, the middle first; Flow 0 lifts it all at once; never more than the Rise.
block("breathe", 14, ["breathe"], () => {
  const W = 24, H = 16, MID = 11.5, cols = [0xff1a1030, 0xff3060c0, 0xff60a0f0, 0xffa0d0ff];
  const d = (x: number, y: number) => ((x - MID) / 12) ** 2 + ((y - 9) / 5.5) ** 2;
  const img = image(W, H, (x, y) => (d(x, y) > 1 ? 0 : d(x, y) > 0.8 ? cols[0] : cols[1 + ((Math.floor(y / 3) + Math.floor(x / 7)) % 3)]));
  const labels = Uint8Array.from(img.data, (c) => Number(A(c) > 0));
  const tops = (f: Uint32Array) => Array.from({ length: W }, (_, x) => { for (let y = 0; y < H; y++) if (A(f[y * W + x])) return y; return -1; });
  const rest = tops(img.data);
  const run = (flow: number) => {
    const when: number[] = [];
    let over = 0;
    frames(img, labels, zoneOf("breathe", { flow }, { seed: 9 }), evenly(12).slice(0, 6)).forEach((f, i) => tops(f).forEach((t, x) => {
      if (rest[x] < 0) return;
      if (rest[x] - t > 1) over++;
      if (t < rest[x] && when[x] === undefined) when[x] = i;
    }));
    const xs = when.map((_, x) => x).filter((x) => when[x] !== undefined);
    return { frames: new Set(xs.map((x) => when[x])).size, over, xs, at: xs.map((x) => when[x]) };
  };
  const smooth = run(1), jump = run(0);
  const mean = (v: number[]) => v.reduce((s, n) => s + n, 0) / v.length;
  const rises = (pick: (x: number) => boolean) => mean(smooth.at.filter((_, i) => pick(smooth.xs[i])));
  const middle = rises((x) => Math.abs(x - MID) <= 3), sides = [rises((x) => x < 5), rises((x) => x >= W - 5)];
  check("breathe: Flow spreads the rise over frames", smooth.frames >= 3 && jump.frames === 1, `${smooth.frames} frames vs ${jump.frames}`);
  check("breathe: Flow reaches the centre before both sides", sides.every((s) => s > middle + 0.5) && Math.abs(sides[0] - sides[1]) <= 1, `centre ${middle}, sides ${sides}`);
  check("breathe: the outline rises by the Rise, no more", smooth.over === 0 && jump.over === 0 && smooth.xs.length > 16);
});

block("wind", 43, ["wind"], () => {
  const w = 20, brown = P(90, 50, 60), highlight = P(160, 94, 103);
  const img = image(w, 20, (x, y) => (y >= 2 && y <= 16 && x >= 7 && x <= 9 ? (x === 8 ? highlight : brown) : 0));
  const mask = Uint8Array.from(img.data, (c) => Number(c !== 0));
  const root = [2 * w + 7, 2 * w + 8, 2 * w + 9], tip = root.map((p) => p + 14 * w), phases = [0.08, 0.37, 0.71];
  const zone = zoneOf("wind", { strength: 4, feather: 0 }, { seed: 5 });
  const variant = (params: Record<string, number>, extra: Partial<Zone> = {}): Zone => ({ ...zone, ...extra, params: { ...zone.params, ...params } });
  const play = (z: Zone) => (ph: number) => draw(img, mask, z, ph);
  const bad: string[] = [];
  let tipMoves = 0, rootMoves = 0;
  for (const f of frames(img, mask, zone, phases)) {
    if (root.some((p) => f[p] !== img.data[p])) bad.push("roots moved");
    if (f.some((c) => c !== 0 && c !== brown && c !== highlight)) bad.push("invented a colour");
    if (f.some((c, p) => !c && f[p - w] && f[p + w] && f[p - 1] && f[p + 1])) bad.push("pinholes");
    for (const p of changed(f, img.data)) p < 6 * w ? rootMoves++ : p >= 12 * w && tipMoves++;
  }
  if (!(tipMoves > 2 * rootMoves && tipMoves > 0)) bad.push("tips move no more than roots");
  const steady = { gusts: 0, flutter: 0, variation: 0 };
  const meanX = (f: Uint32Array, y: number) => { let n = 0, s = 0; for (let x = 0; x < w; x++) if (f[y * w + x]) n++, s += x; return s / n; };
  if (!(meanX(play(variant({ ...steady, direction: 0 }))(0.37), 15) > 9 && meanX(play(variant({ ...steady, direction: 180 }))(0.37), 15) < 7)) bad.push("steady direction ignored");
  const turn = play(variant({ ...steady, follow: 0.3 }, { keys: { direction: [{ t: 0, v: 0, ease: "hold" }, { t: 0.5, v: 180, ease: "hold" }] } }));
  if (![0.53, 0.56, 0.59, 0.62, 0.65, 0.68].some((ph) => { const f = turn(ph); return meanX(f, 9) < 8 && meanX(f, 15) > 8; }) || !(meanX(turn(0.82), 15) < 8)) bad.push("a keyed turn doesn't reach the tip later");
  const fromTip = frames(img, mask, variant({ roots: 5 }, { tree: tip }), phases);
  if (!fromTip.every((f) => tip.every((p) => f[p] === img.data[p])) || !fromTip.some((f) => root.some((p) => f[p] !== img.data[p]))) bad.push("painted roots don't anchor the other end");
  check("wind: roots hold, tips bend without holes, steady direction, a keyed turn reaches the tip late", bad.length === 0, bad.join(" | "));
});

// ---- stacked zones ----------------------------------------------------------------
// A floating body with a strand of hair hanging off its side that sways on
// its own: the strand is a zone stacked on the body.
block("stack", 66, ["stack"], () => {
  const W = 14, H = 12, n = W * H;
  const BODY = P(220, 120, 90), HI = P(250, 180, 140), HAIR = P(90, 60, 160), HAIR2 = P(140, 110, 220), labels = new Uint8Array(n);
  const art = image(W, H, (x, y) => {
    if (y >= 2 && y <= 8 && x >= 9 && x <= 11) return labels[y * W + x] = 2, (x + y) % 3 ? HAIR : HAIR2;
    if (y >= 4 && y <= 10 && x >= 2 && x <= 10) return labels[y * W + x] = 1, x === 2 || x === 10 || y === 4 || y === 10 ? OUT : x + y < 12 || (x + 2 * y) % 8 < 3 ? HI : BODY;
    return 0;
  });
  const z = (id: number, b: BehaviourId, extra: Partial<Zone> = {}) => zoneOf(b, { strength: 2, feather: 0 }, { id, seed: id * 7, ...extra });
  const run = (zs: Zone[], map = labels, phases = [0.18, 0.39, 0.74]) => {
    const bases = stackBases(zs);
    const m = new Map(zs.map((zz) => [zz.id, compiled(art, map, zz, undefined, bases.includes(zz) ? stackRiders(zs, zz.id, bases) : [])]));
    return phases.map((ph) => draw(art, map, zs, ph, SPEED_REF, m));
  };
  const top = (f: Uint32Array, xs: number[], cols: number[]) => { for (let y = 0; y < H; y++) for (const x of xs) if (cols.includes(f[y * W + x])) return y; return -1; };
  const hairOf = (f: Uint32Array) => f.filter((c) => c === HAIR || c === HAIR2).length;
  const BODY_TOP = [5, 6, 7], HAIR_COLS = [9, 10, 11, 12, 13];
  const body = z(1, "bob"), hair = z(2, "hanging", { on: 1 });
  const stacked = run([body, hair]), bodyOnly = run([body]), hairOnly = run([{ ...hair, on: undefined }]);
  const bad: string[] = [];
  stacked.forEach((f, i) => {
    const lift = top(f, BODY_TOP, [OUT]) - 4;
    if (lift !== top(bodyOnly[i], BODY_TOP, [OUT]) - 4) bad.push(`frame ${i}: the body moves differently stacked`);
    if (top(f, HAIR_COLS, [HAIR, HAIR2]) !== top(hairOnly[i], HAIR_COLS, [HAIR, HAIR2]) + lift) bad.push(`frame ${i}: the strand doesn't ride on the body`);
    if (hairOf(f) + 3 < hairOf(hairOnly[i])) bad.push("strand pixels lost past the outline");
  });
  if (!bodyOnly.some((f, i) => i && top(f, [6], [OUT]) !== top(bodyOnly[0], [6], [OUT]))) bad.push("the body doesn't float");
  const still = run([body, { ...hair, visible: false }]);
  if (still.some((f, i) => top(f, [10, 11], [HAIR, HAIR2]) - 2 !== top(bodyOnly[i], [6], [OUT]) - 4)) bad.push("a paused strand is left behind");
  if (!sameAll(run([{ ...body, visible: false }, hair]), hairOnly)) bad.push("a paused body still moves the strand");
  check("stack: the strand rides on the body, both play, either pauses", bad.length === 0, bad.slice(0, 4).join(" | "));
  // Without stacking: the body painted over the strand as well, each zone with its own mask. The body, lower in the list, carries the strand.
  const over: string[] = [], bodyMap = labels.map((id) => (id ? 1 : 0)), free = { ...hair, on: undefined };
  const ride = (zs: Zone[]) => { const m = new Map(zs.map((zz) => [zz.id, compiled(art, zz.id === 1 ? bodyMap : labels, zz)])); return [0.18, 0.39, 0.74].map((ph) => draw(art, labels, zs, ph, SPEED_REF, m)); };
  const both = ride([body, free]), bodyAll = ride([body]), hairAlone = ride([free]);
  both.forEach((f, i) => {
    const lift = top(f, BODY_TOP, [OUT]) - 4;
    if (lift !== top(bodyAll[i], BODY_TOP, [OUT]) - 4) over.push(`frame ${i}: the body moves differently`);
    if (top(f, HAIR_COLS, [HAIR, HAIR2]) !== top(hairAlone[i], HAIR_COLS, [HAIR, HAIR2]) + lift) over.push(`frame ${i}: the strand doesn't ride on the body`);
    if (hairOf(f) + 3 < hairOf(hairAlone[i])) over.push("strand pixels lost");
  });
  if (sameAll(both, bodyAll) || sameAll(both, hairAlone)) over.push("one of the motions doesn't play");
  // The list decides which carries which.
  if (sameAll(ride([free, body]), both)) over.push("the list order doesn't matter");
  // A turning body (RotSprite by default) turns what's painted over it too; a palette cycle painted over the body rides on it.
  const turning = z(1, "rotate");
  const turned = ride([turning]), turnedBoth = ride([turning, free]);
  if (turned.some((f, i) => !same(f, art.data) && same(turnedBoth[i], f))) over.push("a turning carrier drops the motion painted over it");
  const cyc = z(2, "cycle");
  const m = new Map([[1, compiled(art, bodyMap, body)], [2, compiled(art, labels, cyc)]]);
  if (passOrder([body, cyc], m).depth.join() !== "0,1") over.push("a palette cycle over a moving zone doesn't ride on it");
  check("overlap: zones painted over each other keep their pixels, the lower one carries the higher, both play", over.length === 0, over.slice(0, 4).join(" | "));
  // A stack three deep carries every level.
  const three = labels.map((id, p) => (id === 2 && p >= 6 * W ? 3 : id)), deep = run([z(1, "bob"), z(2, "lean", { on: 1 }), z(3, "hanging", { on: 2 })], three);
  const twoUp = run([z(1, "bob"), z(2, "lean")], three);
  check("stack: three deep keeps every motion", deep.every((f, i) => top(f, BODY_TOP, [OUT]) === top(twoUp[i], BODY_TOP, [OUT])) && !sameAll(deep, twoUp) && deep.every((f) => hairOf(f) > 0));
  // When a zone counts as stacked: on a carrier, nothing in between, no loops.
  const s = (id: number, b: BehaviourId, on?: number) => z(id, b, on === undefined ? {} : { on });
  const ids = (zs: Zone[]) => stackBases(zs).map((b) => b?.id ?? 0).join(",");
  const deep4 = [s(1, "bob"), s(2, "breathe", 1), s(3, "hanging", 2), s(4, "leaves")];
  const rules = [
    ids([s(1, "bob"), s(2, "hanging", 1), s(3, "shine", 1)]) === "0,1,1", ids([s(1, "bob"), s(2, "breathe", 1), s(3, "hanging", 2)]) === "0,1,2",
    ids([s(1, "bob"), s(2, "shine", 1), s(3, "hanging", 2)]) === "0,1,0", ids([s(1, "bob", 2), s(2, "bob", 1)]) === "0,1",
    ids([s(1, "bob"), s(2, "leaves"), s(3, "hanging", 1)]) === "0,0,0", ids([s(1, "bob", 1)]) === "0", ids([s(1, "bob"), s(2, "shine", 1), s(3, "relight")]) === "0,1,0",
    stackDepths(deep4).join() === "0,1,2,0", stackRiders(deep4, 1).join() === "2,3", [...soloGroup(deep4, 2)].sort().join() === "1,2,3",
    compileKey(s(1, "bob"), 1, [2]) !== compileKey(s(1, "bob"), 1) && compileZone(art, labels, s(1, "bob"), 1, undefined, [2]).key === compileKey(s(1, "bob"), 1, [2]),
    BEHAVIOURS.every((b) => CARRIERS.has(b.id) !== EFFECTS.has(b.id)),
  ];
  check("stack: when a zone counts as stacked, solo and compile key", rules.every(Boolean), `rules failing: ${rules.flatMap((ok, i) => (ok ? [] : [i]))}`);
});

// ---- weather and emitters -----------------------------------------------------------
block("rain, snow", 150, ["rain", "snow"], () => {
  const w = 24, h = 20, blues = [P(20, 24, 48), P(28, 34, 66), P(40, 50, 88), P(56, 70, 110)];
  const hill = P(30, 44, 40), stone = P(140, 150, 170), white = P(235, 240, 255), pink = P(255, 0, 255);
  const img = image(w, h, (x, y) => (y >= 17 ? stone : y >= 13 + Math.round(Math.sin(x / 4)) ? hill : blues[Math.floor(y / 4)]));
  const mask = Uint8Array.from(img.data, (_, p) => Number(p < 18 * w)), palette = new Set(img.data);
  const spots = [2 * w + 4, 3 * w + 7, 5 * w + 13, 6 * w + 20], drawn = { ...img, data: img.data.slice() };
  for (const p of spots) drawn.data[p] = white;
  const phases = [0.18, 0.62], ground = Array.from({ length: 2 * w }, (_, i) => 14 * w + i);
  const zone = (b: "rain" | "snow", params: Record<string, number>, tree?: number[]) => zoneOf(b, { count: 10, depth: 0, ...params }, { seed: 9, color: "#ff00ff", tree });
  const below = (f: Uint32Array) => changed(f, img.data).some((p) => p >= 16 * w);
  const landed = new Map(["rain", "snow"].map((b) => [b, frames(img, mask, zone(b as "rain", { colours: 2, land: 1, direction: 270, splashes: 0 }, ground), phases)]));
  for (const b of (["rain", "snow"] as const).filter(focus)) {
    let animated = 0, spill = 0, foreign = 0;
    for (const f of frames(img, mask, zone(b, {}), phases)) for (const p of changed(f, img.data)) animated++, spill += 1 - mask[p], foreign += Number(!palette.has(f[p]));
    const fromArt = frames(drawn, mask, zone(b, { source: 0 }), [0, 0.46]);
    const landing = landed.get(b)!;
    const through = frames(img, mask, zone(b, { colours: 2, direction: 270 }, ground), phases);
    check(`${b}: art colours, area, drawn spots, painted ground`, animated > 0 && !spill && !foreign && same(fromArt[0], drawn.data) &&
      fromArt.some((f) => spots.some((p) => f[p] === img.data[p])) && !landing.some(below) && through.some(below), JSON.stringify({ animated, spill, foreign }));
  }
  if (focus("rain")) {
    // Diagonal streaks are clean staircases; splashes on painted ground.
    let full = 0, broken = 0;
    for (const f of frames(img, mask, zone("rain", { colours: 2, count: 3, length: 5, direction: 297, variation: 0, tail: 0 }), phases)) for (const p of changed(f, img.data)) {
      if (f[p] !== pink || f[p - w] === pink || f[p - w - 1] === pink) continue;
      const steps: number[] = [];
      for (let q = p; q + w + 1 < f.length && (f[q + w] === pink || f[q + w + 1] === pink); q += w + steps[steps.length - 1]) steps.push(f[q + w] === pink ? 0 : 1);
      if (steps.length === 4) full++, broken += Number(steps.some((s, i) => i > 0 && s === steps[i - 1]));
    }
    const splashes = !sameAll(frames(img, mask, zone("rain", { direction: 270, colours: 2, land: 1, splashes: 1 }, ground), phases), landed.get("rain")!);
    check("rain: clean streaks, splashes", full > 0 && !broken && splashes, JSON.stringify({ full, broken, splashes }));
  }
});

block("falling", 44, ["falling"], () => {
  const w = 24, sky = P(32, 54, 80), bark = P(150, 100, 58), greens = [P(46, 83, 24), P(80, 120, 45), P(126, 159, 65), P(150, 188, 80)];
  const img = image(w, 18, (x, y) => (((x - 11.5) / 6) ** 2 + ((y - 7) / 4) ** 2 < 1 ? greens[(x + 3 * y) % 4] : x >= 11 && x <= 12 && y > 7 ? bark : sky));
  const full = ones(w * 18), phases = [0.31, 0.62];
  const zone = (params: Record<string, number> = {}, tree?: number[]) => zoneOf("falling", { count: 6, leafSize: 4, depth: 0, loops: 0, ...params }, { seed: 5, color: "#e0913a", tree });
  const inAir = (fs: Uint32Array[]) => fs.flatMap((f) => changed(f, img.data).filter((p) => img.data[p] === sky));
  const air = (params: Record<string, number> = {}, tree?: number[]) => inAir(frames(img, full, zone(params, tree), phases)), plain = frames(img, full, zone(), phases);
  const meanX = (px: number[]) => px.reduce((s, p) => s + (p % w), 0) / px.length;
  const left = full.map((_, p) => Number(p % w < 13));
  const treeColours = plain.every((f) => changed(f, img.data).every((p) => greens.includes(f[p])));
  const clipped = frames(img, left, zone(), phases).every((f) => changed(f, img.data).every((p) => left[p]));
  const r = meanX(air({ direction: 315, gusts: 0 })), l = meanX(air({ direction: 225, gusts: 0 }));
  check("falling: tree colours, area, from above, upward and direction", treeColours && clipped && inAir(plain).length > 0 && air({ source: 1 }).some((p) => p < 3 * w) && air({ direction: 90 }).some((p) => p < 3 * w) && r > l + 2,
    JSON.stringify({ treeColours, clipped, r, l }));
  // Slow ones, falling straight down a tall area: each repeats every cycle, so
  // a leaf in sight for the whole way would fill its column with copies.
  const tall = image(80, 160, () => sky), all = ones(80 * 160);
  const columns = [3, 6].map((fall) => {
    const leaf = { source: 1, colours: 1, direction: 270, fall, count: 30, leafSize: 1, flutter: 0, gusts: 0, variation: 0 };
    const [first, last] = frames(tall, all, zone(leaf), [0.2, 1.2]), dots = changed(first, tall.data), n = new Map<number, number>();
    for (const p of dots) n.set(p % 80, (n.get(p % 80) ?? 0) + 1);
    return { dots: dots.length, most: Math.max(...n.values()), seamless: same(first, last) };
  });
  check("falling: slow leaves don't line up", columns.every((c) => c.seamless && c.dots >= 20 && c.dots <= 70 && c.most <= 6), JSON.stringify(columns));
});

block("smoke", 46, ["smoke"], () => {
  const w = 20, blues = [P(22, 36, 60), P(37, 57, 91), P(58, 83, 120), P(92, 116, 153), P(137, 161, 197)];
  const img = image(w, 18, (x, y) => (y >= 15 && x >= 8 && x < 12 ? P(128, 69, 48) : x === 0 && y < 5 ? blues[y] : x === 1 && y === 1 ? P(235, 190, 62) : blues[0]));
  const mask = Uint8Array.from(img.data, (_, p) => Number(p % w >= 2 && p % w < 18 && p >= w && (p < 14 * w || (p < 15 * w && p % w >= 8 && p % w < 12))));
  const root = zoneOf("smoke", { size: 4, fade: 0 }, { seed: 3, color: "#e0913a" }), phases = [0.08, 0.44], plain = frames(img, mask, root, phases);
  const run = (params: Record<string, number>) => (Object.keys(params).length ? frames(img, mask, { ...root, params: { ...root.params, ...params } }, phases) : plain);
  const drawn = new Set<number>();
  const rises = run({}).every((f) => {
    const c = changed(f, img.data);
    c.forEach((p) => drawn.add(f[p]));
    return c.some((p) => p >= 13 * w && p % w >= 8 && p % w < 12) && c.every((p) => mask[p] && blues.includes(f[p]));
  });
  const upper = (params: Record<string, number>) => run(params).reduce((g, f) => { for (let p = 0; p < 8 * w; p++) if (mask[p]) g += luma(f[p]) - luma(img.data[p]); return g; }, 0);
  const solid = upper({}), thin = upper({ fade: 1 });
  const tinted = run({ colours: 3 }).some((f) => changed(f, img.data).some((p) => (f[p] & 255) > ((f[p] >>> 16) & 255)));
  check("smoke: rises from the chimney in sky colours, fades higher, picked colour",
    rises && drawn.size >= 3 && drawn.size <= 4 && solid > 0 && thin < solid && tinted, JSON.stringify({ rises, shades: drawn.size, solid, thin, tinted }));
});

block("drip", 14, ["drip"], () => {
  const W = 20, ROCK = P(70, 60, 80), DARK = P(30, 26, 40), WET = P(140, 190, 210);
  const img = image(W, 20, (x, y) => (y < 4 ? ROCK : y === 19 && x === 3 ? WET : DARK));
  const area = Uint8Array.from(img.data, (_, p) => Number(p % W >= 4 && p % W < 17 && p >= 4 * W && p < 18 * W)), y = (p: number) => Math.floor(p / W);
  const zone = (params: Record<string, number>, extra: Partial<Zone> = {}) => zoneOf("drip", params, { seed: 2, ...extra });
  const drops = frames(img, area, zone({ count: 1, variation: 0 }), [0, 0.25, 0.53, 0.6, 0.67, 0.75, 1]), wet = drops.map((f) => changed(f, img.data));
  const lows = wet.map((px) => Math.max(-1, ...px.map(y))), cols = new Set(wet.flatMap((px) => px.filter((p) => y(p) < 16).map((p) => p % W))), x = [...cols][0];
  const ok = same(drops[0], drops[6]) && cols.size === 1 && lows[3] > lows[2] && lows[4] - lows[3] > lows[3] - lows[2] && wet.some((px) => px.some((p) => y(p) >= 16 && p % W !== x)) &&
    frames(img, area, zone({ count: 1, variation: 0, splash: 0 }), [0.5, 0.67, 0.84]).every((f) => changed(f, img.data).every((p) => p % W === x)) &&
    frames(img, area, zone({ colours: 1 }, { color: "#e0913a" }), [0.25, 0.5]).some((f) => f.includes(P(0xe0, 0x91, 0x3a))) && wet.every((px, i) => px.every((p) => area[p] && drops[i][p] === WET));
  // Painted: drops form under the painted ledge and land on the painted puddle.
  const tree: number[] = [];
  for (let yy = 4; yy <= 8; yy++) for (let xx = 8; xx <= 11; xx++) tree.push(yy * W + xx);
  for (let xx = 6; xx <= 13; xx++) tree.push(15 * W + xx);
  const ledge = zone({ source: 1, count: 3, variation: 0 }, { tree }), pf = frames(img, area, ledge, [0, 0.25, 0.48, 0.62, 0.69, 0.75, 1]), all = pf.flatMap((f) => changed(f, img.data));
  const inside = all.every((p) => y(p) >= 9 && y(p) <= 14 && p % W >= 6 && p % W <= 13);
  check("drip: forms on the edge or a painted ledge, falls faster down one column, splashes, lands on paint, in the area, art colour, seamless",
    ok && same(pf[0], pf[6]) && all.length > 0 && inside && all.some((p) => y(p) === 9) && all.some((p) => y(p) >= 13) && compileKey(ledge, 1) !== compileKey({ ...ledge, tree: tree.slice(1) }, 1),
    `lows ${lows}, cols ${[...cols]}, ledge inside ${inside}`);
});

block("stars", 54, ["stars"], () => {
  const W = 32, H = 24, SKY = [0xff301c14, 0xff40261b, 0xff543324], STAR = 0xffe0f0ff, DIM = 0xffa0b0c8, MOON = 0xffd0f0f8;
  const dots = [[3, 3], [13, 4], [23, 3], [28, 12], [3, 20]], pluses = [[16, 10], [4, 10], [27, 19]], arms = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const starPx = new Set([...dots.map(([x, y]) => y * W + x), ...pluses.flatMap(([x, y]) => arms.map(([dx, dy]) => (y + dy) * W + x + dx))]);
  const sky = image(W, H, (_, y) => SKY[Math.min(2, Math.floor(y / 8))]);
  for (const p of starPx) sky.data[p] = STAR;
  for (const [x, y] of pluses) for (const [dx, dy] of arms.slice(1)) sky.data[(y + dy) * W + x + dx] = DIM;
  for (let y = 13; y < 23; y++) for (let x = 9; x < 19; x++) if ((x - 13.5) ** 2 + (y - 17.5) ** 2 < 15) sky.data[y * W + x] = MOON;
  const all = ones(W * H), mk = (params: Record<string, number>, extra: Partial<Zone> = {}) => zoneOf("stars", params, { seed: 3, ...extra });
  // From the art: the eight stars and not the moon; only they change; a star really winks out.
  const art = mk({ source: 0, twinkle: 1, sparkle: 0, shooting: 0 }), fa = frames(sky, all, art, [...evenly(4), 1]);
  let outside = 0, wentOut = 0;
  for (const f of fa) for (const p of changed(f, sky.data)) starPx.has(p) ? (wentOut += Number(SKY.includes(f[p]))) : outside++;
  const twinkling = fa.filter((f) => !same(f, sky.data)).length;
  check("stars from the art: the drawn stars, not the moon; only they change", stateOf(compiled(sky, all, art), "stars")!.count === 8 && outside === 0 && wentOut > 0 && twinkling >= 3 && same(fa[0], fa[4]),
    `${outside} px changed elsewhere, ${twinkling} frames twinkle`);
});

// ---- light and colour effects ----------------------------------------------------------
block("rays", 142, ["rays"], () => {
  const shades = [0xff202020, 0xff505050, 0xff909090, 0xffd0d0d0];
  const w = 24, h = 18, img = image(w, h, (x, y) => shades[x > w - 5 ? (y * w + x) % 4 : 0]), data = img.data, area = ones(w * h);
  const run = (params: Record<string, number>, ph = 0.2) => draw(img, area, zoneOf("rays", params, { seed: 7 }), ph, 4);
  const inBeam = (i: number) => i % w >= w / 4 && Math.abs(Math.floor(i / w) - (h / 2 - 0.5)) < 3;
  const lit = (f: Uint32Array) => changed(f, data).length;
  const p = { layout: 1, sourceX: 0.25, sourceY: 0.5, direction: 0, count: 1, width: 3, fade: 0, shimmer: 0, sway: 0, opening: 0, variety: 0, motes: 0 };
  const right = run(p);
  check("rays: placed shafts only leave the chosen origin forward", lit(right) > 0 && changed(right, data).every((i) => inBeam(i)) && changed(run({ ...p, direction: 180 }), data).every((i) => i % w <= w / 4));
  const parallel = { ...p, count: 3, spread: 0, opening: 0.3 }, three = run({ ...p, count: 3, spread: 40 }), wide = run(parallel);
  check("rays: count, width, spread, origin, opening and variety each change the result",
    lit(run({ ...p, width: 7 })) > lit(right) && lit(three) > lit(right) && !same(right, run({ ...p, sourceY: 0.25 })) && !same(three, run({ ...p, count: 3, spread: 10 })) &&
    lit(wide) > lit(run({ ...parallel, opening: 0 })) && !same(wide, run({ ...parallel, variety: 0.8 })));
  // A zone saved by main (28bad38), loaded the way a file is: pixel for pixel what main rendered.
  const added = ["layout", "sourceX", "sourceY", "spread", "opening", "variety", "motes", "feather", "inbetween"];
  const mainParams = Object.fromEntries(Object.entries(defaultParams("rays")).filter(([k]) => !added.includes(k)));
  const load = (params: Record<string, number>, settings: unknown) => sanitize([{ id: 1, behaviour: "rays", name: "rays", seed: 7, visible: true, color: "#fff", params }], new Uint8Array(4), {}, upgradeOf(settings))[0].params;
  const oldFile = load(mainParams, { loopSeconds: 4, fps: 12, speedPer: SPEED_REF, defaults: 4 });
  let legacy = 2166136261;
  for (const ph of [0, 0.5]) for (const c of run(oldFile, ph)) legacy = Math.imul(legacy ^ c, 16777619) >>> 0;
  // Rendered by origin/main (28bad38) from a default zone on this fixture, seed and loop.
  check("rays: old files match main's rendered pixels", legacy === 3339310661 && oldFile.motes === 0, String(legacy));
  check("rays: new zones open from an opening with motes, older files stay scattered without",
    defaultParams("rays").motes > 0 && defaultParams("rays").layout === 1 && oldFile.layout === 0 && load({ ...mainParams, motes: 0.3 }, storedSettings({ loopSeconds: 4, fps: 12 })).motes === 0.3 &&
    load(mainParams, storedSettings({ loopSeconds: 4, fps: 12 })).motes === undefined && same(run({ layout: 0 }), run({ layout: 0, sourceX: 1.7, sourceY: -0.3, spread: 100 })));
});

// A shaded ball lit from a new side, in its own palette.
block("light & relight", 38, ["light", "relight"], () => {
  const RAMP = [P(20, 20, 40), P(50, 40, 90), P(90, 70, 150), P(140, 120, 200), P(210, 200, 250)], BW = 16, BN = 256;
  const ball = image(BW, BW, (x, y) => { const d = Math.hypot(x - 7.5, y - 7.5); return d > 5.5 ? 0 : d > 4.5 ? RAMP[0] : y > 10 ? RAMP[1] : x + y < 11 ? RAMP[3] : RAMP[2]; });
  ball.data[5 * BW + 5] = RAMP[4];
  const data = ball.data, all = ones(BN), pal = new Set(data), bad: string[] = [];
  const run = (b: BehaviourId, params: Record<string, number>, map = all, n = 2) => frames(ball, map, zoneOf(b, params, { seed: 1, color: "#ffaa44" }), n ? evenly(n).concat(1) : [0]);
  const sides = (f: Uint32Array) => { let l = 0, r = 0; data.forEach((c, i) => { if (A(c)) (i % BW < 8 ? (l += luma(f[i]) - luma(c)) : (r += luma(f[i]) - luma(c))); }); return [l, r]; };
  for (const [b, params] of [["light", { motion: 1, blend: 1 }], ["relight", { motion: 2, blend: 1, darkness: 4 }]] as [BehaviourId, Record<string, number>][]) {
    const fr = run(b, params);
    if (!same(fr[0], fr[2])) bad.push(`${b}: seam`);
    if (fr.some((f) => f.some((c, i) => (A(data[i]) ? !pal.has(c) : c !== 0)))) bad.push(`${b}: colour not in the art, or lit transparency`);
    if (fr.every((f) => same(f, data))) bad.push(`${b}: changes nothing`);
  }
  const banded = run("light", { motion: 2, direction: 180, height: 25 }, all, 0)[0];
  const [l, r] = sides(banded), [l2, r2] = sides(run("light", { motion: 2, direction: 0, height: 25 }, all, 0)[0]);
  if (!(l > 0 && r < 0 && l2 < 0 && r2 > 0)) bad.push(`lit from the side: ${l.toFixed(0)}/${r.toFixed(0)}, flipped ${l2.toFixed(0)}/${r2.toFixed(0)}`);
  const lamp = { motion: 0, lightX: 5 / 15, lightY: 5 / 15, reach: 0.4, darkness: 2, brighten: 2 }, f = run("relight", lamp, all, 0)[0];
  if (!(luma(f[6 * BW + 6]) > luma(data[6 * BW + 6]) && luma(f[10 * BW + 10]) < luma(data[10 * BW + 10]))) bad.push("relight: not bright by the lamp, dark away");
  check("light & relight: shade from the new side, own palette, seamless, bright by the lamp", bad.length === 0, bad.slice(0, 6).join(" | "));
});

// Clipping: a Relight or Shine clipped to the snow below lights only the
// flakes; lamps share one dark (the brightest wins); a Reach fades it.
block("clip", 100, ["relight", "shine"], () => {
  const W = 16, H = 12, RAMP = [P(14, 16, 34), P(24, 28, 56), P(40, 48, 84), P(70, 84, 124), P(120, 136, 176), P(200, 210, 236)];
  const im = image(W, H, (x, y) => (y === 4 && x === 2 ? RAMP[5] : y > 9 ? RAMP[4] : RAMP[Math.min(3, Math.floor(y / 3))])), data = im.data;
  const zone = (id: number, b: BehaviourId, params: Record<string, number>, extra: Partial<Zone> = {}) => zoneOf(b, params, { id, seed: 3, color: "#ffcc66", ...extra });
  const snow = zone(1, "snow", { count: 10, depth: 0.6 });
  const lampA = zone(2, "relight", { clip: 1, motion: 0, lightX: 0.15, lightY: 0.3, reach: 0.45, darkness: 2, brighten: 2 });
  const lampB = zone(3, "relight", { clip: 1, motion: 1, lightX: 0.85, lightY: 0.3, reach: 0.45, darkness: 2, brighten: 2 });
  const sweepZ = zone(4, "shine", { clip: 1, mode: 0, width: 6, pause: 0 });
  const area = ones(W * H), none = new Uint8Array(W * H);
  const run = (zs: Zone[]) => {
    const map = new Map(zs.map((z) => [z.id, compiled(im, z.behaviour === "snow" ? area : none, z)]));
    return [0, 0.5, 1].map((ph) => draw(im, area, zs, ph, 4, map));
  };
  const plain = run([snow]), lit = run([snow, lampA]), both = run([snow, lampA, lampB]), onlyB = run([snow, lampB]), shone = run([snow, sweepZ]);
  const bad: string[] = [];
  for (const [what, fr] of [["one lamp", lit], ["two lamps", both], ["shine", shone]] as const) {
    if (!same(fr[0], fr[2]) || fr.some((f, i) => f.some((c, p) => plain[i][p] === data[p] && c !== data[p])) || sameAll(fr, plain)) bad.push(`${what}: seam, lit the art behind the snow, or nothing`);
  }
  let near = 0, nearUp = 0, far = 0, farDown = 0;
  for (let i = 0; i < 3; i++) for (const p of changed(plain[i], data)) {
    const dA = Math.hypot((p % W) - 0.15 * (W - 1), Math.floor(p / W) - 0.3 * (H - 1));
    if (dA < 2.5) near++, nearUp += Number(luma(lit[i][p]) >= luma(plain[i][p]));
    if (dA > 8) far++, farDown += Number(luma(lit[i][p]) < luma(plain[i][p]));
  }
  if (!(nearUp === near && near > 0 && farDown > far * 0.5)) bad.push(`near ${nearUp}/${near} kept, far ${farDown}/${far} darker`);
  if (both.some((f, i) => f.some((c, p) => luma(c) + 0.01 < Math.max(luma(lit[i][p]), luma(onlyB[i][p]))))) bad.push("two lamps darker than one alone");
  if (run([lampA]).some((f) => !same(f, data))) bad.push("with nothing below it still lights the art");
  const zs = [snow, lampA, lampB, zone(5, "leaves", {}), zone(6, "relight", { clip: 1 })];
  if (clipBase(zs, 2) !== snow || clipBase(zs, 1) !== snow || clipBase(zs, 4) || clipBase(zs, 0)) bad.push("clipBase picks the wrong zone");
  check("clip: lights only what the zone below draws, lamps share the dark, loops", bad.length === 0, bad.slice(0, 5).join(" | "));
});

// Shine: light passes over the art and leaves it exactly as it was in between.
block("shine", 22, ["shine"], () => {
  const W = 24, OUTLINE = P(40, 10, 60), FACE = P(200, 0, 200), LIGHT = P(240, 120, 240), TEXT = P(250, 220, 40), WHITE = P(255, 255, 255);
  const edge = (i: number) => { const x = i % W, y = (i - x) / W; return y === 2 || y === 9 || x === 2 || x === 21; };
  const img = image(W, 12, (x, y) => (y < 2 || y > 9 || x < 2 || x > 21 ? 0 : edge(y * W + x) ? OUTLINE : y === 3 ? LIGHT : x % 5 === 0 && y > 4 && y < 8 ? TEXT : FACE));
  const data = img.data, fx = ones(W * 12), palette = new Set(data);
  const run = (params: Record<string, number>, n = 4) => frames(img, fx, zoneOf("shine", params, { seed: 1 }), [...evenly(n), 1], 4);
  const lit = (f: Uint32Array) => changed(f, data), cols = (f: Uint32Array) => [...new Set(lit(f).map((i) => i % W))].sort((a, b) => a - b);
  const steps = run({ mode: 0, light: 1, steps: 2, direction: 90, width: 3, pause: 0.35 });
  const palOk = steps.some((f) => lit(f).length) && same(steps[0], steps[4]) && steps.some((f) => !lit(f).length) && steps.every((f) => lit(f).every((i) => A(data[i]) && A(f[i]) === A(data[i]) && palette.has(f[i])));
  let prev = -Infinity, monotonic = true, columns = true;
  for (const f of run({ mode: 0, direction: 0, slant: 0, width: 3, stripes: 0, pause: 0, area: 0 }, 6)) {
    const c = cols(f);
    if (!c.length) continue;
    for (const x of c) for (let y = 2; y <= 9; y++) columns &&= f[y * W + x] === WHITE;
    columns &&= c.length <= 3 && c[c.length - 1] - c[0] === c.length - 1;
    monotonic &&= c[0] >= prev;
    prev = c[0];
  }
  const inside = run({ mode: 0, area: 1, pause: 0 }).every((f) => lit(f).every((i) => !edge(i))), rim = run({ mode: 2, area: 2, pause: 0 }).every((f) => lit(f).every(edge));
  // Outline: the button's edge traced as one clockwise ring from the top-left, every step to a neighbour.
  const ringZone = zoneOf("shine", { mode: 1, lights: 3, tail: 4, pause: 0 }, { seed: 1 }), c = compiled(img, fx, ringZone), sh = stateOf(c, "shine")!, order: number[] = [];
  c.mask.forEach((p, i) => { if (sh.ringPos[i] >= 0) order[sh.ringPos[i]] = p; });
  const traced = sh.ringLen.length === 1 && sh.ringLen[0] === 52 && order.length === 52 && order[0] === 2 * W + 2 && order[1] === 2 * W + 3 &&
    order.every((p, k) => { const q = order[(k + 1) % 52]; return Math.abs((p % W) - (q % W)) <= 1 && Math.abs(Math.floor(p / W) - Math.floor(q / W)) <= 1; });
  const ring = frames(img, fx, ringZone, [0, 1 / 3, 2 / 3, 1], 4), lights = ring.every((f) => lit(f).length === 12 && lit(f).every(edge)) && ring.some((f) => lit(f).every((i) => f[i] === WHITE));
  const all = { palOk, monotonic, columns, inside, rim, traced, lights };
  check("shine: seamless, rests untouched, never lights empty pixels, sweeps, areas, traced outline", Object.values(all).every(Boolean), JSON.stringify(all));
});

// UI effects: sparkle, pulse glow, text wave, palette cycle.
block("ui effects", 40, ["sparkle", "glow", "letters", "cycle", "shine"], () => {
  const run = (img: PixelImage, map: Uint8Array, b: BehaviourId, params: Record<string, number>, phases = [0, 0.18, 0.65, 1]) => {
    const zone = zoneOf(b, params, { seed: 3 });
    return { fr: frames(img, map, zone, phases, 4), c: compiled(img, map, zone) };
  };
  const bad: string[] = [];
  // A gem of three colours on transparency, painted generously.
  const GW = 18, DARK = P(30, 60, 120), MID = P(60, 120, 220), HI = P(200, 230, 255);
  const gem = image(GW, 16, (x, y) => (y < 4 || y >= 12 || x < 5 || x >= 13 ? 0 : x === 5 || y === 11 || x === 12 || y === 4 ? DARK : x + y < 16 ? HI : MID));
  const all = ones(GW * 16), gemPal = new Set(gem.data), lit = (f: Uint32Array) => changed(f, gem.data);
  for (const params of [{ where: 2, count: 2, size: 3, rays: 1, edges: 1 }, { where: 1, count: 4, size: 1, light: 1 }] as Record<string, number>[]) {
    const { fr } = run(gem, all, "sparkle", params);
    if (!same(fr[0], fr[3]) || !fr.some((f) => lit(f).length) || (params.light === 1 && fr.some((f) => lit(f).some((i) => !gemPal.has(f[i]))))) bad.push(`sparkle ${JSON.stringify(params)}: seam, none, or new colours`);
  }
  const half = Uint8Array.from(all, (_, i) => Number(i % GW < 9));
  if (run(gem, half, "sparkle", { where: 1, count: 6, size: 3, rays: 1 }).fr.some((f) => lit(f).some((i) => !half[i]))) bad.push("sparkle outside the area");
  for (const params of [{ mode: 0, reach: 4, rings: 2, corners: 0 }, { mode: 1, reach: 5, pause: 0.3 }] as Record<string, number>[]) {
    const { fr, c } = run(gem, all, "glow", params), g = stateOf(c, "glow")!, dist = new Map(Array.from(g.pixels, (p, k) => [p, g.dist[k]]));
    if (!same(fr[0], fr[3]) || fr.some((f) => lit(f).some((i) => gem.data[i] !== 0 || (dist.get(i) ?? 99) > params.reach)) || !fr.some((f) => !lit(f).length)) bad.push(`glow ${JSON.stringify(params)}: seam, on the art, beyond reach, or never rests`);
  }
  // Text wave: four letters joined by a shadow row on a shaded face.
  const TW = 20, FACE = P(200, 0, 220), SHADE = P(212, 0, 226), TEXT = P(245, 215, 50), letterXs = [2, 6, 11, 15];
  const text = image(TW, 12, (x, y) => (y >= 3 && y < 7 && letterXs.some((lx) => x >= lx && x < lx + 3) ? TEXT : y === 7 && x >= 2 && x < 18 ? P(100, 0, 200) : y >= 7 ? SHADE : FACE));
  const tAll = ones(TW * 12), L = run(text, tAll, "letters", {}, []).c.letters!, textPal = new Set(text.data);
  const sizes = Array.from({ length: L.count }, (_, k) => L.ranges[k + 1] - L.ranges[k]);
  if (L.count !== 4 || sizes.reduce((a, b) => a + b, 0) !== 64) bad.push(`text wave: ${L.count} letters of ${sizes}`);
  for (const params of [{ motion: 0, strength: 2, spread: 0.1 }, { motion: 1, strength: 1, pause: 0.5 }] as Record<string, number>[]) {
    const { fr } = run(text, tAll, "letters", params);
    let rose = 0, broken = false;
    for (const f of fr) for (let k = 0; k < L.count; k++) {
      const px = Array.from(L.pixels.subarray(L.ranges[k], L.ranges[k + 1]));
      let fits = -1;
      for (let dy = 0; dy <= 2 && fits < 0; dy++) if (px.every((p) => p - dy * TW < 0 || f[p - dy * TW] === text.data[p])) fits = dy;
      broken ||= fits < 0;
      rose += Number(fits > 0);
    }
    if (!same(fr[0], fr[3]) || fr.some((f) => f.some((v) => !textPal.has(v))) || broken || !rose) bad.push(`text wave ${JSON.stringify(params)}: seam, colour, broken letter or nothing rises`);
  }
  // Palette cycle: a lava strip of five colours, stepping one place at a time.
  const lava = [P(60, 0, 0), P(120, 10, 0), P(190, 40, 0), P(240, 120, 0), P(255, 220, 80)], strip = image(20, 4, (x) => lava[x % 5]);
  for (const params of [{ ramp: 0, band: 0, speed: 1 }, { ramp: 1, band: 2, speed: 1 }] as Record<string, number>[]) {
    const { fr } = run(strip, ones(80), "cycle", params, [0, 0.08, 0.16, 0.24]);
    const jumps = fr.slice(1).flatMap((f, k) => Array.from(f, (c, i) => Math.abs(lava.indexOf(c) - lava.indexOf(fr[k][i]))));
    if (fr.every((f) => same(f, strip.data)) || fr.some((f) => f.some((v) => !lava.includes(v))) || (params.band === 0 && !same(fr[0], strip.data)) ||
      jumps.some((j) => j > 1 && !(params.ramp === 0 && j === 4)) || (params.ramp === 1 && jumps.includes(4))) bad.push(`cycle ${JSON.stringify(params)}: still, colour, start or jump`);
  }
  // Whole layer: shine, sparkle and glow stacked on one layer, nothing painted.
  const zones = (["shine", "sparkle", "glow"] as BehaviourId[]).map((b, k) => zoneOf(b, { whole: 1, pause: 0, speed: 1 }, { id: k + 1, seed: 2 }));
  const seen = new Set(frames(gem, new Uint8Array(GW * 16), zones, evenly(4), 4).flatMap((f) => lit(f).map((p) => (gem.data[p] ? "on" : "around"))));
  if (seen.size !== 2) bad.push(`whole layer effects: ${[...seen]}`);
  check("ui effects: sparkle, pulse glow, text wave, palette cycle, whole-layer stacking", bad.length === 0, bad.slice(0, 6).join(" | "));
});

// Line boil: a few drawings of the same art flipped through: edges wobble a
// pixel or two, lines never break, no hole opens or closes, the other zone's
// edge stays put, and the first drawing is the art itself.
block("boil", 42, ["boil"], () => {
  const W = 16, H = 14, N = W * H, BANDS = [P(200, 30, 20), P(250, 110, 20), P(250, 200, 50)], OTHER = P(20, 10, 0), LINE = P(40, 20, 60), FILL = P(120, 90, 200), labels = new Uint8Array(N);
  const im = image(W, H, (x, y) => {
    labels[y * W + x] = x >= 2 && x < 4 && y >= 10 ? 2 : 1;
    if (x < 8) return labels[y * W + x] === 2 ? OTHER : BANDS[Math.floor((x * 2 + y * 3 + ((x * 7) % 3)) / 9) % 3];
    const d = Math.hypot(x - 12, y - 7);
    return d <= 3 ? (d > 2 ? LINE : FILL) : 0;
  });
  const data = im.data, key = (c: number) => (A(c) ? c : 0);
  const parts = (f: Uint32Array, colour: number, eight: boolean) => pieces(f, W, (c, p) => p % W >= 8 && key(c) === colour, eight);
  const art = { line: parts(data, LINE, true), clear: parts(data, 0, false) }, near4 = (p: number) => [p % W > 0 ? p - 1 : -1, p % W < W - 1 ? p + 1 : -1, p - W, p + W].filter((q) => q >= 0 && q < N);
  const alike = (f: Uint32Array, p: number) => near4(p).filter((q) => key(f[q]) === key(f[p])).length;
  const bad: string[] = [], counts: number[] = [];
  for (const params of [{ drawings: 4, amount: 1 }, { edges: 1, amount: 1 }] as Record<string, number>[]) {
    const n = 4 * (params.drawings ?? 3), tag = `boil ${JSON.stringify(params)}`, fr = frames(im, labels, zoneOf("boil", params, { seed: 9 }), [...evenly(n), 1], 4);
    const distinct: Uint32Array[] = [];
    for (const f of fr.slice(0, n)) if (!distinct.some((d) => same(d, f))) distinct.push(f);
    counts.push(distinct.length);
    if (!same(fr[n], fr[0])) bad.push(`${tag}: seam`);
    if (!same(fr[0], data) || distinct.length !== (params.drawings ?? 3)) bad.push(`${tag}: doesn't rest on the art, or ${distinct.length} drawings`);
    let strays = 0;
    for (const f of distinct) {
      const moved = changed(f, data);
      if (f !== distinct[0] && !moved.length) bad.push(`${tag}: a drawing with no change`);
      for (const p of moved) {
        const x = p % W, y = (p - x) / W;
        let near = false;
        for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2 && !near; dx++) near = x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && key(data[(y + dy) * W + x + dx]) === key(f[p]);
        if (labels[p] !== 1 || (key(f[p]) && ![...BANDS, LINE, FILL].includes(f[p])) || !near || near4(p).some((q) => labels[q] === 2) ||
          (params.edges === 1 && key(data[p]) && !near4(p).some((q) => !key(data[q])))) { bad.push(`${tag}: moved outside the zone, too far, a new colour, the other zone's edge or an inner border`); break; }
      }
      if (parts(f, LINE, true) !== art.line || parts(f, 0, false) !== art.clear) bad.push(`${tag}: outline broke, or a hole opened`);
      for (let p = 0; p < N; p++) strays += Number(f[p] !== data[p] ? alike(f, p) < 2 : alike(f, p) < Math.min(2, alike(data, p)));
    }
    if (strays) bad.push(`${tag}: ${strays} stray pixels`);
  }
  check("line boil: drawings, whole-pixel wobble on edges, no breaks or holes, other zones untouched", bad.length === 0, `${bad.slice(0, 4).join(" | ")} drawings ${counts}`);
});

block("dissolve", 23, ["dissolve"], () => {
  const W = 20, H = 16, N = W * H, BG = P(50, 60, 80), BODY = P(90, 200, 120), DARKEST = P(20, 30, 30), map = new Uint8Array(N);
  const e = (x: number, y: number) => ((x - 9.5) / 6) ** 2 + ((y - 12) / 8) ** 2;
  const im = image(W, H, (x, y) => (x === 8 && y === 9 ? DARKEST : y >= 4 && y < 13 && x >= 4 && x < 16 && e(x, y) <= 1 ? (e(x, y) > 0.75 ? DARKEST : BODY) : BG));
  for (let p = 0; p < N; p++) map[p] = Number(im.data[p] !== BG);
  const pal = new Set(im.data), bad: string[] = [];
  for (const [tag, params] of [["dither", {}], ["wipe", { pattern: 2, direction: 90 }]] as const) {
    const fr = frames(im, map, zoneOf("dissolve", params, { seed: 2 }), [0, 0.46, 0.54, 0.67, 0.89, 0.98, 1]);
    const left = fr.slice(0, 6).map((f) => f.filter((c, p) => map[p] && c === im.data[p]).length), lo = left.findIndex((k) => k < left[0]), z0 = left.indexOf(0);
    if (!same(fr[0], fr[6]) || !same(fr[0], im.data) || z0 < 0 || left.filter((k) => k > 0 && k < left[0]).length < 2 || fr.some((f) => f.some((v) => !pal.has(v)))) bad.push(`${tag}: seam, start, never gone, too few steps or a new colour`);
    for (let i = lo; i > 0 && i < z0; i++) if (left[i] > left[i - 1]) bad.push(`${tag}: pixels came back while fading out`);
    if (tag === "wipe") {
      const mid = fr[Math.floor((lo + z0) / 2)], kept = (y: number) => mid.slice(y * W, y * W + W).filter((c, x) => map[y * W + x] && c === im.data[y * W + x]).length / map.slice(y * W, y * W + W).filter(Boolean).length;
      if (!(kept(11) < kept(6))) bad.push("wipe: the bottom didn't go first");
    }
  }
  check("dissolve: dissolves, gone, returns, wipe direction, seamless", bad.length === 0, bad.join(" | "));
});

// ---- sockets and nodes -------------------------------------------------------------
// How graphs plug into zones (each mode's own sockets are in every behaviour).
block("sockets", 120, ["sockets"], () => {
  const { img, mask } = FIX;
  const S = (b: BehaviourId, graph?: ZoneGraph, params: Record<string, number> = {}) => zoneOf(b, { pause: 0, life: 1, count: 8, strength: 2, split: 0, ...params }, graph ? { graph } : {});
  const play = (z: Zone, c?: CompiledZone) => [0, 0.6].map((ph) => draw(img, mask, z, ph, SPEED_REF, c && new Map([[1, c]])));
  const value = (socket: string, v: number): ZoneGraph => ({ nodes: [{ id: "v", type: "value", x: 0, y: 0, v }], plugs: { [socket]: "v" } });
  // Settings and Time read a place-only node at one point; a Reach over time swells the motion from still.
  const driven = (socket: string, angle: number, lo = 0, hi = 1) => S("hanging", { nodes: [{ id: "g", type: "gradient", x: 0, y: 0, angle, lo, hi }], plugs: { [socket]: "g" } });
  const readOne = ["@time", "strength"].every((socket) => {
    const read = (z: Zone) => (socket === "@time" ? retime(z, 0.37) : zoneAt(z, 0.37).params.strength);
    return read(driven(socket, 0)) === read(driven(socket, 90)) && read(driven(socket, 0, 0.1, 0.1)) !== read(driven(socket, 0, 0.9, 0.9));
  });
  const swell: ZoneGraph = { nodes: [{ id: "w", type: "wave", x: 0, y: 0, cycles: 1, lo: 0, hi: 1 }], plugs: { "@reach": "w" } }, swelling = play(S("leaves", swell));
  check("sockets: settings and Time read a place-only node as one value; a Reach over time swells from still",
    readsOnePlace("setting") && readsOnePlace("time") && readOne && same(swelling[0], img.data) && !sameAll(play(S("leaves")), swelling));
  // Scene signals drive zones and editing one changes them; a lost signal plays the built-in; also through Timing.
  const graph: ZoneGraph = { nodes: [{ id: "s", type: "signal", x: 0, y: 0, signal: "wind" }], plugs: { "@reach": "s" } };
  const sig = (hi: number): SceneSignal[] => [{ id: "wind", name: "Scene wind", graph: { nodes: [{ id: "o", type: "wave", x: 0, y: 0, form: 3, lo: 0, hi }], plugs: { out: "o" } } }];
  setSignals(sig(1));
  const one = play(S("leaves", graph));
  setSignals(sig(0.3));
  const two = play(S("leaves", graph));
  setSignals(undefined);
  const none = play(S("leaves", graph)), builtin = play(S("leaves"));
  const timing = S("leaves", { nodes: [{ id: "s", type: "signal", x: 0, y: 0, signal: "w" }], plugs: { "@timing": "s" } }), tc = compileZone(img, mask, timing, 1);
  const tsig = (v: number): SceneSignal[] => [{ id: "w", name: "w", graph: { nodes: [{ id: "g", type: "gradient", x: 0, y: 0, angle: 0, lo: 0, hi: v }], plugs: { out: "g" } } }];
  setSignals(tsig(0));
  const flatT = play(timing, tc);
  setSignals(tsig(0.75));
  const spread = play(timing, tc);
  setSignals(undefined);
  check("sockets: a scene signal drives zones, editing it changes them, a lost one plays the built-in",
    !sameAll(one, two) && !sameAll(one, none) && sameAll(none, builtin) && sameAll(none, play(S("leaves", { nodes: [{ id: "s", type: "signal", x: 0, y: 0 }], plugs: { "@reach": "s" } }))) && !sameAll(flatT, spread));
  // A plugged setting overrides its keys; a muted node passes its input on; a muted source plays the built-in.
  const keyed: Zone = { ...S("leaves"), keys: { strength: [{ t: 0, v: 0 }, { t: 0.5, v: 3 }] } }, wired = { ...keyed, graph: value("strength", 1.5) };
  const swellOf = (mute: boolean): ZoneGraph => ({ nodes: [{ id: "w", type: "wave", x: 0, y: 0, cycles: 1, lo: 0, hi: 1 }, { id: "s", type: "steps", x: 0, y: 0, n: 2, in: { in: "w" }, ...(mute ? { mute } : {}) }], plugs: { "@reach": "s" } });
  const pl: Place = { x: 0, y: 0, p: -1, r: 0.5 }, env = envFor(null, img, null, 1);
  check("sockets: a plugged setting overrides its keys; muting passes the input on, or plays the built-in",
    zoneTracks(wired).strength === undefined && zoneAt(wired, 0.3).params.strength === 1.5 && sameAll(play(S("leaves", swellOf(true))), swelling) &&
    nodeFn(swellOf(false), "s")!.fn(0.37, pl, env) !== nodeFn(swellOf(true), "s")!.fn(0.37, pl, env) &&
    sameAll(play(S("leaves", { nodes: [{ id: "w", type: "wave", x: 0, y: 0, cycles: 1, lo: 0, hi: 1, mute: true }], plugs: { "@reach": "w" } })), builtin));
  // A Gradient into Amount changes where an emitter spawns; Wind's Gust plugged in takes over from Gusts.
  const spawns = (["rain", "smoke"] as const).filter(focus).filter((b) => {
    const z = zoneOf(b, { count: 5, fall: b === "rain" ? 40 : 16, size: 3, ...(b === "smoke" ? { source: 1, srcX: 0.2, srcY: 0.9 } : {}) });
    const grad = (angle: number) => ({ ...z, graph: { nodes: [{ id: "g", type: "gradient", x: 0, y: 0, angle, lo: 0, hi: 1 } as SNode], plugs: { "@amount": "g" } } });
    return [0.18, 0.47].every((ph) => same(draw(img, FIX.full, grad(0), ph), draw(img, FIX.full, grad(180), ph)));
  });
  const drawn: ZoneGraph = { nodes: [{ id: "c", type: "curve", x: 0, y: 0, lo: 0, hi: 1, pts: [[0, 0], [0.3, 1], [0.6, 0.2]] }], plugs: { "@shape": "c" } };
  const gusty = play(S("wind", drawn, { gusts: 0 }));
  check("sockets: a Gradient into Amount moves where emitters spawn; a plugged Gust overrides Gusts",
    spawns.length === 0 && sameAll(gusty, play(S("wind", drawn, { gusts: 1 }))) && !sameAll(gusty, play(S("wind", undefined, { gusts: 0 }))), spawns.join(", "));
});

block("nodes", 62, ["sockets"], () => {
  const { img } = FIX, at: Place = { x: 0, y: 0, r: 0.5, p: -1 }, env = envFor(null, img, null, 1), bad: string[] = [];
  // Hold steps on twos, curves wrap round the seam, Noise is its random knots until moved.
  setFrames(24);
  const hold = zoneOf("leaves", {}, { graph: { nodes: [{ id: "h", type: "hold", x: 0, y: 0, n: 2 }], plugs: { "@time": "h" } } });
  if (!(retime(hold, 1 / 24) === 0 && retime(hold, 2 / 24) === 2 / 24 && retime(hold, 3 / 24) === 2 / 24)) bad.push("Hold 2");
  setFrames(0);
  if (Math.abs(curveAt([[0.2, 0], [0.8, 1]], 0.999) - curveAt([[0.2, 0], [0.8, 1]], -0.001)) > 1e-9) bad.push("curve seam");
  const noise = (extra: Partial<SNode>): ZoneGraph => ({ nodes: [{ id: "o", type: "noise", x: 0, y: 0, cycles: 5, seed: 42, ...extra }], plugs: { out: "o" } });
  const raw = nodeFn(noise({}), "o")!, moved = nodeFn(noise({ pts: [[0, 0], [0.5, 1]] }), "o")!;
  if (!evenly(50).every((t) => Math.abs(raw.fn(t, at, env) - loopNoise(t, 5, 42)) < 1e-9 && Math.abs(moved.fn(t, at, env) - curveAt([[0, 0], [0.5, 1]], t)) < 1e-9)) bad.push("Noise");
  check("nodes: Hold steps, curves wrap, Noise follows its knots", !bad.length, bad.join(", "));
  // Saving keeps graphs and signals and drops junk; signals that read themselves don't loop, and loading cuts the loop.
  const [z] = sanitize([{ ...zoneOf("leaves"), id: 2, graph: { nodes: [{ id: "a", type: "curve", x: 1, y: 2, pts: [[0.5, 1], [0, 0], ["x", 2]], in: { in: "zz" } }, { id: "b", type: "nope" }, null], plugs: { "@shape": "a", "@reach": "gone" } } }], new Uint8Array(192), {});
  const g = z.graph, reads = (id: string, other: string): SceneSignal => ({ id, name: id, graph: { nodes: [{ id: "o", type: "signal", x: 0, y: 0, signal: other }], plugs: { out: "o" } } });
  let looped = true;
  for (const list of [[reads("a", "a")], [reads("a", "b"), reads("b", "a")]]) {
    setSignals(list);
    try { draw(img, FIX.mask, zoneOf("leaves", {}, { graph: { nodes: [{ id: "s", type: "signal", x: 0, y: 0, signal: "a" }], plugs: { "@reach": "s" } } }), 0.3); } catch { looped = false; }
  }
  setSignals(undefined);
  const loaded = sanitizeSettings({ loopSeconds: 4, fps: 12, signals: [reads("a", "b"), reads("b", "a"), reads("c", "a")] }).signals!;
  const kept = sanitizeSettings({ loopSeconds: 4, fps: 12, signals: [{ id: "w", name: "Wind", graph: { nodes: [{ id: "o", type: "noise", x: 0, y: 0 }], plugs: { out: "o" } } }, 7] }).signals;
  check("nodes: saving keeps graphs and signals, drops junk, cuts signal loops",
    !!g && g.nodes.length === 1 && g.nodes[0].pts?.length === 2 && g.nodes[0].pts[0][0] === 0 && !g.nodes[0].in && g.plugs["@shape"] === "a" && !g.plugs["@reach"] &&
    kept?.length === 1 && kept[0].graph.plugs.out === "o" && looped && loaded.filter((x) => x.graph.nodes[0].signal === undefined).length === 1 && loaded[2].graph.nodes[0].signal === "a");
  // Shared branches cost once (40 Adds of the same node: 2^40), a graph built to blow up stops; signals count toward the work too.
  const deep = (split: boolean): ZoneGraph => {
    const nodes: SNode[] = [split ? { id: "n0", type: "wave", x: 0, y: 0 } : { id: "n0", type: "value", x: 0, y: 0, v: 1 }];
    for (let i = 1; i <= 40; i++) {
      if (split) nodes.push({ id: `d${i}`, type: "delay", x: 0, y: 0, amount: 0.01 * i, in: { in: `n${i - 1}` } });
      nodes.push({ id: `n${i}`, type: "add", x: 0, y: 0, in: { a: `n${i - 1}`, b: split ? `d${i}` : `n${i - 1}` } });
    }
    return { nodes, plugs: { "@reach": "n40" } };
  };
  const t0 = performance.now(), sum = nodeFn(deep(false), "n40")!.fn(0.3, at, env), blown = nodeFn(deep(true), "n40")!.fn(0.3, at, env), ms = performance.now() - t0;
  const long = (id: string): SceneSignal => ({ id, name: id, graph: { nodes: [{ id: "s0", type: "value", x: 0, y: 0, v: 1 }, ...Array.from({ length: 60 }, (_, i): SNode => ({ id: `s${i + 1}`, type: "steps", x: 0, y: 0, n: 4, in: { in: `s${i}` } }))], plugs: { out: "s60" } } });
  setSignals(["a", "b", "c", "d", "e"].map(long));
  const adds: SNode[] = [...["a", "b", "c", "d", "e"].map((id): SNode => ({ id: `g${id}`, type: "signal", x: 0, y: 0, signal: id })),
    { id: "p", type: "add", x: 0, y: 0, in: { a: "ga", b: "gb" } }, { id: "q", type: "add", x: 0, y: 0, in: { a: "p", b: "gc" } }, { id: "r", type: "add", x: 0, y: 0, in: { a: "q", b: "gd" } }, { id: "o", type: "add", x: 0, y: 0, in: { a: "r", b: "ge" } }];
  const five = nodeFn({ nodes: adds, plugs: { strength: "o" } }, "o")!.fn(0.2, at, env), viaSetting = zoneAt(zoneOf("leaves", {}, { graph: { nodes: adds, plugs: { strength: "o" } } }), 0.2).params.strength;
  setSignals(undefined);
  check("nodes: shared branches cost once, a blow-up stops, signals count toward the work",
    sum === 2 ** 40 && Number.isFinite(blown) && ms < 4000 && five === 5 && viaSetting === Math.min(5, getBehaviour("leaves").params.find((p) => p.id === "strength")!.max), `${ms.toFixed(0)} ms, ${five}, ${viaSetting}`);
  // Unfolding keys keeps each key's ease through saving; Eased or Straight clears them.
  const ease: string[] = [];
  for (const e of ["smooth", "linear", "in", "out", "hold"] as const) {
    const keyed: Zone = { ...zoneOf("leaves"), keys: { strength: [{ t: 0.3, v: 1, ease: e }, { t: 0.55, v: 3, ease: e === "hold" ? "linear" : undefined }, { t: 0.8, v: 2, ease: e }] } };
    const n = unfold(keyed, "strength")!, wired: Zone = { ...keyed, keys: undefined, graph: { nodes: [n], plugs: { strength: n.id } } }, [back] = sanitize([{ ...wired, id: 2 }], new Uint8Array(192), {});
    for (const ph of [0.05, 0.125, 0.3, 0.42, 0.6, 0.9]) if (![wired, back].every((zz) => Math.abs(zoneAt(zz, ph).params.strength - zoneAt(keyed, ph).params.strength) < 1e-9)) ease.push(`${e}@${ph}`);
  }
  const many: Zone = { ...zoneOf("leaves"), keys: { strength: Array.from({ length: 100 }, (_, i) => ({ t: i / 100, v: 1 + (i % 3), ease: "hold" as const })) } };
  const n = unfold(many, "strength")!, [back] = sanitize([{ ...many, keys: undefined, graph: { nodes: [n], plugs: { strength: n.id } }, id: 3 }], new Uint8Array(192), {});
  for (const ph of [0.005, 0.645, 0.995]) if (Math.abs(zoneAt(back, ph).params.strength - zoneAt(many, ph).params.strength) > 1e-9) ease.push(`100 keys@${ph}`);
  const straight = { ...n, ...betweenPatch(n, 0) };
  if (betweenOf(n) !== 2 || betweenOf(straight) !== 0 || Math.abs(curveAt(straight.pts, 0.005) - (straight.pts![0][1] + straight.pts![1][1]) / 2) > 1e-9) ease.push("Straight keeps key eases");
  check("nodes: unfolding keys keeps every ease through saving, until Eased or Straight", ease.length === 0, ease.join(", "));
  // A mode change keeps the plugs that still fit and pulls out the rest (its nodes stay), in the store too.
  const mg: ZoneGraph = { nodes: [{ id: "c", type: "curve", x: 0, y: 0 }, { id: "h", type: "hold", x: 0, y: 0 }, { id: "m", type: "map", x: 0, y: 0 }], plugs: { "@shape": "c", "@time": "h", "@reach": "m", "@timing": "m" } };
  const toGrass = graphForMode(mg, "leaves", "grass")!, toGlow = graphForMode(mg, "leaves", "glow")!;
  st().replaceDoc(makeTinyDoc());
  st().updateZone(4, { graph: mg });
  st().setBehaviour(4, "glow");
  const after = st().zones.find((zz) => zz.id === 4)!.graph, keys = (gg?: ZoneGraph) => Object.keys(gg?.plugs ?? {}).sort().join();
  check("nodes: a mode change keeps the plugs that fit, pulls out the rest", keys(toGrass) === "@reach,@shape,@time,@timing" && keys(toGlow) === "@time,@timing" && toGlow.nodes.length === 3 && keys(after) === "@time,@timing");
  // The zone's box: key settings, then what's plugged, then More; each listed once; every recipe plays in its socket.
  const box: string[] = [];
  for (const def of BEHAVIOURS) {
    const z0 = zoneOf(def.id), plain0 = boxLayout(z0), listed = [...plain0.fields, ...plain0.plugged, ...plain0.more];
    if (new Set(listed).size !== listed.length) box.push(`${def.id} lists twice`);
    if (def.params.some((p) => p.id === "speed" && paramVisible(p, defaultParams(def.id), def)) && plain0.fields[0] !== "speed") box.push(`${def.id} Speed isn't first`);
    if (listed.some((id) => id.startsWith("@"))) box.push(`${def.id} lists an unplugged socket`);
    for (const id of ["wave", "gusts"]) { const p = def.params.find((x) => x.id === id); if (p && paramVisible(p, defaultParams(def.id), def) && !plain0.more.includes(id)) box.push(`${def.id}.${id} not under More`); }
    const every = socketsOf(def.id), wiredBox = boxLayout({ ...z0, graph: { nodes: [{ id: "n", type: "value", x: 0, y: 0 }], plugs: Object.fromEntries(every.map((s) => [s.id, "n"])) } });
    const all = [...wiredBox.fields, ...wiredBox.plugged, ...wiredBox.more];
    if (new Set(all).size !== all.length || every.some((s) => !wiredBox.plugged.includes(s.id))) box.push(`${def.id} plugged sockets`);
    for (const s of every) if (s.over && boxLayout({ ...z0, graph: { nodes: [{ id: "n", type: "value", x: 0, y: 0 }], plugs: { [s.id]: "n" } } }).more.includes(s.over)) box.push(`${def.id}.${s.over} listed under ${s.id}`);
  }
  const parallax = boxLayout(zoneOf("clouds", { mode: 1 })), offered = parallax.offered.map((s) => s.id);
  if (parallax.fields.join() !== "pace,layers" || !offered.includes("@time") || offered.filter((id) => id.startsWith("@")).length !== 1) box.push("Parallax box");
  for (const [kind, list] of Object.entries(RECIPES)) {
    const sk = socketsOf("leaves").find((s) => s.kind === kind) ?? socketsOf("particles").find((s) => s.kind === kind)!;
    for (const r of list) { const nn = { ...freshNode(r.type, sk), ...r.patch }; if (!compile({ nodes: [nn], plugs: { [sk.id]: nn.id } }, sk.id)) box.push(`recipe ${kind}: ${r.label}`); }
  }
  if (keyFieldsOf("leaves").join() !== "speed,strength,direction" || keyFieldsOf("rotate").join() !== "speed,angle") box.push("key fields");
  check("nodes box: Speed first, each setting and socket once, plugged ones listed, Wave and Gusts under More, every recipe plays", box.length === 0, box.slice(0, 5).join(", "));
});

// ---- files, images and the store ------------------------------------------------------
block("gif", 10, [], () => {
  const w = 12, h = 8, count = 4, scale = 3;
  const fr = Array.from({ length: count }, (_, f) => image(w, h, (x, y) => ((x + f) % 5 < 2 && y > 2 ? P(45, 154, 87) : P(20, 32, 54))).data);
  const gif = encodeGif(fr, { w, h, loopSeconds: 1.65, scale });
  if (SHARD === 0) writeFileSync(new URL("../test.gif", import.meta.url), gif);
  const decoded = decodeGif(gif);
  check("gif: a well-formed file whose 3× frames decode pixel for pixel over exactly the loop",
    String.fromCharCode(...gif.slice(0, 6)) === "GIF89a" && gif.at(-1) === 0x3b && decoded.w === w * scale && decoded.h === h * scale && decoded.frames.length === count &&
    decoded.frames.every((px, i) => same(px, upscale(fr[i], w, h, scale))) && decoded.delays.reduce((s, d) => s + d, 0) === 165);
  // Noise fills the encoder's dictionary, so it starts over within a frame.
  const rnd = rng(3), noise = [0, 1].map(() => image(96, 96, () => P(Math.floor(rnd() * 200), 80, 40)).data);
  check("gif: noisy frames decode pixel for pixel", decodeGif(encodeGif(noise, { w: 96, h: 96, loopSeconds: 1 })).frames.every((px, i) => same(px, noise[i])));
});

block("images", 31, [], () => {
  // Real 4× art is found; tiny flat blocks are not shrunk.
  const art = { w: 64, h: 64, data: upscale(new Uint32Array(256).map((_, i) => ((i * 7919) % 5 ? 0xff00ff00 : 0xffff0000)), 16, 16, 4) };
  check("upscale: 4× art detected, a flat 16×16 kept", detectUpscale(art) === 4 && detectUpscale({ w: 16, h: 16, data: new Uint32Array(256).fill(0xff123456) }) === 1);
  // Picture sizes are read from headers before anything is decoded.
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0xff, 0xff, 0, 1, 0, 0]);
  const bmp = new Uint8Array(30);
  bmp.set([0x42, 0x4d]);
  bmp.set([12, 0, 0, 0, 16, 0, 16, 0, 1, 0, 24, 0], 14);
  const sizes = [png, new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 4, 0, 0, 0xff, 0xc2, 0, 11, 8, 0x30, 0x39, 0xff, 0xff, 3, 0, 0, 0]), new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 1, 0x80, 0]), bmp].map((b) => JSON.stringify(encodedSize(b)));
  check("images: sizes from PNG, JPEG, GIF and BMP headers", sizes.join() === '{"w":65535,"h":65536},{"w":65535,"h":12345},{"w":256,"h":128},{"w":16,"h":16}' && encodedSize(new Uint8Array(40)) === null, sizes.join(" "));
  // Lasso: the outline and all inside it, convex or concave, clipped to the image.
  const sel = (pts: [number, number][]) => new Set(lassoIndices(20, 20, pts)), sq = sel([[2, 2], [8, 2], [8, 8], [2, 8]]), c = sel([[2, 2], [12, 2], [12, 5], [6, 5], [6, 11], [12, 11], [12, 14], [2, 14]]);
  const clip = lassoIndices(20, 20, [[-5, -5], [5, -5], [5, 5], [-5, 5]]);
  check("lasso: fills the outline, respects notches, clips to the image",
    sq.size === 49 && [...sq].every((i) => i % 20 >= 2 && i % 20 <= 8) && c.has(84) && !c.has(170) && c.has(70) && c.has(270) &&
    clip.every((i) => i >= 0 && i < 400) && new Set(clip).size === 36 && sel([[3, 16], [9, 16]]).size === 7 && lassoIndices(20, 20, []).length === 0);
});

// Loading a project or autosave with unknown or broken zones: no crash, and their pixels are released.
block("project files", 22, [], () => {
  const labels = new Uint8Array([1, 2, 3, 0]), fx = { 3: new Uint8Array([0, 0, 0, 3]), 2: new Uint8Array([2, 0, 0, 0]) };
  const zones = sanitize([{ id: 1, behaviour: "leaves", name: "ok", params: {}, seed: 1, visible: true, color: "#fff" }, { id: 2, behaviour: "laser-show" }, { id: 3, behaviour: "particles" },
    { id: 2, behaviour: "daynight" }, { id: 2, behaviour: "rim" }, null, { id: 999, behaviour: "grass" }], labels, fx);
  check("project load drops unknown zones safely", zones.map((z) => z.id).join() === "1,3" && labels.join() === "1,0,3,0" && Object.keys(fx).join() === "3" && fx[3].join() === "0,0,0,3" && zones[1].color === "#fff3a8");
  // Settings from a file stay within reach of their sliders; bad colours and stamps dropped; an older, wider range kept.
  const wild = sanitize(BEHAVIOURS.map((b, i) => ({ id: i + 1, behaviour: b.id, color: "red;}", params: Object.fromEntries(b.params.map((p) => [p.id, i % 2 ? 1e12 : -1e12])),
    stamps: [{ w: 2, h: 1, data: [1, 2] }, { w: 1e6, h: 1e6, data: [] }, { w: 1, h: 1, data: ["x"] }] })), new Uint8Array(4), {}, upgradeOf({ speedPer: 1e-9 }));
  const outside = wild.flatMap((z) => getBehaviour(z.behaviour).params.filter((p) => !(Math.abs(z.params[p.id]) <= 16 * Math.max(1, Math.abs(p.min), Math.abs(p.max)))).map((p) => `${z.behaviour}.${p.id}`));
  const absurd = sanitize([{ id: 1, behaviour: "water", name: "w", params: { ripples: 1e308, speed: "fast", band: 2 }, keys: { ripples: [{ t: 0.2, v: -1e300 }] } }], new Uint8Array(4), {})[0];
  const ripples = getBehaviour("water").params.find((p) => p.id === "ripples")!.max * 16;
  check("project files: settings stay within reach, junk and bad colours and stamps dropped, older wider ranges kept",
    wild.length === BEHAVIOURS.length && outside.length === 0 && wild.every((z) => z.color === "#fff3a8" && z.stamps?.length === 1 && z.stamps[0].data.join() === "1,2") &&
    sanitize([{ id: 1, behaviour: "breathe", params: { softness: 1 } }], new Uint8Array(4), {})[0].params.softness === 1 &&
    absurd.params.ripples <= ripples && absurd.keys!.ripples[0].v >= -ripples && !("speed" in absurd.params) && absurd.params.band === 2, outside.slice(0, 5).join(" "));
  // Keys: values at keys, linear between, hold holds, the ring closes; saved tracks load sorted, junk dropped.
  const ring = [{ t: 0.2, v: 2 }, { t: 0.6, v: 10, ease: "linear" as const }, { t: 0.9, v: 4, ease: "hold" as const }];
  const k = sanitize([{ ...zoneOf("relight"), keys: { lightX: [{ t: 0.5, v: 3, ease: "bogus" }, { t: 0.1, v: 1, ease: "hold" }, { t: 2, v: 1 }, null] } }], new Uint8Array(4), {})[0].keys!.lightX;
  check("keys: values at keys, linear between, hold holds, the ring closes, saved tracks load clean",
    ring.every((key) => Math.abs(trackValue(ring, key.t) - key.v) < 1e-9) && trackValue(ring, 0) === trackValue(ring, 1) && Math.abs(trackValue(ring, 0) - trackValue(ring, 1 - 1e-9)) < 1e-6 &&
    Math.abs(trackValue(ring, 0.4) - 6) < 1e-9 && trackValue(ring, 0.95) === 4 && trackValue(ring, 0.1) === 4 && trackValue([{ t: 0.3, v: 7 }], 0.8) === 7 &&
    k.length === 2 && k[0].t === 0.1 && k[0].ease === "hold" && k[1].ease === undefined);
  // Loop length: whole cycles nearest the asked speed; older projects keep their motion; shooting stars keep their pace.
  let worst = 0;
  for (let L = 1; L <= 16; L += 0.5) for (let v = 1; v <= 8; v++) {
    const n = cycles(v, L);
    if (n !== Math.round(n) || n < 1) worst = Infinity;
    if ((v * L) / SPEED_REF >= 1) worst = Math.max(worst, Math.abs(n - (v * L) / SPEED_REF));
  }
  const old = sanitize([{ id: 1, behaviour: "leaves", params: { speed: 3 } }, { id: 2, behaviour: "water", params: {} }], new Uint8Array(4), {}, upgradeOf({ loopSeconds: 6, fps: 12 }));
  const def = (id: string) => getBehaviour("water").params.find((p) => p.id === id)!.default;
  const shooting = zoneOf("stars", { source: 1, count: 0, twinkle: 0, shooting: 1 }, { seed: 3 });
  const litFrames = (s: number) => frames(FIX.img, FIX.mask, shooting, evenly(Math.round(s * 6)), s).filter((f) => !same(f, FIX.img.data)).length;
  const [a, b] = [litFrames(4), litFrames(12)];
  check("loop length: whole cycles nearest the asked speed, older projects keep their motion, shooting stars their pace",
    worst <= 0.5 && cycles(old[0].params.speed, 6) === 3 && cycles(old[1].params.speed, 6) === def("speed") && cycles(old[1].params.glintSpeed, 6) === def("glintSpeed") && a > 0 && b > a * 2 && b <= a * 3 + 3,
    `off by ${worst}, ${a} lit frames in 4 s, ${b} in 12 s`);
});

// Files saved by older versions. Zones keep every setting they were made
// with, so an untouched one holds the old default: on load it moves to the
// current one (DEFAULT_CHANGES), a value someone picked stays, and a setting
// the file predates reads as its default. A default changed without an entry
// fails here: scripts/defaults.json lists the defaults of DEFAULTS_REV.
block("old files: every default change has an upgrade", 12, [], () => {
  const bad: string[] = [];
  const current = Object.fromEntries(BEHAVIOURS.map((b) => [b.id, defaultParams(b.id)]));
  const saved = savedDefaults as { rev: number; defaults: Record<string, Record<string, number>> };
  if (saved.rev !== DEFAULTS_REV) bad.push(`scripts/defaults.json is for rev ${saved.rev}, persist.ts is at ${DEFAULTS_REV}`);
  for (const [b, ps] of Object.entries(saved.defaults)) {
    if (!current[b]) bad.push(`${b} is gone: files with it lose those zones`);
    else for (const [id, v] of Object.entries(ps)) {
      if (!(id in current[b])) bad.push(`${b}.${id} is gone`);
      else if (current[b][id] !== v) bad.push(`${b}.${id} default ${v} → ${current[b][id]}: add { behaviour: "${b}", param: "${id}", from: ${v}, to: ${current[b][id]} } to DEFAULT_CHANGES and update scripts/defaults.json`);
    }
  }
  for (const c of DEFAULT_CHANGES.flat()) if (current[c.behaviour]?.[c.param] === undefined) bad.push(`DEFAULT_CHANGES: no ${c.behaviour}.${c.param}`);
  for (const c of DEFAULT_CHANGES.at(-1) ?? []) if (current[c.behaviour][c.param] !== c.to) bad.push(`DEFAULT_CHANGES: ${c.behaviour}.${c.param} now defaults to ${current[c.behaviour][c.param]}, not ${c.to}`);
  const load = (behaviour: string, params: Record<string, unknown>, settings: unknown) =>
    sanitize([{ id: 1, behaviour, name: "a", seed: 5, visible: true, color: "#fff", params }], new Uint8Array(4), {}, upgradeOf(settings))[0].params;
  // A setting added since: a file from before it plays as it did, a file from now gets the new default.
  if (!ADDED_PARAMS.every((c) => {
    const def = getBehaviour(c.behaviour as BehaviourId);
    return !!c.when || def.params.some((p) => p.id === c.param) && param(load(c.behaviour, {}, { defaults: c.since - 1 }), def, c.param) === c.old &&
      param(load(c.behaviour, {}, { defaults: DEFAULTS_REV }), def, c.param) === defaultParams(c.behaviour as BehaviourId)[c.param];
  })) bad.push("a setting added later changed the old look");
  // One that only shows in some zones is only given to those.
  const onlyThere: [string, string, Record<string, number>, Record<string, number>][] = [
    ["relight", "tintAlone", { tint: 1 }, { tint: 0 }], ["emit", "tintAlone", { tint: 1 }, { tint: 0 }], ["wander", "tintAlone", { tint: 1 }, { tint: 0 }],
    ["smoke", "clearSky", { colours: 3 }, { colours: 0 }], ["stars", "faintTwinkle", { source: 1, twinkle: 0.2 }, { source: 1, twinkle: 0.5 }],
  ];
  for (const [b, id, shows, not] of onlyThere) {
    if (load(b, shows, { defaults: 8 })[id] !== 0 || load(b, not, { defaults: 8 })[id] !== undefined || load(b, shows, { defaults: DEFAULTS_REV })[id] === 0) bad.push(`${b}.${id}: an older zone doesn't keep its look`);
  }
  if (ADDED_PARAMS.some((c) => c.when && !onlyThere.some(([b, id]) => b === c.behaviour && id === c.param))) bad.push("a conditional ADDED_PARAMS entry has no check");
  // Old grass with a set Anchor or Tuft size keeps its tufts; untouched grass gets Each blade.
  const g = getBehaviour("grass"), grass = (params: Record<string, number>) => param(load("grass", params, { defaults: 4 }), g, "blades");
  if (grass({ anchor: 1 }) !== 0 || grass({ pieceSize: 12 }) !== 0 || grass({ pieceSize: 7 }) !== 2) bad.push("grass lost its saved Anchor or Tuft size");
  // Breathe from before Feather (flow 0.5, pause 0.3) opens as a Breathe made today, apart from the Rise someone set.
  const made: Record<string, number> = { ...defaultParams("breathe"), flow: 0.5, hold: 0.3, depth: 2 }, { feather: _f, inbetween: _i, ...before } = made;
  const oldSettings = { loopSeconds: 4, fps: 12, speedPer: SPEED_REF }, up = load("breathe", before, oldSettings), today: Record<string, number> = { ...defaultParams("breathe"), depth: 2 };
  const bd = getBehaviour("breathe"), differs = bd.params.filter((p) => param(up, bd, p.id) !== today[p.id]).map((p) => p.id);
  const picked = load("breathe", { ...before, flow: 0.7, hold: 0.3 }, oldSettings), fresh = load("breathe", { ...today, flow: 0.5, hold: 0.3 }, storedSettings({ loopSeconds: 4, fps: 12 }));
  // Before speedPer (2026-10-12) the first list of changes applies too.
  const oldest = load("grass", { pieceSize: 5, variation: 0.35 }, { loopSeconds: 4, fps: 12 }), later = load("grass", { pieceSize: 5 }, oldSettings);
  if (differs.length || picked.flow !== 0.7 || picked.hold !== 0.15 || fresh.flow !== 0.5 || fresh.hold !== 0.3 || oldest.pieceSize !== 7 || oldest.variation !== 0.3 || later.pieceSize !== 5) bad.push(`old Breathe or grass settings did not upgrade (${differs})`);
  const z = zoneOf("breathe", today, { seed: 5 });
  if ([0, 0.31, 0.66].some((ph) => !same(draw(FIX.img, FIX.mask, z, ph), draw(FIX.img, FIX.mask, { ...z, params: up as Record<string, number> }, ph)))) bad.push("old Breathe renders differently");
  check("old files: every default change has an upgrade", bad.length === 0, bad.join(" | "));
});

// Aseprite files, built here byte by byte from the file-format spec, with
// raw cels (test-ase-export reads compressed ones back).
block("aseprite import", 151, [], async () => {
  const bytes = (...parts: (number[] | Uint8Array)[]) => { const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) out.set(p, o), (o += p.length); return out; };
  const w16 = (v: number) => [v & 255, (v >> 8) & 255], w32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  const chunk = (type: number, data: Uint8Array) => bytes(w32(data.length + 6), w16(type), data);
  const str = (t: string) => { const b = new TextEncoder().encode(t); return bytes(w16(b.length), b); };
  const layer = (name: string, o: { flags?: number; type?: number; level?: number; blend?: number; opacity?: number } = {}) =>
    chunk(0x2004, bytes(w16(o.flags ?? 1), w16(o.type ?? 0), w16(o.level ?? 0), w16(0), w16(0), w16(o.blend ?? 0), [o.opacity ?? 255, 0, 0, 0], str(name)));
  const head = (li: number, x: number, y: number, type: number) => bytes(w16(li), w16(x & 0xffff), w16(y & 0xffff), [255], w16(type), w16(0), [0, 0, 0, 0, 0]);
  const cel = (li: number, x: number, y: number, cw: number, ch: number, px: Uint8Array) => chunk(0x2005, bytes(head(li, x, y, 0), w16(cw), w16(ch), px));
  const frame = (chunks: Uint8Array[]) => { const body = bytes(...chunks); return bytes(w32(body.length + 16), w16(0xf1fa), w16(chunks.length), w16(100), [0, 0], w32(chunks.length), body); };
  const file = (W: number, H: number, depth: number, frs: Uint8Array[]) => {
    const body = bytes(...frs), top = new Uint8Array(128);
    top.set(bytes(w32(body.length + 128), w16(0xa5e0), w16(frs.length), w16(W), w16(H), w16(depth), w32(1), w16(100), w32(0), w32(0), [0]));
    return bytes(top, body).buffer;
  };
  const rgba = (...px: number[][]) => new Uint8Array(px.flat()), RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255];
  // RGBA: a background, a cel off the top-left corner, a hidden group, a half-transparent layer, a reference and an empty layer, a linked second frame.
  const rgbaFile = file(4, 4, 32, [
    frame([layer("Background", { flags: 9 }), layer("Sprite", { blend: 1 }), layer("Group", { flags: 0, type: 1 }), layer("Inside", { level: 1 }), layer("Ghost", { opacity: 128 }), layer("Ref", { flags: 65 }), layer("Empty"),
      cel(0, 0, 0, 4, 4, rgba(...Array.from({ length: 16 }, (_, i) => (i % 2 ? RED : BLUE)))), cel(1, -1, -1, 2, 2, rgba(GREEN, GREEN, GREEN, RED)),
      cel(3, 3, 3, 1, 1, rgba(GREEN)), cel(4, 1, 2, 2, 1, rgba(GREEN, [0, 0, 0, 0])), cel(5, 0, 0, 1, 1, rgba(RED))]),
    frame([chunk(0x2005, bytes(head(0, 0, 0, 1), w16(0))), cel(1, 2, 2, 1, 1, rgba(BLUE))]),
  ]);
  const a = await parseAse(rgbaFile), b = await parseAse(rgbaFile, 1), L = (n: string) => a.layers.find((l) => l.name === n)!.image!.data;
  const names = a.layers.map((l) => `${l.name}${l.visible ? "" : "(hidden)"}`).join();
  const rgbaOk = isAse(new Uint8Array(rgbaFile)) && a.w === 4 && a.frames === 2 && names === "Background,Sprite,Group(hidden),Inside,Ghost" && a.layers[2].group && a.layers[3].parent === 2 && a.layers[4].parent === -1 &&
    L("Background").every((v, i) => v === (i % 2 ? P(255, 0, 0) : P(0, 0, 255))) && L("Sprite")[0] === P(255, 0, 0) && L("Sprite").filter(Boolean).length === 1 && L("Inside")[15] === P(0, 255, 0) &&
    L("Ghost")[9] === P(0, 255, 0, 128) && L("Ghost")[10] === 0 && a.layers.map((l) => l.blend).join() === "normal,multiply,normal,normal,normal" &&
    b.layers.map((l) => l.name).join() === "Background,Sprite" && b.layers[0].image!.data[1] === P(255, 0, 0) && b.layers[1].image!.data[10] === P(0, 0, 255);
  // Indexed: index 0 is transparent on normal layers, opaque on the background. Grayscale: value and alpha.
  const c = await parseAse(file(2, 2, 8, [frame([chunk(0x2019, bytes(w32(3), w32(0), w32(2), new Uint8Array(8), ...[[10, 20, 30, 255], [200, 100, 50, 255], [1, 2, 3, 255]].map((cc) => bytes(w16(0), cc)))),
    layer("Background", { flags: 9 }), layer("Top"), cel(0, 0, 0, 2, 2, new Uint8Array([0, 1, 2, 0])), cel(1, 0, 0, 2, 2, new Uint8Array([0, 0, 1, 0]))])]));
  const grayFile = file(2, 1, 16, [frame([layer("G"), cel(0, 0, 0, 2, 1, new Uint8Array([90, 255, 200, 0]))])]), g = await parseAse(grayFile);
  const otherOk = c.layers[0].image!.data.join() === [P(10, 20, 30), P(200, 100, 50), P(1, 2, 3), P(10, 20, 30)].join() && c.layers[1].image!.data.join() === [0, 0, P(200, 100, 50), 0].join() &&
    g.layers[0].image!.data.join() === [P(90, 90, 90), 0].join();
  const rejects = await parseAse(new Uint8Array(200).buffer).then(() => false, () => true);
  check("aseprite import: layers, cels, groups, opacity, links, indexed, grayscale", rgbaOk && otherOk && rejects && !isAse(new Uint8Array(200)), JSON.stringify({ names, rgbaOk, otherOk, rejects }));
  // Crafted files are turned away before they cost time or memory; a huge reference layer doesn't count.
  const crafted = async (edit: (dv: DataView) => void) => {
    const buf = grayFile.slice(0), t = performance.now();
    edit(new DataView(buf));
    return parseAse(buf).then(() => false, () => performance.now() - t < 200);
  };
  const limits = [await crafted((dv) => { dv.setUint16(6, 65535, true); dv.setUint32(128, 0, true); }), await crafted((dv) => { dv.setUint16(8, 65535, true); dv.setUint16(10, 65535, true); }), await crafted((dv) => dv.setUint32(128, dv.byteLength, true))];
  const ref = await parseAse(file(2, 1, 32, [frame([layer("Art"), layer("Ref", { flags: 65 }), cel(0, 0, 0, 2, 1, rgba(RED, GREEN)), cel(1, 0, 0, 5000, 4000, rgba(RED))])])).then((r) => r.layers.map((l) => l.name).join(), (e: Error) => e.message);
  check("aseprite import: stuck frames, huge canvases and oversized frames rejected; a huge reference layer ignored", limits.every(Boolean) && ref === "Art", `${limits} ${ref}`);
  // Groups: nested, collapsed, hidden; a group with nothing in it left out; loaded, hidden, animated as one, moved, grouped, deleted.
  const GW = 8, GN = 32;
  const ga = await parseAse(file(GW, 4, 32, [frame([layer("Sky"), layer("Trees", { flags: 33, type: 1 }), layer("Trunk", { level: 1 }), layer("Crown", { type: 1, level: 1 }), layer("Leaf", { level: 2 }),
    layer("Nothing", { type: 1 }), layer("Hollow", { level: 1 }), layer("Top"), cel(0, 0, 0, GW, 4, rgba(...Array.from({ length: GN }, () => BLUE))),
    cel(2, 1, 1, 2, 3, rgba(RED, RED, RED, RED, RED, RED)), cel(4, 1, 0, 3, 2, rgba(GREEN, GREEN, GREEN, GREEN, GREEN, GREEN)), cel(7, 6, 0, 1, 1, rgba(RED))])]));
  const parsed = ga.layers.map((l) => `${l.name}${l.group ? "/" : ""}${l.collapsed ? "-" : ""}>${l.parent}`).join(" ");
  st().newTab();
  st().loadLayers("groups", ga.layers);
  const id = (n: string) => st().layers.find((l) => l.name === n)!.id, info = (i: string) => st().layers.find((l) => l.id === i)!;
  const order = () => st().layers.map((l) => l.name).join(), units = () => layerStack(st(), st().labelsVersion).map((l) => l.info.name).join();
  const [sky, trees, trunk, crown, leaf, top] = ["Sky", "Trees", "Trunk", "Crown", "Leaf", "Top"].map(id), pix = (d: Uint32Array, x: number, y: number) => d[y * GW + x];
  const ok: Record<string, boolean> = {};
  ok.parsed = parsed === "Sky>-1 Trees/->-1 Trunk>1 Crown/>1 Leaf>3 Top>-1";
  ok.loaded = order() === "Sky,Trunk,Leaf,Crown,Trees,Top" && st().activeLayer === top && info(trees).collapsed === true && info(leaf).parent === crown && info(crown).parent === trees;
  const full = flatten(st());
  ok.stacked = pix(full, 1, 0) === P(0, 255, 0) && pix(full, 1, 2) === P(255, 0, 0) && pix(full, 6, 0) === P(255, 0, 0) && pix(full, 7, 3) === P(0, 0, 255);
  st().updateLayer(trees, { visible: false });
  ok.hidden = pix(flatten(st()), 1, 0) === P(0, 0, 255) && pix(flatten(st()), 6, 0) === P(255, 0, 0) && units() === "Sky,Top" && info(leaf).visible;
  st().updateLayer(trees, { visible: true });
  st().updateLayer(crown, { visible: false });
  ok.nestedHide = pix(flatten(st()), 1, 0) === P(0, 0, 255) && pix(flatten(st()), 1, 2) === P(255, 0, 0);
  st().updateLayer(crown, { visible: true });
  const paintAll = (b: BehaviourId) => {
    st().addZone(b);
    const zid = st().selectedZoneId!;
    st().setParam(zid, "strength", 2);
    stroke(Array.from({ length: GN }, (_, i) => i).filter((i) => st().image!.data[i]), zid);
  };
  const motion = () => { const s = st(), m = layerMotion(s.layers, (i) => (i === s.activeLayer ? s : s.others[i])); return ["Sky", "Trunk", "Leaf", "Crown", "Trees", "Top"].map((nn) => m.get(id(nn)) ?? "-").join(); };
  st().selectLayer(leaf);
  st().addZone("bob");
  const emptyZone = motion() === "-,-,-,-,-,-";
  st().deleteZone(st().selectedZoneId!);
  paintAll("bob");
  ok.motion = emptyZone && motion() === "-,-,on,inside,inside,-";
  // Animated as one layer: the group stands in for its contents; their zones keep playing under its own.
  st().updateLayer(trees, { merged: true });
  st().selectLayer(trees);
  ok.merged = st().activeLayer === trees && units() === "Sky,Trees,Top" && pix(st().image!.data, 1, 0) === P(0, 255, 0) && pix(st().image!.data, 7, 3) === 0 && same(flatten(st()), full);
  st().setSettings({ loopSeconds: 1, fps: 4 });
  const inner = renderAllFrames(st(), st().labelsVersion);
  paintAll("bob");
  const outer = renderAllFrames(st(), st().labelsVersion);
  ok.asOne = inner.filter((f) => !same(f, full)).length >= 2 && outer.filter((f) => !same(f, full)).length >= 2 && outer.filter((f, i) => !same(f, inner[i])).length >= 2 && motion() === "-,-,on,inside,on,-";
  st().updateLayer(leaf, { visible: false });
  ok.follows = pix(st().image!.data, 1, 0) === 0 && pix(st().image!.data, 1, 2) === P(255, 0, 0);
  st().updateLayer(leaf, { visible: true });
  st().updateLayer(crown, { merged: true, opacity: 128 });
  const faded = A(pix(st().image!.data, 1, 0));
  st().updateLayer(crown, { merged: false, opacity: 255 });
  ok.nestedFade = faded === 128 && pix(st().image!.data, 1, 0) === P(0, 255, 0);
  st().updateLayer(trees, { merged: false });
  ok.back = st().activeLayer === leaf && units() === "Sky,Trunk,Leaf,Top" && st().others[trees].zones.length === 1 && motion() === "-,-,on,inside,paused,-";
  // Moving in and out of groups; an emptied group goes; grouping and ungrouping; deleting a group takes its contents.
  st().moveLayer(top, crown, null);
  ok.movedIn = order() === "Sky,Trunk,Top,Leaf,Crown,Trees" && info(top).parent === crown;
  st().moveLayer(top, null, trees);
  ok.movedOut = order() === "Sky,Trunk,Leaf,Crown,Trees,Top" && info(top).parent === undefined;
  st().moveLayer(crown, null, sky);
  st().moveLayer(leaf, trees, trunk);
  ok.emptied = order() === "Sky,Trunk,Leaf,Trees,Top" && !st().layers.some((l) => l.id === crown);
  st().moveLayer(trees, trees, null);
  const parentName = (i: string) => st().layers.find((l) => l.id === info(i)?.parent)?.name ?? "-";
  const made = st().groupLayers([top, sky, sky])!, gName = info(made)?.name;
  ok.grouped = order() === `Trunk,Leaf,Trees,Sky,Top,${gName}` && parentName(sky) === gName && parentName(top) === gName && gName === "Group 2";
  st().ungroup(made);
  ok.ungrouped = order() === "Trunk,Leaf,Trees,Sky,Top" && parentName(sky) === "-";
  st().moveLayer(sky, null, null);
  const innerGroup = st().groupLayers([leaf])!;
  ok.nested = order() === "Sky,Trunk,Leaf,Group 2,Trees,Top" && parentName(leaf) === "Group 2" && parentName(innerGroup) === "Trees";
  st().updateLayer(innerGroup, { merged: true });
  st().selectLayer(innerGroup);
  ok.innerMerged = units() === "Sky,Trunk,Group 2,Top";
  st().ungroup(innerGroup);
  ok.innerGone = order() === "Sky,Trunk,Leaf,Trees,Top" && parentName(leaf) === "Trees" && st().activeLayer === leaf && !st().others[innerGroup] && st().groupLayers(["nope"]) === null;
  st().deleteLayer(trees);
  ok.deleted = order() === "Sky,Top" && st().activeLayer === sky && !st().others[trees] && !st().others[leaf] && !st().past.some((p) => p.layerId === leaf);
  const failing = Object.keys(ok).filter((k) => !ok[k]), layout = `${failing} ${order()}`;
  st().closeTab(st().activeTab);
  check("groups: imported nested, eye hides contents, animate as one over their animated layers, move, group, ungroup, delete", failing.length === 0, layout);
});

// The store: piece marks, solo, zones on top of zones, effects overlapping, reordering, tabs.
block("store", 168, [], () => {
  st().replaceDoc(makeTinyDoc());
  const tree = 4, inTree: number[] = [], outside: number[] = [];
  st().labels.forEach((l, i) => (l === tree ? inTree.length < 20 && inTree.push(i) : outside.length < 5 && outside.push(i)));
  const id1 = st().freePieceId(tree);
  st().beginStroke(); st().markPieces([...inTree.slice(0, 10), ...outside], tree, id1, false); st().endStroke();
  const id2 = st().freePieceId(tree);
  st().beginStroke(); st().markPieces(inTree.slice(10), tree, id2, false); st().endStroke();
  const clipped = outside.every((i) => st().pieces[i] === 0) && st().pieces[inTree[0]] === id1 && id2 === id1 + 1;
  st().undo();
  const undone = st().pieces[inTree[15]] === 0 && st().pieces[inTree[0]] === id1;
  stroke([inTree[0]], tree, true);
  const moved = st().pieces[inTree[0]] === 0 && st().pieces[inTree[1]] === id1;
  st().clearMarks(tree);
  check("piece marks: clipped to the zone, one undo step, cleared when a pixel changes zone", clipped && undone && moved && inTree.every((i) => st().pieces[i] === 0), JSON.stringify({ clipped, undone, moved }));
  // Deleting (or undoing away) a soloed zone doesn't freeze the scene.
  st().replaceDoc(makeTinyDoc());
  st().set({ solo: 3 });
  st().deleteZone(3);
  const afterDelete = st().solo;
  st().addZone("leaves");
  st().set({ solo: st().selectedZoneId! });
  st().undo();
  check("solo cleared when its zone goes away", afterDelete === null && st().solo === null);
  // Settings → Stacking on, the old way: a zone on top of another: painted over it, erased back, moved with it, taken off, saved; can't stack on an effect or itself.
  usePrefs.setState({ stacking: true });
  st().replaceDoc(makeTinyDoc());
  const fox = 5, flies = 7, bad: string[] = [];
  st().setOverwrite(false);
  st().addZone("hanging", undefined, fox);
  const tail = st().selectedZoneId!, order = () => st().zones.map((z) => z.id).join(), at = (id: number) => st().zones.findIndex((z) => z.id === id), onOf = (id: number) => st().zones.find((z) => z.id === id)!.on;
  const stackedOk = () => at(tail) === at(fox) + 1 && onOf(tail) === fox;
  if (!stackedOk()) bad.push(`added on top: ${order()}`);
  const foxPx: number[] = [], treePx: number[] = [];
  st().labels.forEach((l, i) => { if (l === fox && foxPx.length < 30) foxPx.push(i); if (l === tree && treePx.length < 5) treePx.push(i); });
  stroke([...foxPx, ...treePx], tail);
  if (!foxPx.every((i) => st().labels[i] === tail) || !treePx.every((i) => st().labels[i] === tree)) bad.push("painting over the base, or over an unrelated zone");
  stroke(foxPx.slice(0, 10), tail, true);
  if (!foxPx.slice(0, 10).every((i) => st().labels[i] === fox)) bad.push("erasing doesn't give the pixels back");
  st().moveZone(fox, 1);
  if (!stackedOk()) bad.push(`moved apart: ${order()}`);
  st().moveZone(fox, -1);
  st().moveZone(tail, -1);
  if (onOf(tail) !== undefined) bad.push("still stacked below its base");
  st().stackZone(tail, fox);
  if (!stackedOk()) bad.push(`stacked again: ${order()}`);
  st().stackZone(tail, null);
  const unstacked = onOf(tail) === undefined;
  st().undo();
  if (!unstacked || onOf(tail) !== fox) bad.push("unstack or its undo");
  st().stackZone(tail, flies);
  st().stackZone(fox, tail);
  if (onOf(tail) !== fox || onOf(fox) !== undefined) bad.push("stacked where it can't");
  const kept = sanitize(JSON.parse(JSON.stringify(st().zones)), st().labels.slice(), cloneFx(st().fx));
  if (kept.find((z) => z.id === tail)?.on !== fox || sanitize([{ ...kept[0], on: "x" }], new Uint8Array(1), {})[0].on !== undefined) bad.push("not saved, or a bad `on` kept");
  st().deleteZone(fox);
  if (onOf(tail) !== undefined || !foxPx.slice(10).every((i) => st().labels[i] === tail)) bad.push("deleting the base");
  check("store: zones on top of zones", bad.length === 0, bad.join(" | "));
  // Effects overlap: painting one over another takes nothing; both play; undo, erasing and saving keep it.
  st().replaceDoc(makeTinyDoc());
  const n = st().labels.length, count = (id: number) => (st().fx[id] ?? new Uint8Array(0)).filter(Boolean).length, fliesBefore = count(flies), fx: string[] = [];
  st().addZone("rain");
  const rain = st().selectedZoneId!, all = Array.from({ length: n }, (_, i) => i);
  st().updateZone(rain, { seed: 1 }); // a new zone's is random: with some, the rain hides every firefly in the frame checked
  useStore.setState({ toast: null });
  stroke(all, rain);
  if (st().toast || count(flies) !== fliesBefore || count(rain) !== n) fx.push(`painting: flies ${count(flies)}/${fliesBefore}, rain ${count(rain)}/${n}`);
  const c = compiledFor(st() as never, st().labelsVersion, true);
  if (c.get(flies)?.mask.length !== fliesBefore || c.get(rain)?.mask.length !== n) fx.push("compiled areas");
  const frame = (ids: number[]) => { const out = new Uint32Array(n); renderFrame(st().image!, st().zones.filter((z) => ids.includes(z.id)), c, 0.3, out); return out; };
  const both = frame([flies, rain]);
  if (same(both, frame([flies])) || same(both, frame([rain]))) fx.push("one of them doesn't draw");
  stroke(all.slice(0, n / 2), rain, true);
  if (count(flies) !== fliesBefore || count(rain) !== n / 2) fx.push("erasing one took from the other");
  st().undo();
  if (count(rain) !== n || count(flies) !== fliesBefore) fx.push("undo");
  const saved = packedFx(st().fx, n, rle), back = unpackedFx(saved, n, (text) => unrle(text, n));
  if (saved.fxMore?.length !== 1 || Object.keys(back).sort().join() !== Object.keys(st().fx).sort().join() || !Object.keys(back).every((k) => back[+k].join() === st().fx[+k].join())) fx.push("save round trip");
  const old = unpackedFx({ fx: rle(packFx({ [flies]: st().fx[flies] }, n)[0]) }, n, (text) => unrle(text, n));
  if (Object.keys(old).join() !== String(flies) || old[flies].filter(Boolean).length !== fliesBefore) fx.push("an old single map");
  st().setBehaviour(flies, "leaves");
  const toMover = !st().fx[flies] && st().labels.includes(flies);
  st().setBehaviour(flies, "particles");
  if (!toMover || !st().fx[flies] || st().labels.includes(flies)) fx.push("to a moving zone and back");
  check("store: effects overlap instead of taking pixels", fx.length === 0, fx.join(" | "));
  // Stacking off (the default): a moving zone painted over another takes nothing, and both play.
  usePrefs.setState({ stacking: false });
  st().replaceDoc(makeTinyDoc());
  const add: string[] = [], foxAll: number[] = [];
  st().labels.forEach((l, i) => l === fox && foxAll.push(i));
  st().addZone("breathe", undefined, fox);
  const breath = st().selectedZoneId!;
  if (onOf(breath) !== undefined || at(breath) !== at(fox) + 1) add.push(`"on top" stacked it: ${order()}`);
  useStore.setState({ toast: null });
  st().setOverwrite(true);
  const half = foxAll.length >> 1;
  stroke(foxAll, breath);
  const counts = zoneCounts(st());
  if (st().toast || !foxAll.every((i) => st().labels[i] === fox) || counts[fox] !== foxAll.length || counts[breath] !== foxAll.length) add.push(`painting took pixels: ${counts[fox]}/${foxAll.length}, ${counts[breath]}`);
  const cz = compiledFor(st() as never, st().labelsVersion, true);
  if (cz.get(fox)?.mask.length !== foxAll.length || cz.get(breath)?.mask.length !== foxAll.length) add.push("compiled areas");
  stroke(foxAll.slice(0, half), breath, true);
  if (zoneCounts(st())[breath] !== foxAll.length - half || zoneCounts(st())[fox] !== foxAll.length) add.push("erasing");
  st().growZone(breath, 1);
  if (zoneCounts(st())[breath] <= foxAll.length - half || zoneCounts(st())[fox] !== foxAll.length) add.push("growing");
  st().setBehaviour(breath, "shine");
  st().setBehaviour(breath, "bob");
  if (zoneCounts(st())[breath] <= foxAll.length - half) add.push("to an effect and back");
  // Turning stacking on again: painting takes from the zones painted over others, too.
  usePrefs.setState({ stacking: true });
  stroke([foxAll[half]], tree);
  if (st().fx[breath][foxAll[half]] || st().labels[foxAll[half]] !== tree) add.push("stacking on doesn't take back");
  usePrefs.setState({ stacking: false });
  check("store: without stacking, moving zones painted over each other keep their pixels", add.length === 0, add.join(" | "));
  // Reordering is one undoable step and ignores a bad list; tabs keep their own documents, undo and view.
  st().replaceDoc(makeTinyDoc());
  const ids = st().zones.map((z) => z.id), reversed = [...ids].reverse();
  st().setZoneOrder(reversed);
  const applied = order() === reversed.join();
  st().setZoneOrder([ids[0]]);
  const ignored = st().zones.length === ids.length;
  st().undo();
  check("zones reorder + undo", applied && ignored && order() === ids.join());
  st().replaceDoc(makeTinyDoc());
  st().setView({ zoom: 5, panX: 11, panY: 7 });
  st().addZone("rotate");
  const firstTab = st().activeTab, zones = st().zones.length, past = st().past.length;
  st().newTab();
  const emptyOk = st().image === null && st().zones.length === 0 && st().past.length === 0 && st().tabs.length === 2;
  const tiny = { w: 8, h: 8, data: new Uint32Array(64).fill(0xff336699) };
  st().loadImage(tiny, "tiny.png", 1);
  st().addZone("pulse");
  st().undo();
  const secondOk = st().image === tiny && st().zones.length === 0, secondTab = st().activeTab;
  st().switchTab(firstTab);
  const backOk = st().image?.w === 8 && st().image?.h === 6 && st().zones.length === zones && st().past.length === past && st().zoom === 5 && st().panX === 11 && st().imageName !== "tiny.png";
  st().undo();
  const undoOk = st().zones.length === zones - 1;
  st().switchTab(secondTab);
  const stillTiny = st().image === tiny && st().future.length === 1;
  st().closeTab(secondTab);
  const closed = st().tabs.length === 1 && st().activeTab === firstTab && st().zones.length === zones - 1;
  st().closeTab(firstTab);
  const lastKept = st().tabs.length === 1 && st().image === null && st().activeTab !== firstTab && st().tabs[0].id === st().activeTab;
  check("tabs: separate docs, undo, view; close", emptyOk && secondOk && backOk && undoOk && stillTiny && closed && lastKept, JSON.stringify({ emptyOk, secondOk, backOk, undoOk, stillTiny, closed, lastKept }));
});

// Layers: what a moving piece uncovers on the top layer is the real layer below; blend modes; replacing the art.
block("layers", 25, [], () => {
  const W = 16, H = 12, N = W * H, GREEN = 0xff40c060;
  const bg = image(W, H, (x) => (x % 2 ? 0xff804020 : 0xff603010)).data, fg = image(W, H, (x, y) => (y >= 3 && y < 9 && x >= 4 && x < 12 ? GREEN : 0)).data;
  st().closeTab(st().activeTab);
  st().loadImage({ w: W, h: H, data: bg }, "bg.png", 1);
  const bgLayer = st().activeLayer, wrongSize = st().addLayer({ w: 8, h: 8, data: new Uint32Array(64) }, "bad"), added = st().addLayer({ w: W, h: H, data: fg }, "foliage"), fgLayer = st().activeLayer;
  const ok: Record<string, boolean> = {};
  ok.stack = !wrongSize && added && st().layers.length === 2 && st().layers[1].id === fgLayer && st().zones.length === 0;
  const flat = flatten(st());
  ok.flat = flat[5 * W + 6] === GREEN && flat[W + 1] === bg[W + 1];
  st().addZone("bob");
  const zid = st().selectedZoneId!;
  st().setParam(zid, "strength", 3);
  st().setParam(zid, "gap", 2);
  stroke(changed(fg, new Uint32Array(N)), zid);
  st().setSettings({ loopSeconds: 1, fps: 4 });
  const all = renderAllFrames(st(), st().labelsVersion);
  ok.composite = all.filter((f) => !same(f, flat)).length >= 2 && all.every((f) => f.every((c, i) => c === GREEN || c === bg[i])) && all.some((f) => f.some((c, i) => fg[i] && c === bg[i]));
  st().selectLayer(bgLayer);
  st().addZone("water");
  st().selectLayer(fgLayer);
  ok.perLayer = st().zones.length === 1 && st().others[bgLayer].zones.length === 1;
  st().undo();
  ok.undo = st().activeLayer === bgLayer && st().zones.length === 0;
  st().updateLayer(fgLayer, { visible: false });
  const hidden = new Uint32Array(N);
  renderComposite(st(), st().labelsVersion, 0.3, hidden);
  ok.hide = same(hidden, bg);
  // Playback catching up shows the newest frame drawn since the one on the canvas, never one before it.
  const lv = st().labelsVersion, out = new Uint32Array(N);
  for (const f of [1, 3, 1, 3]) previewFrame(st(), lv, f, 8, out);
  const third = out.slice();
  out.fill(0);
  ok.playback = latestDrawn(st(), lv, 5, -1, 8, out) === 3 && same(out, third) && latestDrawn(st(), lv, 5, 3, 8, out) === -1 && latestDrawn(st(), lv, 2, 5, 8, out) === 1 && latestDrawn(st(), lv, 5, 5, 8, out) === -1;
  st().updateLayer(fgLayer, { visible: true });
  st().setLayerOrder([fgLayer, bgLayer]);
  ok.reorder = same(flatten(st()), bg);
  st().setLayerOrder([bgLayer, fgLayer]);
  st().deleteLayer(fgLayer);
  ok.deleted = st().layers.length === 1 && st().activeLayer === bgLayer && !st().others[fgLayer];
  st().deleteLayer(bgLayer);
  ok.lastKept = st().layers.length === 1;
  st().addLayer({ w: W, h: H, data: fg }, "foliage");
  const tabA = st().activeTab;
  st().newTab();
  const fresh = st().layers.length === 1 && Object.keys(st().others).length === 0;
  st().switchTab(tabA);
  ok.tabs = fresh && st().layers.length === 2;
  const failing = Object.keys(ok).filter((k) => !ok[k]);
  check("layers: stack, uncovers the layer below, per-layer zones and undo, hide, playback, reorder, delete, tabs", failing.length === 0, failing.join(", "));
  // A zone moved to another layer: its pixels, marks and what rides on it go along, nothing there loses any, one undo step.
  {
    usePrefs.setState({ stacking: true });
    st().replaceDoc(makeTinyDoc());
    const bad: string[] = [], size = st().labels.length, here = st().activeLayer, fox = 5, flies = 7;
    const px = (d: { labels: Uint8Array; fx: Record<number, Uint8Array> }, id: number) => [...d.labels.keys()].filter((p) => d.labels[p] === id || d.fx[id]?.[p]).join();
    const state = (d: { labels: Uint8Array; fx: Record<number, Uint8Array>; pieces: Uint8Array; zones: Zone[] }) =>
      JSON.stringify([d.labels.join(), Object.entries(d.fx).map(([k, m]) => [k, m.join()]), d.pieces.join(), d.zones]);
    st().addZone("hanging", undefined, fox);
    const tail = st().selectedZoneId!, foxAt = [...st().labels.keys()].filter((p) => st().labels[p] === fox);
    stroke(foxAt.slice(0, 3), tail);
    st().markPieces(foxAt.slice(4, 6), fox, 9, false);
    st().addLayer({ w: 8, h: 6, data: st().image!.data.slice() }, "above");
    const there = st().activeLayer;
    // Ids 1 and 2 are taken there, and one of its zones covers part of the fox.
    st().addZone("bob"), st().addZone("water");
    stroke([foxAt[0], foxAt[7]], 2);
    st().selectLayer(here);
    const before = state(st()), beforeThere = state(st().others[there]), foxPx = foxAt.join(), tailPx = foxAt.slice(0, 3).join();
    st().moveZoneToLayer(fox, there, 1);
    const names = () => st().zones.map((z) => z.name).join(), byName = (n: string) => st().zones.find((z) => z.name === n)!;
    const f = byName("Sleeping fox"), t = st().zones.find((z) => z.behaviour === "hanging")!;
    if (st().activeLayer !== there || st().selectedZoneId !== f?.id || st().zones.indexOf(f) !== 1 || st().zones.indexOf(t) !== 2 || t.on !== f.id) bad.push(`order ${names()}`);
    if (px(st(), t.id) !== tailPx || [...new Set([...px(st(), f.id).split(","), ...tailPx.split(",")])].map(Number).sort((a, b) => a - b).join() !== foxPx) bad.push("its pixels");
    if (px(st(), 2) !== [foxAt[0], foxAt[7]].join()) bad.push("took from a zone there");
    if (st().pieces[foxAt[4]] !== 9 || st().others[here].pieces[foxAt[4]] !== 0) bad.push("piece marks");
    if (st().others[here].zones.some((z) => z.id === fox || z.id === tail) || foxAt.some((p) => st().others[here].labels[p])) bad.push("left behind");
    const after = state(st()), afterHere = state(st().others[here]);
    st().undo();
    if (st().activeLayer !== here || state(st()) !== before || state(st().others[there]) !== beforeThere) bad.push("undo");
    st().redo();
    if (st().activeLayer !== there || state(st()) !== after || state(st().others[here]) !== afterHere) bad.push("redo");
    // Another zone picked there before undoing: redo still selects the one that moved.
    const root = st().selectedZoneId;
    st().selectZone(1);
    st().undo();
    st().redo();
    if (st().selectedZoneId !== root) bad.push("redo selects another zone");
    // Its rider covered a pixel another zone has there: taken off again, the pixel is the base's.
    const base = byName("Sleeping fox").id;
    st().moveZoneToLayer(st().zones.find((z) => z.behaviour === "hanging")!.id, here);
    if (px(st().others[there], base) !== foxPx) bad.push("a hole under a rider that left");
    st().undo();
    st().undo();
    // An effect, to a layer that has its id: a new one. A rider alone gives its pixels back to what it was on.
    st().moveZoneToLayer(1, there);
    st().selectLayer(here);
    if (st().others[there].zones.map((z) => z.id).join() !== "1,2,3" || st().others[there].zones[2].name !== "Clouds") bad.push("a taken id");
    st().moveZoneToLayer(tail, there);
    if (st().zones.at(-1)?.on !== undefined || px(st(), st().selectedZoneId!) !== tailPx || !foxAt.every((p) => st().others[here].labels[p] === fox)) bad.push("a rider on its own");
    st().selectLayer(here);
    const glow = px(st(), flies);
    st().moveZoneToLayer(flies, there);
    if (px(st(), st().selectedZoneId!) !== glow || st().others[here].fx[flies]) bad.push("an effect");
    // The layer it came from is deleted: the step still undoes the part here.
    const steps = st().past.length;
    st().deleteLayer(here);
    st().undo();
    if (st().activeLayer !== there || st().zones.some((z) => z.behaviour === "particles") || st().past.length >= steps) bad.push("undo with the first layer gone");
    // Into and out of a group animated as one, then a plain group again: undo and redo never leave work on it.
    st().replaceDoc(makeTinyDoc());
    const low = st().activeLayer;
    st().addLayer({ w: 8, h: 6, data: st().image!.data.slice() }, "in a group");
    const group = st().groupLayers([st().activeLayer])!;
    const plain = () => { const l = st().layers.find((o) => o.id === st().activeLayer)!; return isGroup(l) && !l.merged; };
    st().updateLayer(group, { merged: true });
    st().selectLayer(low);
    st().moveZoneToLayer(fox, group);
    const inGroup = st().activeLayer === group;
    st().updateLayer(group, { merged: false });
    st().undo();
    const undone = st().activeLayer === low && st().zones.some((z) => z.id === fox) && !st().others[group].zones.length;
    st().redo();
    if (!inGroup || !undone || plain() || st().others[group].zones.length !== 1) bad.push("redo into a plain group");
    st().updateLayer(group, { merged: true });
    st().selectLayer(group);
    st().moveZoneToLayer(st().zones[0].id, low);
    st().updateLayer(group, { merged: false });
    st().undo();
    if (plain() || st().others[group].zones.length !== 1) bad.push("undo into a plain group");
    // A layer animated by hand takes effects only.
    st().replaceDoc(makeTinyDoc());
    const first = st().activeLayer;
    st().addLayer({ w: 8, h: 6, data: new Uint32Array(size) }, "by hand");
    const hand = st().activeLayer;
    st().selectLayer(first);
    useStore.setState({ art: { cels: { [hand]: [] } } as never, toast: null });
    st().moveZoneToLayer(fox, hand);
    if (st().activeLayer !== first || !st().toast || st().others[hand].zones.length) bad.push("motion on a layer animated by hand");
    st().moveZoneToLayer(flies, hand);
    if (st().activeLayer !== hand || st().zones.length !== 1) bad.push("an effect on a layer animated by hand");
    useStore.setState({ art: undefined, toast: null });
    usePrefs.setState({ stacking: false });
    check("layers: a zone moves to another layer with its pixels and what's on it; undo, redo", bad.length === 0, bad.join(" | "));
  }
  // Blend modes: the formulas, and a layer's mode applied when stacking.
  const back = P(200, 100, 50), top = P(128, 255, 0), got = (m: string) => composite(back, top, m as never);
  const formulas = got("normal") === top && got("multiply") === P(100, 100, 0) && got("screen") === P(228, 255, 50) && got("darken") === P(128, 100, 0) && got("lighten") === P(200, 255, 50) &&
    got("addition") === P(255, 255, 50) && got("subtract") === P(72, 0, 50) && got("difference") === P(72, 155, 50) && composite(0, top, "multiply") === top &&
    composite(back, P(128, 255, 0, 0), "multiply") === back && composite(back, P(0, 0, 0, 128), "multiply") === P(100, 50, 25) && BLEND_MODES.every((m) => A(composite(back, top, m.id)) === 255) && BLEND_MODES.length === 19 &&
    composite(P(40, 40, 40), P(180, 180, 180), "luminosity") === P(180, 180, 180) && composite(P(40, 40, 40), P(255, 0, 0), "color") !== P(255, 0, 0);
  st().loadLayers("blend", [{ name: "bg", visible: true, image: { w: 2, h: 1, data: Uint32Array.of(back, 0) } }, { name: "shade", visible: true, blend: "multiply", image: { w: 2, h: 1, data: Uint32Array.of(top, top) } }]);
  const blended = flatten(st()), stacked = blended[0] === P(100, 100, 0) && blended[1] === top && st().layers[1].blend === "multiply";
  st().updateLayer(st().layers[1].id, { blend: "normal" });
  check("blend modes: formulas match, a layer's mode applies when stacking", formulas && stacked && flatten(st())[0] === top);
  // Replacing the art: an edited file's layers find theirs by name and group, get the new pictures, keep their zones.
  const px = (...v: number[]) => ({ w: 2, h: 1, data: Uint32Array.from(v) });
  st().loadLayers("art", [{ name: "bg", visible: true, image: px(1, 1) }, { name: "bg", visible: true, image: px(2, 2), parent: 2 }, { name: "Fore", visible: true, group: true }, { name: "old", visible: true, image: px(3, 3) }]);
  const lid = (name: string, inGroup?: boolean) => st().layers.find((l) => l.name === name && !!l.parent === !!inGroup)!.id;
  st().selectLayer(lid("bg", true));
  st().addZone("bob");
  stroke([0], st().selectedZoneId!);
  const m = matchArt(st().layers, [{ name: "Fore", visible: true, group: true }, { name: "bg", visible: true, image: px(5, 5), parent: 0 }, { name: "bg", visible: true, image: px(4, 4) }, { name: "new", visible: true, image: px(6, 6) }]);
  const replaced = st().replaceImages(m.images), imageOf = (l: string) => (l === st().activeLayer ? st().image : st().others[l]?.image)!.data[0];
  check("replace art: layers match by name and group, zones stay; one layer pairs with one",
    replaced === 2 && imageOf(lid("bg")) === 4 && imageOf(lid("bg", true)) === 5 && imageOf(lid("old")) === 3 && st().zones.length === 1 && zoneCounts(st())[st().zones[0].id] === 1 &&
    m.missing.join() === "old" && m.extra.join() === "new" && matchArt([{ id: "a", name: "art", visible: true }], [{ name: "Layer 1", visible: true, image: px(1, 1) }]).images.has("a"));
});

// Robustness: zones before they're painted, scratch left from a bigger picture, a smaller Breathe drawn first.
block("colours, shapes and layers below", 900, ["colour", "beneath", "rain", "snow", "stars", "falling", "drip", "smoke", "fire", "glow", "particles", "lean"], () => {
  const W = 48, H = 40, all = ones(W * H);
  const sky = image(W, H, (_, y) => (y < 14 ? 0xff532b1d : 0xff6f3629));
  const hill = image(W, H, (x, y) => (y > 30 ? 0xff64b738 : (x - 12) ** 2 + (y - 8) ** 2 < 6 ? 0xff75cdff : x > 24 && x < 34 && y > 18 ? 0xff533eb1 : 0));
  const nothing = image(W, H, () => 0);
  const PICK = "#ff00ff", MAGENTA = hexToPacked(PICK);
  // A picked colour is what the mode then draws in, whatever it was set to.
  const missed: string[] = [];
  for (const b of ["rain", "snow", "stars", "falling", "drip", "smoke", "fire", "glow", "particles"] as BehaviourId[]) {
    const z = zoneOf(b, b === "stars" || b === "rain" || b === "snow" ? { source: 1 } : b === "falling" ? { source: 2 } : b === "glow" ? { fade: 2 } : {});
    if (!canColour(z)) { missed.push(`${b}: can't`); continue; }
    const to = { ...z, ...withColour(z, "main", PICK) };
    const area = b === "glow" ? Uint8Array.from(hill.data, (c, i) => Number(A(c) > 0 && i < 20 * W)) : all;
    if (!usesColour(to) || colourSlots(to)[0]?.hex !== PICK) missed.push(`${b}: doesn't use it`);
    if (!frames(hill, area, to, evenly(12)).some((f) => f.includes(MAGENTA))) missed.push(`${b}: isn't drawn`);
    const extra = colourSlots(to).find((s) => s.id !== "main");
    if (!extra) continue;
    const both = { ...to, ...withColour(to, extra.id, "#00ff00") };
    if (!colourSlots(both).find((s) => s.id === extra.id)?.set || colourSlots({ ...both, ...withoutColour(both, extra.id) }).find((s) => s.id === extra.id)?.set) missed.push(`${b}: ${extra.id}`);
  }
  check("a picked colour is drawn", !missed.length, missed.join(", "));

  const doc: Doc = {
    ...singleLayer(), image: nothing, imageName: "t", nativeScale: 1, labels: new Uint8Array(W * H), fx: { 1: all.slice() }, pieces: new Uint8Array(W * H),
    zones: [zoneOf("rain", { source: 1, colours: 2, count: 200 }, { color: PICK })], settings: { loopSeconds: 2, fps: 8 },
    layers: [{ id: "sky", name: "Sky", visible: true }, { id: "hill", name: "Hill", visible: true }, { id: "fx", name: "FX", visible: true }] as Doc["layers"], activeLayer: "fx",
    others: Object.fromEntries([["sky", sky], ["hill", hill]].map(([id, img]) => [id, { image: img as PixelImage, labels: new Uint8Array(W * H), fx: {}, pieces: new Uint8Array(W * H), zones: [], selectedZoneId: null, version: 1 }])),
  } as Doc;
  const rained = renderAllFrames(doc, 1)[3], picked = artFrame(doc, 1, 3, { sync: true }).data;
  check("colours are picked from every layer, not from the effects", same(picked, flatten(doc)) && rained.includes(MAGENTA) && picked[20 * W + 28] === 0xff533eb1);
  const moon = shapeAt(doc, 1, 12, 8, 0, { sync: true }), z = doc.zones[0];
  const shaped = moon && { ...z, ...withShape(z, moon) };
  check("shapes are picked from every layer", !!moon && moon.data.includes(0xff75cdff) && shaped!.params.shape === 3 && !colourSlots(shaped!).length && withoutShape(shaped!, 0).params.shape === 0);

  // On an empty layer, effects work with what's below, in the picture and in exports.
  const off: string[] = [];
  for (const b of ["light", "relight", "shine", "sparkle", "drip"] as BehaviourId[]) {
    const whole = getBehaviour(b).params.some((p) => p.id === "whole") ? { whole: 1 } : {};
    const on: Doc = { ...doc, zones: [zoneOf(b, whole)] }, was: Doc = { ...doc, zones: [zoneOf(b, { ...whole, beneath: 0 })] };
    const shown = renderAllFrames(on, 1), plain = flatten(on);
    if (!shown.some((f) => !same(f, plain))) off.push(`${b}: does nothing`);
    if (b === "light" && renderAllFrames(was, 1).some((f) => !same(f, plain))) off.push(`${b}: an old zone changed`);
    const info = on.layers[2];
    const { art } = exportFrames(on, 1, on.settings, false, null, undefined, undefined, undefined, undefined, { info, below: belowOf(on, 1, info) });
    if (!art.every((a, f) => a.every((c, i) => (A(c) ? composite(plain[i], c, "normal") : plain[i]) === shown[f][i]))) off.push(`${b}: the export differs`);
  }
  check("effects on an empty layer read the layers below", !off.length, off.join(", "));

  // Any stack of them: the export is what plays, faded once, inside the clip, whatever is below.
  const data = (img: PixelImage, zones: Zone[] = []) => ({ image: img, labels: new Uint8Array(W * H), fx: Object.fromEntries(zones.map((z) => [z.id, all.slice()])), pieces: new Uint8Array(W * H), zones, selectedZoneId: null, version: 1 });
  const stackOf = (layers: { image: PixelImage; zones?: Zone[]; info?: object; cels?: PixelImage[] }[], settings: object = {}): Doc => {
    const last = layers.length - 1, ids = layers.map((_, i) => `l${i}`);
    return {
      ...doc, ...data(layers[last].image, layers[last].zones), settings: { loopSeconds: 2, fps: 4, ...settings }, activeLayer: ids[last],
      layers: layers.map((l, i) => ({ id: ids[i], name: ids[i], visible: true, ...l.info })),
      others: Object.fromEntries(layers.slice(0, last).map((l, i) => [ids[i], data(l.image, l.zones)])),
      ...(layers.some((l) => l.cels) ? { art: { frames: 2, ms: 250, cels: Object.fromEntries(layers.flatMap((l, i) => (l.cels ? [[ids[i], l.cels]] : []))) } } : {}),
    } as unknown as Doc;
  };
  const exported = (d: Doc) => {
    const info = d.layers.at(-1)!, i = d.layers.length - 1;
    return exportFrames(d, d.labelsVersion, d.settings, false, null, undefined, undefined, undefined, undefined, { info, below: belowOf(d, d.labelsVersion, info) }).art
      .map((a, f) => {
        const under = new Uint32Array(W * H);
        renderComposite({ ...d, ...data(nothing), layers: d.layers.map((l, k) => (k === i ? { ...l, visible: false } : l)) } as Doc, 1, f / 8, under, { sync: true });
        return under.map((c, p) => { const o = fade(a[p], opacityOf(info)); return A(o) ? composite(c, o, info.blend ?? "normal") : c; });
      });
  };
  const mixed = [zoneOf("rain", { source: 1, count: 300, colours: 2, beneath: 0 }, { color: PICK }), zoneOf("light", { whole: 1 }, { id: 2 }), zoneOf("rain", { source: 1, count: 300, colours: 2, beneath: 0 }, { id: 3, color: PICK, seed: 9 })];
  const half = Uint8Array.from(all, (_, p) => Number(p % W < W / 2)), odd: string[] = [];
  for (const [name, d] of [
    ["as it is", stackOf([{ image: sky }, { image: nothing, zones: mixed }])],
    ["faded", stackOf([{ image: sky }, { image: nothing, zones: mixed, info: { opacity: 128 } }])],
    ["blended", stackOf([{ image: sky }, { image: nothing, zones: [mixed[1]], info: { blend: "multiply" } }])],
    ["clipped", stackOf([{ image: sky }, { image: nothing, zones: mixed }], { clip: half })],
  ] as [string, Doc][]) {
    const shown = renderAllFrames(d, 1), plain = flatten(d);
    if (!shown.some((f) => !same(f, plain))) odd.push(`${name}: does nothing`);
    if (!exported(d).every((e, f) => same(e, shown[f]))) odd.push(`${name}: the export differs`);
    if (name === "clipped" && shown.some((f) => f.some((c, p) => !half[p] && c !== plain[p]))) odd.push("drawn outside the clip");
  }
  // Below them, art animated by hand that starts out empty, and art that's see-through.
  const lamp = [zoneOf("light", { whole: 1 })];
  const byHand = stackOf([{ image: nothing, cels: [nothing, sky] }, { image: nothing, zones: lamp }]), moved = renderAllFrames(byHand, 1);
  if (moved[0].some((c) => A(c)) || !moved.some((f, i) => i % 2 && !same(f, sky.data))) odd.push("art animated by hand isn't read");
  const glass = image(W, H, (_, y) => (y < 14 ? 0x80532b1d : 0x806f3629)), through = renderAllFrames(stackOf([{ image: glass }, { image: nothing, zones: lamp }]), 1);
  if (!through.some((f) => !same(f, glass.data))) odd.push("see-through art isn't lit");
  check("effects on an empty layer: exports, clip, opacity, blend, cels, see-through art", !odd.length, odd.join(", "));

  // Many such layers keep what's compiled for each.
  const many = stackOf([{ image: sky }, ...Array.from({ length: 16 }, (_, i) => ({ image: image(W, H, () => 0), zones: [zoneOf("light", { whole: 1 }, { seed: i + 1 })] }))]);
  const kept = () => layerStack(many, 1).slice(1).map((l) => compiledZones({ ...many, ...l.data, activeLayer: l.info.id } as Doc, 1, true).get(1));
  const once = kept();
  check("sixteen effect layers stay compiled", once.every(Boolean) && kept().every((c, i) => c === once[i]));

  // What's picked is what shows: solo, compare, hidden layers, layers that move.
  const bobbing = zoneOf("bob", { strength: 4 }), dot = image(W, H, (x, y) => (x >= 20 && x < 23 && y >= 20 && y < 23 ? 0xff00ffff : 0));
  const flying = { ...stackOf([{ image: sky }, { image: dot, zones: [bobbing] }]), labels: Uint8Array.from(dot.data, (c) => Number(A(c) > 0)), fx: {} } as Doc;
  const strays: string[] = [];
  const away = evenly(8).findIndex((_, f) => { const a = artFrame(flying, 1, f, { sync: true }).data; return a[21 * W + 21] !== 0xff00ffff || a[20 * W + 21] !== 0xff00ffff; });
  if (away < 0) strays.push("the dot never moves");
  else {
    const at = artFrame(flying, 1, away, { sync: true }).data.indexOf(0xff00ffff), was = [20, 22].map((y) => y * W + 21).find((p) => artFrame(flying, 1, away, { sync: true }).data[p] !== 0xff00ffff)!;
    if (shapeAt(flying, 1, at % W, Math.floor(at / W), away, { sync: true })?.w !== 3) strays.push("a moved shape isn't found where it is");
    if (shapeAt(flying, 1, was % W, Math.floor(was / W), away, { sync: true })) strays.push("a moved shape is found where it was");
    if (artFrame(flying, 1, away, { sync: true, original: true }).data[was] !== 0xff00ffff) strays.push("comparing shows the art as it is");
  }
  if (shapeAt({ ...flying, layers: flying.layers.map((l, i) => (i ? { ...l, opacity: 0 } : l)) } as Doc, 1, 21, 21, 0, { sync: true })) strays.push("a faded-out layer is picked from");
  check("shapes and colours are picked as they show", !strays.length, strays.join(", "));

  // A colour tried on compiles nothing again, and a setting with keys that needs a colour offers one.
  const tints = (["stars", "rain", "snow"] as BehaviourId[]).filter((b) => {
    const z = zoneOf(b, { source: 1 });
    return compileKey(z, 1) !== compileKey({ ...z, color: PICK, colors: { far: PICK, c2: PICK } }, 1);
  });
  const glinting = zoneOf("water", { glints: 0, glintColours: 1 });
  check("a tried colour recompiles nothing; keyed settings offer their colours", !tints.length && !canColour(glinting) && canColour({ ...glinting, keys: { glints: [{ t: 0, v: 0 }, { t: 0.5, v: 0.6 }] } }), tints.join(", "));

  // A lamp faded out doesn't hold back another; half of one is half of what it does.
  const flakes = zoneOf("snow", { source: 1, count: 300, colours: 2 }, { color: "#8090a0" });
  const lit = (...lamps: Partial<Zone>[]) => frames(sky, all, [flakes, ...lamps.map((l, i) => zoneOf("relight", { clip: 1, whole: 1, motion: 0, darkness: 3, brighten: 2, lightX: i ? 0.9 : 0.1 }, { id: i + 2, ...l }))], [0.3])[0];
  const alone = lit({}), withGone = lit({}, { opacity: 0 }), none = lit({ opacity: 0 }), some = lit({ opacity: 128 });
  check("clipped lamps count as much as their opacity", same(alone, withGone) && same(none, draw(sky, all, flakes, 0.3)) && !same(some, alone) && !same(some, none));

  // A ring on the water spreads all the way, also at the default speed.
  const pond = (splashSize: number) =>
    frames(nothing, all, zoneOf("rain", { source: 1, count: 40, land: 2, splashes: 1, splashStyle: 2, splashSize, sheets: 0, colours: 2 }), evenly(48))
      .reduce((n, f) => n + f.slice((H - 6) * W).filter((c) => A(c)).length, 0);
  check("rain: a bigger ring is bigger", pond(4) > pond(1) * 1.3, `${pond(1)} → ${pond(4)} px`);

  // A spot dragged on a big canvas lands on every pixel.
  const box = { x: "pivotX", y: "pivotY", label: "", box: { x0: 0, y0: 0, x1: 499, y1: 499 }, min: 0, max: 1 };
  check("a spot can be any pixel", Array.from({ length: 500 }, (_, v) => spotPixel(spotShare(box, v, 0, 499), 0, 499)).every((v, i) => v === i));

  // Picking: a step of its own each time, and over when its zone goes.
  const st = useStore.getState, before = { ...st() };
  st().replaceDoc({ ...doc, zones: [zoneOf("glow")] } as Doc);
  st().setTool("brush");
  st().startPick(1, "colour");
  st().updateZone(1, withColour(st().zones[0], "main", PICK), null);
  st().updateZone(1, withColour(st().zones[0], "outer", PICK), null);
  const steps = st().past.length;
  st().deleteZone(1);
  check("picks are undone one by one, and end with their zone", steps === 2 && st().tool === "brush" && st().pickingFor === null, `${steps} steps, ${st().tool}`);
  useStore.setState(before);

  // Leaning one way only leans that way: the top of a post never goes to the other side.
  const post = image(21, 24, (x, y) => (x >= 9 && x < 12 && y > 3 ? 0xff4a8bc5 : 0));
  const sides = [0, 1, 2].map((toward) => {
    let left = 0, right = 0;
    for (const f of frames(post, Uint8Array.from(post.data, (c) => Number(A(c) > 0)), zoneOf("lean", { strength: 4, toward, whole: 0 }), evenly(24))) {
      for (let y = 4; y < 8; y++) for (let x = 0; x < 21; x++) if (A(f[y * 21 + x])) left = Math.max(left, 9 - x), right = Math.max(right, x - 11);
    }
    return [left, right];
  });
  check("lean: both ways, or one", sides[0][0] > 0 && sides[0][1] > 0 && (sides[1][0] === 0) !== (sides[1][1] === 0) && (sides[2][0] === 0) !== (sides[2][1] === 0) && (sides[1][0] === 0) !== (sides[2][0] === 0), JSON.stringify(sides));
});

block("robust", 23, [], () => {
  const empty = zoneOf("water", {}, { seed: 1 });
  let drawsNothing = false;
  try { drawsNothing = same(draw(FIX.img, new Uint8Array(192), empty, 0.3), FIX.img.data); } catch { /* fails below */ }
  check("robust: an unpainted water zone compiles and draws nothing", drawsNothing);
  // A stack over a feathered Breathe, drawn after a bigger stack: the scratch they share is then larger than the picture.
  const stackOn = (base: BehaviourId, W: number, H: number, n: number) => {
    const labels = new Uint8Array(W * H);
    const art = image(W, H, (x, y) => (y >= 2 && y < H - 2 && x >= 3 && x < W - 3 ? (labels[y * W + x] = y < H / 2 ? 2 : 1, P(80 + ((x * 37) % 120), 60 + ((y * 23) % 90), 40)) : 0));
    const zs = [zoneOf(base, { depth: 3, widen: 3, feather: 1 }, { seed: 1 }), zoneOf("hanging", { strength: 4 }, { id: 2, seed: 2, on: 1 })];
    const map = new Map(zs.map((z) => [z.id, compileZone(art, labels, z, 1, undefined, z.id === 1 ? [2] : [])]));
    for (let i = 0; i < n; i++) draw(art, labels, zs, i / n, SPEED_REF, map);
  };
  let threw = "";
  try { stackOn("bob", 18, 12, 1); stackOn("breathe", 10, 8, 2); } catch (e) { threw = String(e); }
  check("robust: a stack on Breathe renders after a bigger picture", !threw, threw);
  // A Breathe zone drawn after a smaller one draws all of itself: at rest, with Gap fill Clear, it is the art.
  const art = image(16, 16, (x, y) => P(60 + (x % 7) * 20, 90, 40 + (y % 5) * 30)), rest = (rows: number) => draw(art, Uint8Array.from(art.data, (_, p) => Number(p < rows * 16)), zoneOf("breathe", { gap: 2 }, { seed: 1 }), 0);
  rest(8);
  const whole = rest(16);
  check("robust: a Breathe zone drawn after a smaller one draws all of itself", same(whole, art.data), `${whole.filter((c) => !A(c)).length} px missing`);
});

// ---- run this shard's share ------------------------------------------------------------
// A mode's blocks stay together (its code warms up once), and the heaviest
// groups go first onto the least loaded shard: every split runs every check.
const families = new Map<string, Block[]>();
for (const b of blocks) {
  const family = BEHAVIOURS.some((d) => d.id === b.about[0]) ? b.about[0] : b.name;
  families.set(family, [...(families.get(family) ?? []), b]);
}
const loads = new Array(SHARDS).fill(0), mine = new Set<Block>();
const cost = (bs: Block[]) => bs.reduce((sum, b) => sum + b.cost, 0);
for (const bs of [...families.values()].sort((x, y) => cost(y) - cost(x))) {
  const s = loads.indexOf(Math.min(...loads));
  loads[s] += cost(bs);
  if (s === SHARD) bs.forEach((b) => mine.add(b));
}
for (const b of blocks.filter((b) => mine.has(b))) {
  if (b.about.length && !b.about.some(focus)) continue;
  const t0 = performance.now();
  group = [];
  try { await b.run(); } catch (e) { group.push([`${b.name}: threw`, false, String((e as Error)?.stack ?? e)]); }
  if (TIMES) console.log(`  ${(performance.now() - t0).toFixed(0).padStart(5)} ms  ${b.name}`);
  const bad = group.filter(([, ok]) => !ok);
  if (group.length === 1) line(...group[0]);
  else if (group.length) line(`${b.name} (${group.length} checks)`, !bad.length, bad.map(([n, , info]) => `${n}${info ? `: ${info}` : ""}`).join(" | "));
}
if (swept) for (const [name, bad] of Object.values(SWEEP)) line(name, bad.length === 0, bad.join(" | "));
console.log(failed ? `\n${failed} check(s) failed` : "\nall good");
if (failed) process.exitCode = 1;

/** Decodes the encoder's global palette and LZW frames, for the round trip. */
function decodeGif(b: Uint8Array) {
  let p = 6;
  const u16 = () => (p += 2, b[p - 2] | (b[p - 1] << 8));
  const w = u16(), h = u16(), palette = new Uint32Array(1 << ((b[p] & 7) + 1));
  p += 3;
  for (let i = 0; i < palette.length; i++, p += 3) palette[i] = (0xff000000 | b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) >>> 0;
  const canvas = new Uint32Array(w * h), frames: Uint32Array[] = [], delays: number[] = [];
  const prefix = new Uint16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4096), data = new Uint8Array(b.length);
  let transparent = -1, disposal = 0;
  while (p < b.length) {
    const type = b[p++];
    if (type === 0x3b) break;
    if (type === 0x21) {
      if (b[p++] === 0xf9) {
        const f = b[++p];
        p++;
        disposal = (f >> 2) & 7;
        delays.push(u16());
        transparent = f & 1 ? b[p] : -1;
        p += 2;
      } else {
        while (b[p]) p += b[p] + 1;
        p++;
      }
      continue;
    }
    if (type !== 0x2c) throw new Error("expected a GIF image descriptor");
    const x = u16(), y = u16(), fw = u16(), fh = u16();
    p++;
    const min = b[p++];
    let bytes = 0;
    for (; b[p]; p += b[p] + 1) data.set(b.subarray(p + 1, p + 1 + b[p]), bytes), (bytes += b[p]);
    p++;
    if (disposal === 2) canvas.fill(0);
    const clear = 1 << min, end = clear + 1;
    let size = min + 1, next = end + 1, prev = -1, head = 0, bit = 0, out = 0;
    while (bit + size <= bytes * 8) {
      const code = ((data[bit >> 3] | (data[(bit >> 3) + 1] << 8) | (data[(bit >> 3) + 2] << 16)) >> (bit & 7)) & ((1 << size) - 1);
      bit += size;
      if (code === end) break;
      if (code === clear) { size = min + 1; next = end + 1; prev = -1; continue; }
      let entry = code, depth = 0;
      if (entry === next && prev >= 0) stack[depth++] = head, (entry = prev);
      else if (entry >= next) throw new Error("invalid GIF LZW code");
      while (entry >= clear) stack[depth++] = suffix[entry], (entry = prefix[entry]);
      stack[depth++] = head = entry;
      while (depth) {
        const colour = stack[--depth];
        if (colour !== transparent) canvas[(y + Math.floor(out / fw)) * w + x + (out % fw)] = palette[colour];
        out++;
      }
      if (prev >= 0 && next < 4096) {
        prefix[next] = prev;
        suffix[next++] = head;
        if (next === 1 << size && size < 12) size++;
      }
      prev = code;
    }
    if (out !== fw * fh) throw new Error("a GIF frame decoded to the wrong size");
    frames.push(canvas.slice());
  }
  return { w, h, frames, delays };
}
