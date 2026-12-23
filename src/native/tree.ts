import { getBehaviour } from "../engine/behaviours";
import { celAt } from "../artFrames";
import { flattenGroup, hasMotion, indexLayers, isGroup, isInside, isShown, depthOf, mergedParent, type LayerInfo } from "../layers";
import { allLayers, layerStack } from "../runtime";
import { handDrawn, isOverlay, type Doc, type LayerData } from "../store";
import { setLayer, type Session } from "./session";

/** The sprite's layers with their zones, as the window lists them. */

/** The document as the preview shows it: layers hidden or shown there only. */
export function seen(s: Session): Doc {
  if (!Object.keys(s.eyes).length) return s.doc;
  return { ...s.doc, layers: s.doc.layers.map((l) => (s.eyes[l.id] === undefined || s.eyes[l.id] === l.visible ? l : { ...l, visible: s.eyes[l.id] })) };
}

const dataOf = (s: Session, id: string) => (id === s.doc.activeLayer ? s.doc : s.doc.others[id]);

/** Layers and groups, top first, each with its zones, front first. What's inside a group animated as one is left out. */
export function tree(s: Session) {
  const doc = seen(s);
  const by = indexLayers(doc.layers);
  return doc.layers
    .filter((l) => !mergedParent(by, l))
    .map((l) => {
      const group = isGroup(l), plays = !group || !!l.merged;
      const d = plays ? dataOf(s, l.id) : undefined;
      const active = l.id === doc.activeLayer;
      return {
        id: l.id, name: l.name, depth: depthOf(by, l), parent: l.parent ?? "", group, merged: !!l.merged, closed: !!l.collapsed,
        visible: l.visible, shown: isShown(by, l), active, moving: !!d && hasMotion(d), hand: !!doc.art?.cels[l.id],
        zones: (d?.zones ?? []).map((z) => ({
          id: z.id, name: z.name, mode: z.behaviour, icon: getBehaviour(z.behaviour).icon, visible: z.visible, effect: isOverlay(z.behaviour), selected: active && z.id === s.zone,
        })).reverse(),
      };
    })
    .reverse();
}

/** Shows or hides a layer in the preview. The sprite keeps its own setting. */
export function setEye(s: Session, id: string, visible: boolean) {
  s.eyes = { ...s.eyes, [id]: visible };
}

/** A layer's picture, small enough to list: at most `size` across, as rows of whole canvas pixels. */
export function thumbnail(s: Session, id: string, size: number) {
  const img = dataOf(s, id)?.image;
  if (!img) return null;
  const { w, h, data } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < data.length; i++) {
    if (!(data[i] >>> 24)) continue;
    const x = i % w, y = (i - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  if (x1 < 0) return null;
  const step = Math.max(1, Math.max(x1 - x0 + 1, y1 - y0 + 1) / size);
  const tw = Math.max(1, Math.floor((x1 - x0 + 1) / step)), th = Math.max(1, Math.floor((y1 - y0 + 1) / step));
  const out = new Uint32Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) out[y * tw + x] = data[(y0 + Math.floor((y + 0.5) * step)) * w + x0 + Math.floor((x + 0.5) * step)];
  return { w: tw, h: th, data: out };
}

/** The zone in front at a pixel, on any layer that's shown: a moving one first, then an effect. */
export function hit(s: Session, x: number, y: number) {
  const { w, h } = s.doc.image!;
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const p = y * w + x;
  const stack = allLayers(layerStack(seen(s), s.version)).reverse();
  for (const l of stack) {
    const { zones, labels, fx } = l.data;
    for (const effects of [false, true]) for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      if (isOverlay(z.behaviour) === effects && (labels[p] === z.id || fx[z.id]?.[p])) return { layer: l.info.id, id: z.id };
    }
  }
  return null;
}

/** The layer in front with something drawn at a pixel. */
export function layerAt(s: Session, x: number, y: number, f: number): string | null {
  const { w, h } = s.doc.image!;
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const top = allLayers(layerStack(seen(s), s.version)).reverse().find((l) => celAt(s.doc.art, l.info.id, l.data.image, f).data[y * w + x] >>> 24);
  return top ? top.info.id : null;
}

/** Animates a group as one layer, or its layers on their own again. Returns why not, or nothing. */
export function setMerged(s: Session, id: string, merged: boolean): string | undefined {
  const { doc } = s, img = doc.image!;
  const by = indexLayers(doc.layers), info = by.get(id);
  if (!info || !isGroup(info)) return undefined;
  if (merged && doc.layers.some((l) => doc.art?.cels[l.id] && isInside(by, l, id))) return "This group has art animated by hand: it can't be animated as one layer.";
  const layers: LayerInfo[] = doc.layers.map((l) => (l.id === id ? { ...l, merged } : l));
  const others: Record<string, LayerData> = { ...doc.others };
  if (merged) {
    const n = img.w * img.h;
    const image = { w: img.w, h: img.h, data: flattenGroup(layers, layers.find((l) => l.id === id)!, (k) => dataOf(s, k)?.image, n) };
    const had = others[id];
    others[id] = had ? { ...had, image } : { image, labels: new Uint8Array(n), fx: {}, pieces: new Uint8Array(n), zones: [], selectedZoneId: null, version: 0 };
  }
  s.doc = { ...doc, layers, others };
  s.version++;
  s.tag = "";
  if (merged) setLayer(s, id);
  else if (doc.activeLayer === id) {
    const inside = [...layers].reverse().find((l) => (!isGroup(l) || l.merged) && isInside(indexLayers(layers), l, id) && mergedParent(indexLayers(layers), l) === undefined);
    if (inside) setLayer(s, inside.id);
  }
  return undefined;
}

export const byHand = (s: Session) => handDrawn(s.doc);
