import { create } from "zustand";
import { CARRIERS, CLIP_BASES, CLIPPABLE, LIGHT_MODES, canRide, clipBase, defaultParams, getBehaviour, param, isClipped, stackBases, stackRiders } from "./engine/behaviours";
import type { BehaviourId, Key, PixelImage, SceneSettings, Zone } from "./engine/types";
import type { AiSize } from "./aiSegment";
import { SAME_KEY, isKeyed, setKey, sortKeys, trackValue, zoneTracks } from "./engine/keys";
import { frameCount } from "./engine/types";
import { cloneFx, fxPlane, type FxMaps } from "./fx";
import { flattenGroup, indexLayers, isGroup, isInside, isShown, orderTree, subtree, type LayerInfo, type LayerSource } from "./layers";
import { ALL_PRESETS, type Preset } from "./presets";
import { graphForMode } from "./engine/sockets";
import { fitLoop, onePass, readArt, type ArtFrames } from "./artFrames";
import { count } from "./stats";
import { usePrefs } from "./shortcuts";
import { withColour } from "./zoneUI";
/** Settings → Stacking: painting a moving zone takes pixels from the others, and zones stack to ride each other (the old way). */
export const stackingOn = () => usePrefs.getState().stacking;

/** One zoom step (a wheel notch, + or −), as in the nodes panel: about 15%. */
export const ZOOM_STEP = 2 ** 0.2;

export type { LayerInfo } from "./layers";

export type Tool = "view" | "brush" | "eraser" | "wand" | "rect" | "lasso" | "hand" | "picker" | "pieces";

/**
 * Pixels painted since the stage last drew its overlay, as a bounding box,
 * so a brush dab redraws only that part instead of the whole picture.
 */
const dirty = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

function markDirty(indices: ArrayLike<number>, w: number) {
  for (let k = 0; k < indices.length; k++) {
    const i = indices[k];
    const x = i % w;
    const y = (i - x) / w;
    if (x < dirty.x0) dirty.x0 = x;
    if (x > dirty.x1) dirty.x1 = x;
    if (y < dirty.y0) dirty.y0 = y;
    if (y > dirty.y1) dirty.y1 = y;
  }
}

/** The painted area since the last call (null when nothing was painted). */
export function takeDirty(): { x: number; y: number; w: number; h: number } | null {
  const r = dirty.x1 < dirty.x0 ? null : { x: dirty.x0, y: dirty.y0, w: dirty.x1 - dirty.x0 + 1, h: dirty.y1 - dirty.y0 + 1 };
  Object.assign(dirty, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  return r;
}

/** Pixels painted per zone id (labels and overlays together), cached per labels version. */
let counted: { labels: Uint8Array | null; fx: FxMaps | null; version: number; counts: Uint32Array } = {
  labels: null, fx: null, version: -1, counts: new Uint32Array(256),
};
export function zoneCounts(s: { labels: Uint8Array; fx: FxMaps; labelsVersion: number }): Uint32Array {
  if (counted.labels !== s.labels || counted.fx !== s.fx || counted.version !== s.labelsVersion) {
    const counts = new Uint32Array(256);
    for (let i = 0; i < s.labels.length; i++) counts[s.labels[i]]++;
    // A moving zone's own mask may repeat pixels it has in the shared map.
    for (const [key, map] of Object.entries(s.fx)) {
      const id = Number(key);
      for (let i = 0; i < map.length; i++) if (map[i] && s.labels[i] !== id) counts[map[i]]++;
    }
    counted = { labels: s.labels, fx: s.fx, version: s.labelsVersion, counts };
  }
  return counted.counts;
}

/** A layer's zones and what they're painted on, as an undo step keeps them. */
interface LayerSnapshot {
  /** The layer this snapshot belongs to. */
  layerId: string;
  labels: Uint8Array;
  fx: FxMaps;
  pieces: Uint8Array;
  zones: Zone[];
  selectedZoneId: number | null;
}

interface Snapshot extends LayerSnapshot {
  settings: SceneSettings;
  /** A zone moved between layers: the layer it went to, undone in the same step, and its id there. */
  also?: LayerSnapshot & { root: number };
}

/**
 * Everything a layer owns. The active layer's copy lives in the Doc itself.
 * A group animated as one layer owns the same things: its picture is its
 * contents flattened.
 */
export interface LayerData {
  image: PixelImage;
  labels: Uint8Array;
  fx: FxMaps;
  pieces: Uint8Array;
  zones: Zone[];
  selectedZoneId: number | null;
  /** labelsVersion when the layer was last active (for the compile cache). */
  version: number;
}

let layerSeq = 0;
export const newLayerId = () => `l${Date.now().toString(36)}${(layerSeq++).toString(36)}`;

/** Layer fields for a document with a single layer. */
export function singleLayer(name = "Layer 1"): Pick<Doc, "layers" | "activeLayer" | "others"> {
  const id = newLayerId();
  return { layers: [{ id, name, visible: true }], activeLayer: id, others: {} };
}

export interface Doc {
  /**
   * Layers and groups, bottom first, a group right after its contents (see
   * layers.ts). All share the document's size. `image`, `labels`, `fx`,
   * `pieces` and `zones` below belong to the active layer; the other layers'
   * data is in `others`. The active one is a layer, or a group animated as one.
   */
  layers: LayerInfo[];
  activeLayer: string;
  others: Record<string, LayerData>;
  image: PixelImage | null;
  imageName: string;
  /** Integer upscale factor detected on import (export defaults to it). */
  nativeScale: number;
  /** One zone id per pixel, 0 = not animated. */
  labels: Uint8Array;
  /** Overlay zones (particles, falling leaves, stars, shine, sparkle, glow…), a mask each, so they never steal pixels
   *  from the zones underneath them or from each other (see fx.ts). */
  fx: FxMaps;
  /** Manual piece marks (zones with Split = Manual), 0 = unmarked. */
  pieces: Uint8Array;
  /** Draw order: index 0 is drawn first (furthest back). */
  zones: Zone[];
  settings: SceneSettings;
  /** Art animated by hand (restricted mode): its frames, and the layers that change on them. Absent: a still. */
  art?: ArtFrames;
}

/** One open document: what's kept for a tab while another one is shown. */
export interface TabState extends Doc {
  selectedZoneId: number | null;
  past: Snapshot[];
  future: Snapshot[];
  zoom: number;
  panX: number;
  panY: number;
  frame: number;
  solo: number | null;
  /** The view hasn't been fitted to the image yet. */
  fresh?: boolean;
}

export interface TabInfo {
  id: string;
}

interface State extends Doc {
  /** Open documents, in tab order. The active one lives in the fields below. */
  tabs: TabInfo[];
  activeTab: string;
  /** Bumped when a stroke finishes: zones re-split into pieces. */
  labelsVersion: number;
  /** Bumped on every paint dab: overlays redraw. */
  labelsTick: number;
  selectedZoneId: number | null;

  tool: Tool;
  brushSize: number;
  /** Brush may take pixels that already belong to another zone. */
  overwrite: boolean;
  wandTolerance: number;
  wandContiguous: boolean;
  /** Object: smart whole-object selection. Colour: pixels of similar colour. */
  wandMode: "object" | "colour";
  /** Which of its guesses the desktop app's object finder takes (aiSelect.ts). */
  wandAiSize: AiSize;
  /** Object mode picks its tolerance per click when true. */
  wandAuto: boolean;
  objectTolerance: number;
  /** Tolerance the automatic object pick used for the pixel under the cursor. */
  wandAutoValue: number | null;

  zoom: number;
  panX: number;
  panY: number;

  playing: boolean;
  /** The Keys drawer over the timeline is open. */
  keysOpen: boolean;
  /** Frame shown while paused (and the playhead while playing). */
  frame: number;
  showMasks: boolean;
  /** Full view: the side panels are put away so the art gets the window. */
  panelsHidden: boolean;
  showPieces: boolean;
  compare: boolean;
  /** Preview only this zone (everything else static). */
  solo: number | null;
  /** The "add zone" behaviour picker is open. */
  pickerOpen: boolean;
  exportOpen: boolean;
  helpOpen: boolean;
  settingsOpen: boolean;
  /** Picker callback target: which zone's colour the eyedropper sets. */
  pickingFor: number | null;
  /** What the picker picks: a colour, or a shape from the art. */
  pickMode: "colour" | "stamp";
  /** Which of the zone's colours (see colourSlots in zoneUI.ts). */
  pickSlot: string;
  /** The tool to go back to. */
  pickFrom: Tool;
  /** The zones with the colour under the picker, shown while they're still `of`; not part of the document. */
  pickPreview: { of: Zone[]; zones: Zone[]; hex: string } | null;

  toast: { text: string; id: number; action?: ToastAction; error?: boolean } | null;

  past: Snapshot[];
  future: Snapshot[];
  lastCommit: { tag: string; at: number };

  // ---- actions ----
  loadImage: (img: PixelImage, name: string, nativeScale: number) => void;
  replaceDoc: (doc: Doc) => void;
  closeImage: () => void;

  /**
   * Start a document from layers and groups (bottom first), e.g. an Aseprite
   * file. With `durations` (ms per frame) and the layers' `frames`, art
   * animated by hand opens in restricted mode. Returns notes about it.
   */
  loadLayers: (name: string, layers: LayerSource[], durations?: number[]) => string[];
  /** Add a layer above the active one and make it active. */
  addLayer: (img: PixelImage, name: string) => boolean;
  /** Add layers with their groups above the active one. Returns how many layers came in. */
  addLayers: (layers: LayerSource[]) => number;
  selectLayer: (id: string) => void;
  /**
   * Swap in new pictures for layers (by id), e.g. after the art was edited.
   * Zones, masks and settings stay. Pictures must be the document's size.
   */
  replaceImages: (images: Map<string, PixelImage>) => number;
  /** Delete a layer, or a group with everything in it. */
  deleteLayer: (id: string) => void;
  updateLayer: (id: string, patch: Partial<Pick<LayerInfo, "name" | "visible" | "blend" | "opacity" | "collapsed" | "merged">>, tag?: string) => void;
  /** Reorder: `ids` is the complete new order (bottom first). */
  setLayerOrder: (ids: string[]) => void;
  /**
   * Move a layer (or a group with its contents) into `parent` (null = top
   * level), directly above its sibling `above`, or to the bottom when null.
   */
  moveLayer: (id: string, parent: string | null, above: string | null) => void;
  /**
   * Put layers and groups into a new group, where the topmost of them is.
   * Returns the new group's id (null if nothing could be grouped).
   */
  groupLayers: (ids: string[]) => string | null;
  /** Take a group apart: what was in it stays in place, one level up. */
  ungroup: (id: string) => void;

  /** Open an empty tab and switch to it. */
  newTab: () => void;
  switchTab: (id: string) => void;
  closeTab: (id: string) => void;
  /** Rename the active document (also used for export file names). */
  renameDoc: (name: string) => void;
  /** Saved state of a tab (live state for the active one). */
  tabState: (id: string) => TabState | undefined;
  /** Restore a whole session (autosave). */
  restoreTabs: (tabs: { id: string; state: TabState }[], active: string) => void;
  /** A saved tab, opened after the rest (in place of an empty start). */
  addTab: (id: string, state: TabState) => void;

  /** Add a zone; with a preset, its settings and name are used. With `on`, stacked on that zone. */
  addZone: (behaviour: BehaviourId, preset?: Preset, on?: number) => void;
  selectZone: (id: number | null) => void;
  /** `tag`: changes in a row with the same one are one undo step (by default, those to the same fields); null: a step of its own. */
  updateZone: (id: number, patch: Partial<Zone>, tag?: string | null) => void;
  setParam: (id: number, key: string, value: number) => void;
  /** Several settings at once, as one undo step: a keyed one changes at the playhead. `tag` as in updateZone. */
  setParams: (id: number, values: Record<string, number>, tag?: string) => void;
  resetParams: (id: number) => void;
  /** Keyframes (see engine/keys.ts): a key at loop time `t`, new or changed. */
  setKey: (id: number, key: string, t: number, value: number, tag?: string) => void;
  /** The ◆ button: key the setting at the playhead, or take the key there away. */
  toggleKey: (id: number, key: string) => void;
  /** Change a track (move, delete, ease keys). An empty track un-keys the setting. */
  editKeys: (id: number, key: string, fn: (keys: Key[]) => Key[], tag?: string) => void;
  setBehaviour: (id: number, behaviour: BehaviourId, preset?: Preset) => void;
  deleteZone: (id: number) => void;
  duplicateZone: (id: number) => void;
  moveZone: (id: number, delta: number) => void;
  /** Reorder: `ids` is the complete new draw order (back to front). */
  setZoneOrder: (ids: number[]) => void;
  /**
   * Move a zone of the active layer to another layer, with its pixels and
   * what's stacked on or clipped to it, and go there. `at`: where it goes in
   * that layer's draw order (default: on top).
   */
  moveZoneToLayer: (id: number, layer: string, at?: number) => void;
  /** Clip an effect onto `baseId` (moving it right above that zone and its clips), or release it with null. */
  clipZone: (id: number, baseId: number | null) => void;
  /**
   * Stack a zone (with what's on it) on `baseId`, right above that zone's
   * stack, so it moves along with it. null takes it off again.
   */
  stackZone: (id: number, baseId: number | null) => void;
  reroll: (id: number) => void;

  beginStroke: () => void;
  /** Assign pixels to `zoneId` (or remove them from it when erase=true). */
  paint: (indices: ArrayLike<number>, zoneId: number, erase: boolean) => void;
  endStroke: () => void;
  /** Mark pixels of a zone as piece `piece` (0 / erase removes the mark). */
  markPieces: (indices: ArrayLike<number>, zoneId: number, piece: number, erase: boolean) => void;
  /** A piece id not used yet in this zone. */
  freePieceId: (zoneId: number) => number;
  clearMarks: (zoneId: number) => void;
  /** Falling leaves: paint (or erase) pixels of the zone's area as the tree; rain and snow: as the ground. */
  markTree: (indices: ArrayLike<number>, zoneId: number, erase: boolean) => void;
  clearZone: (id: number) => void;
  growZone: (id: number, by: number) => void;

  setSettings: (patch: Partial<SceneSettings>) => void;

  setTool: (t: Tool) => void;
  /** Pick from the art: a colour for one of the zone's slots, or shapes for it. */
  startPick: (id: number, mode: "colour" | "stamp", slot?: string) => void;
  /** Back to the tool from before picking. */
  stopPick: () => void;
  /** Show the zone in this colour, without changing it; null: as it is. */
  previewPick: (hex: string | null) => void;
  setBrushSize: (n: number) => void;
  setOverwrite: (v: boolean) => void;
  setWand: (patch: {
    tolerance?: number; contiguous?: boolean; mode?: "object" | "colour"; auto?: boolean; objectTolerance?: number; aiSize?: AiSize;
  }) => void;
  setView: (patch: { zoom?: number; panX?: number; panY?: number }) => void;
  /** Zoom keeping the stage point (cx, cy) fixed; defaults to the stage centre. */
  /** Any zoom from 1 to 48 (not only whole ones), keeping the point at cx, cy (the stage's centre) still. */
  zoomAround: (zoom: number, cx?: number, cy?: number) => void;
  setPlaying: (p: boolean) => void;
  setFrame: (f: number) => void;
  stepFrame: (d: number) => void;
  set: (patch: Partial<Pick<State, "showMasks" | "panelsHidden" | "showPieces" | "compare" | "solo" | "pickerOpen" | "exportOpen" | "helpOpen" | "settingsOpen" | "wandAutoValue" | "keysOpen">>) => void;
  notify: (text: string, action?: ToastAction) => void;
  /** A notice for something that went wrong: it stays until dismissed. */
  fail: (text: string) => void;

  undo: () => void;
  redo: () => void;
}

const DEFAULT_SETTINGS: SceneSettings = { loopSeconds: 4, fps: 12 };
const HISTORY_LIMIT = 60;
let toastSeq = 0;
/** A button on a notice, e.g. Undo. */
export interface ToastAction {
  label: string;
  run: () => void;
}

/** What the current stroke took from other zones: zone id → pixels, and which zone painted. */
const took = new Map<number, number>();
let tookFor = 0;

/** Where the playhead is, as loop time (0..1): the time keys are set at. */
export function playhead(s: { frame: number; settings: SceneSettings }) {
  return s.frame / frameCount(s.settings);
}

export function nextZoneId(zones: Zone[]) {
  const used = new Set(zones.map((z) => z.id));
  for (let i = 1; i < 256; i++) if (!used.has(i)) return i;
  return -1;
}

export function zoneName(zones: Zone[], behaviour: BehaviourId, label?: string) {
  const base = label ?? getBehaviour(behaviour).label;
  const same = zones.filter((z) => z.name === base || z.name.startsWith(base + " ")).length;
  return same === 0 ? base : `${base} ${same + 1}`;
}

const PARTICLE_DEFAULT = "#fff3a8";
const STAR_DEFAULT = "#f4f6ff";
const SHINE_DEFAULT = "#ffffff";
const LEAF_DEFAULT = "#e0913a";
const RAIN_DEFAULT = "#9fc4e8";
export const defaultColour = (b: BehaviourId) =>
  b === "stars" ? STAR_DEFAULT : b === "shine" || b === "sparkle" ? SHINE_DEFAULT : b === "falling" ? LEAF_DEFAULT : b === "rain" ? RAIN_DEFAULT : b === "snow" ? SHINE_DEFAULT : PARTICLE_DEFAULT;

let tabSeq = 0;
const newTabId = () => `t${Date.now().toString(36)}${(tabSeq++).toString(36)}`;
const FIRST_TAB = newTabId();

/** Images whose tab brought its own zoom/pan along (the stage shouldn't re-fit). */
export const restoredViews = new WeakSet<PixelImage>();

/** Inactive tabs. The active tab's state is the store itself. */
const stash = new Map<string, TabState>();

const blankData = (image: PixelImage): LayerData => {
  const n = image.w * image.h;
  return { image, labels: new Uint8Array(n), fx: {}, pieces: new Uint8Array(n), zones: [], selectedZoneId: null, version: 0 };
};

/** Give incoming layers ids and blank zone maps. `parent`: the group they all go into. */
function buildLayers(list: LayerSource[], parent?: string) {
  const ids = list.map(() => newLayerId());
  const data: Record<string, LayerData> = {};
  const infos = list.map((l, i): LayerInfo => {
    const p = l.parent !== undefined && l.parent >= 0 && list[l.parent]?.group ? ids[l.parent] : parent;
    const info: LayerInfo = l.group || !l.image
      ? { id: ids[i], name: l.name, visible: l.visible, kind: "group", collapsed: !!l.collapsed }
      : { id: ids[i], name: l.name, visible: l.visible, blend: l.blend ?? "normal" };
    if (p) info.parent = p;
    if (!isGroup(info) && l.opacity !== undefined && l.opacity < 255) info.opacity = l.opacity;
    if (!isGroup(info)) data[info.id] = blankData(l.image!);
    return info;
  });
  return { infos: orderTree(infos), data, ids };
}

const emptyTab = (): TabState => ({
  image: null,
  imageName: "",
  nativeScale: 1,
  labels: new Uint8Array(0),
  fx: {},
  pieces: new Uint8Array(0),
  zones: [],
  ...singleLayer(),
  settings: DEFAULT_SETTINGS,
  art: undefined,
  selectedZoneId: null,
  past: [],
  future: [],
  zoom: 1,
  panX: 0,
  panY: 0,
  frame: 0,
  solo: null,
  fresh: true,
});

function captureTab(s: State): TabState {
  return {
    image: s.image, imageName: s.imageName, nativeScale: s.nativeScale, labels: s.labels, fx: s.fx, pieces: s.pieces,
    layers: s.layers, activeLayer: s.activeLayer, others: s.others,
    zones: s.zones, settings: s.settings, art: s.art, selectedZoneId: s.selectedZoneId, past: s.past, future: s.future,
    zoom: s.zoom, panX: s.panX, panY: s.panY, frame: s.frame, solo: s.solo,
  };
}


/**
 * A zone pointed at in a list (the timeline, the scene's zones): the stage
 * outlines it so you can tell which is which. Its layer, as zones on other
 * layers are listed too.
 */
export const useZoneHover = create<{ layer: string; id: number; from: string } | null>(() => null);
/** Hovers that zone from list `from`; leaving clears only the one it set. */
export function hoverZone(layer: string, id: number, on: boolean, from: string) {
  const h = useZoneHover.getState();
  if (on) useZoneHover.setState({ layer, id, from }, true);
  else if (h?.layer === layer && h.id === id && h.from === from) useZoneHover.setState(null, true);
}
/** A list going away (a shortcut can swap it out under the pointer) drops its hover. */
export function unhoverList(from: string) {
  if (useZoneHover.getState()?.from === from) useZoneHover.setState(null, true);
}

export const useStore = create<State>((set, get) => {
  const layerSnapshot = (layerId: string, d: Omit<LayerSnapshot, "layerId">): LayerSnapshot => ({
    layerId,
    labels: d.labels.slice(),
    fx: cloneFx(d.fx),
    pieces: d.pieces.slice(),
    zones: structuredClone(d.zones),
    selectedZoneId: d.selectedZoneId,
  });
  /** The active layer as it is now, and layer `also` with it when a step changes both. */
  const snapshot = (also?: { layerId: string; root: number }): Snapshot => {
    const s = get();
    return {
      ...layerSnapshot(s.activeLayer, s),
      settings: { ...s.settings },
      ...(also && s.others[also.layerId] ? { also: { ...layerSnapshot(also.layerId, s.others[also.layerId]), root: also.root } } : {}),
    };
  };

  /** Push an undo snapshot. Same `tag` within 700 ms coalesces (slider drags). */
  const commit = (tag = "", also?: { layerId: string; root: number }) => {
    const s = get();
    const now = performance.now();
    if (tag && s.lastCommit.tag === tag && now - s.lastCommit.at < 700) {
      set({ lastCommit: { tag, at: now } });
      return;
    }
    set({
      past: [...s.past.slice(-HISTORY_LIMIT + 1), snapshot(also)],
      future: [],
      lastCommit: { tag, at: now },
    });
  };

  const restoreOther = ({ layerId, root: _root, ...d }: LayerSnapshot & { root: number }) => {
    const { others, labelsVersion } = get();
    return others[layerId] ? { others: { ...others, [layerId]: { ...others[layerId], ...d, version: labelsVersion + 1 } } } : {};
  };

  const restore = (snap: Snapshot) => ({
    ...(snap.also && restoreOther(snap.also)),
    solo: snap.zones.some((z) => z.id === get().solo) ? get().solo : null,
    labels: snap.labels,
    fx: snap.fx,
    pieces: snap.pieces,
    zones: snap.zones,
    selectedZoneId: snap.selectedZoneId,
    settings: snap.settings,
    labelsVersion: get().labelsVersion + 1,
    labelsTick: get().labelsTick + 1,
  });

  /** A setting's keys, including the behaviour's starting ones; [] when not keyed. */
  const trackOf = (z: Zone, key: string) => zoneTracks(z)[key] ?? [];

  const mapZone = (id: number, fn: (z: Zone) => Zone) =>
    set({ zones: get().zones.map((z) => (z.id === id ? fn(z) : z)) });

  /** Put a tab's state into the store (the outgoing one must be stashed first). */
  const show = (id: string, t: TabState) => {
    const { fresh, ...doc } = t;
    // A tab that was already on screen keeps its zoom and pan.
    if (!fresh && doc.image) restoredViews.add(doc.image);
    set({
      ...doc,
      // A tab without art animated by hand clears the last one's.
      art: doc.art,
      activeTab: id,
      labelsVersion: get().labelsVersion + 1,
      labelsTick: get().labelsTick + 1,
      lastCommit: { tag: "", at: 0 },
      pickingFor: null,
      pickPreview: null,
      pickerOpen: false,
      tool: get().tool === "picker" ? "view" : get().tool,
    });
  };

  /** The active layer's data, as it is right now. */
  const activeData = (s: State): LayerData => ({
    image: s.image!, labels: s.labels, fx: s.fx, pieces: s.pieces, zones: s.zones,
    selectedZoneId: s.selectedZoneId, version: s.labelsVersion,
  });
  /** Make `d` the active layer (the previous one must be stashed already). */
  const activate = (id: string, d: LayerData, others: Record<string, LayerData>) => {
    // Another layer of the same picture: the view stays where it is.
    restoredViews.add(d.image);
    set({
      activeLayer: id,
      others,
      image: d.image, labels: d.labels, fx: d.fx, pieces: d.pieces, zones: d.zones,
      selectedZoneId: d.selectedZoneId,
      solo: null,
      pickingFor: null,
      pickPreview: null,
      tool: get().tool === "picker" ? "view" : get().tool,
      labelsVersion: get().labelsVersion + 1,
      labelsTick: get().labelsTick + 1,
      lastCommit: { tag: "", at: 0 },
    });
  };

  /**
   * Bring the layer tree back in order after it changed: drop emptied
   * groups, refresh the flattened picture of groups animated as one, and
   * move work off anything that can't be worked on (a deleted layer, a
   * plain group). `prefer`: where work goes when the active layer is gone.
   */
  const tidy = (prefer?: string) => {
    let s = get();
    if (!s.image) return;
    // A group animated as one can't hold art animated by hand (moved into it, say): it lets go.
    const art = s.art;
    if (art) {
      const by0 = indexLayers(s.layers);
      const holds = (g: LayerInfo) => isGroup(g) && !!g.merged && s.layers.some((k) => art.cels[k.id] && isInside(by0, k, g.id));
      if (s.layers.some(holds)) {
        set({ layers: s.layers.map((l) => (holds(l) ? { ...l, merged: false } : l)) });
        get().notify("A group with art animated by hand in it can't be animated as one layer: it's a plain group again");
        s = get();
      }
    }
    const next = orderTree(s.layers);
    const by = indexLayers(next);
    const { w, h } = s.image!;
    const imageOf = (id: string) => (id === s.activeLayer ? s.image : s.others[id]?.image);

    let others = s.others;
    let image = s.image;
    for (const g of next) {
      if (!isGroup(g) || !g.merged) continue;
      const data = flattenGroup(next, g, imageOf, w * h);
      const cur = imageOf(g.id);
      if (cur && cur.data.length === data.length && cur.data.every((v, i) => v === data[i])) continue;
      const fresh: PixelImage = { w, h, data };
      if (g.id === s.activeLayer) {
        // Same canvas, new contents: the view stays where it is.
        restoredViews.add(fresh);
        image = fresh;
      } else {
        if (others === s.others) others = { ...others };
        others[g.id] = others[g.id] ? { ...others[g.id], image: fresh } : blankData(fresh);
      }
    }
    if (others !== s.others || image !== s.image) {
      set({ others, image, ...(image !== s.image ? { labelsVersion: s.labelsVersion + 1, labelsTick: s.labelsTick + 1 } : {}) });
    }

    const leaves = next.filter((l) => !isGroup(l));
    let a = by.get(s.activeLayer) ?? by.get(prefer ?? "") ?? leaves[leaves.length - 1];
    if (a && isGroup(a) && !a.merged) {
      const group = a.id;
      const inside = subtree(next, group);
      a = [...leaves].reverse().find((l) => inside.has(l.id)) ?? a;
    }
    if (a && a.id !== s.activeLayer) get().selectLayer(a.id);

    s = get();
    // Its last layer animated by hand gone: the document is a still again.
    if (s.art && !next.some((l) => s.art!.cels[l.id])) set({ art: undefined });
    const orphans = Object.keys(s.others).filter((id) => !by.has(id));
    if (next === s.layers && !orphans.length) return;
    const kept = { ...s.others };
    for (const id of orphans) delete kept[id];
    // Undo steps of a deleted layer have nothing to return to. One that
    // changed two layers keeps the part of the layer that's still there.
    const reachable = (list: Snapshot[]) => list.flatMap((p): Snapshot[] => {
      const { also, ...own } = p;
      const there = also && by.has(also.layerId);
      if (by.has(p.layerId)) return [!also || there ? p : own];
      if (!there) return [];
      const { root: _root, ...other } = also;
      return [{ ...other, settings: p.settings }];
    });
    set({
      layers: next,
      others: orphans.length ? kept : s.others,
      past: orphans.length ? reachable(s.past) : s.past,
      future: orphans.length ? reachable(s.future) : s.future,
    });
  };

  /** An undone or redone step can be a group's that is no longer animated as one: it has its zones back, but nothing is worked on there. */
  const offPlainGroup = () => {
    const l = get().layers.find((o) => o.id === get().activeLayer);
    if (l && isGroup(l) && !l.merged) tidy();
  };

  return {
    loadLayers: (name, list, durations) => {
      const s = get();
      const { infos, data, ids } = buildLayers(list);
      const leaves = infos.filter((l) => !isGroup(l));
      if (!leaves.length) return [];
      const { art, notes } = durations
        ? readArt(durations, list.flatMap((l, i) => (l.frames && !l.group ? [{ id: ids[i], frames: l.frames }] : [])))
        : { art: undefined, notes: [] };
      // Work starts on the topmost visible layer.
      const by = indexLayers(infos);
      const top = [...leaves].reverse().find((l) => isShown(by, l)) ?? leaves[0];
      const { [top.id]: first, ...others } = data;
      set({
        image: first.image,
        imageName: name,
        nativeScale: 1,
        labels: first.labels, fx: first.fx, pieces: first.pieces,
        zones: [],
        layers: infos,
        activeLayer: top.id,
        others,
        art,
        settings: onePass(s.settings, art),
        selectedZoneId: null,
        solo: null,
        pickingFor: null,
        past: [],
        future: [],
        frame: 0,
        labelsVersion: s.labelsVersion + 1,
        labelsTick: s.labelsTick + 1,
      });
      return notes;
    },

    addLayer: (img, name) => {
      const s = get();
      if (!s.image) return false;
      if (img.w !== s.image.w || img.h !== s.image.h) {
        get().notify(`Layers must be ${s.image.w}×${s.image.h} like the document (this one is ${img.w}×${img.h})`);
        return false;
      }
      const id = newLayerId();
      const at = s.layers.findIndex((l) => l.id === s.activeLayer) + 1;
      const parent = s.layers[at - 1]?.parent;
      const layers = [...s.layers];
      layers.splice(at, 0, parent ? { id, name, visible: true, parent } : { id, name, visible: true });
      set({ layers });
      activate(id, blankData(img), { ...s.others, [s.activeLayer]: activeData(s) });
      tidy();
      return true;
    },

    addLayers: (list) => {
      const s = get();
      if (!s.image) return 0;
      const size = s.image.w * s.image.h;
      const at = s.layers.findIndex((l) => l.id === s.activeLayer) + 1;
      if (list.some((l) => !l.group && l.image?.data.length !== size)) return 0;
      const { infos, data } = buildLayers(list, s.layers[at - 1]?.parent);
      const leaves = infos.filter((l) => !isGroup(l));
      if (!leaves.length) return 0;
      const layers = [...s.layers];
      layers.splice(at, 0, ...infos);
      set({ layers, others: { ...s.others, ...data } });
      get().selectLayer(leaves[leaves.length - 1].id);
      tidy();
      return leaves.length;
    },

    replaceImages: (images) => {
      const s = get();
      if (!s.image) return 0;
      const size = s.image.w * s.image.h;
      let image = s.image;
      let others = s.others;
      let n = 0;
      for (const [id, img] of images) {
        if (img.w !== s.image.w || img.h !== s.image.h || img.data.length !== size) continue;
        // Art animated by hand is the file's, frame by frame: it isn't swapped for a still.
        if (s.art?.cels[id]) continue;
        if (id === s.activeLayer) {
          // Same canvas, new contents: the view stays where it is.
          restoredViews.add(img);
          image = img;
        } else if (others[id]) {
          if (others === s.others) others = { ...others };
          others[id] = { ...others[id], image: img };
        } else continue;
        n++;
      }
      if (!n) return 0;
      set({ image, others, labelsVersion: s.labelsVersion + 1, labelsTick: s.labelsTick + 1 });
      tidy();
      return n;
    },

    selectLayer: (id) => {
      const s = get();
      const d = s.others[id];
      if (id === s.activeLayer || !d || !s.image) return;
      const others = { ...s.others, [s.activeLayer]: activeData(s) };
      delete others[id];
      activate(id, d, others);
    },

    deleteLayer: (id) => {
      const s = get();
      const gone = subtree(s.layers, id);
      const rest = s.layers.filter((l) => !gone.has(l.id));
      if (!gone.size || !rest.some((l) => !isGroup(l))) return;
      // If the active layer goes, work moves to the layer below (or above).
      const i = s.layers.findIndex((l) => l.id === id);
      const free = (l: LayerInfo) => !isGroup(l) && !gone.has(l.id);
      const next = s.layers.slice(0, i).reverse().find(free) ?? s.layers.slice(i).find(free);
      set({ layers: rest });
      tidy(next?.id);
    },

    updateLayer: (id, patch) => {
      const art = get().art;
      if (patch.merged && art && [...subtree(get().layers, id)].some((k) => art.cels[k])) {
        return get().notify("This group has art animated by hand: it can't be animated as one layer");
      }
      set({ layers: get().layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
      if ("visible" in patch || "blend" in patch || "opacity" in patch || "merged" in patch) tidy();
    },

    setLayerOrder: (ids) => {
      const s = get();
      const by = new Map(s.layers.map((l) => [l.id, l]));
      const layers = ids.map((i) => by.get(i)).filter((l): l is LayerInfo => !!l);
      if (layers.length !== s.layers.length) return;
      set({ layers });
      tidy();
    },

    moveLayer: (id, parent, above) => {
      const s = get();
      const moving = subtree(s.layers, id);
      if (!moving.size || (parent && moving.has(parent)) || (above && moving.has(above))) return;
      const block = s.layers.filter((l) => moving.has(l.id)).map((l) => {
        if (l.id !== id) return l;
        const { parent: _p, ...rest } = l;
        return parent ? { ...rest, parent } : rest;
      });
      const rest = s.layers.filter((l) => !moving.has(l.id));
      // Above a sibling means right after it in the list (after a group's
      // own entry, which closes its contents); the bottom of a group is
      // where its contents start.
      let at = 0;
      if (above) at = rest.findIndex((l) => l.id === above) + 1;
      else if (parent) {
        const inside = subtree(rest, parent);
        at = Math.max(0, rest.findIndex((l) => inside.has(l.id)));
      }
      rest.splice(at, 0, ...block);
      set({ layers: rest });
      tidy();
    },

    groupLayers: (ids) => {
      const s = get();
      const by = indexLayers(s.layers);
      const picked = new Set(ids.filter((id) => by.has(id)));
      // A pick inside another pick goes along with it.
      const roots = [...picked].filter((id) => ![...picked].some((o) => o !== id && isInside(by, by.get(id)!, o)));
      if (!roots.length) return null;
      const moving = new Set(roots.flatMap((id) => [...subtree(s.layers, id)]));
      const index = new Map(s.layers.map((l, i) => [l.id, i]));
      const top = by.get(roots.reduce((a, b) => (index.get(a)! > index.get(b)! ? a : b)))!;
      const id = newLayerId();
      const taken = new Set(s.layers.map((l) => l.name));
      let n = s.layers.filter(isGroup).length + 1;
      while (taken.has(`Group ${n}`)) n++;
      const group: LayerInfo = { id, name: `Group ${n}`, visible: true, kind: "group", ...(top.parent ? { parent: top.parent } : {}) };
      const block = s.layers.filter((l) => moving.has(l.id)).map((l) => (roots.includes(l.id) ? { ...l, parent: id } : l));
      const rest = s.layers.filter((l) => !moving.has(l.id));
      const at = s.layers.slice(0, index.get(top.id)!).filter((l) => !moving.has(l.id)).length;
      rest.splice(at, 0, ...block, group);
      set({ layers: rest });
      tidy();
      return id;
    },

    ungroup: (id) => {
      const s = get();
      const g = s.layers.find((l) => l.id === id);
      if (!g || !isGroup(g)) return;
      const layers = s.layers.flatMap((l) => {
        if (l.id === id) return [];
        if (l.parent !== id) return [l];
        const { parent: _p, ...rest } = l;
        return [g.parent ? { ...rest, parent: g.parent } : rest];
      });
      set({ layers });
      tidy([...s.layers].reverse().find((l) => l.parent === id && !isGroup(l))?.id);
    },

    tabs: [{ id: FIRST_TAB }],
    activeTab: FIRST_TAB,

    newTab: () => {
      const s = get();
      stash.set(s.activeTab, captureTab(s));
      const id = newTabId();
      set({ tabs: [...s.tabs, { id }] });
      show(id, emptyTab());
    },

    switchTab: (id) => {
      const s = get();
      if (id === s.activeTab) return;
      const t = stash.get(id);
      if (!t) return;
      stash.set(s.activeTab, captureTab(s));
      stash.delete(id);
      show(id, t);
    },

    closeTab: (id) => {
      const s = get();
      const i = s.tabs.findIndex((t) => t.id === id);
      if (i < 0) return;
      if (s.tabs.length === 1) {
        // Always keep one tab: closing the last one empties it, under a new id so an
        // Aseprite session tied to the old one doesn't take up what opens here next.
        const fresh = newTabId();
        set({ tabs: [{ id: fresh }] });
        show(fresh, emptyTab());
        return;
      }
      const tabs = s.tabs.filter((t) => t.id !== id);
      if (id === s.activeTab) {
        const next = tabs[Math.min(i, tabs.length - 1)].id;
        const t = stash.get(next)!;
        stash.delete(next);
        set({ tabs });
        show(next, t);
      } else {
        stash.delete(id);
        set({ tabs });
      }
    },

    renameDoc: (name) => {
      const n = name.trim();
      if (n) set({ imageName: n });
    },

    tabState: (id) => (id === get().activeTab ? captureTab(get()) : stash.get(id)),

    restoreTabs: (list, active) => {
      if (!list.length) return;
      stash.clear();
      for (const t of list) if (t.id !== active) stash.set(t.id, { ...t.state, fresh: true });
      const cur = list.find((t) => t.id === active) ?? list[0];
      set({ tabs: list.map((t) => ({ id: t.id })) });
      show(cur.id, { ...cur.state, fresh: true });
    },

    addTab: (id, state) => {
      const s = get();
      if (s.tabs.some((t) => t.id === id)) return;
      // In place of an empty start only: restoreTabs drops every other tab, and autosave deletes them.
      if (!s.image && s.tabs.length === 1) return s.restoreTabs([{ id, state }], id);
      stash.set(id, { ...state, fresh: true });
      set({ tabs: [...s.tabs, { id }] });
    },

    image: null,
    imageName: "",
    nativeScale: 1,
    labels: new Uint8Array(0),
    fx: {},
    pieces: new Uint8Array(0),
    zones: [],
    ...singleLayer(),
    settings: DEFAULT_SETTINGS,
    labelsVersion: 0,
    labelsTick: 0,
    selectedZoneId: null,

    tool: "view",
    brushSize: 3,
    overwrite: true,
    wandTolerance: 24,
    wandContiguous: true,
    wandMode: "object",
    wandAiSize: "auto",
    wandAuto: true,
    objectTolerance: 60,
    wandAutoValue: null,

    zoom: 1,
    panX: 0,
    panY: 0,

    playing: true,
    keysOpen: false,
    frame: 0,
    showMasks: false,
    panelsHidden: false,
    showPieces: false,
    compare: false,
    solo: null,
    pickerOpen: false,
    exportOpen: false,
    helpOpen: false,
    settingsOpen: false,
    pickingFor: null,
    pickMode: "colour",
    pickSlot: "main",
    pickFrom: "view",
    pickPreview: null,
    toast: null,

    past: [],
    future: [],
    lastCommit: { tag: "", at: 0 },

    loadImage: (img, name, nativeScale) => {
      const s = get();
      // Keep zones and masks when the new image has the same size: handy for
      // re-pasting an edited version of the same scene from Aseprite.
      // Art animated by hand isn't swapped for a still (see replaceImages).
      const keep = s.image && s.image.w === img.w && s.image.h === img.h;
      if (keep && handDrawn(s)) return get().notify("This layer is animated by hand: its picture comes from its file's frames");
      if (s.image) commit();
      set({
        image: img,
        // A same-size image replaces the active layer's picture; anything
        // else starts a fresh single-layer document.
        ...(keep ? { layers: [...s.layers] } : { ...singleLayer(name.replace(/\.[^.]+$/, "") || "Layer 1"), imageName: name, art: undefined }),
        nativeScale,
        labels: keep ? s.labels : new Uint8Array(img.w * img.h),
        fx: keep ? s.fx : {},
        pieces: keep ? s.pieces : new Uint8Array(img.w * img.h),
        zones: keep ? s.zones : [],
        selectedZoneId: keep ? s.selectedZoneId : null,
        labelsVersion: s.labelsVersion + 1,
        labelsTick: s.labelsTick + 1,
        frame: 0,
        solo: keep ? s.solo : null,
        ...(keep ? {} : { past: [], future: [] }),
      });
      if (keep) get().notify("Same size as before: zones kept");
    },

    replaceDoc: (doc) =>
      set({
        ...doc,
        art: doc.art,
        ...(doc.layers?.length ? {} : singleLayer()),
        selectedZoneId: doc.zones.length ? doc.zones[doc.zones.length - 1].id : null,
        solo: null,
        pickingFor: null,
        labelsVersion: get().labelsVersion + 1,
        labelsTick: get().labelsTick + 1,
        past: [],
        future: [],
        frame: 0,
      }),

    closeImage: () =>
      set({
        image: null,
        art: undefined,
        imageName: "",
        labels: new Uint8Array(0),
        fx: {},
        pieces: new Uint8Array(0),
        zones: [],
        ...singleLayer(),
        selectedZoneId: null,
        past: [],
        future: [],
        tool: "view",
        solo: null,
        pickingFor: null,
      }),

    addZone: (behaviour, preset, on) => {
      const s = get();
      if (handDrawn(s) && !effectOnly(behaviour)) return refuseMotion(s);
      const id = nextZoneId(s.zones);
      if (id < 0) return get().notify("Zone limit reached");
      commit();
      const zone: Zone = {
        id,
        name: zoneName(s.zones, behaviour, preset?.label),
        behaviour,
        visible: true,
        seed: Math.floor(Math.random() * 1e6),
        params: { ...defaultParams(behaviour), ...preset?.params },
        color: preset?.color ?? defaultColour(behaviour),
        ...(preset && { preset: preset.id }),
      };
      const zones = [...s.zones, zone];
      if (on !== undefined) zones.splice(stackEnd(s.zones, on), 0, zones.pop()!);
      // Without stacking, "on top" is right above it: painted over it, it plays on what that one moves.
      const stack = on !== undefined && stackingOn();
      set({ zones: releaseOrphans(stack ? zones.map((z) => (z === zone ? { ...z, on } : z)) : zones), selectedZoneId: id, tool: "brush", pickerOpen: false, solo: null });
      count("mode", behaviour);
      // The first zone on a picture (on any of its layers): one more artwork being animated.
      if (!s.zones.length && !Object.values(s.others).some((l) => l.zones.length)) count("artwork");
    },

    selectZone: (id) => {
      const { tool, pickingFor } = get();
      if (tool === "picker" && id !== pickingFor) get().stopPick();
      set({ selectedZoneId: id });
    },

    updateZone: (id, patch, tag) => {
      commit(tag === null ? "" : tag ?? `zone:${id}:${Object.keys(patch).join(",")}`);
      mapZone(id, (z) => ({ ...z, ...patch }));
    },

    setParam: (id, key, value) => {
      const z = get().zones.find((o) => o.id === id);
      // A keyed setting changes at the playhead: a key there, new or moved.
      if (z && isKeyed(z, key)) return get().setKey(id, key, playhead(get()), value, `param:${id}:${key}`);
      commit(`param:${id}:${key}`);
      mapZone(id, (z) => ({ ...z, params: { ...z.params, [key]: value } }));
    },

    setParams: (id, values, tag) => {
      const z = get().zones.find((o) => o.id === id);
      if (!z) return;
      commit(tag ?? `params:${id}:${Object.keys(values).join(",")}`);
      const t = playhead(get());
      const params = { ...z.params }, keys = { ...z.keys };
      let moved = false;
      for (const [key, value] of Object.entries(values)) {
        if (isKeyed(z, key)) {
          keys[key] = setKey(trackOf(z, key), t, value);
          moved = true;
        } else params[key] = value;
      }
      mapZone(id, (o) => ({ ...o, params, ...(moved ? { keys } : {}) }));
    },

    resetParams: (id) => {
      commit();
      mapZone(id, (z) => ({ ...z, params: defaultParams(z.behaviour), keys: undefined }));
    },

    setKey: (id, key, t, value, tag) => {
      commit(tag ?? `key:${id}:${key}:${t}`);
      mapZone(id, (z) => ({ ...z, keys: { ...z.keys, [key]: setKey(trackOf(z, key), t, value) } }));
    },

    toggleKey: (id, key) => {
      const z = get().zones.find((o) => o.id === id);
      if (!z) return;
      const t = playhead(get());
      const keys = trackOf(z, key);
      commit();
      if (!keys.length) {
        // The first key holds the setting as it is now.
        const v = param(z.params, getBehaviour(z.behaviour), key);
        mapZone(id, (o) => ({ ...o, keys: { ...o.keys, [key]: [{ t, v }] } }));
      } else if (keys.some((k) => Math.abs(k.t - t) < SAME_KEY)) {
        const left = keys.filter((k) => Math.abs(k.t - t) >= SAME_KEY);
        // Taking the last key away leaves the setting where it was.
        mapZone(id, (o) => ({ ...o, keys: { ...o.keys, [key]: left }, params: left.length ? o.params : { ...o.params, [key]: keys[0].v } }));
      } else {
        mapZone(id, (o) => ({ ...o, keys: { ...o.keys, [key]: setKey(keys, t, trackValue(keys, t)) } }));
      }
    },

    editKeys: (id, key, fn, tag) => {
      const z = get().zones.find((o) => o.id === id);
      if (!z) return;
      const before = trackOf(z, key);
      const after = sortKeys(fn(before));
      commit(tag);
      mapZone(id, (o) => ({
        ...o,
        keys: { ...o.keys, [key]: after },
        // Un-keyed: the slider keeps the value it showed.
        params: after.length || !before.length ? o.params : { ...o.params, [key]: trackValue(before, playhead(get())) },
      }));
    },

    setBehaviour: (id, behaviour, preset) => {
      if (handDrawn(get()) && !effectOnly(behaviour)) return refuseMotion(get());
      commit();
      const s = get();
      const old = s.zones.find((z) => z.id === id);
      if (old && old.behaviour !== behaviour) count("mode", behaviour);
      if (old && isOverlay(old.behaviour) !== isOverlay(behaviour)) {
        // Move the painted pixels between the zone map and the zone's own mask.
        if (isOverlay(old.behaviour)) {
          // Without stacking a moving zone keeps a mask of its own too, over the others.
          if (stackingOn()) {
            const from = s.fx[id];
            delete s.fx[id];
            if (from) for (let i = 0; i < from.length; i++) if (from[i] && s.labels[i] === 0) s.labels[i] = id;
          }
        } else {
          dropMarks(s, id);
          const to = fxPlane(s.fx, id, s.labels.length);
          for (let i = 0; i < s.labels.length; i++) {
            if (s.labels[i] !== id) continue;
            s.labels[i] = 0;
            s.pieces[i] = 0;
            to[i] = id;
          }
        }
        set({ labelsVersion: s.labelsVersion + 1, labelsTick: s.labelsTick + 1 });
      }
      mapZone(id, (z) => {
        // An automatic name follows the new behaviour; a custom one is kept.
        const auto = z.name.startsWith(getBehaviour(z.behaviour).label) || ALL_PRESETS.some((p) => z.name.startsWith(p.label));
        const others = get().zones.filter((o) => o.id !== id);
        const name = auto ? zoneName(others, behaviour, preset?.label) : z.name;
        return {
          ...z, behaviour, name, preset: preset?.id,
          params: { ...defaultParams(behaviour), ...preset?.params },
          keys: behaviour === z.behaviour ? z.keys : undefined,
          // Plugs whose socket means something else in the new mode come out (sockets.ts).
          graph: graphForMode(z.graph, z.behaviour, behaviour),
          // Opacity and Blend are an effect's: a motion zone has neither.
          ...(isOverlay(behaviour) ? {} : { opacity: undefined, blend: undefined }),
          ...(behaviour === z.behaviour ? {} : { colors: undefined }),
          // Light effects start out in their own colour rather than a particle colour.
          color: preset?.color ?? (behaviour !== z.behaviour && defaultColour(behaviour) !== defaultColour(z.behaviour) ? defaultColour(behaviour) : z.color),
        };
      });
      set({ zones: releaseOrphans(get().zones) });
    },

    deleteZone: (id) => {
      if (get().pickingFor === id) get().stopPick();
      commit();
      const s = get();
      const back = belowOf(s.zones, id);
      for (let i = 0; i < s.labels.length; i++) if (s.labels[i] === id) s.pieces[i] = 0, s.labels[i] = back;
      dropMarks(s, id);
      delete s.fx[id];
      const zones = releaseOrphans(s.zones.filter((z) => z.id !== id));
      set({
        zones,
        solo: s.solo === id ? null : s.solo,
        selectedZoneId: s.selectedZoneId === id ? (zones.at(-1)?.id ?? null) : s.selectedZoneId,
        labelsVersion: s.labelsVersion + 1,
        labelsTick: s.labelsTick + 1,
      });
    },

    duplicateZone: (id) => {
      // Copies the settings only. Pixels belong to one zone at a time.
      const s = get();
      const src = s.zones.find((z) => z.id === id);
      const nid = nextZoneId(s.zones);
      if (!src || nid < 0) return;
      commit();
      const copy: Zone = { ...structuredClone(src), id: nid, name: `${src.name} copy`, seed: Math.floor(Math.random() * 1e6) };
      const idx = s.zones.findIndex((z) => z.id === id);
      const zones = [...s.zones];
      zones.splice(idx + 1, 0, copy);
      set({ zones, selectedZoneId: nid, tool: "brush" });
      get().notify("Settings copied. Paint where the copy should apply");
    },

    moveZone: (id, delta) => {
      const zones = get().zones;
      const i = zones.findIndex((z) => z.id === id);
      if (i < 0) return;
      // A zone moves with what's stacked on it, past the next zone and what's on that.
      const run = (k: number) => {
        const block = stackBlock(zones, zones[k].id);
        let e = k + 1;
        while (e < zones.length && block.has(zones[e].id)) e++;
        return e;
      };
      const e = run(i);
      let order: Zone[];
      if (delta > 0) {
        if (e >= zones.length) return;
        const f = run(e);
        order = [...zones.slice(0, i), ...zones.slice(e, f), ...zones.slice(i, e), ...zones.slice(f)];
      } else {
        if (i === 0) return;
        // The start of the run just below: walk down from its top to where it sits on nothing (or on the same zone as this one).
        const own = belowOf(zones, id);
        const bases = stackBases(zones);
        let k = i - 1;
        while (zones[k].id !== own) {
          const b = bases[k] ?? (isClipped(zones[k]) ? clipBase(zones, k) : undefined);
          if (!b || b.id === own) break;
          k = zones.indexOf(b);
        }
        order = [...zones.slice(0, k), ...zones.slice(i, e), ...zones.slice(k, i), ...zones.slice(e)];
      }
      commit();
      set({ zones: releaseOrphans(order) });
    },

    setZoneOrder: (ids) => {
      const s = get();
      const byId = new Map(s.zones.map((z) => [z.id, z]));
      const zones = ids.map((id) => byId.get(id)).filter((z): z is Zone => !!z);
      if (zones.length !== s.zones.length || zones.every((z, i) => z === s.zones[i])) return;
      commit();
      set({ zones: releaseOrphans(zones) });
    },

    moveZoneToLayer: (id, layer, at) => {
      const s = get();
      const info = s.layers.find((l) => l.id === layer);
      const to = s.others[layer];
      if (!info || !to || (isGroup(info) && !info.merged) || !s.zones.some((z) => z.id === id)) return;
      if (!takesZone(s, id, layer)) return refuseMotion({ ...s, activeLayer: layer });
      const moved = carryZone(activeData(s), to, id, at ?? to.zones.length);
      if (!moved) return get().notify("Zone limit reached");
      commit("", { layerId: layer, root: moved.to.selectedZoneId! });
      const version = s.labelsVersion + 1;
      const { labels, fx, pieces, zones, selectedZoneId } = moved.from;
      set({
        labels, fx, pieces, zones, selectedZoneId,
        others: { ...s.others, [layer]: { ...moved.to, version } },
        labelsVersion: version,
        labelsTick: s.labelsTick + 1,
      });
      get().selectLayer(layer);
    },

    clipZone: (id, baseId) => {
      const s = get();
      const z = s.zones.find((o) => o.id === id);
      if (!z || !CLIPPABLE.has(z.behaviour)) return;
      if (baseId === null) {
        if (isClipped(z)) get().setParam(id, "clip", 0);
        return;
      }
      const base = s.zones.find((o) => o.id === baseId);
      if (!base || !CLIP_BASES.has(base.behaviour)) return;
      commit();
      const zones = s.zones.filter((o) => o.id !== id);
      // Right above the base and the effects already clipped to it.
      let at = zones.indexOf(base) + 1;
      while (at < zones.length && isClipped(zones[at])) at++;
      zones.splice(at, 0, { ...z, params: { ...z.params, clip: 1 } });
      set({ zones: releaseOrphans(zones), selectedZoneId: id });
    },

    stackZone: (id, baseId) => {
      const s = get();
      const z = s.zones.find((o) => o.id === id);
      if (!z) return;
      const block = stackBlock(s.zones, id);
      const from = z.on !== undefined && stackBases(s.zones)[s.zones.indexOf(z)];
      if (baseId === null) {
        if (!from) return;
        commit();
        // Off the stack: right above it, so the zones still on it stay there.
        const rest = s.zones.filter((o) => !block.has(o.id));
        const moved = s.zones.filter((o) => block.has(o.id)).map((o) => (o.id === id ? unstacked(o) : o));
        rest.splice(stackEnd(rest, from.id), 0, ...moved);
        set({ zones: releaseOrphans(rest), selectedZoneId: id });
        return;
      }
      const base = s.zones.find((o) => o.id === baseId);
      if (!base || !CARRIERS.has(base.behaviour) || !canRide(z) || block.has(baseId)) return;
      commit();
      const rest = s.zones.filter((o) => !block.has(o.id));
      const moved = s.zones.filter((o) => block.has(o.id)).map((o) => (o.id === id ? { ...o, on: baseId } : o));
      rest.splice(stackEnd(rest, baseId), 0, ...moved);
      set({ zones: releaseOrphans(rest), selectedZoneId: id });
    },

    reroll: (id) => {
      commit();
      mapZone(id, (z) => ({ ...z, seed: Math.floor(Math.random() * 1e6) }));
    },

    beginStroke: () => {
      took.clear();
      commit();
    },

    paint: (indices, zoneId, erase) => {
      const s = get();
      const zone = s.zones.find((z) => z.id === zoneId);
      const effect = !!zone && isOverlay(zone.behaviour);
      const n = s.labels.length;
      if (effect || (!erase && !stackingOn())) {
        // An effect has a mask of its own: painting it takes nothing from anyone.
        // Without stacking, neither does a moving zone: it keeps its pixels in
        // a mask of its own too, and plays on top of the zones under it.
        const map = fxPlane(s.fx, zoneId, n);
        for (let i = 0; i < indices.length; i++) map[indices[i]] = erase ? 0 : zoneId;
      } else if (erase) {
        // Erasing a zone that's stacked on another shows the one below again.
        const back = belowOf(s.zones, zoneId);
        const own = s.fx[zoneId];
        const kept = moverAt(s, zoneId);
        for (let i = 0; i < indices.length; i++) {
          const p = indices[i];
          if (own?.[p]) {
            own[p] = 0;
            if (s.labels[p] !== zoneId && !kept(p)) s.pieces[p] = 0;
          }
          if (s.labels[p] === zoneId) s.labels[p] = back, s.pieces[p] = 0;
        }
      } else {
        // Stacking: one zone per pixel. Taking from the zones it's stacked on
        // is fine: they still cover those pixels, and it goes on top of them.
        const map = s.labels, pieces = s.pieces;
        const under = new Uint8Array(256);
        under[0] = 1;
        for (let b = belowOf(s.zones, zoneId); b; b = belowOf(s.zones, b)) under[b] = 1;
        // Moving zones painted over others while stacking was off hold pixels in masks of their own.
        const own = s.zones.filter((z) => z.id !== zoneId && !under[z.id] && !isOverlay(z.behaviour) && s.fx[z.id]).map((z) => [z.id, s.fx[z.id]] as const);
        const claimed = (p: number) => own.find(([, m]) => m[p])?.[0] ?? 0;
        for (let i = 0; i < indices.length; i++) {
          const p = indices[i];
          const was = map[p];
          if (was === zoneId && !claimed(p)) continue;
          if (!s.overwrite && (!under[was] || claimed(p))) continue;
          // A pixel that changes zone loses its piece mark.
          for (let o = claimed(p); o; o = claimed(p)) {
            took.set(o, (took.get(o) ?? 0) + 1), (tookFor = zoneId);
            s.fx[o][p] = 0;
            pieces[p] = 0;
          }
          if (was === zoneId) continue;
          if (!under[was]) took.set(was, (took.get(was) ?? 0) + 1), (tookFor = zoneId);
          if (was) pieces[p] = 0;
          map[p] = zoneId;
        }
      }
      if (s.image) markDirty(indices, s.image.w);
      set({ labelsTick: s.labelsTick + 1 });
    },

    markPieces: (indices, zoneId, piece, erase) => {
      const s = get();
      for (let i = 0; i < indices.length; i++) {
        const p = indices[i];
        if (s.labels[p] === zoneId || s.fx[zoneId]?.[p]) s.pieces[p] = erase ? 0 : piece;
      }
      if (s.image) markDirty(indices, s.image.w);
      set({ labelsTick: s.labelsTick + 1 });
    },

    freePieceId: (zoneId) => {
      const s = get();
      const used = new Uint8Array(256);
      for (let i = 0; i < s.labels.length; i++) if (s.labels[i] === zoneId || s.fx[zoneId]?.[i]) used[s.pieces[i]] = 1;
      let top = 0;
      for (let k = 1; k < 256; k++) if (used[k]) top = k;
      if (top < 255) return top + 1;
      for (let k = 1; k < 256; k++) if (!used[k]) return k;
      return 255;
    },

    markTree: (indices, zoneId, erase) => {
      const s = get();
      const zone = s.zones.find((z) => z.id === zoneId);
      if (!zone) return;
      // Only inside the painted area: that's where leaves are drawn.
      const tree = new Set(zone.tree);
      for (let i = 0; i < indices.length; i++) {
        const p = indices[i];
        if (erase) tree.delete(p);
        else if (s.fx[zoneId]?.[p]) tree.add(p);
      }
      mapZone(zoneId, (z) => ({ ...z, tree: [...tree].sort((a, b) => a - b) }));
      if (s.image) markDirty(indices, s.image.w);
      set({ labelsTick: get().labelsTick + 1 });
    },

    clearMarks: (zoneId) => {
      commit();
      const s = get();
      const zone = s.zones.find((z) => z.id === zoneId);
      const own = zone && !isOverlay(zone.behaviour) ? s.fx[zoneId] : undefined;
      for (let i = 0; i < s.labels.length; i++) if (s.labels[i] === zoneId || own?.[i]) s.pieces[i] = 0;
      if (s.zones.find((z) => z.id === zoneId)?.tree) mapZone(zoneId, (z) => ({ ...z, tree: undefined }));
      get().endStroke();
    },

    endStroke: () => {
      set({ labelsVersion: get().labelsVersion + 1, labelsTick: get().labelsTick + 1 });
      // Painted over another zone: say so, and offer to stack on it so both play
      // (it then keeps its whole shape), or to undo.
      if (!took.size) return;
      const s = get();
      const [victimId, n] = [...took].reduce((a, b) => (b[1] > a[1] ? b : a));
      took.clear();
      const zone = s.zones.find((z) => z.id === tookFor);
      const victim = s.zones.find((z) => z.id === victimId);
      if (!zone || !victim) return;
      const px = `${n.toLocaleString()} px`;
      const on = s.zones.find((z) => z.id === belowOf(s.zones, zone.id));
      if (on) {
        // A zone sits on one other at most.
        get().notify(`${zone.name} took ${px} from ${victim.name}. It's stacked on ${on.name}, so it can't go on ${victim.name} too.`, { label: "Undo", run: () => get().undo() });
      } else if (CARRIERS.has(victim.behaviour) && canRide(zone) && !stackBlock(s.zones, zone.id).has(victim.id)) {
        get().notify(`${zone.name} took ${px} from ${victim.name}. Stack it on top so both play and ${victim.name} keeps its shape?`, {
          label: `Stack on ${victim.name}`,
          run: () => get().stackZone(zone.id, victim.id),
        });
      } else {
        get().notify(`${zone.name} took ${px} from ${victim.name}. ${victim.name} can't carry zones.`, { label: "Undo", run: () => get().undo() });
      }
    },

    clearZone: (id) => {
      commit();
      const s = get();
      const back = belowOf(s.zones, id);
      for (let i = 0; i < s.labels.length; i++) if (s.labels[i] === id) s.pieces[i] = 0, s.labels[i] = back;
      dropMarks(s, id);
      delete s.fx[id];
      get().endStroke();
    },

    growZone: (id, by) => {
      const s = get();
      if (!s.image) return;
      commit();
      const { w, h } = s.image;
      const zone = s.zones.find((z) => z.id === id);
      // Grown into its own mask (an effect, or a moving zone without stacking), or into free pixels of the shared map.
      const own = !!zone && (isOverlay(zone.behaviour) || !stackingOn());
      const plane = s.fx[id];
      const taken = moverAt(s, id);
      const src = Uint8Array.from(s.labels, (l, i) => (l === id || plane?.[i] ? 1 : 0));
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
          if (by > 0 && !src[i] && nb.some((q) => q >= 0 && src[q])) {
            if (own) fxPlane(s.fx, id, s.labels.length)[i] = id;
            else if (!taken(i)) s.labels[i] = id;
          }
          if (by < 0 && src[i] && nb.some((q) => q < 0 || !src[q])) {
            if (s.labels[i] === id) s.labels[i] = 0;
            if (plane) plane[i] = 0;
            if (zone && !isOverlay(zone.behaviour) && !taken(i)) s.pieces[i] = 0;
          }
        }
      }
      get().endStroke();
    },

    setSettings: (patch) => {
      commit(`settings:${Object.keys(patch).join(",")}`);
      const settings = fitLoop({ ...get().settings, ...patch }, get().art);
      set({ settings, frame: Math.min(get().frame, frameCount(settings) - 1) });
    },

    setTool: (tool) => {
      const { tool: was, pickingFor } = get();
      // Panning keeps what was being picked, to go on with it after.
      if (tool === "hand" && was === "picker") return set({ tool, pickPreview: null });
      if (tool === "picker" && pickingFor !== null) return set({ tool });
      set({ tool: tool === "picker" ? "view" : tool, pickingFor: null, pickPreview: null });
    },
    startPick: (id, mode, slot = "main") => {
      const { tool, pickFrom } = get();
      set({ tool: "picker", pickingFor: id, pickMode: mode, pickSlot: slot, pickPreview: null, pickFrom: tool === "picker" ? pickFrom : tool === "hand" ? "view" : tool });
    },
    stopPick: () => get().setTool(get().pickFrom),
    previewPick: (hex) => {
      const { zones, pickingFor, pickSlot, pickPreview } = get();
      if (hex === null) return pickPreview ? set({ pickPreview: null }) : undefined;
      if (pickPreview?.hex === hex && pickPreview.of === zones) return;
      set({ pickPreview: { of: zones, hex, zones: zones.map((z) => (z.id === pickingFor ? { ...z, ...withColour(z, pickSlot, hex) } : z)) } });
    },
    setBrushSize: (n) => set({ brushSize: Math.max(1, Math.min(64, Math.round(n))) }),
    setOverwrite: (overwrite) => set({ overwrite }),
    setWand: (p) =>
      set({
        wandTolerance: p.tolerance ?? get().wandTolerance,
        wandContiguous: p.contiguous ?? get().wandContiguous,
        wandMode: p.mode ?? get().wandMode,
        wandAuto: p.auto ?? get().wandAuto,
        objectTolerance: p.objectTolerance ?? get().objectTolerance,
        wandAiSize: p.aiSize ?? get().wandAiSize,
      }),
    setView: (p) => set(p),
    zoomAround: (zoom, cx, cy) => {
      const s = get();
      const el = typeof document !== "undefined" ? (document.querySelector("[data-stage]") as HTMLElement | null) : null;
      const x = cx ?? (el?.clientWidth ?? 0) / 2;
      const y = cy ?? (el?.clientHeight ?? 0) / 2;
      const z = Math.max(1, Math.min(48, zoom));
      if (Math.abs(z - s.zoom) < 1e-9) return;
      set({ zoom: z, panX: Math.round(x - ((x - s.panX) * z) / s.zoom), panY: Math.round(y - ((y - s.panY) * z) / s.zoom) });
    },
    setPlaying: (playing) => set({ playing }),
    setFrame: (f) => {
      const n = frameCount(get().settings);
      set({ frame: ((Math.round(f) % n) + n) % n });
    },
    stepFrame: (d) => {
      get().setFrame(get().frame + d);
      set({ playing: false });
    },
    set: (patch) => set(patch),
    notify: (text, action) => set({ toast: { text, id: ++toastSeq, action } }),
    fail: (text) => set({ toast: { text, id: ++toastSeq, error: true } }),

    undo: () => {
      const prev = get().past.at(-1);
      if (!prev) return;
      // The change may have been made on another layer: go there first.
      if (prev.layerId !== get().activeLayer) get().selectLayer(prev.layerId);
      const s = get();
      const cur = snapshot(prev.also);
      set({ ...restore(prev), past: s.past.slice(0, -1), future: [...s.future, cur], lastCommit: { tag: "", at: 0 } });
      offPlainGroup();
    },

    redo: () => {
      const nxt = get().future.at(-1);
      if (!nxt) return;
      if (nxt.layerId !== get().activeLayer) get().selectLayer(nxt.layerId);
      const s = get();
      const cur = snapshot(nxt.also);
      set({ ...restore(nxt), future: s.future.slice(0, -1), past: [...s.past, cur], lastCommit: { tag: "", at: 0 } });
      // A zone moved to another layer again: follow it there.
      if (nxt.also) {
        get().selectLayer(nxt.also.layerId);
        get().selectZone(nxt.also.root);
      }
      offPlainGroup();
    },
  };
});

/** Whether the active layer is animated by hand (restricted mode): it takes effects only. */
export const handDrawn = (s: Pick<Doc, "art" | "activeLayer">) => !!s.art?.cels[s.activeLayer];

/** Whether another layer can hold a zone of the active one, with what's on it: one animated by hand takes effects only. */
export const takesZone = (s: Pick<Doc, "art" | "zones">, id: number, layer: string) => {
  if (!handDrawn({ art: s.art, activeLayer: layer })) return true;
  const block = stackBlock(s.zones, id);
  return s.zones.every((z) => !block.has(z.id) || effectOnly(z.behaviour));
};

function refuseMotion(s: State) {
  const name = s.layers.find((l) => l.id === s.activeLayer)?.name ?? "This layer";
  s.notify(`“${name}” is animated by hand, so it keeps its drawing: add effects to it (glow, shine, particles…), not motion`);
}

/**
 * Effects drawn over the art (light, colour, particles), as opposed to
 * motion that moves its pixels. An Aseprite export puts them on a layer of
 * their own, and they're all a layer animated by hand takes.
 */
export const effectOnly = (b: BehaviourId) => isOverlay(b) || b === "cycle";

/** Overlay behaviours draw on top and keep their own label map. */
export const isOverlay = (b: BehaviourId) => b === "particles" || b === "smoke" || b === "falling" || b === "rain" || b === "snow" || b === "drip" || b === "stars" || b === "shine" || b === "sparkle" || b === "glow" || LIGHT_MODES.includes(b);

const unstacked = (z: Zone): Zone => {
  const { on: _on, ...rest } = z;
  return rest;
};

/** The zone `id` is stacked on, 0 if none. Its pixels count for that one too. */
export function belowOf(zones: Zone[], id: number): number {
  const i = zones.findIndex((z) => z.id === id);
  return (i >= 0 && stackBases(zones)[i]?.id) || 0;
}

/** A zone, the zones stacked on it and the effects clipped to any of them. */
export function stackBlock(zones: Zone[], id: number): Set<number> {
  const ids = new Set([id, ...stackRiders(zones, id)]);
  zones.forEach((z, i) => {
    const b = isClipped(z) ? clipBase(zones, i) : undefined;
    if (b && ids.has(b.id)) ids.add(z.id);
  });
  return ids;
}

/** Zones after a change of order or mode: a clip or a stack that no longer holds (base gone, moved away, can't carry) is let go. */
export function releaseOrphans(list: Zone[]) {
  const zones = list.map((z, i) => (isClipped(z) && !clipBase(list, i) ? { ...z, params: { ...z.params, clip: 0 } } : z));
  const bases = stackBases(zones);
  return zones.map((z, i) => (z.on !== undefined && !bases[i] ? unstacked(z) : z));
}

/**
 * Both layers after zone `id`, with what's stacked on or clipped to it, goes
 * from one to the other at `at` in its draw order. It keeps its whole shape
 * and takes nothing from the zones there: where a moving one already has the
 * pixel, it goes in the zone's own mask. Null when there are no ids left.
 */
function carryZone(from: LayerData, to: LayerData, id: number, at: number): { from: LayerData; to: LayerData } | null {
  const n = from.labels.length;
  const block = stackBlock(from.zones, id);
  const back = belowOf(from.zones, id);
  // Ids are a layer's own: one that's taken there changes.
  const ids = new Uint8Array(256);
  const all = [...to.zones];
  const moved: Zone[] = [];
  for (const z of from.zones) {
    if (!block.has(z.id)) continue;
    const nid = all.some((o) => o.id === z.id) ? nextZoneId(all) : z.id;
    if (nid < 0) return null;
    ids[z.id] = nid;
    const zone: Zone = { ...z, id: nid };
    all.push(zone);
    moved.push(zone);
  }
  const root = ids[id];
  const placed = moved.map((z) => {
    if (z.id !== root) return z.on === undefined ? z : { ...z, on: ids[z.on] };
    // What it was on or clipped to stays behind.
    return unstacked(isClipped(z) ? { ...z, params: { ...z.params, clip: 0 } } : z);
  });

  const rest = releaseOrphans(from.zones.filter((z) => !block.has(z.id)));
  const a = { labels: from.labels.slice(), fx: { ...from.fx }, pieces: from.pieces.slice(), zones: rest };
  const b = { labels: to.labels.slice(), fx: cloneFx(to.fx), pieces: to.pieces.slice() };
  const under = new Uint8Array(256);
  for (const z of from.zones) under[z.id] = belowOf(from.zones, z.id);
  /** Where a moving zone went from, for the piece marks. */
  const left = new Uint8Array(n);
  for (const z of from.zones) {
    const own = from.fx[z.id];
    if (!ids[z.id] || !own) continue;
    const plane = fxPlane(b.fx, ids[z.id], n);
    for (let p = 0; p < n; p++) {
      if (!own[p]) continue;
      plane[p] = ids[z.id];
      if (!isOverlay(z.behaviour)) left[p] = 1;
    }
    delete a.fx[z.id];
  }
  for (let p = 0; p < n; p++) {
    const nid = ids[from.labels[p]];
    if (!nid) continue;
    left[p] = 1;
    a.labels[p] = back;
    if (!b.labels[p]) {
      b.labels[p] = nid;
      continue;
    }
    // In the shared map a pixel counts for the zones under it too; in masks of their own, each has it.
    for (let z = from.labels[p]; ids[z]; z = under[z]) fxPlane(b.fx, ids[z], n)[p] = ids[z];
  }
  const stays = moverAt(a, back);
  const theirs = moverAt(to, 0);
  for (let p = 0; p < n; p++) {
    if (!left[p]) continue;
    if (!theirs(p)) b.pieces[p] = from.pieces[p];
    if (!stays(p)) a.pieces[p] = 0;
  }

  const zones = [...to.zones];
  zones.splice(at, 0, ...placed);
  return {
    from: { ...from, ...a, selectedZoneId: rest.some((z) => z.id === from.selectedZoneId) ? from.selectedZoneId : (rest.at(-1)?.id ?? null) },
    to: { ...to, ...b, zones: releaseOrphans(zones), selectedZoneId: root },
  };
}

/** Index right above `id` and everything on it: where a zone stacked on it goes. */
function stackEnd(zones: Zone[], id: number): number {
  const block = stackBlock(zones, id);
  let end = zones.findIndex((z) => z.id === id) + 1;
  while (end < zones.length && block.has(zones[end].id)) end++;
  return end;
}

/**
 * Whether a pixel still belongs to a moving zone other than `except`, in the
 * shared map or in a mask of its own: if not, its piece mark goes.
 */
export function moverAt(s: Pick<Doc, "labels" | "fx" | "zones">, except: number): (p: number) => boolean {
  const planes = s.zones.filter((z) => z.id !== except && !isOverlay(z.behaviour) && s.fx[z.id]).map((z) => s.fx[z.id]);
  return (p) => (s.labels[p] !== 0 && s.labels[p] !== except) || planes.some((m) => m[p]);
}

/** A moving zone's own mask is going: the piece marks of pixels no other moving zone has go too. */
export function dropMarks(s: Pick<Doc, "labels" | "fx" | "zones" | "pieces">, id: number) {
  const plane = s.fx[id];
  const zone = s.zones.find((z) => z.id === id);
  if (!plane || !zone || isOverlay(zone.behaviour)) return;
  const kept = moverAt(s, id);
  for (let i = 0; i < plane.length; i++) if (plane[i] && !kept(i)) s.pieces[i] = 0;
}

export const selectedZone = (s: State) => s.zones.find((z) => z.id === s.selectedZoneId) ?? null;
