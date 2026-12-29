import { isBlendMode } from "./engine/blend";
import { isGroup, orderTree } from "./layers";
import { singleLayer, type Doc, type LayerData, type LayerInfo, type TabState } from "./store";
import type { Key, Zone } from "./engine/types";
import { EASES, sortKeys } from "./engine/keys";
import { MAX_LAYER_PIXELS, MAX_PIXELS, blobToPixels, canvasToBlob, pixelsToCanvas } from "./io";
import { BEHAVIOURS, EFFECTS, getBehaviour, param, readsBelow } from "./engine/behaviours";
import { COLOUR_SLOTS, SPEED_REF } from "./engine/util";
import { packFx, splitFx, type FxMaps } from "./fx";
import { isNodeType, sanitizeGraph, sanitizeSignals } from "./engine/sockets";
import { MAX_ART_FRAMES, fitLoop, type ArtFrames } from "./artFrames";
import type { PixelImage } from "./engine/types";

/**
 * Keep only zones this version understands, with sane fields. A project from
 * a newer or hand-edited file must not crash the app; unknown zones' pixels
 * are released so they don't stay invisibly claimed.
 */
export function sanitize(zones: unknown, labels: Uint8Array, fx: FxMaps, from: Upgrade = CURRENT): Zone[] {
  const known = new Set(BEHAVIOURS.map((b) => b.id as string));
  const list = Array.isArray(zones) ? (zones as Partial<Zone>[]) : [];
  const ok = list.filter(
    (z): z is Zone =>
      !!z && typeof z.id === "number" && z.id >= 1 && z.id <= 255 && known.has(String(z.behaviour)),
  ).map((z) => ({
    ...z,
    name: String(z.name ?? z.behaviour),
    visible: z.visible !== false,
    seed: Number.isFinite(z.seed) ? z.seed : 1,
    params: boundParams(z.behaviour, rescaleSpeeds(z.behaviour, newDefaults(z, typeof z.params === "object" && z.params ? z.params : {}, from.defaults), from.speed)),
    color: typeof z.color === "string" && /^#[0-9a-f]{6}$/i.test(z.color) ? z.color : "#fff3a8",
    colors: sanitizeColours(z.colors),
    stamps: sanitizeStamps(z.stamps),
    tree: Array.isArray(z.tree) ? z.tree.filter((p) => Number.isInteger(p) && p >= 0) : undefined,
    on: Number.isInteger(z.on) ? z.on : undefined,
    keys: sanitizeKeys(z.keys, z.behaviour),
    graph: sanitizeGraph(z.graph),
    opacity: typeof z.opacity === "number" && z.opacity >= 0 && z.opacity < 255 ? Math.round(z.opacity) : undefined,
    blend: isBlendMode(z.blend) && z.blend !== "normal" ? z.blend : undefined,
  }));
  const ids = new Set(ok.map((z) => z.id));
  for (let i = 0; i < labels.length; i++) if (labels[i] && !ids.has(labels[i])) labels[i] = 0;
  for (const id of Object.keys(fx).map(Number)) if (!ids.has(id)) delete fx[id];
  return ok;
}

/**
 * Whether a saved animation has something only a newer version knows: a mode
 * or a node, or a revision (DEFAULT_CHANGES) after this one. `sanitize` drops
 * those, so writing it back would lose them.
 */
export function madeByNewer(settings: unknown, zones: unknown[]): boolean {
  const s = (settings ?? {}) as Partial<StoredSettings>;
  if (Number(s.defaults) > DEFAULTS_REV) return true;
  const known = new Set(BEHAVIOURS.map((b) => b.id as string));
  const news = (graph: unknown) => {
    const nodes = ((graph ?? {}) as { nodes?: unknown }).nodes;
    return Array.isArray(nodes) && nodes.some((n) => !!n && typeof n.type === "string" && !isNodeType(n.type));
  };
  return (zones as Partial<Zone>[]).some((z) => !!z && ((typeof z.behaviour === "string" && !known.has(z.behaviour)) || news(z.graph))) ||
    (Array.isArray(s.signals) && s.signals.some((g) => !!g && news(g.graph)));
}

const EASE_IDS = new Set(EASES.map((e) => e.id as string));

/**
 * How far a saved setting may lie outside its slider: far enough for speeds
 * rescaled from older files, not so far that a hand-edited count (a million
 * ripples) hangs the tab, which the autosave would then reload every time.
 */
const PARAM_SLACK = 16;
const LIMITS = new Map(BEHAVIOURS.map((b) => [
  b.id as string,
  new Map(b.params.map((p) => [p.id, PARAM_SLACK * Math.max(1, Math.abs(p.min), Math.abs(p.max))])),
]));
const bounded = (behaviour: string, id: string, v: number) => {
  const lim = LIMITS.get(behaviour)?.get(id);
  return lim === undefined ? v : Math.min(lim, Math.max(-lim, v));
};

/** Settings as numbers within reach of their sliders; anything else is left to the default. */
function boundParams(behaviour: string, params: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, v] of Object.entries(params)) if (typeof v === "number" && Number.isFinite(v)) out[id] = bounded(behaviour, id, v);
  return out;
}

/** Keyframe tracks with finite times in [0, 1) and values, sorted; junk dropped. */
function sanitizeKeys(keys: unknown, behaviour: string): Zone["keys"] {
  if (!keys || typeof keys !== "object") return undefined;
  const out: Record<string, Key[]> = {};
  for (const [id, list] of Object.entries(keys as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const ok = list.filter((k): k is Key => !!k && Number.isFinite(k.t) && k.t >= 0 && k.t < 1 && Number.isFinite(k.v))
      .map((k) => ({ t: k.t, v: bounded(behaviour, id, k.v), ...(EASE_IDS.has(String(k.ease)) ? { ease: k.ease } : {}) }));
    out[id] = sortKeys(ok);
  }
  return out;
}

/**
 * Effect masks as saved: one-owner maps, the first in `fx` where the single
 * map always was, any more (for overlapping effects) in `fxMore`.
 */
export function packedFx<T>(fx: FxMaps, n: number, enc: (m: Uint8Array) => T): { fx: T; fxMore?: T[] } {
  const [first, ...more] = packFx(fx, n);
  return more.length ? { fx: enc(first), fxMore: more.map(enc) } : { fx: enc(first) };
}

export function unpackedFx<T>(saved: { fx?: T; fxMore?: T[] }, n: number, dec: (t: T) => Uint8Array): FxMaps {
  const all = [saved.fx, ...(Array.isArray(saved.fxMore) ? saved.fxMore : [])].filter((t): t is T => t !== undefined);
  return splitFx(all.map(dec), n);
}

const buf = (m: Uint8Array) => m.slice().buffer;

/**
 * Speeds used to count cycles per loop; now they count cycles per SPEED_REF
 * seconds. Saved settings say which (`speedPer`). An older project is
 * converted on load so it plays exactly as it did at its own loop length.
 * They also say which defaults the zones were made with (`defaults`, see
 * DEFAULT_CHANGES).
 */
export type StoredSettings = Omit<Doc["settings"], "clip"> & { speedPer?: number; defaults?: number; clip?: string };

/** Settings as written into every saved file (the clip run-length encoded). */
export const storedSettings = ({ clip, ...s }: Doc["settings"]): StoredSettings => ({
  ...s, ...(clip ? { clip: rle(clip) } : {}), speedPer: SPEED_REF, defaults: DEFAULTS_REV,
});

/**
 * Defaults that changed, oldest first, one list per release. A zone keeps
 * every setting it was made with, so one nobody touched still holds the old
 * default. Loading an older file moves exactly those to the new default, so
 * it plays like a zone made today; a value someone picked stays. Changing a
 * default means adding a list here (npm test checks).
 */
export const DEFAULT_CHANGES: { behaviour: string; param: string; from: number; to: number }[][] = [
  // 1: natural motion (2026-10-09)
  [
    { behaviour: "grass", param: "variation", from: 0.35, to: 0.3 },
    { behaviour: "grass", param: "pieceSize", from: 5, to: 7 },
    { behaviour: "hanging", param: "pieceSize", from: 6, to: 8 },
    { behaviour: "breathe", param: "softness", from: 0.15, to: 0.2 },
  ],
  // 2: Shine slant (2026-10-16)
  [{ behaviour: "shine", param: "slant", from: 35, to: 45 }],
  // 3: smooth Breathe with Feather (2026-10-28)
  [
    { behaviour: "breathe", param: "flow", from: 0.5, to: 1 },
    { behaviour: "breathe", param: "hold", from: 0.3, to: 0.15 },
  ],
  // 4: snow lit by the scene, in dots that fall straight (2026-10-29)
  [
    { behaviour: "snow", param: "shape", from: 2, to: 0 },
    { behaviour: "snow", param: "colours", from: 1, to: 0 },
    { behaviour: "snow", param: "sway", from: 2, to: 0 },
  ],
  // 5: grass blades, rain, smoke and sky reworked (2026-11-16)
  [
    { behaviour: "clouds", param: "feather", from: 0, to: 0.6 },
    { behaviour: "grass", param: "waveFrom", from: 0, to: 2 },
  ],
  // 6: Light shafts from an opening, with motes (2026-11-16): no default changed; see ADDED_PARAMS.
  [],
  // 7: Particles as a particle system (2026-11-19): no default changed; see ADDED_PARAMS.
  [],
  // 8: Particles come out of the whole Area by default (2026-11-24). Not moved:
  // where they come out is a choice, and a Point emitter turned Area is a different picture.
  [],
  // 9: more ways to style each mode (2026-12-29); see ADDED_PARAMS for what older files keep.
  [{ behaviour: "shadows", param: "blend", from: 0, to: 1 }],
];
export const DEFAULTS_REV = DEFAULT_CHANGES.length;

/**
 * Settings added in a release whose default looks different from how zones
 * played before it: a file older than `since` (a DEFAULT_CHANGES list
 * number) that doesn't have the setting gets `old`, so it keeps playing as
 * it did (e.g. rain without the new fading tails and sheets).
 */
export const ADDED_PARAMS: {
  since: number; behaviour: string; param: string; old: number;
  /** Only in zones set so that it shows: `P` reads their settings, `keyed` tells which have keys. */
  when?: (P: (id: string) => number, keyed: (id: string) => boolean) => boolean;
}[] = [
  { since: 5, behaviour: "rain", param: "tail", old: 0 },
  { since: 5, behaviour: "rain", param: "sheets", old: 0 },
  { since: 5, behaviour: "rain", param: "bright", old: 0 },
  // Light shafts: older zones scatter their rays and have no motes.
  { since: 6, behaviour: "rays", param: "layout", old: 0 },
  { since: 6, behaviour: "rays", param: "motes", old: 0 },
  // Particles: older zones are fireflies (Emitter is new).
  { since: 7, behaviour: "particles", param: "style", old: 0 },
  // Effects on an empty layer kept to it, and a picked colour was drawn flat.
  ...[...EFFECTS].filter(readsBelow).map((behaviour) => ({ since: 9, behaviour: behaviour as string, param: "beneath", old: 0 })),
  ...["rain", "snow", "falling", "drip"].map((behaviour) => ({ since: 9, behaviour, param: "shaded", old: 0 })),
  // Lamps did nothing without darkening or brightening, picked smoke over nothing shaded into black, and a low Twinkle was none.
  ...["relight", "emit", "wander"].map((behaviour) => ({ since: 9, behaviour, param: "tintAlone", old: 0, when: (P: (id: string) => number) => P("tint") === 1 })),
  { since: 9, behaviour: "smoke", param: "clearSky", old: 0, when: (P) => P("colours") === 3 },
  { since: 9, behaviour: "stars", param: "faintTwinkle", old: 0, when: (P, keyed) => P("twinkle") < 0.29 || keyed("twinkle") },
];

/** How to bring a saved file's zones up to date. */
export interface Upgrade {
  /** Factor for speeds saved per loop (see `speedPer`). */
  speed: number;
  /** DEFAULT_CHANGES already in the file's zones. */
  defaults: number;
}

const CURRENT: Upgrade = { speed: 1, defaults: DEFAULTS_REV };

export function upgradeOf(s: unknown): Upgrade {
  const v = (s ?? {}) as Partial<StoredSettings>;
  const per = Number(v.speedPer ?? sanitizeSettings(s).loopSeconds);
  const rev = Number(v.defaults);
  return {
    speed: Number.isFinite(per) && per > 0 ? SPEED_REF / per : 1,
    // Files from before the stamp: with `speedPer` (2026-10-12 on) they
    // already have the first list.
    defaults: Number.isInteger(rev) && rev >= 0 ? Math.min(rev, DEFAULTS_REV) : v.speedPer !== undefined ? 1 : 0,
  };
}

function newDefaults(z: Pick<Zone, "behaviour" | "keys">, params: Record<string, number>, rev: number) {
  if (rev >= DEFAULTS_REV) return params;
  const { behaviour } = z;
  const out = { ...params };
  const P = (id: string) => param(out, getBehaviour(behaviour), id), keyed = (id: string) => !!z.keys?.[id];
  for (const c of ADDED_PARAMS) if (c.behaviour === behaviour && rev < c.since && out[c.param] === undefined && (!c.when || c.when(P, keyed))) out[c.param] = c.old;
  // Grass from before Blades: Each blade (the new default) ignores Anchor and
  // Tuft size, so a zone where someone set either keeps cutting tufts.
  const tufts = behaviour === "grass" && rev < 5 && out.blades === undefined &&
    ((out.anchor !== undefined && out.anchor !== 0) || (out.pieceSize !== undefined && out.pieceSize !== 7));
  for (const list of DEFAULT_CHANGES.slice(rev)) {
    for (const c of list) {
      const v = out[c.param];
      if (c.behaviour === behaviour && Number.isFinite(v) && Math.abs(v - c.from) < 1e-6) out[c.param] = c.to;
    }
  }
  if (tufts) out.blades = 0;
  return out;
}

const PER_LOOP = new Map(BEHAVIOURS.map((b) => [
  b.id as string,
  b.params.filter((p) => p.format === "cycles" || p.id === "shooting"),
]));

function rescaleSpeeds(behaviour: string, params: Record<string, number>, factor: number) {
  if (factor === 1) return params;
  const out = { ...params };
  // Defaults count too: a zone saved without a speed played at the default.
  for (const p of PER_LOOP.get(behaviour) ?? []) out[p.id] = (Number.isFinite(out[p.id]) ? out[p.id] : p.default) * factor;
  return out;
}

/** A zone's extra colours: the ones known, as whole hex colours. */
function sanitizeColours(colors: unknown): Zone["colors"] {
  if (!colors || typeof colors !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const id of COLOUR_SLOTS) {
    const c = (colors as Record<string, unknown>)[id];
    if (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) out[id] = c;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Picked star shapes: small, and at most as many as the picker keeps. */
function sanitizeStamps(stamps: unknown): Zone["stamps"] {
  if (!Array.isArray(stamps)) return undefined;
  const ok = stamps.filter((st): st is NonNullable<Zone["stamps"]>[number] =>
    !!st && Number.isInteger(st.w) && Number.isInteger(st.h) && st.w >= 1 && st.h >= 1 && st.w <= 32 && st.h <= 32 &&
    Array.isArray(st.data) && st.data.length === st.w * st.h && st.data.every((c: unknown) => typeof c === "number"));
  return ok.slice(-6).map((st) => ({ w: st.w, h: st.h, data: st.data.map((c) => c >>> 0) }));
}

// ---- Autosave (IndexedDB) --------------------------------------------------
// Every open tab (image, masks, zones, settings) is saved locally after each
// change, plus the tab order, so a reload or crash never loses work.

const DB = "pixel-shader-rework";
const STORE = "docs";
const LEGACY_KEY = "autosave";
const INDEX_KEY = "tabs";
const tabKey = (id: string) => `tab:${id}`;

function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (st: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((res, rej) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      let result: T | undefined;
      if (req) req.onsuccess = () => (result = req.result);
      t.oncomplete = () => res(result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  } finally {
    db.close();
  }
}

interface Stored {
  version: 1;
  w: number;
  h: number;
  data: ArrayBuffer;
  labels: ArrayBuffer;
  fx: ArrayBuffer;
  fxMore?: ArrayBuffer[];
  pieces?: ArrayBuffer;
  imageName: string;
  nativeScale: number;
  zones: Zone[];
  settings: StoredSettings;
  /** Layer stack; the fields above are the active layer. Absent = one layer. */
  layers?: { order: LayerInfo[]; active: string; others: StoredLayer[] };
  /** Art animated by hand (restricted mode). */
  art?: SavedArt<ArrayBuffer[]>;
}

/**
 * Art animated by hand as saved: each listed layer's different pictures
 * (`pictures`: raw pixels in a tab, PNGs in a project file), and which one
 * shows on each frame of a pass.
 */
interface SavedArt<P> {
  frames: number;
  ms: number;
  split?: number[];
  cels: { id: string; pictures: P; order: number[] }[];
}

/** Art as saved, with `encode` turning a layer's different pictures into what's stored. */
async function savedArt<P>(art: ArtFrames | undefined, encode: (pictures: PixelImage[]) => P | Promise<P>): Promise<SavedArt<P> | undefined> {
  if (!art) return undefined;
  const cels = await Promise.all(Object.entries(art.cels).map(async ([id, list]) => {
    const pictures = [...new Set(list)];
    return { id, pictures: await encode(pictures), order: list.map((p) => pictures.indexOf(p)) };
  }));
  return { frames: art.frames, ms: art.ms, ...(art.split ? { split: art.split } : {}), cels };
}

/**
 * Art animated by hand, back from what was saved; undefined if it doesn't fit
 * the layers. `imageOf`: a layer's picture (frame 1 of its pass is that very
 * picture, as when it opened), `decode`: its stored pictures.
 */
async function restoredArt<P>(
  saved: SavedArt<P> | undefined, w: number, h: number,
  imageOf: (id: string) => PixelImage | undefined, decode: (p: P) => Promise<PixelImage[]>,
): Promise<ArtFrames | undefined> {
  if (!saved || !Array.isArray(saved.cels)) return undefined;
  const frames = Math.round(Number(saved.frames)), ms = Number(saved.ms);
  if (!(frames >= 2 && frames <= MAX_ART_FRAMES && ms > 0 && ms <= 60_000)) return undefined;
  const cels: Record<string, PixelImage[]> = {};
  let total = 0;
  for (const c of saved.cels) {
    const own = imageOf(c?.id);
    if (!own || !Array.isArray(c.order) || c.order.length !== frames) continue;
    const pictures = await decode(c.pictures);
    if (!pictures.length || pictures.some((p) => p.w !== w || p.h !== h)) continue;
    if ((total += pictures.length) * w * h > MAX_LAYER_PIXELS) return undefined;
    if (!c.order.every((k) => Number.isInteger(k) && k >= 0 && k < pictures.length)) continue;
    const list = c.order.map((k) => pictures[k]);
    cels[c.id] = list.map((p) => (p === list[0] ? own : p));
  }
  if (!Object.keys(cels).length) return undefined;
  const split = Array.isArray(saved.split) && saved.split.every((k) => Number.isInteger(k) && k >= 1) ? saved.split : undefined;
  return { frames, ms, cels, ...(split ? { split } : {}) };
}

interface StoredLayer {
  id: string;
  data: ArrayBuffer;
  labels: ArrayBuffer;
  fx: ArrayBuffer;
  fxMore?: ArrayBuffer[];
  pieces: ArrayBuffer;
  zones: Zone[];
}

interface Index {
  order: string[];
  active: string;
}

function toStored(doc: Doc): Stored {
  const img = doc.image!;
  const art: SavedArt<ArrayBuffer[]> | undefined = doc.art && {
    frames: doc.art.frames, ms: doc.art.ms, ...(doc.art.split ? { split: doc.art.split } : {}),
    cels: Object.entries(doc.art.cels).map(([id, list]) => {
      const pictures = [...new Set(list)];
      return { id, pictures: pictures.map((p) => p.data.slice().buffer), order: list.map((p) => pictures.indexOf(p)) };
    }),
  };
  return {
    ...(art ? { art } : {}),
    version: 1,
    w: img.w,
    h: img.h,
    data: img.data.slice().buffer,
    labels: doc.labels.slice().buffer,
    ...packedFx(doc.fx, img.w * img.h, buf),
    pieces: doc.pieces.slice().buffer,
    imageName: doc.imageName,
    nativeScale: doc.nativeScale,
    zones: doc.zones,
    settings: storedSettings(doc.settings),
    layers: {
      order: doc.layers,
      active: doc.activeLayer,
      others: Object.entries(doc.others).map(([id, d]) => ({
        id,
        data: d.image.data.slice().buffer,
        labels: d.labels.slice().buffer,
        ...packedFx(d.fx, img.w * img.h, buf),
        pieces: d.pieces.slice().buffer,
        zones: d.zones,
      })),
    },
  };
}

/** Rebuild the layer stack; anything inconsistent falls back to one layer. */
function restoreLayers(
  w: number, h: number, stored: { order: LayerInfo[]; active: string } | undefined,
  others: Record<string, LayerData>,
): Pick<Doc, "layers" | "activeLayer" | "others"> {
  const order = Array.isArray(stored?.order) ? stored!.order : [];
  const active = stored?.active;
  const kept: Record<string, LayerData> = {};
  for (const l of order) {
    const d = l && others[l.id];
    if (d && l.id !== active && d.image.data.length === w * h) kept[l.id] = d;
  }
  const has = (id: string) => id === active || !!kept[id];
  const layers = orderTree(order
    .filter((l) => l && typeof l.id === "string" && (l.kind === "group" || has(l.id)))
    .map((l): LayerInfo => {
      const info: LayerInfo = { id: l.id, name: String(l.name ?? "Layer"), visible: l.visible !== false, blend: isBlendMode(l.blend) ? l.blend : "normal" };
      if (typeof l.opacity === "number" && l.opacity >= 0 && l.opacity < 255) info.opacity = Math.round(l.opacity);
      if (typeof l.parent === "string") info.parent = l.parent;
      if (l.kind === "group") {
        info.kind = "group";
        info.collapsed = l.collapsed === true;
        // Animated as one only if its flattened picture and zones came along.
        info.merged = l.merged === true && has(l.id);
      }
      return info;
    }));
  const cur = layers.find((l) => l.id === active);
  if (!cur || (isGroup(cur) && !cur.merged)) return singleLayer();
  for (const id of Object.keys(kept)) if (!layers.some((l) => l.id === id)) delete kept[id];
  return { layers, activeLayer: cur.id, others: kept };
}

async function fromStored(rec: Stored | undefined): Promise<TabState | null> {
  if (!rec || rec.version !== 1 || rec.data.byteLength !== rec.w * rec.h * 4) return null;
  const labels = new Uint8Array(rec.labels);
  if (labels.length !== rec.w * rec.h || rec.fx?.byteLength !== rec.w * rec.h) return null;
  const fx = unpackedFx(rec, rec.w * rec.h, (b) => new Uint8Array(b));
  const pieces = rec.pieces?.byteLength === rec.w * rec.h ? new Uint8Array(rec.pieces) : new Uint8Array(rec.w * rec.h);
  const from = upgradeOf(rec.settings);
  const zones = sanitize(rec.zones, labels, fx, from);
  const tab: TabState = {
    image: { w: rec.w, h: rec.h, data: new Uint32Array(rec.data) },
    imageName: rec.imageName,
    nativeScale: rec.nativeScale,
    labels,
    fx,
    pieces,
    zones,
    ...restoreLayers(rec.w, rec.h, rec.layers, Object.fromEntries((rec.layers?.others ?? []).map((o) => {
      const n = rec.w * rec.h;
      const ol = new Uint8Array(o.labels), of = unpackedFx(o, n, (b) => new Uint8Array(b));
      const ok = ol.length === n && o.fx?.byteLength === n && o.data.byteLength === n * 4;
      const d: LayerData = {
        image: { w: rec.w, h: rec.h, data: ok ? new Uint32Array(o.data) : new Uint32Array(0) },
        labels: ol, fx: of,
        pieces: o.pieces?.byteLength === n ? new Uint8Array(o.pieces) : new Uint8Array(n),
        zones: ok ? sanitize(o.zones, ol, of, from) : [],
        selectedZoneId: null,
        version: 0,
      };
      return [o.id, d];
    }))),
    settings: sanitizeSettings(rec.settings, rec.w * rec.h),
    selectedZoneId: zones.at(-1)?.id ?? null,
    past: [],
    future: [],
    zoom: 1,
    panX: 0,
    panY: 0,
    frame: 0,
    solo: null,
    fresh: true,
  };
  const n = rec.w * rec.h;
  const art = await restoredArt(rec.art, rec.w, rec.h, (id) => (id === tab.activeLayer ? tab.image! : tab.others[id]?.image),
    async (list) => (Array.isArray(list) ? list.filter((b) => b?.byteLength === n * 4).map((b) => ({ w: rec.w, h: rec.h, data: new Uint32Array(b) })) : []));
  if (art) Object.assign(tab, { art, settings: fitLoop(sanitizeSettings(rec.settings, n, art), art) });
  return tab;
}

/** Save one tab's document (an empty tab removes its record). */
export async function saveTab(id: string, doc: Doc) {
  if (!doc.image) return deleteTab(id);
  const rec = toStored(doc);
  await tx("readwrite", (st) => st.put(rec, tabKey(id)));
}

export async function deleteTab(id: string) {
  try {
    await tx("readwrite", (st) => st.delete(tabKey(id)));
  } catch {
    /* storage unavailable */
  }
}

export async function saveIndex(order: string[], active: string) {
  const idx: Index = { order, active };
  await tx("readwrite", (st) => {
    st.delete(LEGACY_KEY); // migrated into tabs
    return st.put(idx, INDEX_KEY);
  });
}

const readTab = async (id: string) => fromStored(await tx<Stored>("readonly", (st) => st.get(tabKey(id)) as IDBRequest<Stored>));

/** One saved tab's document, if any. */
export async function loadTab(id: string): Promise<TabState | null> {
  try {
    return await readTab(id);
  } catch {
    return null;
  }
}

/** Every saved tab in order, plus which one was active. */
export async function loadSession(): Promise<{ tabs: { id: string; state: TabState }[]; active: string } | null> {
  try {
    const idx = (await tx<Index>("readonly", (st) => st.get(INDEX_KEY) as IDBRequest<Index>)) ?? null;
    const tabs: { id: string; state: TabState }[] = [];
    if (idx && Array.isArray(idx.order)) {
      for (const id of idx.order) {
        const state = await readTab(id);
        if (state) tabs.push({ id, state });
      }
    } else {
      // Older single-document autosave: becomes the first tab.
      const state = await fromStored(await tx<Stored>("readonly", (st) => st.get(LEGACY_KEY) as IDBRequest<Stored>));
      if (state) tabs.push({ id: "legacy", state });
    }
    if (!tabs.length) return null;
    const active = tabs.some((t) => t.id === idx?.active) ? idx!.active : tabs[0].id;
    return { tabs, active };
  } catch {
    return null;
  }
}

// ---- Project files ---------------------------------------------------------
// A single JSON file holding the image (PNG data URL), both label maps
// (run-length encoded) and all zone settings. Unlike the old config export,
// the sprite travels with it.

interface ProjectFile {
  app: "pixel-shader";
  version: 1;
  imageName: string;
  nativeScale: number;
  image: string;
  w: number;
  h: number;
  labels: string;
  fx: string;
  fxMore?: string[];
  pieces?: string;
  zones: Zone[];
  settings: StoredSettings;
  /** Layer stack; the fields above are the active layer. Absent = one layer. */
  layers?: { order: LayerInfo[]; active: string; others: ProjectLayer[] };
  /** Art animated by hand (restricted mode): each layer's different pictures, a PNG each. */
  art?: SavedArt<string[]>;
}

interface ProjectLayer {
  id: string;
  image: string;
  labels: string;
  fx: string;
  fxMore?: string[];
  pieces: string;
  zones: Zone[];
}

export async function saveProject(doc: Doc): Promise<Blob> {
  const img = doc.image!;
  const png = await canvasToBlob(pixelsToCanvas(img.data, img.w, img.h));
  const file: ProjectFile = {
    app: "pixel-shader",
    version: 1,
    imageName: doc.imageName,
    nativeScale: doc.nativeScale,
    image: await blobToDataUrl(png),
    w: img.w,
    h: img.h,
    labels: rle(doc.labels),
    ...packedFx(doc.fx, img.w * img.h, rle),
    pieces: rle(doc.pieces),
    zones: doc.zones,
    settings: storedSettings(doc.settings),
    layers: {
      order: doc.layers,
      active: doc.activeLayer,
      others: await Promise.all(Object.entries(doc.others).map(async ([id, d]) => ({
        id,
        image: await blobToDataUrl(await canvasToBlob(pixelsToCanvas(d.image.data, img.w, img.h))),
        labels: rle(d.labels),
        ...packedFx(d.fx, img.w * img.h, rle),
        pieces: rle(d.pieces),
        zones: d.zones,
      }))),
    },
  };
  const art = await savedArt(doc.art, (pictures) =>
    Promise.all(pictures.map(async (p) => blobToDataUrl(await canvasToBlob(pixelsToCanvas(p.data, img.w, img.h))))));
  if (art) file.art = art;
  return new Blob([JSON.stringify(file)], { type: "application/json" });
}

// Project images are always embedded; never fetch a URL a file points at.
const embedded = (url: unknown) => {
  if (typeof url !== "string" || !url.startsWith("data:image/")) throw new Error("Project image is missing or not embedded");
  return url;
};

export async function loadProject(blob: Blob): Promise<Doc> {
  const file = JSON.parse(await blob.text()) as ProjectFile;
  if (file.app !== "pixel-shader") throw new Error("Not a Pixel Shader project");
  const pngBlob = await (await fetch(embedded(file.image))).blob();
  const img = await blobToPixels(pngBlob);
  if (img.w !== file.w || img.h !== file.h) throw new Error("Project image size mismatch");
  if (img.w * img.h > MAX_PIXELS) throw new Error("the project is too big");
  const labels = unrle(file.labels, img.w * img.h);
  const fx = unpackedFx(file, img.w * img.h, (t) => unrle(String(t), img.w * img.h));
  const n = img.w * img.h;
  const from = upgradeOf(file.settings);
  const others: Record<string, LayerData> = {};
  const list = Array.isArray(file.layers?.others) ? file.layers.others : [];
  // Every layer is a full picture plus its masks.
  if ((1 + list.length) * n > MAX_LAYER_PIXELS) throw new Error("the project has too many layers at this size");
  for (const o of list) {
    const oi = await blobToPixels(await (await fetch(embedded(o.image))).blob());
    if (oi.w !== img.w || oi.h !== img.h) continue;
    const ol = unrle(o.labels ?? "", n), of = unpackedFx(o, n, (t) => unrle(String(t), n));
    others[o.id] = { image: oi, labels: ol, fx: of, pieces: unrle(o.pieces ?? "", n), zones: sanitize(o.zones, ol, of, from), selectedZoneId: null, version: 0 };
  }
  const doc: Doc = {
    image: img,
    imageName: file.imageName ?? "project",
    nativeScale: Number.isFinite(file.nativeScale) ? file.nativeScale : 1,
    labels,
    fx,
    pieces: unrle(file.pieces ?? "", img.w * img.h),
    ...restoreLayers(img.w, img.h, file.layers, others),
    zones: sanitize(file.zones, labels, fx, from),
    settings: sanitizeSettings(file.settings, img.w * img.h),
  };
  const art = await restoredArt(file.art, img.w, img.h, (id) => (id === doc.activeLayer ? img : doc.others[id]?.image), async (urls) =>
    Array.isArray(urls) ? Promise.all(urls.map(async (u) => blobToPixels(await (await fetch(embedded(u))).blob()))) : []);
  if (art) Object.assign(doc, { art, settings: fitLoop(sanitizeSettings(file.settings, n, art), art) });
  return doc;
}

/** `n`: the canvas's pixel count, to bring back a clip (dropped without it, or if it's no longer anything). */
/** `art`: the loop is whole passes of it (see fitLoop), so its length isn't held to 1–16 s. */
export function sanitizeSettings(s: unknown, n = 0, art?: ArtFrames): Doc["settings"] {
  const v = (s ?? {}) as Partial<StoredSettings>;
  const loopSeconds = Number(v.loopSeconds);
  const fps = Number(v.fps);
  const clip = n && typeof v.clip === "string" ? unrle(v.clip, n) : undefined;
  const signals = sanitizeSignals(v.signals);
  return {
    loopSeconds: Number.isFinite(loopSeconds) ? (art && loopSeconds > 0 ? loopSeconds : Math.min(16, Math.max(1, loopSeconds))) : 4,
    fps: Number.isFinite(fps) ? Math.min(60, Math.max(1, Math.round(fps))) : 12,
    ...(clip?.some((x) => x > 0) ? { clip } : {}),
    ...(signals ? { signals } : {}),
  };
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.readAsDataURL(b);
  });
}

/** "value:count,value:count,…" – masks are large flat areas, so this is tiny. */
export function rle(a: Uint8Array) {
  const parts: string[] = [];
  let i = 0;
  while (i < a.length) {
    let j = i;
    while (j < a.length && a[j] === a[i]) j++;
    parts.push(`${a[i]}:${j - i}`);
    i = j;
  }
  return parts.join(",");
}

export function unrle(s: string, n: number) {
  const a = new Uint8Array(n);
  if (!s) return a;
  let i = 0;
  for (const part of s.split(",")) {
    const [v, c] = part.split(":").map(Number);
    a.fill(v, i, Math.min(n, i + c));
    i += c;
  }
  return a;
}
