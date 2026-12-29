import { BLEND_MODES, isBlendMode, type BlendMode } from "../engine/blend";
import type { PixelImage, Zone } from "../engine/types";
import { frameCount } from "../engine/types";
import { fade, flattenGroup, hasMotion, indexLayers, isGroup, isInside, isPlain, mergedParent, opacityOf, orderTree, type LayerInfo } from "../layers";
import { madeByNewer, packedFx, rle, sanitize, sanitizeSettings, storedSettings, unpackedFx, unrle, upgradeOf, type StoredSettings } from "../persist";
import type { FxMaps } from "../fx";
import { belowOf, exportFrames, insideOf, lightScene, moves, underOf } from "../runtime";
import type { Doc, LayerData } from "../store";
import { rlePixels } from "./wire";
import { MAX_LAYER_PIXELS, MAX_PIXELS } from "../io";
import type { AseFile } from "../ase";
import { rleMap, unrleMap, type ZoneGraph } from "../engine/sockets";
import { drawnFrames, fitLoop, frameStarts, onePass, readArt } from "../artFrames";
import { effectOnly } from "../store";

/**
 * Turning what the Aseprite extension sends into a document, and the
 * animation back into what it writes into the file.
 *
 * Layers keep the id the extension gave them (stored on the Aseprite layer),
 * so zones find their layer again when the animation is reopened. Groups
 * made in the app aren't in the sprite: they get an id of their own, and
 * the saved tree brings them back. (A group made in the app and animated as
 * one plays right above what's in it.)
 */

/** A layer as the extension describes it. Bottom first; a group after its contents. */
export interface SpriteLayer {
  uid: string;
  name: string;
  group: boolean;
  /** uid of the group it's in, or null. */
  parent: string | null;
  visible: boolean;
  /** Index into BLEND_MODES (Aseprite's order). */
  blend: number;
  opacity: number;
  celOpacity: number;
  collapsed: boolean;
  /** Cel on frame 1: position, size and the attachment with its raw pixels (absent: no cel). */
  x: number;
  y: number;
  w?: number;
  h?: number;
  pixels?: number;
  /**
   * A layer whose picture changes over the frames (animated by hand,
   * extension 0.6.0 on): its cel on every frame, like the one above.
   */
  frames?: SpriteCel[];
  /**
   * How the app itself mixes it, apart from its pixels (a file the app
   * exported, opened from disk; the extension never sends this).
   */
  mix?: Mix;
}

interface Mix {
  blend: BlendMode;
  opacity: number;
}

/** A cel as the extension sends it (no pixels: nothing on that frame). */
export interface SpriteCel {
  x: number;
  y: number;
  w?: number;
  h?: number;
  pixels?: number;
  celOpacity?: number;
}

export interface SpriteHeader {
  t: "sprite";
  name: string;
  w: number;
  h: number;
  layers: SpriteLayer[];
  /** What the last export saved (BridgeProject as JSON), or null to start fresh. */
  project?: string | null;
  /** Counts the sprites sent on this link (0.9.9 on): a result names the one it was made from. */
  n?: number;
  /** Version of the extension that sent it (absent before 0.2.0, "dev" from the repository). */
  extension?: string;
  /** The extension writes `fx` frames as layers of their own (0.2.0 on); older ones would drop them. */
  fxLayers?: boolean;
  /** The extension gives an animated layer the blend mode and opacity sent with it (0.9.3 on). */
  layerMix?: boolean;
  /** How long each frame shows, in ms (0.6.0 on): with layers' `frames`, the art animated by hand. */
  durations?: number[];
  /** How many frames are the drawing, as the last export noted (the frames after them repeat it). */
  artFrames?: number;
  /** Indexed sprite: cel pixels are palette indices into `palette` (packed 0xAABBGGRR). */
  indexed?: boolean;
  palette?: number[];
  transparent?: number;
  /**
   * The marquee selection when Animate was run (absent: nothing selected):
   * its bounds on the canvas, and the attachment with one byte per pixel
   * inside them (nonzero = selected).
   */
  selection?: { x: number; y: number; w: number; h: number; mask: number };
}

/** The selection as a clip for the whole canvas, or null if it covers nothing. */
function selectionClip(head: SpriteHeader, blobs: Uint8Array[]): Uint8Array | null {
  const sel = head.selection;
  const bytes = sel && blobs[sel.mask];
  if (!sel || !bytes || !(sel.w > 0 && sel.h > 0) || bytes.length < sel.w * sel.h) return null;
  const { w, h } = head;
  const clip = new Uint8Array(w * h);
  let any = false;
  for (let y = 0; y < sel.h; y++) {
    const Y = sel.y + y;
    if (Y < 0 || Y >= h) continue;
    for (let x = 0; x < sel.w; x++) {
      const X = sel.x + x;
      if (X >= 0 && X < w && bytes[y * sel.w + x]) {
        clip[Y * w + X] = 1;
        any = true;
      }
    }
  }
  return any ? clip : null;
}

/** A cel's raw bytes as packed pixels. */
function celPixels(head: SpriteHeader, bytes: Uint8Array, w: number, h: number): PixelImage {
  const n = w * h;
  // Sizes are checked before anything is allocated.
  if (!(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && n <= MAX_PIXELS)) throw new Error("unsupported cel size");
  if (bytes.length < (head.indexed ? n : n * 4)) throw new Error("short cel data");
  const data = new Uint32Array(n);
  if (head.indexed) {
    const pal = head.palette ?? [];
    for (let i = 0; i < n; i++) {
      const k = bytes[i];
      data[i] = k === head.transparent ? 0 : (pal[k] ?? 0) >>> 0;
    }
  } else {
    // Aseprite's RGBA bytes are already the engine's 0xAABBGGRR words.
    data.set(new Uint32Array(bytes.slice(0, n * 4).buffer));
  }
  return { w, h, data };
}

/** A layer in the app's tree. Bottom first; a group after its contents. */
export interface TreeEntry {
  uid: string;
  /** uid of the group it's in. Absent = top level. */
  parent?: string;
  group?: boolean;
  name: string;
  visible: boolean;
  collapsed?: boolean;
}

/** Saved on the Source group in Aseprite (on the Anim group, by extensions before 0.5.0): everything needed to reopen the animation. */
interface BridgeProject {
  app: "pixel-shader";
  v: 1;
  w: number;
  h: number;
  settings: StoredSettings;
  active: string;
  layers: {
    uid: string;
    merged?: boolean;
    zones: Zone[];
    labels: string;
    fx: string;
    fxMore?: string[];
    pieces: string;
    /** The source cel then: if its pixels are unchanged but it moved, the zones move with it. */
    x?: number;
    y?: number;
    hash?: number;
    /** Its blend mode and opacity as set in the app (the file's layer stays as it was), and the blend mode the file had then. */
    mix?: Mix & { was: BlendMode };
  }[];
  /** The app's tree then: groups made in the app are put back from it. */
  tree?: TreeEntry[];
}

const layerId = (uid: string) => `a${uid}`;
const uidOf = (id: string) => id.slice(1);
const fromSprite = (id: string) => /^a[0-9a-f]+$/.test(id);

/**
 * The uid of every layer: the sprite's own, and for layers and groups made
 * in the app one drawn from their id, so it stays the same export after export.
 */
export function uidsOf(layers: LayerInfo[]) {
  const out = new Map<string, string>();
  for (const l of layers) if (fromSprite(l.id)) out.set(l.id, uidOf(l.id));
  const taken = new Set(out.values());
  for (const l of layers) {
    if (out.has(l.id)) continue;
    let h = 0x811c9dc5, uid: string;
    for (let i = 0; i < l.id.length; i++) h = Math.imul(h ^ l.id.charCodeAt(i), 0x01000193);
    do {
      uid = (h >>> 0).toString(16).padStart(8, "0");
      h = Math.imul(h ^ 1, 0x01000193);
    } while (taken.has(uid));
    taken.add(uid);
    out.set(l.id, uid);
  }
  return out;
}

/** Whether it has layers added in the app: they have no pixels in Aseprite, so an export leaves them out. */
export const hasOwnLayers = (layers: LayerInfo[]) => layers.some((l) => !isGroup(l) && !fromSprite(l.id));

/** The tree to mirror: the sprite's layers and the app's groups (layers added in the app have no pixels in Aseprite). */
function treeOf(layers: LayerInfo[], uids: Map<string, string>): TreeEntry[] {
  return layers.filter((l) => isGroup(l) || fromSprite(l.id)).map((l) => ({
    uid: uids.get(l.id)!,
    ...(l.parent ? { parent: uids.get(l.parent) } : {}),
    ...(isGroup(l) ? { group: true, collapsed: !!l.collapsed } : {}),
    name: l.name,
    visible: l.visible,
  }));
}

/**
 * Put back the groups made in the app, with what was in them, from the tree
 * saved at the last export. A layer goes back in only if it's still where
 * it was in the sprite (moved in Aseprite since: it stays there).
 */
function restoreGroups(infos: LayerInfo[], tree: TreeEntry[]): LayerInfo[] {
  const inSprite = new Set(infos.map((l) => l.id));
  const saved = new Map(tree.map((e) => [layerId(e.uid), e]));
  const made = (uid: string | undefined) => !!uid && !inSprite.has(layerId(uid)) && !!saved.get(layerId(uid))?.group;
  /** Where an entry sat in the sprite: its nearest group that's in the sprite. */
  const spriteParent = (e: TreeEntry) => {
    let p = e.parent;
    for (let n = 0; made(p) && n < tree.length; n++) p = saved.get(layerId(p!))?.parent;
    return p && !made(p) ? layerId(p) : undefined;
  };
  const out = [...infos];
  // Bottom first, a group after its contents: groups inside groups come first.
  for (const e of tree) {
    const id = layerId(e.uid);
    if (!made(e.uid) || out.some((l) => l.id === id)) continue;
    const at = spriteParent(e);
    const members = out.filter((l) => saved.get(l.id)?.parent === e.uid && l.parent === at);
    if (!members.length) continue;
    for (const m of members) m.parent = id;
    const group: LayerInfo = { id, name: e.name, visible: e.visible !== false, kind: "group", collapsed: !!e.collapsed };
    if (at) group.parent = at;
    // Where the topmost of them is.
    out.splice(Math.max(...members.map((m) => out.indexOf(m))) + 1, 0, group);
  }
  return out;
}

/** A layer as it is in the file: its cel's pixels and where they were (absent: no cel), and its blend mode. */
export interface CelAt {
  x?: number;
  y?: number;
  hash?: number;
  blend?: BlendMode;
}

/** Layers as they were in the file, by id, for the next export. */
export type CelInfo = Map<string, CelAt>;

/**
 * A layer's blend mode and opacity when they aren't the file's: set in the
 * app, or saved from there. The file's opacity is in the pixels, and a group
 * mixes plainly there.
 */
function ownMix(info: LayerInfo, cels: CelInfo): (Mix & { was: BlendMode }) | null {
  const blend = info.blend ?? "normal", opacity = opacityOf(info);
  const was = isGroup(info) ? "normal" : cels.get(info.id)?.blend ?? blend;
  return blend !== was || opacity < 255 ? { blend, opacity, was } : null;
}

export function celHash(img: PixelImage) {
  let h = 0x811c9dc5 ^ img.w ^ (img.h << 16);
  const d = img.data;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193);
  return h >>> 0;
}

/** Copy a full-canvas map into a canvas of another size, moved by (dx, dy). */
function moveMap(src: Uint8Array, w0: number, h0: number, w: number, h: number, dx: number, dy: number): Uint8Array<ArrayBuffer> {
  if (w0 === w && h0 === h && !dx && !dy) return src as Uint8Array<ArrayBuffer>;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h0; y++) {
    const Y = y + dy;
    if (Y < 0 || Y >= h) continue;
    for (let x = 0; x < w0; x++) {
      const X = x + dx;
      if (X >= 0 && X < w) out[Y * w + X] = src[y * w0 + x];
    }
  }
  return out;
}

/** A painted tree's pixel indices, moved like `moveMap` moves a label map. */
function moveTree(tree: number[], w0: number, w: number, h: number, dx: number, dy: number) {
  const out: number[] = [];
  for (const p of tree) {
    const X = (p % w0) + dx, Y = Math.floor(p / w0) + dy;
    if (X >= 0 && Y >= 0 && X < w && Y < h) out.push(Y * w + X);
  }
  return out.sort((a, b) => a - b);
}

/** A graph's painted maps (Map nodes), moved like `moveMap` moves a label map. */
function moveGraph(g: ZoneGraph | undefined, w0: number, h0: number, w: number, h: number, dx: number, dy: number): ZoneGraph | undefined {
  if (!g || (w0 === w && h0 === h && !dx && !dy) || !g.nodes.some((n) => n.map)) return g;
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      const m = n.map ? unrleMap(n.map, w0 * h0) : null;
      return m ? { ...n, map: rleMap(moveMap(m, w0, h0, w, h, dx, dy)) } : n;
    }),
  };
}

export function spriteToDoc(head: SpriteHeader, blobs: Uint8Array[]): { doc: Doc; cels: CelInfo; notes: string[] } {
  const { w, h } = head;
  if (!(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w * h <= MAX_PIXELS)) throw new Error("unsupported canvas size");
  if (!Array.isArray(head.layers)) throw new Error("no layers");
  const n = w * h;
  // Every image layer gets a full canvas, and its masks (and so does a group animated as one, below).
  const pictures = head.layers.filter((l) => !l.group).length;
  if (pictures * n > MAX_LAYER_PIXELS) throw new Error("too many layers at this canvas size");
  const cels: CelInfo = new Map();
  const notes: string[] = [];
  /** Layers' pictures on every frame of the file, and how many pictures that is beyond frame 1. */
  const byFrame: { id: string; frames: PixelImage[] }[] = [];
  let drawn = pictures;
  let tooMany = false;

  // Pictures: each cel placed on a full canvas, with layer and cel opacity
  // baked in (as when opening an .aseprite file).
  const images = new Map<string, PixelImage>();
  const infos: LayerInfo[] = [];
  for (const l of head.layers) {
    const id = layerId(l.uid);
    const info: LayerInfo = l.group
      ? { id, name: l.name, visible: l.visible, kind: "group", collapsed: l.collapsed }
      : { id, name: l.name, visible: l.visible, blend: BLEND_MODES[l.blend]?.id ?? "normal" };
    if (l.parent) info.parent = layerId(l.parent);
    if (l.mix) {
      info.blend = l.mix.blend;
      if (l.mix.opacity < 255) info.opacity = l.mix.opacity;
    }
    infos.push(info);
    if (l.group) continue;
    const at: CelAt = { blend: BLEND_MODES[l.blend]?.id ?? "normal" };
    cels.set(id, at);
    /** A cel on a full canvas, with layer and cel opacity baked in. */
    const place = (c: SpriteCel) => {
      const data = new Uint32Array(n);
      if (c.pixels === undefined || !blobs[c.pixels] || !c.w || !c.h) return { data, cel: null };
      const cel = celPixels(head, blobs[c.pixels], c.w, c.h);
      const mul = (l.opacity / 255) * ((c.celOpacity ?? 255) / 255);
      for (let y = 0; y < cel.h; y++) {
        const Y = c.y + y;
        if (Y < 0 || Y >= h) continue;
        for (let x = 0; x < cel.w; x++) {
          const X = c.x + x;
          if (X < 0 || X >= w) continue;
          let px = cel.data[y * cel.w + x];
          let a = px >>> 24;
          if (!a) continue;
          if (mul < 1) {
            a = Math.round(a * mul);
            px = ((a << 24) | (px & 0xffffff)) >>> 0;
          }
          if (a) data[Y * w + X] = px;
        }
      }
      return { data, cel };
    };
    const first = place({ ...l, celOpacity: l.celOpacity });
    if (first.cel) {
      at.x = l.x;
      at.y = l.y;
      at.hash = celHash(first.cel);
    }
    const image = { w, h, data: first.data };
    images.set(id, image);
    if (!tooMany && Array.isArray(l.frames) && Array.isArray(head.durations) && l.frames.length === head.durations.length) {
      // Each different cel is a full picture too (frame 1's already counted); repeats share it.
      const key = (c: SpriteCel) => `${c.pixels}:${c.x}:${c.y}:${c.w}:${c.h}:${c.celOpacity ?? 255}`;
      const made = new Map<string, PixelImage>([[key(l), image]]);
      const frames = l.frames.map((c) => {
        let img = made.get(key(c));
        if (!img) {
          if (++drawn * n > MAX_LAYER_PIXELS) return null;
          made.set(key(c), (img = { w, h, data: place(c).data }));
        }
        return img;
      });
      if (frames.every(Boolean)) byFrame.push({ id, frames: frames as PixelImage[] });
      else tooMany = true;
    }
  }
  let { art, notes: artNotes } = !tooMany && head.durations ? readArt(head.durations, byFrame, head.artFrames) : { art: undefined, notes: [] };
  if (tooMany) notes.push("its animation has too many different frames at this canvas size, so it opens as a still (frame 1)");
  notes.push(...artNotes);

  // What the last export saved, if anything.
  let project: BridgeProject | null = null;
  if (head.project) {
    try {
      const p = JSON.parse(head.project) as BridgeProject;
      const sized = p && Number.isInteger(p.w) && Number.isInteger(p.h) && p.w > 0 && p.h > 0 && p.w * p.h <= MAX_PIXELS;
      if (sized && p.app === "pixel-shader" && p.v === 1 && Array.isArray(p.layers)) project = p;
    } catch {
      notes.push("the saved animation couldn't be read, starting fresh");
    }
  }
  if (isNewer(head.project)) notes.push("it was made with a newer version of Pixel Shader, so parts of it may be missing");
  const saved = new Map((project?.layers ?? []).map((l) => [layerId(l.uid), l]));
  const from = project ? upgradeOf(project.settings) : undefined;

  // Groups made in the app, and groups animated as one.
  const all = Array.isArray(project?.tree) ? restoreGroups(infos, project.tree) : infos;
  // A layer saved with motion zones (animated on frame 1 before restricted
  // mode existed, or inside a group animated as one) keeps them and plays
  // frame 1 as it did then.
  const allBy = indexLayers(all);
  // Blend modes and opacities set in the app. One changed in Aseprite since is as it is there.
  for (const info of all) {
    const mix = saved.get(info.id)?.mix;
    if (!mix) continue;
    const file = isGroup(info) ? "normal" : cels.get(info.id)?.blend;
    if (isBlendMode(mix.blend) && mix.was === file) info.blend = mix.blend;
    if (!(mix.opacity >= 0 && mix.opacity < 255)) continue;
    // A layer the app exported to a file has an opacity of its own there; a group's is only noted.
    info.opacity = Math.round(isGroup(info) ? mix.opacity : (mix.opacity * opacityOf(info)) / 255);
  }
  if (art) {
    const kept = Object.keys(art.cels).filter((id) => {
      const info = allBy.get(id);
      const inMerged = !!info && all.some((g) => isGroup(g) && saved.get(g.id)?.merged && isInside(allBy, info, g.id));
      return inMerged || !!saved.get(id)?.zones.some((z) => !effectOnly(z.behaviour));
    });
    for (const id of kept) delete art.cels[id];
    if (kept.length) notes.push(`${kept.map((id) => `“${allBy.get(id)?.name}”`).join(", ")} kept ${kept.length === 1 ? "its" : "their"} saved motion, so ${kept.length === 1 ? "it plays" : "they play"} frame 1 as before`);
    if (!Object.keys(art.cels).length) art = undefined;
  }
  // A group with art animated by hand in it can't be flattened to one picture.
  const hasHand = (g: LayerInfo) => !!art && all.some((l) => art.cels[l.id] && isInside(allBy, l, g.id));
  for (const info of all) if (isGroup(info) && saved.get(info.id)?.merged && !hasHand(info)) info.merged = true;
  if ((pictures + all.filter((i) => isGroup(i) && i.merged).length) * n > MAX_LAYER_PIXELS) throw new Error("too many layers at this canvas size");
  const layers = orderTree(all);
  // A group no longer animated as one keeps its zones, for when it is again (as long as there's room).
  const holding = layers.filter((g) => isGroup(g) && !g.merged && !!saved.get(g.id)?.zones.length);
  const room = (pictures + layers.filter((g) => isGroup(g) && (g.merged || holding.includes(g))).length) * n <= MAX_LAYER_PIXELS;
  for (const g of layers) {
    if (isGroup(g) && (g.merged || (room && holding.includes(g)))) images.set(g.id, { w, h, data: flattenGroup(g.merged ? layers : layers.map((l) => (l === g ? { ...l, merged: true } : l)), g, (id) => images.get(id), n) });
  }

  let moved = 0;
  const data: Record<string, LayerData> = {};
  for (const info of layers) {
    const image = images.get(info.id);
    if (!image) continue;
    const s = saved.get(info.id);
    let labels = new Uint8Array(n), pieces = new Uint8Array(n);
    let fx: FxMaps = {};
    let zones: Zone[] = [];
    if (s && project) {
      const w0 = project.w, h0 = project.h, n0 = w0 * h0;
      // Same pixels at a new spot (moved, or the canvas was resized): follow.
      const now = cels.get(info.id);
      let dx = 0, dy = 0;
      if (now && s.hash === now.hash && Number.isFinite(s.x) && Number.isFinite(s.y)) {
        dx = now.x! - s.x!;
        dy = now.y! - s.y!;
        if (dx || dy) moved++;
      }
      labels = moveMap(unrle(s.labels, n0), w0, h0, w, h, dx, dy);
      fx = unpackedFx(s, n, (t) => moveMap(unrle(String(t), n0), w0, h0, w, h, dx, dy));
      pieces = moveMap(unrle(s.pieces, n0), w0, h0, w, h, dx, dy);
      zones = sanitize(s.zones, labels, fx, from).map((z) => ({
        ...z,
        ...(z.tree ? { tree: moveTree(z.tree, w0, w, h, dx, dy) } : {}),
        ...(z.graph ? { graph: moveGraph(z.graph, w0, h0, w, h, dx, dy) } : {}),
      }));
    }
    data[info.id] = { image, labels, fx, pieces, zones, selectedZoneId: zones.at(-1)?.id ?? null, version: 0 };
  }
  if (moved) notes.push(`zones followed ${moved} moved layer${moved === 1 ? "" : "s"}`);
  const gone = [...saved.keys()].filter((id) => !data[id] && saved.get(id)!.zones.length).length;
  if (gone) notes.push(`${gone} animated layer${gone === 1 ? " is" : "s are"} no longer in the file`);

  // Work on the layer that was active, else the topmost visible one.
  const workable = layers.filter((l) => data[l.id] && (!isGroup(l) || l.merged));
  if (!workable.length) throw new Error("the sprite has no image layers");
  const by = indexLayers(layers);
  const shown = (l: LayerInfo) => {
    for (let p: LayerInfo | undefined = l; p; p = p.parent ? by.get(p.parent) : undefined) if (!p.visible) return false;
    return true;
  };
  const wanted = project ? layerId(project.active) : "";
  const active = workable.find((l) => l.id === wanted) ?? [...workable].reverse().find(shown) ?? workable[workable.length - 1];
  const { [active.id]: cur, ...others } = data;

  const doc: Doc = {
    layers,
    activeLayer: active.id,
    others,
    image: cur.image,
    imageName: head.name || "Aseprite",
    nativeScale: 1,
    labels: cur.labels,
    fx: cur.fx,
    pieces: cur.pieces,
    zones: cur.zones,
    settings: project ? fitLoop(sanitizeSettings(project.settings, project.w * project.h, art), art) : onePass({ loopSeconds: 4, fps: 12 }, art),
    ...(art ? { art } : {}),
  };
  // Only the selection animates: the one made for this run, else the one saved.
  const { clip: savedClip, ...settings } = doc.settings;
  // Scene signals belong to no layer: their maps stay put, like the clip.
  if (project && settings.signals) settings.signals = settings.signals.map((g) => ({ ...g, graph: moveGraph(g.graph, project.w, project.h, w, h, 0, 0)! }));
  const picked = selectionClip(head, blobs);
  const clip = picked ?? (savedClip && project ? moveMap(savedClip, project.w, project.h, w, h, 0, 0) : null);
  doc.settings = clip?.some((x) => x > 0) ? { ...settings, clip } : settings;
  if (picked) notes.push("only the selection animates");
  return { doc, cels, notes };
}

/**
 * Whether what a sprite has saved was made with a newer version than this
 * one: opening it leaves out what this one doesn't know, and writing it back
 * would lose that for good.
 */
export function isNewer(saved: string | null | undefined): boolean {
  if (!saved) return false;
  let p: BridgeProject;
  try {
    p = JSON.parse(saved) as BridgeProject;
  } catch {
    return false;
  }
  if (!p || p.app !== "pixel-shader") return false;
  if (Number(p.v) > 1) return true;
  const zones: unknown[] = [];
  if (Array.isArray(p.layers)) for (const l of p.layers) if (l && Array.isArray(l.zones)) zones.push(...l.zones);
  return madeByNewer(p.settings, zones);
}

/** The layer data of every layer, the active one included. */
function allData(doc: Doc): Map<string, LayerData> {
  const out = new Map(Object.entries(doc.others));
  if (doc.image) {
    out.set(doc.activeLayer, {
      image: doc.image, labels: doc.labels, fx: doc.fx, pieces: doc.pieces, zones: doc.zones, selectedZoneId: null, version: 0,
    });
  }
  return out;
}

/**
 * The document's animation, for `spriteToDoc` to bring back. `whole`: the
 * file it goes in has every layer and group itself (see docToAse), so there's
 * no tree to put back, and its layers have their blend mode and opacity.
 */
export function docToProject(doc: Doc, cels: CelInfo, whole = false): string {
  const img = doc.image!;
  const uids = uidsOf(doc.layers);
  const project: BridgeProject = {
    app: "pixel-shader",
    v: 1,
    w: img.w,
    h: img.h,
    settings: storedSettings(doc.settings),
    active: uids.get(doc.activeLayer)!,
    layers: [],
    ...(whole ? {} : { tree: treeOf(doc.layers, uids) }),
  };
  const by = new Map(doc.layers.map((l) => [l.id, l]));
  for (const [id, d] of allData(doc)) {
    const info = by.get(id);
    if (!info) continue;
    const merged = isGroup(info) && !!info.merged;
    const mix = whole && !isGroup(info) ? null : ownMix(info, cels);
    if (!d.zones.length && !merged && !mix) continue;
    const cel = cels.get(id);
    project.layers.push({
      uid: uids.get(id)!,
      ...(merged ? { merged: true } : {}),
      zones: d.zones,
      labels: rle(d.labels),
      ...packedFx(d.fx, img.w * img.h, rle),
      pieces: rle(d.pieces),
      ...(cel?.hash !== undefined ? { x: cel.x, y: cel.y, hash: cel.hash } : {}),
      ...(mix ? { mix } : {}),
    });
  }
  return JSON.stringify(project);
}

/** One animated layer's frames: run-length encoded pixels with their place, or "same as frame k". */
type FrameOut = { rle: number; x: number; y: number; w: number; h: number } | { same: number };

export interface ResultHeader {
  t: "result";
  fps: number;
  frames: number;
  /** Frame length in milliseconds. */
  duration: number;
  project: string;
  /** The app's tree: where groups made in the app are (extensions before 0.4.0 use the sprite's). */
  tree: TreeEntry[];
  /**
   * uid → frames. A group listed here was animated as one layer. `fx`: its
   * effects, for a layer of their own right above it (see `exportFrames`).
   * `keep`: art animated by hand, which stays as drawn (`frames` is empty).
   * `blend` (as in SpriteLayer) and `opacity`: how the layer mixes in the app.
   */
  layers: { uid: string; frames: FrameOut[]; fx?: FrameOut[]; keep?: boolean; blend?: number; opacity?: number }[];
  /**
   * Art animated by hand: how many frames of the file one pass of it is.
   * Those frames keep their lengths and are repeated to fill the loop;
   * `frames` and every list of frames count the file's frames then.
   */
  art?: { frames: number };
}

/**
 * Render every animated layer on its own, cropped, as PNGs. With `fxLayers`
 * (the extension can write them), effects come apart as `fx` frames;
 * otherwise they stay in the layer. A layer whose blend mode or opacity was
 * set in the app is sent too, even when it's still; without `layerMix` its
 * opacity goes in the pixels, and its blend mode stays the file's.
 */
export function docToResult(doc: Doc, labelsVersion: number, cels: CelInfo, opts: Writes = {}): { header: ResultHeader; blobs: Uint8Array[] } {
  const { header, frames } = resultOf(doc, labelsVersion, cels, opts, rlePixels, sameNumbers);
  return { header, blobs: frames };
}

/**
 * `docToResult` for who writes it right here: nothing to send, so the frames
 * are left as they are (their pixels' bytes), `header`'s `rle` counting them.
 */
export function docToPixels(doc: Doc, labelsVersion: number, cels: CelInfo): { header: ResultHeader; frames: ArrayBufferLike[] } {
  return resultOf(doc, labelsVersion, cels, { fxLayers: true, layerMix: true }, (crop) => crop.buffer, (a, b) => sameNumbers(new Uint32Array(a), new Uint32Array(b)));
}

/** What the extension can write (as it says in SpriteHeader). */
type Writes = Pick<SpriteHeader, "fxLayers" | "layerMix">;

function sameNumbers(a: Uint8Array | Uint32Array, b: Uint8Array | Uint32Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A layer's frames, taken one at a time: cropped to what's drawn, a repeat as "same as frame k". */
function encoder<T>(w: number, h: number, pack: (crop: Uint32Array) => T, equal: (a: T, b: T) => boolean) {
  const list: FrameOut[] = [], packed: T[] = [];
  /** The frames in `packed`, with a sum of their pixels: only one with the same sum can be the same. */
  const seen: { sum: number; frame: number; x: number; y: number; w: number; h: number }[] = [];
  const add = (out: Uint32Array) => {
    let x0 = w, y0 = h, x1 = -1, y1 = -1, sum = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let first = -1, last = -1;
      for (let x = 0; x < w; x++) {
        const c = out[row + x];
        if (!(c >>> 24)) continue;
        if (first < 0) first = x;
        last = x;
        sum = Math.imul(sum ^ c, 0x01000193);
      }
      if (last < 0) continue;
      if (first < x0) x0 = first;
      if (last > x1) x1 = last;
      if (y < y0) y0 = y;
      y1 = y;
    }
    if (x1 < 0) x0 = y0 = x1 = y1 = 0;
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const crop = new Uint32Array(cw * ch);
    for (let y = 0; y < ch; y++) crop.set(out.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + cw), y * cw);
    const data = pack(crop);
    for (let k = 0; k < seen.length; k++) {
      const s = seen[k];
      if (s.sum !== sum || s.x !== x0 || s.y !== y0 || s.w !== cw || s.h !== ch || !equal(packed[k], data)) continue;
      list.push({ same: s.frame });
      return;
    }
    seen.push({ sum, frame: list.length, x: x0, y: y0, w: cw, h: ch });
    packed.push(data);
    list.push({ rle: packed.length - 1, x: x0, y: y0, w: cw, h: ch });
  };
  return { list, packed, add };
}

function resultOf<T>(
  doc: Doc, labelsVersion: number, cels: CelInfo, opts: Writes,
  pack: (crop: Uint32Array) => T, equal: (a: T, b: T) => boolean,
): { header: ResultHeader; frames: T[] } {
  const img = doc.image!;
  const { w, h } = img;
  const n = frameCount(doc.settings);
  const by = indexLayers(doc.layers);
  // What lit snow reads its light from: the whole picture, as in the app.
  const scene = lightScene(doc);
  const frames: T[] = [];
  const layers: ResultHeader["layers"] = [];
  // Art animated by hand keeps the file's frames: each layer is written once per frame of it, as it is when that frame starts.
  const starts = frameStarts(doc.art, n);
  const data = allData(doc);
  const uids = uidsOf(doc.layers);
  /** An encoder's frames, its pictures counted on from the ones there are. */
  const counted = (e: { list: FrameOut[]; packed: T[] }): FrameOut[] => {
    const from = frames.length;
    for (const p of e.packed) frames.push(p);
    return e.list.map((o) => ("rle" in o ? { ...o, rle: o.rle + from } : o));
  };
  for (const info of doc.layers) {
    // A group animated as one carries the motion of the layers in it.
    if ((isGroup(info) && !info.merged) || mergedParent(by, info)) continue;
    const d = data.get(info.id);
    const inside = insideOf(doc, labelsVersion, info);
    const mix = ownMix(info, cels), opacity = opacityOf(info);
    // Its own layer in the file stays as it is, so one that mixes another way plays on a copy.
    const remixed = !!mix && (opacity < 255 || !!opts.layerMix);
    if (!d || !(hasMotion(d) || inside?.some(moves) || remixed)) continue;
    const version = info.id === doc.activeLayer ? labelsVersion : d.version;
    const hand = doc.art?.cels[info.id], keep = !!hand && !remixed;
    const bake = opacity < 255 && !opts.layerMix ? new Uint32Array(w * h) : null;
    const art = encoder(w, h, pack, equal), fx = encoder(w, h, pack, equal);
    let next = 0;
    const lifted = exportFrames(d, version, doc.settings, keep || (!!opts.fxLayers && isPlain(info)), scene, hand, inside, (f, a, o) => {
      for (; starts[next] === f; next++) {
        if (bake) for (let i = 0; i < a.length; i++) bake[i] = fade(a[i], opacity);
        if (!keep) art.add(bake ?? a);
        if (o) fx.add(o);
      }
    }, underOf(doc, labelsVersion, info, d, inside), { info, below: belowOf(doc, labelsVersion, info) }).fx;
    if (keep) {
      // The drawing stays as it is in the file: only its effects go in, one per frame of it.
      if (lifted) layers.push({ uid: uids.get(info.id)!, frames: [], fx: counted(fx), keep: true });
      continue;
    }
    const plain = counted(art);
    layers.push({
      uid: uids.get(info.id)!, frames: plain, ...(lifted ? { fx: counted(fx) } : {}),
      ...(opts.layerMix ? { blend: Math.max(0, BLEND_MODES.findIndex((m) => m.id === info.blend)), opacity } : {}),
    });
  }
  const header: ResultHeader = {
    t: "result",
    fps: doc.settings.fps,
    frames: starts.length,
    duration: 1000 / doc.settings.fps,
    project: docToProject(doc, cels),
    tree: treeOf(doc.layers, uids),
    layers,
    ...(doc.art ? { art: { frames: drawnFrames(doc.art) } } : {}),
  };
  return { header, frames };
}

/**
 * An .aseprite file the extension animated and saved, or the app exported
 * (docToAse), opened straight from disk: its source layers and the animation
 * saved on the Source group come back as they would through the extension.
 * Null when the file has no saved animation: open it as plain layers.
 */
export function aseToDoc(name: string, ase: AseFile): { doc: Doc; notes: string[] } | null {
  const KEY = "pixel-shader";
  const prop = (i: number) => ase.layers[i].props?.[KEY] ?? {};
  const source = ase.layers.findIndex((l, i) => l.group && prop(i).role === "source" && typeof prop(i).project === "string");
  if (source < 0) return null;
  // What exports made (animated copies, an old Anim group, kept versions) isn't source.
  const generated = (i: number): boolean => {
    for (let k = i; k >= 0; k = ase.layers[k].parent) {
      const r = prop(k).role;
      if (r === "anim" || r === "previous") return true;
    }
    return false;
  };
  // A long project is saved in parts ("project", "project2"…): Aseprite's text properties hold 64 KB.
  const saved = [prop(source).project as string];
  for (let k = 2; typeof prop(source)[`project${k}`] === "string"; k++) saved.push(prop(source)[`project${k}`] as string);
  const project = saved.join("");
  const kids = new Map<number, number[]>();
  ase.layers.forEach((l, i) => {
    if (i === source || generated(i)) return;
    // The Source group is see-through: its contents are top level.
    const parent = l.parent === source ? -1 : l.parent;
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent)!.push(i);
  });
  const layers: SpriteLayer[] = [];
  const blobs: Uint8Array[] = [];
  const { w, h } = ase;
  // Bottom first, each group after its contents, as the extension sends them.
  // A layer added since the last export has no id, a duplicated one its original's:
  // each gets a new one, as the extension gives them (they have no saved zones).
  // A new id is never one in use, nor one the saved animation still names.
  const seen = new Set<string>();
  const used = new Set(ase.layers.map((_, i) => prop(i).uid));
  let fresh = 0;
  const emit = (parent: number, parentUid: string | null): boolean => {
    for (const i of kids.get(parent) ?? []) {
      const l = ase.layers[i];
      let uid = prop(i).uid as string | undefined;
      if (typeof uid !== "string" || !/^[0-9a-f]+$/i.test(uid) || seen.has(uid)) {
        do uid = `00${(fresh++).toString(16).padStart(14, "0")}`; while (used.has(uid) || seen.has(uid) || project.includes(`"${uid}"`));
      }
      seen.add(uid);
      if (l.group && !emit(i, uid)) return false;
      const d: SpriteLayer = {
        uid, name: l.name, group: l.group, parent: parentUid,
        // A source layer hidden only because its animation plays above it counts as shown.
        visible: l.visible || prop(i).hiddenForAnim === true,
        blend: Math.max(0, BLEND_MODES.findIndex((m) => m.id === l.blend)),
        // Opacity is already in the pixels.
        opacity: 255, celOpacity: 255, collapsed: l.collapsed, x: 0, y: 0,
      };
      // A group the app mixes as one layer keeps how it mixes on the side (Aseprite doesn't).
      const own = prop(i);
      if (l.group && typeof own.opacity === "number") d.mix = { blend: isBlendMode(own.blend) ? own.blend : "normal", opacity: own.opacity };
      else if (l.opacity !== undefined) d.mix = { blend: l.blend, opacity: l.opacity };
      if (l.image) {
        blobs.push(new Uint8Array(l.image.data.buffer.slice(0)));
        d.pixels = blobs.length - 1;
        d.w = w;
        d.h = h;
      }
      if (l.frames) {
        // The same picture is sent once.
        const sent = new Map<PixelImage, number>(l.image && d.pixels !== undefined ? [[l.image, d.pixels]] : []);
        d.frames = l.frames.map((img) => {
          if (!sent.has(img)) {
            blobs.push(new Uint8Array(img.data.buffer.slice(0)));
            sent.set(img, blobs.length - 1);
          }
          return { x: 0, y: 0, w, h, pixels: sent.get(img) };
        });
      }
      layers.push(d);
    }
    return true;
  };
  if (!emit(-1, null) || !layers.some((l) => !l.group)) return null;
  const head: SpriteHeader = {
    t: "sprite", name: name.replace(/\.(ase|aseprite)$/i, ""), w, h, layers, project, fxLayers: true, durations: ase.durations,
    ...(typeof prop(source).artFrames === "number" ? { artFrames: prop(source).artFrames as number } : {}),
  };
  const { doc, notes } = spriteToDoc(head, blobs);
  return { doc, notes };
}
