import { isWholeLayer } from "./engine/behaviours";
import { composite, type BlendMode } from "./engine/blend";
import type { PixelImage, Zone } from "./engine/types";
import { A } from "./engine/util";
import type { FxMaps } from "./fx";

/**
 * The layer tree. Layers are kept in one list, bottom first; a group is an
 * entry of its own that comes right after everything inside it, so the list
 * read backwards is the panel: a group's row, then its contents.
 */
export interface LayerInfo {
  /** How the layer mixes with what is below it. Absent = normal. */
  blend?: BlendMode;
  /** 0–255, as in Aseprite. Absent = opaque. */
  opacity?: number;
  id: string;
  name: string;
  visible: boolean;
  /** Absent = a layer with a picture. */
  kind?: "group";
  /** The group this entry is in. Absent = top level. */
  parent?: string;
  /** Group: shown closed in the panel. */
  collapsed?: boolean;
  /**
   * Group: animated as one layer. Its contents are flattened into one
   * picture that carries the group's own zones: the layers inside animate
   * first, then those zones run over their animated result.
   */
  merged?: boolean;
}

/** A layer as it arrives from a file: `parent` is an index into the same list. */
export interface LayerSource {
  name: string;
  visible: boolean;
  blend?: BlendMode;
  /** 0–255, when it isn't in the pixels already. */
  opacity?: number;
  /** Absent on groups. */
  image?: PixelImage | null;
  /** Its picture on every frame of the file, when it has several (`image` is one of them). */
  frames?: PixelImage[];
  group?: boolean;
  collapsed?: boolean;
  parent?: number;
}

export const isGroup = (l: LayerInfo) => l.kind === "group";

/** The layer's opacity, 0–255. */
export const opacityOf = (l: { opacity?: number }) => l.opacity ?? 255;
/** A pixel faded by a layer's opacity (255: as it is). */
export const fade = (c: number, op: number) => (op >= 255 ? c : ((c & 0xffffff) | (Math.round(((c >>> 24) * op) / 255) << 24)) >>> 0);
/** Whether a layer is drawn plainly over what's below (normal blend, fully opaque). */
export const isPlain = (l: { blend?: string; opacity?: number }) => (l.blend ?? "normal") === "normal" && opacityOf(l) >= 255;

/**
 * Pair the layers of an updated file with the document's, for swapping in
 * new art while keeping the zones: by the names of the layer and its
 * groups, else by the layer's name when only one has it. A document and a
 * file with one layer each always pair.
 */
export function matchArt(layers: LayerInfo[], list: LayerSource[]) {
  const by = indexLayers(layers);
  const leaves = layers.filter((l) => !isGroup(l));
  const docPath = (l: LayerInfo) => {
    const names = [l.name];
    for (let p = l.parent ? by.get(l.parent) : undefined; p; p = p.parent ? by.get(p.parent) : undefined) names.unshift(p.name);
    return names.join("/");
  };
  const srcPath = (i: number) => {
    const names = [list[i].name];
    for (let p = list[i].parent; p !== undefined && p >= 0 && list[p]; p = list[p].parent) names.unshift(list[p].name);
    return names.join("/");
  };
  const src = list.flatMap((l, i) => (l.group || !l.image ? [] : [{ i, name: l.name, path: srcPath(i), image: l.image }]));
  const images = new Map<string, PixelImage>();
  if (leaves.length === 1 && src.length === 1) {
    images.set(leaves[0].id, src[0].image);
    return { images, missing: [] as string[], extra: [] as string[] };
  }
  const used = new Set<number>();
  const take = (l: LayerInfo, pick: (s: (typeof src)[number]) => boolean, unique: boolean) => {
    const found = src.filter((s) => !used.has(s.i) && pick(s));
    if (!found.length || (unique && found.length > 1)) return false;
    used.add(found[0].i);
    images.set(l.id, found[0].image);
    return true;
  };
  for (const l of leaves) take(l, (s) => s.path === docPath(l), false);
  for (const l of leaves) {
    if (images.has(l.id)) continue;
    const named = leaves.filter((o) => !images.has(o.id) && o.name === l.name).length;
    if (named === 1) take(l, (s) => s.name === l.name, true);
  }
  return {
    images,
    missing: leaves.filter((l) => !images.has(l.id)).map((l) => l.name),
    extra: src.filter((s) => !used.has(s.i)).map((s) => s.name),
  };
}

export type LayerIndex = Map<string, LayerInfo>;
export const indexLayers = (layers: LayerInfo[]): LayerIndex => new Map(layers.map((l) => [l.id, l]));

const parentOf = (by: LayerIndex, l: LayerInfo) => (l.parent ? by.get(l.parent) : undefined);

export function depthOf(by: LayerIndex, l: LayerInfo) {
  let d = 0;
  for (let p = parentOf(by, l); p; p = parentOf(by, p)) d++;
  return d;
}

/** Visible itself and inside visible groups only (up to the group `upTo`, when given). */
export function isShown(by: LayerIndex, l: LayerInfo, upTo?: string) {
  for (let p: LayerInfo | undefined = l; p && p.id !== upTo; p = parentOf(by, p)) if (!p.visible) return false;
  return true;
}

/** The nearest group around `l` that is animated as one layer. */
export function mergedParent(by: LayerIndex, l: LayerInfo) {
  for (let p = parentOf(by, l); p; p = parentOf(by, p)) if (p.merged) return p;
}

export function isInside(by: LayerIndex, l: LayerInfo, groupId: string) {
  for (let p = parentOf(by, l); p; p = parentOf(by, p)) if (p.id === groupId) return true;
  return false;
}

/** `id` and everything inside it. */
export function subtree(layers: LayerInfo[], id: string) {
  const by = indexLayers(layers);
  const out = new Set<string>();
  for (const l of layers) if (l.id === id || isInside(by, l, id)) out.add(l.id);
  return out;
}

/**
 * Put the list into tree order (contents first, then their group), keeping
 * the order of siblings. Groups with no layers inside are dropped, and a
 * broken parent reference puts the entry at the top level. Returns the same
 * array when nothing had to change.
 */
export function orderTree(layers: LayerInfo[]): LayerInfo[] {
  const by = indexLayers(layers);
  const kids = new Map<string | undefined, LayerInfo[]>();
  for (const l of layers) {
    const p = parentOf(by, l);
    const key = p && isGroup(p) && p !== l ? p.id : undefined;
    if (!kids.has(key)) kids.set(key, []);
    kids.get(key)!.push(l);
  }
  const out: LayerInfo[] = [];
  const put = (l: LayerInfo, parent: string | undefined) => {
    if (l.parent === parent) return out.push(l);
    const { parent: _p, ...rest } = l;
    out.push(parent ? { ...rest, parent } : rest);
  };
  const walk = (parent: string | undefined) => {
    let n = 0;
    for (const l of kids.get(parent) ?? []) {
      if (!isGroup(l)) put(l, parent), n++;
      else if (walk(l.id)) put(l, parent), n++;
    }
    return n;
  };
  walk(undefined);
  // Layers caught in a loop of groups would be lost: keep them at the top.
  if (out.length < layers.length) {
    const seen = new Set(out.map((l) => l.id));
    for (const l of layers) if (!isGroup(l) && !seen.has(l.id)) put(l, undefined);
  }
  return out.length === layers.length && out.every((l, i) => l === layers[i]) ? layers : out;
}

/** The layers inside a group, stacked into one picture (hidden ones left out). */
export function flattenGroup(
  layers: LayerInfo[], group: LayerInfo, imageOf: (id: string) => PixelImage | null | undefined, size: number,
): Uint32Array {
  const by = indexLayers(layers);
  const out = new Uint32Array(size);
  // As it plays (runtime.ts stackIn): a group animated as one inside is one layer, with its own opacity and blend.
  for (const l of layers) {
    if ((isGroup(l) && !l.merged) || mergedParent(by, l)?.id !== group.id || !isShown(by, l, group.id)) continue;
    const src = l.merged ? flattenGroup(layers, l, imageOf, size) : imageOf(l.id)?.data;
    if (!src || src.length !== size) continue;
    const mode = l.blend ?? "normal";
    const op = opacityOf(l);
    for (let i = 0; i < size; i++) {
      const c = fade(src[i], op);
      const a = A(c);
      if (a === 0) continue;
      out[i] = a === 255 && mode === "normal" ? c : composite(out[i], c, mode);
    }
  }
  return out;
}

/** Whether any shown zone has something to animate. */
export function hasMotion(d: { labels: Uint8Array; fx: FxMaps; zones: Zone[] }) {
  const want = new Uint8Array(256);
  let any = false;
  for (const z of d.zones) {
    if (!z.visible) continue;
    // Effects on a whole layer need no painted pixels.
    if (isWholeLayer(z)) return true;
    want[z.id] = 1;
    any = true;
  }
  if (!any) return false;
  for (const map of [d.labels, ...Object.values(d.fx)]) for (let i = 0; i < map.length; i++) if (want[map[i]]) return true;
  return false;
}

/**
 * - `on`: the layer (or group animated as one) has an animation that plays
 * - `inside`: a group with animated layers in it
 * - `paused`: a group's own zones, waiting for "animate as one" to be
 *   turned on again
 */
export type Motion = "on" | "inside" | "paused";

export function layerMotion(
  layers: LayerInfo[], dataOf: (id: string) => { labels: Uint8Array; fx: FxMaps; zones: Zone[] } | undefined,
): Map<string, Motion> {
  const by = indexLayers(layers);
  const out = new Map<string, Motion>();
  for (const l of layers) {
    const d = dataOf(l.id);
    if (!d || !hasMotion(d)) continue;
    const plays = !isGroup(l) || !!l.merged;
    out.set(l.id, plays ? "on" : "paused");
    if (!plays) continue;
    for (let p = parentOf(by, l); p; p = parentOf(by, p)) if (out.get(p.id) !== "on") out.set(p.id, "inside");
  }
  return out;
}
