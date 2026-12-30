import { create } from "zustand";
import { compileKey, compileZone, edgeDistance, seedEdgeDistance, type CompiledZone } from "./engine/compile";
import type { FromWorker, ToWorker } from "./compileWorker";
import { readsBelow as mixesBelow, setBelow } from "./engine/emitter";
import { CARRIERS, clipBase, getBehaviour, param, soloGroup, stackBases, stackRiders } from "./engine/behaviours";
import { renderFrame } from "./engine/render";
import { setLightScene } from "./engine/precip";
import type { PixelImage, Stamp, Zone } from "./engine/types";
import { frameCount } from "./engine/types";
import {
  clipTo, drawBelow, drawFrame, drawParts, flattenStill, hasSnow, insideAt, lift as liftPixel, sceneOf, sceneSockets as socketsFor, stackLayers, stillKey,
  type FrameLayer, type LayerPart, type FrameScene,
} from "./composite";
import type { FromRender, SnapshotDesc, ToRender } from "./renderWorker";
import { fxOf } from "./fx";
import { hasMotion, indexLayers, isGroup, isInside, isShown, mergedParent, opacityOf, type LayerIndex } from "./layers";
import { pickStamp } from "./engine/stars";
import { effectOnly, isOverlay, type Doc, type LayerData, type LayerInfo } from "./store";

/**
 * Compiled zones, cached per layer image and zone. A zone is re-split into
 * pieces only when its mask (version) or one of its structural params
 * changes; every other slider just changes how the existing pieces move.
 *
 * In the app, compiling runs in a worker (see `startCompileWorker`): until
 * the new result arrives a zone keeps its previous compile (or stays still),
 * then `compileTick` goes up so the picture redraws. Exporters pass `sync`
 * and always get an up-to-date result; so does everything when no worker
 * was started (tests).
 */
interface LayerCache {
  id: number;
  image: WeakRef<PixelImage>;
  /** What's shown, per zone id. */
  zones: Map<number, CompiledZone>;
  /** Keys sent to the worker and not answered yet. */
  pending: Map<number, string>;
  /** Keys the worker failed on (not asked again). */
  failed: Map<number, string>;
  /** Whether the worker has the image. */
  sent: boolean;
}

const caches = new WeakMap<PixelImage, LayerCache>();
const byId = new Map<number, LayerCache>();
let nextId = 1;

let worker: Worker | null = null;
const dropped = typeof FinalizationRegistry === "undefined" ? null : new FinalizationRegistry<number>((id) => {
  byId.delete(id);
  worker?.postMessage({ type: "drop", id } satisfies ToWorker);
});

/** Bumped whenever a compile from the worker lands. */
export const useCompileTick = create(() => ({ tick: 0 }));

/** Bumped whenever any compiled zone is added, replaced or dropped (see previewFrame). */
let compiledGen = 0;

function cacheFor(image: PixelImage): LayerCache {
  let c = caches.get(image);
  if (!c) {
    c = { id: nextId++, image: new WeakRef(image), zones: new Map(), pending: new Map(), failed: new Map(), sent: false };
    caches.set(image, c);
    byId.set(c.id, c);
    dropped?.register(image, c.id);
  }
  return c;
}

/** The behaviour part of a compile key: a previous compile of the same behaviour can stand in while waiting. */
const sameKind = (a: string, b: string) => a.slice(0, a.indexOf("|")) === b.slice(0, b.indexOf("|"));

export function startCompileWorker() {
  if (worker || typeof Worker === "undefined") return;
  worker = new Worker(new URL("./compileWorker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    const c = byId.get(m.imageId);
    const image = c?.image.deref();
    if (!c || !image || c.pending.get(m.zoneId) !== m.key) return; // stale or superseded
    c.pending.delete(m.zoneId);
    if ("error" in m) {
      console.error("Pixel Shader: zone failed to compile", m.error);
      c.failed.set(m.zoneId, m.key);
      if (c.zones.get(m.zoneId)?.key !== m.key) c.zones.delete(m.zoneId);
    } else {
      if (m.edge) seedEdgeDistance(image, m.edge);
      m.cz.edgeDist = m.edgeAny ? edgeDistance(image).dist : null;
      c.zones.set(m.zoneId, m.cz);
    }
    compiledGen++;
    useCompileTick.setState((s) => ({ tick: s.tick + 1 }));
  };
  worker.onerror = (e) => {
    // Without the worker, fall back to compiling here.
    console.error("Pixel Shader: compile worker failed", e.message);
    worker?.terminate();
    worker = null;
    for (const c of byId.values()) c.pending.clear();
    compiledGen++;
    useCompileTick.setState((s) => ({ tick: s.tick + 1 }));
  };
}

export type LayerLike = Pick<LayerData, "image" | "labels" | "fx" | "pieces" | "zones">;

export function compiledFor(layer: LayerLike, version: number, sync = false): Map<number, CompiledZone> {
  const c = cacheFor(layer.image);
  const cache = c.zones;
  const ids = new Set<number>();
  const jobs: { zone: Zone; key: string; overlay: boolean; riders: number[]; map: Uint8Array | null }[] = [];
  const bases = stackBases(layer.zones);
  for (const z of layer.zones) {
    ids.add(z.id);
    // A zone others are stacked on covers their pixels too.
    const riders = CARRIERS.has(z.behaviour) && bases.includes(z) ? stackRiders(layer.zones, z.id, bases) : [];
    const key = compileKey(z, version, riders);
    const have = cache.get(z.id);
    if (have?.key === key) continue;
    if (!worker || sync) {
      compiledGen++;
      cache.set(z.id, compileZone(layer.image, ownMap(layer, z, riders) ?? layer.labels, z, version, layer.pieces, riders));
      c.pending.delete(z.id);
      continue;
    }
    if (c.pending.get(z.id) === key || c.failed.get(z.id) === key) continue;
    // Something compiled for another behaviour can't stand in.
    if (have && !sameKind(have.key, key)) {
      cache.delete(z.id);
      compiledGen++;
    }
    c.pending.set(z.id, key);
    const map = ownMap(layer, z, riders);
    jobs.push({ zone: z, key, overlay: !!map, riders, map });
  }
  for (const id of [...cache.keys()]) if (!ids.has(id) && cache.delete(id)) compiledGen++;
  for (const id of [...c.pending.keys()]) if (!ids.has(id)) c.pending.delete(id);
  if (jobs.length && worker) {
    if (!c.sent) {
      worker.postMessage({ type: "image", id: c.id, image: layer.image } satisfies ToWorker);
      c.sent = true;
    }
    worker.postMessage({
      type: "compile",
      imageId: c.id,
      version,
      labels: jobs.some((j) => !j.overlay) ? layer.labels : null,
      // Only the masks of the zones in this batch that have one.
      fx: Object.fromEntries(jobs.filter((j) => j.map).map((j) => [j.zone.id, j.map!])),
      pieces: layer.pieces,
      jobs: jobs.map(({ map: _map, ...j }) => j),
    } satisfies ToWorker);
  }
  return cache;
}

/**
 * The map a zone with a mask of its own compiles from (null: the shared
 * one). An effect's is its mask. A moving zone painted over others keeps
 * those pixels in its mask, and may have more in the shared map: both. The
 * zones stacked on it count with all of theirs too.
 */
function ownMap(layer: LayerLike, z: Zone, riders: number[]): Uint8Array | null {
  const n = layer.labels.length;
  if (isOverlay(z.behaviour)) return fxOf(layer.fx, z.id, n);
  const own = layer.fx[z.id];
  const carried = riders.filter((r) => layer.fx[r] && !isOverlay(layer.zones.find((o) => o.id === r)!.behaviour));
  if (!own && !carried.length) return null;
  const on = new Uint8Array(256);
  for (const r of riders) on[r] = 1;
  const map = layer.labels.slice();
  for (const r of carried) {
    const m = layer.fx[r];
    for (let i = 0; i < n; i++) if (m[i] && map[i] !== z.id && !on[map[i]]) map[i] = r;
  }
  if (own) for (let i = 0; i < n; i++) if (own[i] && !on[map[i]]) map[i] = z.id;
  return map;
}

const EMPTY = new Map<number, CompiledZone>();

/** Compiled zones of the active layer, as they're drawn. */
export function compiledZones(doc: Doc, labelsVersion: number, sync = false): Map<number, CompiledZone> {
  if (!doc.image) return EMPTY;
  const split = activeSplit(doc, labelsVersion, sync);
  return split ? new Map([...split.own, ...split.over[0].compiled]) : compiledFor(doc as LayerLike, labelsVersion, sync);
}

/** The picture a zone of the active layer works on, what it's compiled from: the layer's, or what's below an empty one. */
export function pictureOf(doc: Doc, labelsVersion: number, id: number): PixelImage | null {
  const split = doc.image && activeSplit(doc, labelsVersion);
  return split && [...split.reads].some((z) => z.id === id) ? split.over[0].image : doc.image;
}

function activeSplit(doc: Doc, labelsVersion: number, sync = false) {
  const layer = doc as LayerLike;
  const info = readsBelow(layer) && doc.layers.find((l) => l.id === doc.activeLayer);
  if (!info) return null;
  const l: StackLayer = { info, data: layer, version: labelsVersion, active: true, cels: doc.art?.cels[info.id], ...(info.merged ? { inside: [] } : {}) };
  return splitOver(l, frameLayers(belowOf(doc, labelsVersion, info), { sync, original: true }), sync);
}

/**
 * Effects on an empty layer have no art of their own to work on: they take
 * what the layers below show, as if painted on it. (Each can be told not to:
 * files from before keep the way they looked.)
 */
const readsBelow = (d: LayerLike) => d.zones.some(readsIt) && isEmpty(d.image);
const readsIt = (z: Zone) => isOverlay(z.behaviour) && param(z.params, getBehaviour(z.behaviour), "beneath") === 1;

const empty = new WeakMap<PixelImage, boolean>();
function isEmpty(image: PixelImage) {
  let e = empty.get(image);
  if (e === undefined) empty.set(image, (e = image.data.every((c) => c >>> 24 === 0)));
  return e;
}

/**
 * Still pictures of what's below each empty layer, so what's compiled from
 * them holds as long as the layer does: per layer, those of the last couple
 * of things that were below it.
 */
const stills = new WeakMap<PixelImage, Map<string, { key: string; still: PixelImage }[][]>>();
const STILLS_KEPT = 2;

/** The still pictures of `art` for the empty layer `l`: one, or one per frame of art animated by hand. */
function stillsBelow(l: StackLayer, art: FrameLayer[]) {
  const { image } = l.data, { w, h } = image;
  const passes = art.reduce((n, b) => Math.max(n, b.cels?.length ?? 1), 1);
  const at = (f: number) => art.map((b) => (b.cels ? { ...b, ...b.cels[f % b.cels.length] } : b));
  let mine = stills.get(image);
  if (!mine) stills.set(image, (mine = new Map()));
  const kept = mine.get(l.info.id) ?? [];
  const all = kept.flat();
  const list: { key: string; still: PixelImage }[] = [];
  for (let f = 0; f < passes; f++) {
    const shown = at(f), key = stillKey(shown);
    list.push(list.find((s) => s.key === key) ?? all.find((s) => s.key === key) ?? { key, still: { w, h, data: flattenStill(shown, w * h) } });
  }
  const same = (k: { still: PixelImage }[]) => k.length === list.length && k.every((s, i) => s.still === list[i].still);
  mine.set(l.info.id, [list, ...kept.filter((k) => !same(k))].slice(0, STILLS_KEPT));
  return list.map((s) => s.still);
}

/** An empty layer's zones, compiled: the effects that work on the picture `below` from its still, the rest on their own. Null when it's no such layer. */
function splitOver(l: StackLayer, below: FrameLayer[], sync?: boolean) {
  if (l.cels || l.inside || !readsBelow(l.data)) return null;
  const art = below.filter((b) => !isEmpty(b.image) || b.cels?.some((c) => !isEmpty(c.image)));
  if (!art.length) return null;
  const { zones } = l.data;
  // An effect clipped to another goes with it.
  const reads = new Set(zones.filter((z, i) => readsIt(clipBase(zones, i) ?? z)));
  const reading = zones.filter((z) => reads.has(z));
  return {
    reads,
    over: stillsBelow(l, art).map((image) => ({ imageKey: cacheFor(image).id, image, compiled: compiledFor({ ...l.data, image, zones: reading }, l.version, sync) })),
    own: compiledFor({ ...l.data, zones: zones.filter((z) => !reads.has(z)) }, l.version, sync),
  };
}

/**
 * What the picture is made of, bottom first: every visible layer with its
 * data. A group animated as one layer stands in for everything inside it,
 * which it holds in `inside`; other groups only pass their visibility on to
 * their contents.
 */
export interface StackLayer {
  info: LayerInfo;
  data: LayerLike;
  version: number;
  active: boolean;
  /** Animated by hand: its picture on each frame of the art (see artFrames.ts). */
  cels?: PixelImage[];
  /** A group animated as one: the layers in it, bottom first, animated before its own zones run on the result. */
  inside?: StackLayer[];
}

export function layerStack(doc: Doc, labelsVersion: number): StackLayer[] {
  return doc.image ? stackIn(doc, labelsVersion, indexLayers(doc.layers)) : [];
}

/** What shows below a layer, in the picture or in the group animated as one that it's in. */
export function belowOf(doc: Doc, labelsVersion: number, info: LayerInfo): StackLayer[] {
  const by = indexLayers(doc.layers);
  const at = new Map(doc.layers.map((l, i) => [l.id, i]));
  return stackIn(doc, labelsVersion, by, mergedParent(by, info)?.id).filter((l) => at.get(l.info.id)! < at.get(info.id)!);
}

/** The layers `group` (undefined: the picture) is made of, shown as far as it goes. */
function stackIn(doc: Doc, labelsVersion: number, by: LayerIndex, group?: string): StackLayer[] {
  const out: StackLayer[] = [];
  for (const info of doc.layers) {
    if ((isGroup(info) && !info.merged) || !isShown(by, info, group) || mergedParent(by, info)?.id !== group) continue;
    const cels = doc.art?.cels[info.id];
    const inside = info.merged ? { inside: stackIn(doc, labelsVersion, by, info.id) } : {};
    if (info.id === doc.activeLayer) out.push({ info, data: doc as LayerLike, version: labelsVersion, active: true, cels, ...inside });
    else if (doc.others[info.id]) out.push({ info, data: doc.others[info.id], version: doc.others[info.id].version, active: false, cels, ...inside });
  }
  return out;
}

/** Every layer of the stack, those inside groups too: a group comes before its layers, so read backwards they're found first. */
export const allLayers = (stack: StackLayer[]): StackLayer[] => stack.flatMap((l) => [l, ...allLayers(l.inside ?? [])]);

/**
 * A group animated as one, for exports: the layers in it as they're drawn
 * (see StackLayer.inside), whether or not the group itself is shown.
 */
export const insideOf = (doc: Doc, labelsVersion: number, group: LayerInfo) =>
  group.merged ? stackIn(doc, labelsVersion, indexLayers(doc.layers), group.id) : undefined;

/**
 * What's shown under a layer, for exports, which draw each layer on its own:
 * its particles fade into it and its effects blend with it. Undefined when
 * nothing in the layer reads it, or it's the bottom one.
 */
export function underOf(doc: Doc, labelsVersion: number, info: LayerInfo, data: LayerLike, inside?: StackLayer[]): StackLayer[] | undefined {
  const reads = (l: Pick<StackLayer, "data" | "inside">): boolean => l.data.zones.some(mixesBelow) || !!l.inside?.some(reads);
  if (!reads({ data, inside })) return undefined;
  const by = indexLayers(doc.layers);
  // Bottom first, a group after what's in it, which isn't under it.
  const layers = doc.layers.slice(0, doc.layers.indexOf(info)).filter((l) => !isInside(by, l, info.id));
  const under = layerStack({ ...doc, layers }, labelsVersion);
  return under.length ? under : undefined;
}

/** Whether a layer, or one inside it, has something to animate. */
export const moves = (l: StackLayer): boolean => hasMotion(l.data) || !!l.inside?.some(moves);

export interface CompositeOptions {
  /** Show the untouched art (compare). */
  original?: boolean;
  /** Animate only this zone of the active layer; everything else is static. */
  solo?: number | null;
  /** Compile what's out of date right here instead of waiting for the worker (exports). */
  sync?: boolean;
}

/**
 * Frames already drawn, kept while nothing they're made from changes: a loop
 * that plays on untouched is drawn once, then only copied, and the timeline's
 * motion pass and the stage share what either drew. Everything a frame
 * depends on is in the key (rendering is a pure function of it), so a cached
 * frame is exactly what renderComposite would draw.
 */
interface Drawn {
  key: unknown[];
  frames: Map<number, Uint32Array>;
  /** When the workers were first asked for it. */
  asked?: number;
}
/** The two most recent keys (the stage soloing a zone while the motion pass draws them all). */
let drawn: Drawn[] = [];
/** Enough for every frame of big pictures, twice over; past it frames are drawn as before. */
const DRAWN_BYTES = 192 * 1024 * 1024;
/** Where a cache key holds the frames in the loop. */
const KEY_FRAMES = 8;

/** The cache entry for frames drawn from what `doc` is now. */
function entryFor(doc: Doc, labelsVersion: number, n: number, size: number, opts: CompositeOptions) {
  const key = [doc.image, doc.zones, labelsVersion, doc.settings, doc.layers, doc.others, !!opts.original, opts.solo ?? null, n, size, doc.art, compiledGen];
  const same = (k: unknown[]) => k.length === key.length && k.every((v, i) => v === key[i]);
  let entry = drawn.find((d) => same(d.key));
  if (!entry) {
    entry = { key, frames: new Map() };
    drawn = [entry, ...drawn.filter((d) => d.key[0] === doc.image && d.key[key.length - 1] === compiledGen)].slice(0, 2);
    // Nothing holds on to the frames of an entry that's gone.
    if (stageEntry && !drawn.includes(stageEntry)) stageEntry = null;
    targets = targets.filter((t) => t.alive());
  }
  return entry;
}

/** The entry the stage is playing, once its loop was let into the cache: room stays set aside for all of it. */
let stageEntry: Drawn | null = null;

/** Bytes set aside for frames of the stage's loop still to come (none for the stage's own). */
function setAside(entry: Drawn, bytes: number) {
  if (!stageEntry || stageEntry === entry || !drawn.includes(stageEntry)) return 0;
  return Math.max(0, (stageEntry.key[KEY_FRAMES] as number) - stageEntry.frames.size) * bytes;
}

/** Whether one more frame of `bytes` fits in the cache for `entry`. */
function hasRoom(entry: Drawn, bytes: number) {
  const held = drawn.reduce((t, d) => t + d.frames.size, 0) * bytes;
  return held + bytes + setAside(entry, bytes) <= DRAWN_BYTES;
}

/**
 * One frame of the loop, renderComposite at frame / n, from the cache when it can.
 * With `wait`, a frame the render workers are bringing isn't drawn here too:
 * it returns false and `out` is left as it was.
 */
export function previewFrame(doc: Doc, labelsVersion: number, frame: number, n: number, out: Uint32Array, opts: CompositeOptions & { wait?: boolean } = {}) {
  const entry = entryFor(doc, labelsVersion, n, out.length, opts);
  const hit = entry.frames.get(frame);
  if (hit) {
    out.set(hit);
    return true;
  }
  if (opts.wait && coming(entry, frame)) return false;
  const gen = entry.key[entry.key.length - 1];
  renderComposite(doc, labelsVersion, frame / n, out, opts);
  // Drawing it may have changed what's compiled (compiling right here, or
  // dropping a zone that changed behaviour): then it isn't kept.
  if (gen === compiledGen && hasRoom(entry, out.byteLength)) entry.frames.set(frame, out.slice());
  return true;
}

/** Whether a zone is still compiling: the compile gets the cores, and frames drawn now would be thrown away when it lands. */
function compiling() {
  for (const c of byId.values()) if (c.pending.size && c.image.deref()) return true;
  return false;
}

/** Whether the render workers are drawing, or will draw, this frame of `entry` (an export has them to itself). */
function coming(entry: Drawn, frame: number) {
  if (compiling()) return false;
  const exporting = targets.some((t) => !t.entry && t.alive());
  // Not before a first frame has come back: a worker's first is by far its slowest.
  return targets.some((t) => t.entry === entry && t.landed && t.alive() && (t.inflight.has(frame) || (!exporting && !t.failed.has(frame) && pool.some((s) => !s.feed && s.snap === t.snap.id))));
}

/**
 * While the frame at the playhead is on its way from the workers: the newest
 * frame of the loop drawn since `shown`, copied to `out`. Returns which one,
 * or -1, so a loop the workers are catching up on keeps moving.
 */
export function latestDrawn(doc: Doc, labelsVersion: number, frame: number, shown: number, n: number, out: Uint32Array, opts: CompositeOptions = {}) {
  if (frame === shown) return -1;
  const { frames } = entryFor(doc, labelsVersion, n, out.length, opts);
  for (let k = 1; k < n; k++) {
    const f = (frame - k + n) % n;
    if (f === shown) break;
    const hit = frames.get(f);
    if (!hit) continue;
    out.set(hit);
    return f;
  }
  return -1;
}

// ---- render workers ---------------------------------------------------------
// Frames are a pure function of what they're drawn from, so workers draw
// the rest of the loop in parallel, ahead of the playhead, into the same
// cache: after an edit the loop is ready sooner and the page stays free.
// Exports spread their frames over them too.

interface Snapshot {
  id: number;
  desc: SnapshotDesc;
  /** Every item it uses, itself included. */
  ids: number[];
  /** Items by number, to send to a worker that doesn't have them yet. */
  values: Map<number, unknown>;
  /** The items in the groups they're sent in: a layer's together (they share its edge map). */
  batches: number[][];
  image: PixelImage;
}

/** Frames to draw from one snapshot. */
interface Target {
  snap: Snapshot;
  n: number;
  size: number;
  /** Where to start looking for frames still to draw (the playhead's next). */
  start: number;
  /** The preview cache entry it fills, if any. */
  entry: Drawn | null;
  have: (f: number) => boolean;
  put: (f: number, pixels: Uint32Array) => void;
  /** Still wanted. */
  alive: () => boolean;
  inflight: Set<number>;
  /** A worker has brought back a frame. */
  landed: boolean;
  /** Frames a worker failed on: drawn on the page instead. */
  failed: Set<number>;
  done?: () => void;
}

interface Slot {
  worker: Worker;
  has: Set<number>;
  snap: number;
  job: { id: number; target: Target; frame: number; at: number } | null;
  /** A snapshot on its way to it, a batch at a time. */
  feed: { snap: Snapshot; next: number } | null;
  /** The picture it was last sent. */
  image: PixelImage | null;
  /** To start afresh once its frame is done. */
  retire: boolean;
}

let pool: Slot[] = [];
/** How long a worker has been taking per frame, lately. */
let frameMs = 0;
let targets: Target[] = [];
let nextJob = 1;
let nextItem = 1;
const itemIds = new WeakMap<object, number>();
const itemOf = (o: object) => {
  let id = itemIds.get(o);
  if (!id) itemIds.set(o, (id = nextItem++));
  return id;
};

/** Starts the render workers: one per core but the page's, eight at most. */
export function startRenderPool() {
  if (pool.length || typeof Worker === "undefined") return;
  const cores = typeof navigator !== "undefined" && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const count = Math.max(1, Math.min(8, cores - 1));
  for (let i = 0; i < count; i++) {
    const worker = newWorker();
    if (!worker) return;
    const slot: Slot = { worker, has: new Set(), snap: 0, job: null, feed: null, image: null, retire: false };
    listen(slot);
    pool.push(slot);
  }
}

function newWorker() {
  try {
    return new Worker(new URL("./renderWorker.ts", import.meta.url), { type: "module" });
  } catch (err) {
    // Without workers, the page draws every frame itself, as before.
    console.error("Pixel Shader: render workers unavailable", err);
    return null;
  }
}

function listen(slot: Slot) {
  const { worker } = slot;
  worker.onmessage = (e: MessageEvent<FromRender>) => {
    const job = slot.job;
    slot.job = null;
    if (slot.retire) renew(slot);
    if (!job || job.id !== e.data.job) {
      if (job) job.target.inflight.delete(job.frame);
      return pump();
    }
    const { target, frame } = job;
    target.inflight.delete(frame);
    if ("error" in e.data) {
      console.error("Pixel Shader: a render worker failed on a frame", e.data.error);
      target.failed.add(frame);
    } else {
      target.landed = true;
      const took = performance.now() - job.at;
      frameMs = frameMs ? frameMs * 0.7 + took * 0.3 : took;
      if (target.alive() && !target.have(frame)) target.put(frame, e.data.pixels);
    }
    finish(target);
    pump();
  };
  worker.onerror = (e) => dropSlot(slot, e.message);
  worker.onmessageerror = () => dropSlot(slot, "a frame couldn't be read");
}

/** A new worker in the slot: all the old one held, down to its scratch buffers, is gone. */
function renew(slot: Slot) {
  slot.retire = false;
  slot.worker.terminate();
  const worker = newWorker();
  if (!worker) return dropSlot(slot, "no new worker");
  Object.assign(slot, { worker, has: new Set(), snap: 0, feed: null, image: null });
  listen(slot);
}

const CLEAR_MS = 3000;
let clearTimer: ReturnType<typeof setTimeout> | null = null;
let clearKeep: PixelImage | undefined;

/** Clears the workers if they're still idle in a moment: flicking through tabs doesn't cost them their warm start. */
function clearWorkersSoon(keep?: PixelImage) {
  clearKeep = keep;
  clearTimer ??= setTimeout(() => {
    clearTimer = null;
    const kept = clearKeep;
    clearKeep = undefined;
    if (!targets.some((t) => t.alive())) clearWorkers(kept);
  }, CLEAR_MS);
}

/** Lets go of what the workers hold, of any picture but `keep`. */
function clearWorkers(keep?: PixelImage) {
  for (const slot of [...pool]) {
    if (!slot.image || slot.image === keep) continue;
    if (slot.job) slot.retire = true;
    else renew(slot);
  }
}

/** A worker that failed is let go; the others (or the page) draw its frame. */
function dropSlot(slot: Slot, why: unknown) {
  if (!pool.includes(slot)) return;
  console.error("Pixel Shader: render worker failed", why);
  slot.worker.terminate();
  pool = pool.filter((s) => s !== slot);
  const job = slot.job;
  slot.job = null;
  if (job) {
    job.target.inflight.delete(job.frame);
    job.target.failed.add(job.frame);
  }
  // With no workers left, whatever waits on them finishes on the page.
  for (const t of targets) finish(t);
  pump();
}

/** The frames of `doc` as `previewFrame` would draw them, as items for the workers; null if what's compiled changed while gathering them. */
function snapshotOf(doc: Doc, labelsVersion: number, opts: CompositeOptions): Snapshot | null {
  const gen = compiledGen;
  const stack = layerStack(doc, labelsVersion);
  const scene = frameScene(doc.settings);
  socketsFor(scene);
  const layers = frameLayers(stack, opts);
  if (!opts.sync && gen !== compiledGen) return null;
  const values = new Map<number, unknown>();
  const add = (o: object) => {
    const id = itemOf(o);
    values.set(id, o);
    return id;
  };
  type LayerDesc = SnapshotDesc["layers"][number];
  const celOf = (c: Pick<FrameLayer, "imageKey" | "image" | "compiled">) => ({
    imageKey: c.imageKey, image: add(c.image), compiled: [...c.compiled].map(([id, z]) => [id, add(z)] as [number, number]),
  });
  const descOf = (l: FrameLayer): LayerDesc => ({
    imageKey: l.imageKey, image: add(l.image), zones: add(l.zones),
    compiled: [...l.compiled].map(([id, c]) => [id, add(c)]),
    opacity: l.opacity, blend: l.blend, snow: l.snow,
    ...(l.cels ? { cels: l.cels.map(celOf) } : {}),
    ...(l.parts ? {
      parts: l.parts.map((p) => ({ ...celOf(p), zones: add(p.zones), over: p.over, ...(p.cels ? { cels: p.cels.map(celOf) } : {}) })),
    } : {}),
    ...(l.inside ? { inside: l.inside.map(descOf) } : {}),
  });
  const desc: SnapshotDesc = { layers: layers.map(descOf), scene: add(scene), original: !!opts.original };
  const id = nextItem++;
  values.set(id, desc);
  const every = (ls: LayerDesc[]): LayerDesc[] => ls.flatMap((l) => [l, ...every(l.inside ?? [])]);
  const itemsOf = (c: { image: number; compiled: [number, number][] }) => [c.image, ...c.compiled.map(([, z]) => z)];
  const batches = every(desc.layers).flatMap((l) => [
    [l.zones, ...itemsOf(l), ...(l.cels ?? []).flatMap(itemsOf)],
    ...(l.parts ?? []).map((p) => [p.zones, ...itemsOf(p), ...(p.cels ?? []).flatMap(itemsOf)]),
  ]);
  batches.push([desc.scene, id]);
  return { id, desc, ids: [...values.keys()], values, batches, image: doc.image! };
}

function finish(t: Target) {
  if (!t.done || t.inflight.size) return;
  // With no workers left, what's still to draw is drawn on the page.
  if (pool.length) for (let f = 0; f < t.n; f++) if (!t.have(f) && !t.failed.has(f)) return;
  const done = t.done;
  t.done = undefined;
  done();
}

let feedTimer: ReturnType<typeof setTimeout> | null = null;
const feedLater = () => {
  if (feedTimer === null && pool.some((s) => s.feed)) feedTimer = setTimeout(feedStep, 0);
};

/** How long one task may spend copying to the workers; longer while none has brought back a frame yet. */
const FEED_MS = 32;
const FIRST_FEED_MS = 100;

/**
 * Sends snapshots on their way. Copying a picture and its compiled zones
 * takes the page a while, so it's a few batches per task, one worker after
 * the other: the page keeps drawing in between.
 */
function feedStep() {
  feedTimer = null;
  const start = performance.now();
  const budget = targets.some((t) => t.landed) ? FEED_MS : FIRST_FEED_MS;
  do {
    const slot = pool.find((s) => s.feed);
    if (!slot) return;
    feedNext(slot);
  } while (performance.now() - start < budget);
  feedLater();
}

function feedNext(slot: Slot) {
  const feed = slot.feed!;
  const { snap } = feed;
  const waiting = compiling();
  if (!targets.some((t) => t.snap === snap && t.alive() && !(t.entry && waiting))) {
    slot.feed = null;
    return pump();
  }
  try {
    while (feed.next < snap.batches.length) {
      const items = snap.batches[feed.next++].filter((id) => !slot.has.has(id)).map((id): [number, unknown] => [id, snap.values.get(id)]);
      if (!items.length) continue;
      slot.worker.postMessage({ type: "put", items } satisfies ToRender);
      for (const [id] of items) slot.has.add(id);
      return;
    }
    // All there: what the snapshot doesn't use goes, on both sides.
    slot.worker.postMessage({ type: "put", items: [], keep: snap.ids } satisfies ToRender);
  } catch (err) {
    // Something it's drawn from couldn't be sent: this worker is done.
    return dropSlot(slot, err);
  }
  slot.has = new Set(snap.ids);
  slot.snap = snap.id;
  slot.feed = null;
  pump();
}

/** Hands each idle worker the next frame still to draw. */
function pump() {
  targets = targets.filter((t) => t.alive());
  const waiting = compiling();
  for (const slot of pool) {
    if (slot.job || slot.feed) continue;
    let picked: { t: Target; f: number } | null = null;
    for (const t of targets) {
      if (t.entry && waiting) continue;
      // A worker that still has to be sent the snapshot only is if there's
      // a frame left for it after those already on their way to it.
      let claimed = t.snap.ids.every((id) => slot.has.has(id)) ? 0 : pool.filter((s) => s.feed?.snap === t.snap).length;
      for (let k = 0; k < t.n && !picked; k++) {
        const f = (t.start + k) % t.n;
        if (t.have(f) || t.inflight.has(f) || t.failed.has(f)) continue;
        if (claimed-- <= 0) picked = { t, f };
      }
      if (picked) break;
    }
    if (!picked) continue;
    const { t, f } = picked;
    const { snap } = t;
    slot.image = snap.image;
    if (snap.ids.some((id) => !slot.has.has(id))) {
      slot.feed = { snap, next: 0 };
      feedLater();
      continue;
    }
    let keep: number[] | null = null;
    if (slot.snap !== snap.id) {
      // A new snapshot: what it doesn't use is dropped on both sides.
      keep = snap.ids;
      const ids = new Set(snap.ids);
      for (const id of [...slot.has]) if (!ids.has(id)) slot.has.delete(id);
      slot.snap = snap.id;
    }
    const job = { id: nextJob++, target: t, frame: f, at: performance.now() };
    slot.job = job;
    t.inflight.add(f);
    try {
      slot.worker.postMessage({ type: "frame", job: job.id, snap: snap.id, ph: f / t.n, size: t.size, keep } satisfies ToRender);
    } catch (err) {
      dropSlot(slot, err);
      return;
    }
  }
  // Nothing left to draw: what's held of another picture can go.
  if (!targets.length && pool.some((s) => s.image && s.image !== stageImage)) clearWorkersSoon(stageImage);
}

/** The picture is closed: the frames kept for it go, here and in the workers. */
export function releaseFrames() {
  drawn = [];
  stageEntry = null;
  targets = targets.filter((t) => !t.entry);
  stopSettling();
  stageImage = clearKeep = undefined;
  clearWorkers();
  pump();
}

function stopSettling() {
  if (settling) clearTimeout(settling.timer);
  settling = null;
}

/** The picture on the stage, what the workers are worth keeping for. */
let stageImage: PixelImage | undefined;

/** How long what's on the stage must hold before the workers are sent it: a slider being dragged or tabs flicked through never gets that far. */
const SETTLE_MS = 250;
let settling: { entry: Drawn; timer: ReturnType<typeof setTimeout>; again: () => void } | null = null;

/**
 * Has the render workers draw the frames of the loop the cache doesn't
 * have yet, from the one after `frame` on (the order playback needs them).
 * Called by whatever shows frames, after drawing its own.
 */
export function drawAhead(
  doc: Doc, labelsVersion: number, frame: number, n: number, size: number,
  opts: CompositeOptions & {
    /** Make room by dropping the other cache entry's frames (the stage, whose loop is the one playing). */
    evict?: boolean;
    /** The playhead is moving: frames are drawn for where it will be when they land. */
    playing?: boolean;
  } = {},
) {
  if (!pool.length || opts.original || !doc.image || compiling()) return;
  // Nothing for the workers on this picture: what they hold of it or another can go.
  if (opts.evict) stageImage = doc.image;
  const noWork = () => {
    if (!opts.evict) return;
    targets = targets.filter((t) => !t.entry);
    stopSettling();
    clearWorkersSoon();
  };
  const entry = entryFor(doc, labelsVersion, n, size, opts);
  const existing = targets.find((t) => t.entry === entry);
  if (!existing && entry.frames.size >= n) {
    if (opts.evict) {
      stopSettling();
      clearWorkersSoon(doc.image);
    }
    return;
  }
  // Only when the whole loop fits in the cache, next to what the other entry holds.
  const bytes = size * 4, loop = n * bytes;
  if (loop > DRAWN_BYTES) return noWork();
  if (!existing) {
    // With nothing animated on the layers drawn, every frame is the same.
    const animates = (l: FrameLayer): boolean => l.zones.some((z) => z.visible) || !!l.inside?.some(animates);
    if (!frameLayers(layerStack(doc, labelsVersion), opts).some(animates)) return noWork();
    entry.asked ??= performance.now();
    if (performance.now() - entry.asked < SETTLE_MS) {
      // What the stage showed before isn't worth drawing any more.
      if (opts.evict) targets = targets.filter((t) => !t.entry || t.entry === entry);
      const again = () => drawAhead(doc, labelsVersion, frame, n, size, opts);
      if (settling?.entry === entry) {
        // The stage's call, which makes room for its loop, wins over the timeline's.
        if (opts.evict) settling.again = again;
      } else {
        if (settling) clearTimeout(settling.timer);
        const timer = setTimeout(() => {
          const s = settling;
          settling = null;
          if (s && drawn.includes(s.entry) && s.entry.key[s.entry.key.length - 1] === compiledGen) s.again();
        }, SETTLE_MS);
        settling = { entry, timer, again };
      }
      return;
    }
  }
  const others = drawn.reduce((t, d) => t + (d === entry ? 0 : d.frames.size * bytes), 0);
  const over = others + loop + (opts.evict ? 0 : setAside(entry, bytes)) - DRAWN_BYTES;
  if (over > 0 && !opts.evict && !existing) return;
  const snap = existing ? existing.snap : snapshotOf(doc, labelsVersion, opts);
  if (!snap || !drawn.includes(entry)) return;
  if (over > 0 && opts.evict) {
    // Only as many of the other loop's frames as this one needs room for,
    // and nothing draws that one back in meanwhile.
    targets = targets.filter((x) => !x.entry || x.entry === entry);
    let drop = Math.ceil(over / bytes);
    for (const d of drawn) {
      if (d === entry) continue;
      for (const f of d.frames.keys()) {
        if (drop-- <= 0) break;
        d.frames.delete(f);
      }
    }
  }
  if (opts.evict) stageEntry = entry;
  const lead = opts.playing ? Math.min(n >> 2, Math.round((frameMs / 1000) * doc.settings.fps)) : 0;
  const start = (frame + 1 + lead) % n;
  /** Exports first, then the stage's loop, then the other; at most the two cache entries. */
  const rank = (t: Target) => {
    const exports = targets.filter((x) => !x.entry);
    const rest = targets.filter((x) => x.entry && x !== t);
    targets = [...exports, ...(opts.evict ? [t, ...rest] : [...rest, t])].slice(0, exports.length + 2);
  };
  if (existing) {
    existing.start = start;
    if (opts.evict) rank(existing);
    return pump();
  }
  const gen = entry.key[entry.key.length - 1];
  // Once the cache is full, frames drawn ahead would only be thrown away.
  let full = false;
  const t: Target = {
    snap, n, size, start, entry,
    have: (f) => entry.frames.has(f),
    put: (f, px) => {
      if (hasRoom(entry, px.byteLength)) entry.frames.set(f, px);
      else full = true;
    },
    alive: () => !full && drawn.includes(entry) && gen === compiledGen && entry.frames.size < n,
    inflight: new Set(), landed: false, failed: new Set(),
  };
  rank(t);
  pump();
}

/**
 * Render one frame of the whole document: every visible layer is animated on
 * its own and the results are stacked, bottom first. What a moving piece
 * uncovers on an upper layer is simply the layer below. A layer's blend mode
 * applies to its animated result.
 */
export function renderComposite(doc: Doc, labelsVersion: number, ph: number, out: Uint32Array, opts: CompositeOptions = {}) {
  const stack = layerStack(doc, labelsVersion);
  const scene = frameScene(doc.settings);
  socketsFor(scene);
  drawFrame(frameLayers(stack, opts), scene, ph, out, !!opts.original);
}

/** The picture on a frame without the effects drawn over it: what colours are picked from, on any layer. */
export function artFrame(doc: Doc, labelsVersion: number, frame: number, opts: CompositeOptions = {}): PixelImage {
  const { w, h } = doc.image!;
  const data = new Uint32Array(w * h);
  renderComposite(bare(doc), labelsVersion, frame / frameCount(doc.settings), data, { ...opts, original: opts.original || !artMoves(doc) });
  return { w, h, data };
}

/** The document with the effects drawn over its art hidden (not left out: what's compiled for them stays). */
function bare(doc: Doc): Doc {
  const hide = (zones: Zone[]) => zones.map((z) => (isOverlay(z.behaviour) ? { ...z, visible: false } : z));
  const others: Doc["others"] = {};
  for (const [id, d] of Object.entries(doc.others)) others[id] = { ...d, zones: hide(d.zones) };
  return { ...doc, zones: hide(doc.zones), others };
}

/** Whether the art under the effects differs from frame to frame. */
export const artMoves = (doc: Doc) =>
  !!doc.art || [doc.zones, ...Object.values(doc.others).map((d) => d.zones)].some((zones) => zones.some((z) => z.visible && !isOverlay(z.behaviour)));

/** A small shape at (x, y) in the art as it shows on a frame: on the topmost layer with something there, or else in the picture as a whole. */
export function shapeAt(doc: Doc, labelsVersion: number, x: number, y: number, frame: number, opts: CompositeOptions = {}): Stamp | null {
  const { w, h } = doc.image!;
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const still = opts.original || !artMoves(doc);
  const scene = frameScene(doc.settings), ph = frame / frameCount(doc.settings), one = new Uint32Array(w * h);
  /** The topmost layer's picture with something there. */
  const topOf = (stack: StackLayer[]): PixelImage | null => {
    for (const l of [...stack].reverse()) {
      if (opacityOf(l.info) === 0) continue;
      // What's in a group is seen as it is, unless the group moves it.
      const own = l.inside && (still || !l.data.zones.some((z) => z.visible && !isOverlay(z.behaviour))) ? topOf(l.inside) : null;
      if (own) return own;
      drawFrame([{ ...frameLayer(l, [], { ...opts, original: still }), opacity: 255, blend: "normal" }], scene, ph, one, still);
      if (one[y * w + x] >>> 24) return { w, h, data: one };
    }
    return null;
  };
  const top = topOf(layerStack(bare(doc), labelsVersion));
  return (top && pickStamp(top, x, y)) || pickStamp(artFrame(doc, labelsVersion, frame, opts), x, y);
}

/** What a frame needs from the scene settings. */
const scenes = new WeakMap<Doc["settings"], FrameScene>();
function frameScene(settings: Doc["settings"]): FrameScene {
  let s = scenes.get(settings);
  if (!s) scenes.set(settings, (s = { loopSeconds: settings.loopSeconds, clip: settings.clip, signals: settings.signals, frames: frameCount(settings) }));
  return s;
}

/** The stack, ready to draw: each layer's zones (soloing keeps a few) and their compiles. */
function frameLayers(stack: StackLayer[], opts: CompositeOptions): FrameLayer[] {
  const out: FrameLayer[] = [];
  for (const l of stack) out.push(frameLayer(l, out, opts));
  return out;
}

/** One layer, ready to draw on the ones `below`: an empty one whose effects work on those, in parts. */
function frameLayer(l: StackLayer, below: FrameLayer[], opts: CompositeOptions): FrameLayer {
    let zones: Zone[] = [];
    let compiled = EMPTY;
    const split = opts.original ? null : splitOver(l, below, opts.sync);
    if (!opts.original) {
      const solo = opts.solo ?? null;
      // Soloing keeps a clipped effect with the zone it clips onto, and a
      // stacked zone with the zones it's stacked on.
      const group = solo === null || !l.active ? null : soloGroup(l.data.zones, solo);
      zones = solo === null ? l.data.zones : group ? l.data.zones.filter((z) => group.has(z.id)) : [];
      compiled = split ? split.own : compiledFor(l.data, l.version, opts.sync);
    }
    // Each frame of art animated by hand is compiled as a picture of its own (the same picture, once).
    const cels = l.cels?.map((image) => ({
      imageKey: cacheFor(image).id, image,
      compiled: opts.original ? EMPTY : image === l.data.image ? compiled : compiledFor({ ...l.data, image }, l.version, opts.sync),
    }));
    const layer: FrameLayer = {
      imageKey: cacheFor(l.data.image).id, image: l.data.image, zones, compiled,
      opacity: opacityOf(l.info), blend: l.info.blend ?? "normal", snow: snowy(l),
      ...(cels ? { cels } : {}),
      ...(l.inside ? { inside: frameLayers(l.inside, opts) } : {}),
    };
    if (!split) return layer;
    // Its zones in order, each run of a kind drawn together.
    const parts: LayerPart[] = [];
    let run: Zone[] = [];
    zones.forEach((z, i) => {
      run.push(z);
      const over = split.reads.has(z);
      if (i + 1 < zones.length && split.reads.has(zones[i + 1]) === over) return;
      if (!run.some((r) => r.visible)) {
        run = [];
        return;
      }
      parts.push(over
        ? { ...split.over[0], zones: run, over, ...(split.over.length > 1 ? { cels: split.over } : {}) }
        : { imageKey: layer.imageKey, image: layer.image, compiled, zones: run, over });
      run = [];
    });
    return { ...layer, parts };
}

const snowy = (l: StackLayer): boolean => hasSnow(l.data.zones) || !!l.inside?.some(snowy);

/** The flattened art lit snow reads its light from, for exports that render layer by layer. */
export function lightScene(doc: Doc, labelsVersion = 0) {
  if (!doc.image) return null;
  const layers = layerStack(doc, labelsVersion).map((l) => ({
    imageKey: cacheFor(l.data.image).id, image: l.data.image, snow: snowy(l),
    opacity: opacityOf(l.info), blend: l.info.blend ?? "normal",
  }));
  return sceneOf(layers, doc.image.w * doc.image.h);
}

/** The untouched art of all visible layers, flattened. */
export function flatten(doc: Doc): Uint32Array {
  const out = new Uint32Array(doc.image ? doc.image.w * doc.image.h : 0);
  if (doc.image) renderComposite(doc, 0, 0, out, { original: true });
  return out;
}

/** Render every frame of the loop at 1× (used by all exporters). */
export function renderAllFrames(doc: Doc, labelsVersion: number): Uint32Array[] {
  const img = doc.image!;
  const n = frameCount(doc.settings);
  const frames: Uint32Array[] = [];
  for (let i = 0; i < n; i++) {
    const out = new Uint32Array(img.w * img.h);
    renderComposite(doc, labelsVersion, i / n, out, { sync: true });
    frames.push(out);
  }
  return frames;
}

/**
 * The same frames, handing the page back between them so an export can show
 * how far it is.
 */
export async function renderFramesWithProgress(doc: Doc, labelsVersion: number, onFrame: (done: number, total: number) => void): Promise<Uint32Array[]> {
  const img = doc.image!;
  const n = frameCount(doc.settings);
  const snap = pool.length ? snapshotOf(doc, labelsVersion, { sync: true }) : null;
  if (snap) {
    // The stage has often drawn this very loop already: then it's copied (the cache keeps its own).
    // Looked up after the snapshot, which compiles what's out of date: frames drawn before that no longer match.
    const { frames: ready } = entryFor(doc, labelsVersion, n, img.w * img.h, {});
    if (ready.size === n) {
      onFrame(n, n);
      return Array.from({ length: n }, (_, f) => ready.get(f)!.slice());
    }
    // Spread over the render workers; any they couldn't draw is drawn here.
    const got: (Uint32Array | undefined)[] = new Array(n);
    let count = 0, over = false;
    onFrame(0, n);
    await new Promise<void>((resolve) => {
      const t: Target = {
        snap, n, size: img.w * img.h, start: 0, entry: null,
        have: (f) => got[f] !== undefined,
        put: (f, px) => { got[f] = px; onFrame(++count, n); },
        alive: () => !over,
        inflight: new Set(), landed: false, failed: new Set(),
        // The stage may have gone meanwhile: nothing then needs what the workers were sent.
        done: () => { over = true; resolve(); clearWorkersSoon(stageImage); },
      };
      targets = [t, ...targets];
      pump();
      finish(t);
    });
    const frames: Uint32Array[] = [];
    for (let i = 0; i < n; i++) {
      let out = got[i];
      if (!out) {
        await new Promise((r) => setTimeout(r));
        out = new Uint32Array(img.w * img.h);
        renderComposite(doc, labelsVersion, i / n, out, { sync: true });
      }
      frames.push(out);
    }
    onFrame(n, n);
    return frames;
  }
  const frames: Uint32Array[] = [];
  for (let i = 0; i < n; i++) {
    onFrame(i, n);
    await new Promise((r) => setTimeout(r));
    const out = new Uint32Array(img.w * img.h);
    renderComposite(doc, labelsVersion, i / n, out, { sync: true });
    frames.push(out);
  }
  onFrame(n, n);
  return frames;
}

/** Points the node engine at the scene: its signals, frame count and loop length. */
export function sceneSockets(settings: Doc["settings"]) {
  socketsFor(frameScene(settings));
}

/** Light, colour and particle effects: an Aseprite export puts them on a layer of their own. */
export const onFxLayer = (z: Zone) => effectOnly(z.behaviour);

/**
 * One layer's loop for an Aseprite export, with its effects lifted off:
 * `art` is the layer moving without them and `fx` only the pixels they
 * change, so `fx` drawn over `art` (normal, full opacity) is exactly the
 * full render, and hiding `fx` shows the plain art. A pixel an effect left
 * see-through can't be put back that way and stays in `art`. `fx` is null
 * when there are no effects to lift, or `lift` is off (a layer whose blend
 * mode would mix the two differently).
 */
export function exportFrames(
  d: LayerLike, version: number, settings: Doc["settings"], lift = true,
  /** The flattened picture lit snow reads its light from (lightScene). */
  scene: Uint32Array | null = null,
  /**
   * Art animated by hand: its picture on each frame. With `lift`, `art` is
   * that drawing exactly, always; what an effect changes goes in `fx` or,
   * where it leaves a pixel see-through, nowhere.
   */
  cels?: PixelImage[],
  /** A group animated as one: its layers (insideOf), animated under its own zones. */
  inside?: StackLayer[],
  /**
   * Takes each frame as it's drawn, so a long loop is never in memory all at
   * once: both pictures are good for the length of the call. `art` and `fx`
   * then come back empty (`fx` still null when nothing was lifted).
   */
  each?: (f: number, art: Uint32Array, fx: Uint32Array | null) => void,
  /** The layers under this one (underOf). */
  under?: StackLayer[],
  /** The layer in the picture with what shows below it (belowOf), for an empty one whose effects work on that. */
  place?: { info: LayerInfo; below: StackLayer[] },
): { art: Uint32Array[]; fx: Uint32Array[] | null } {
  setLightScene(scene);
  socketsFor(frameScene(settings));
  try {
    return layerFrames(d, version, settings, lift, cels, inside, each, under, place);
  } finally {
    setLightScene(null);
    setBelow(null);
  }
}

function layerFrames(d: LayerLike, version: number, settings: Doc["settings"], lift: boolean, cels?: PixelImage[], inside?: StackLayer[], each?: (f: number, art: Uint32Array, fx: Uint32Array | null) => void, under?: StackLayer[], place?: { info: LayerInfo; below: StackLayer[] }) {
  const { w, h } = d.image;
  const n = frameCount(settings);
  if (place && !cels && !inside && place.below.length && readsBelow(d)) {
    const scene = frameScene(settings);
    const below = frameLayers(place.below, { sync: true });
    const { parts } = frameLayer({ info: place.info, data: d, version, active: false }, below, { sync: true });
    if (parts?.length) {
      const art: Uint32Array[] = [], fx: Uint32Array[] = [];
      const under = new Uint32Array(w * h), shared = each ? new Uint32Array(w * h) : null;
      for (let f = 0; f < n; f++) {
        // (Its opacity and blend stay the layer's.)
        const drawn = shared ?? new Uint32Array(w * h);
        stackLayers(below, scene, f / n, under, false);
        drawParts(parts, scene, f / n, under, null, drawn);
        const a = lift ? d.image.data : drawn, o = lift ? drawn : null;
        if (each) each(f, a, o);
        else {
          art.push(a);
          if (o) fx.push(o);
        }
      }
      return { art, fx: lift ? fx : null };
    }
  }
  const group = inside && { image: d.image, inside: frameLayers(inside, { sync: true }) };
  const below = under && { layers: frameLayers(under, { sync: true }), out: new Uint32Array(w * h) };
  const fxZones = lift ? d.zones.filter((z) => z.visible && onFxLayer(z)) : [];
  const moving = fxZones.length ? d.zones.filter((z) => !fxZones.includes(z)) : d.zones;
  const art: Uint32Array[] = [];
  const fx: Uint32Array[] = [];
  let lifted = false;
  // Frames that are handed on are all drawn into the same memory.
  const blank = () => new Uint32Array(w * h);
  const shared = each ? { full: blank(), plain: fxZones.length && !cels ? blank() : null, over: fxZones.length ? blank() : null } : null;
  const keep = (f: number, a: Uint32Array, o: Uint32Array | null) => {
    if (each) return each(f, a, o);
    art.push(a);
    if (o) fx.push(o);
  };
  for (let f = 0; f < n; f++) {
    const still = cels ? cels[f % cels.length] : d.image;
    const compiled = compiledFor(still === d.image ? d : { ...d, image: still }, version, true);
    if (below) drawBelow(below.layers, frameScene(settings), f / n, below.out);
    const image = group ? insideAt(group, frameScene(settings), f / n, below?.out ?? null) : still;
    const full = shared ? shared.full : blank();
    renderFrame(image, d.zones, compiled, f / n, full, settings.loopSeconds);
    clipTo(settings.clip, image, full);
    if (!fxZones.length) {
      keep(f, cels && lift ? image.data : full, null);
      continue;
    }
    // The drawing is the art as it is (no copy); motion zones never play on it.
    const plain = cels ? image.data : shared?.plain ?? blank();
    if (!cels) {
      renderFrame(image, moving, compiled, f / n, plain, settings.loopSeconds);
      clipTo(settings.clip, image, plain);
    }
    const over = shared?.over?.fill(0) ?? blank();
    for (let i = 0; i < full.length; i++) {
      if (full[i] === plain[i]) continue;
      // On a drawing, an effect is what drawn over it gives the full render (see keepDrawing).
      if (cels) {
        if ((over[i] = liftPixel(full[i], plain[i]))) lifted = true;
      } else if (full[i] >>> 24 === 0xff) {
        over[i] = full[i];
        lifted = true;
      } else plain[i] = full[i];
    }
    keep(f, plain, over);
  }
  return { art, fx: lifted ? fx : null };
}
