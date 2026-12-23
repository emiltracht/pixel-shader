import type { CelInfo } from "../bridge/convert";
import type { Zone } from "../engine/types";
import type { FxMaps } from "../fx";
import type { Doc, LayerData } from "../store";
import type { Stroke } from "./paint";

/** What the editor inside Aseprite works on, and its undo (see index.ts). */

export interface Session {
  doc: Doc;
  cels: CelInfo;
  /** The active layer's mask version (see `compiledFor`). */
  version: number;
  /** The zone whose settings are shown. */
  zone: number | null;
  notes: string[];
  past: Snapshot[];
  future: Snapshot[];
  /** Layers and groups shown or hidden in the preview only, whatever they are in the sprite. */
  eyes: Record<string, boolean>;
  /** What's being drawn on the canvas (see paint.ts). */
  stroke: Stroke | null;
  /** What the last undo step changed: the same slider dragged on is one step. */
  tag: string;
}

interface Snapshot {
  layer: string;
  zones: Zone[];
  labels: Uint8Array;
  fx: FxMaps;
  pieces: Uint8Array;
  settings: Doc["settings"];
  zone: number | null;
}

/** Picked pixels as the extension sends a selection: its bounds, and a byte per pixel inside them. */
export interface Picked {
  x: number;
  y: number;
  w: number;
  h: number;
  mask: Uint8Array;
}

export function setLayer(s: Session, id: string) {
  const { doc } = s;
  const next = doc.others[id];
  if (id === doc.activeLayer || !next || !doc.image) return false;
  const others: Record<string, LayerData> = {
    ...doc.others,
    [doc.activeLayer]: { image: doc.image, labels: doc.labels, fx: doc.fx, pieces: doc.pieces, zones: doc.zones, selectedZoneId: s.zone, version: s.version },
  };
  delete others[id];
  s.doc = { ...doc, activeLayer: id, others, image: next.image, labels: next.labels, fx: next.fx, pieces: next.pieces, zones: next.zones };
  s.version = next.version;
  s.zone = next.selectedZoneId ?? next.zones.at(-1)?.id ?? null;
  s.tag = "";
  return true;
}

const HISTORY = 40;

// ---- undo -------------------------------------------------------------------

const cloneMasks = (fx: FxMaps): FxMaps => Object.fromEntries(Object.entries(fx).map(([id, m]) => [Number(id), m.slice()]));

const snapshot = (s: Session): Snapshot => ({
  layer: s.doc.activeLayer, zones: s.doc.zones, labels: s.doc.labels.slice(), fx: cloneMasks(s.doc.fx), pieces: s.doc.pieces.slice(),
  settings: s.doc.settings, zone: s.zone,
});

export function commit(s: Session, tag = "") {
  s.future = [];
  if (tag && tag === s.tag) return;
  s.tag = tag;
  s.past.push(snapshot(s));
  if (s.past.length > HISTORY) s.past.splice(0, 1);
}

function restore(s: Session, to: Snapshot) {
  setLayer(s, to.layer);
  s.doc = { ...s.doc, zones: to.zones, labels: to.labels, fx: to.fx, pieces: to.pieces, settings: to.settings };
  s.zone = to.zone;
  s.version++;
  s.tag = "";
}

export function undo(s: Session) {
  const to = s.past.pop();
  if (!to) return false;
  setLayer(s, to.layer);
  s.future.push(snapshot(s));
  restore(s, to);
  return true;
}

export function redo(s: Session) {
  const to = s.future.pop();
  if (!to) return false;
  setLayer(s, to.layer);
  s.past.push(snapshot(s));
  restore(s, to);
  return true;
}

// ---- the zones --------------------------------------------------------------------

export const zoneOf = (s: Session, id: number | null) => s.doc.zones.find((z) => z.id === id) ?? null;
/** Swaps a zone of the active layer for a changed one. */
export const change = (s: Session, id: number, fn: (z: Zone) => Zone) => {
  s.doc = { ...s.doc, zones: s.doc.zones.map((z) => (z.id === id ? fn(z) : z)) };
};

export function areaSize(s: Session, z: Zone) {
  const own = s.doc.fx[z.id], labels = s.doc.labels;
  let n = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] === z.id || (own && own[i])) n++;
  return n;
}

/** The zone's area as bytes, one per canvas pixel, for Aseprite to select or the canvas to tint. */
export function areaOf(s: Session, id: number, layer = s.doc.activeLayer): Uint8Array {
  const { labels, fx } = layer === s.doc.activeLayer ? s.doc : s.doc.others[layer];
  const own = fx[id];
  return Uint8Array.from(labels, (l, i) => (l === id || (own && own[i]) ? 1 : 0));
}
