import { BLEND_MODES, type BlendMode } from "./engine/blend";
import { frameCount } from "./engine/types";
import { drawnFrames, frameStarts } from "./artFrames";
import { hasMotion, indexLayers, isGroup, isPlain, mergedParent, opacityOf, type LayerInfo } from "./layers";
import { belowOf, exportFrames, insideOf, lightScene, moves, underOf, type LayerLike } from "./runtime";
import type { Doc } from "./store";
import { celHash, docToProject, uidsOf, type CelInfo } from "./bridge/convert";

/**
 * Writer for Aseprite files (.aseprite), following the same published spec
 * as the reader in ase.ts. RGBA only.
 *
 * An exported loop keeps the art apart from the animation, as the Aseprite
 * extension does: everything sits in a "Source" group in the original layer
 * and group order, untouched. Each animated layer plays on a layer of its
 * own, "<name> [ANIM]", right above it (the original hidden); a group
 * animated as one plays right above the group. Its effects (shine, glow,
 * particles…) go on a "<name> FX [ANIM]" layer above that, so they can be hidden or faded on their own.
 * Nothing that doesn't move is copied, and stacking and blend modes stay
 * as they were.
 * Art animated by hand (restricted mode, see artFrames.ts) keeps its frames
 * in the source layer and is never replaced: only its effects are added.
 * Frames that repeat become linked cels, cels are cropped to what's drawn,
 * frame lengths add up to the loop length and a "Loop" tag spans it all.
 *
 * The animation itself (zones, masks, settings) is saved on the layers as
 * the extension saves it, so the file opens again with it, here and in the
 * extension: see S.apply in aseprite/pixel-shader/sprite.lua, and aseToDoc.
 */
/** After the name of a layer that plays the animation, to tell it from the art (as the Aseprite extension does). */
const ANIM = " [ANIM]";

/** The extension's name, which its layer properties are kept under. */
const EXTENSION = "pixel-shader";
/** Longest piece of text in one property, in bytes: Aseprite's hold 64 KB. */
const PART = 60000;

/** Layer properties, as Aseprite's extensions save them (numbers are whole). */
export interface AseProps { [name: string]: string | number | boolean | AseProps }

export interface AseOutLayer {
  name: string;
  visible: boolean;
  blend: BlendMode;
  /** 0–255. */
  opacity?: number;
  group: boolean;
  collapsed: boolean;
  /** How many groups it's in. */
  level: number;
  /** Full-canvas pictures, one per frame; a single one is held for the whole loop. Empty on groups. */
  frames: Uint32Array[];
  /** Animated by hand: blank frames after the first are part of it (a picture on frame 1 only otherwise holds still). */
  drawn?: boolean;
  /** What's saved on it for the extension and for opening the file again. */
  props?: AseProps;
}

export interface AseOut {
  w: number;
  h: number;
  /** Frame lengths in milliseconds. */
  durations: number[];
  /** In file order: bottom first, a group right before its contents. */
  layers: AseOutLayer[];
  /** Up to 256 colours (packed 0xAABBGGRR) for the sprite's palette. */
  palette?: Uint32Array;
  /** Name of a tag over every frame. */
  tag?: string;
}

/** Whole milliseconds per frame that add up to the loop length. */
export function frameDurations(loopSeconds: number, n: number): number[] {
  const total = Math.round(loopSeconds * 1000);
  const out: number[] = [];
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const target = Math.round(((i + 1) * total) / n);
    out.push(Math.max(1, target - acc));
    acc = target;
  }
  return out;
}

/** The document's loop as an Aseprite file description (see AseOut). */
export function docToAse(doc: Doc, labelsVersion: number): AseOut {
  const img = doc.image!;
  const { w, h } = img;
  const n = frameCount(doc.settings);
  // Art animated by hand keeps its frames and their lengths: every layer is written once per frame of it.
  const starts = frameStarts(doc.art, n);
  const pick = (list: Uint32Array[]) => (starts.length === n ? list : starts.map((k) => list[k]));
  const by = indexLayers(doc.layers);
  // What lit snow reads its light from: the whole picture, as in the app.
  const scene = lightScene(doc, labelsVersion);
  const dataOf = (id: string): { d: LayerLike; version: number } | null => {
    if (id === doc.activeLayer) return { d: doc as LayerLike, version: labelsVersion };
    const o = doc.others[id];
    return o ? { d: o, version: o.version } : null;
  };
  const kids = new Map<string | undefined, LayerInfo[]>();
  for (const l of doc.layers) {
    if (!kids.has(l.parent)) kids.set(l.parent, []);
    kids.get(l.parent)!.push(l);
  }

  const out: AseOutLayer[] = [];
  const uids = uidsOf(doc.layers);
  const cels: CelInfo = new Map();
  const entry = (l: LayerInfo, level: number, group: boolean, frames: Uint32Array[]): AseOutLayer => ({
    name: l.name, visible: l.visible, blend: l.blend ?? "normal", opacity: opacityOf(l), group, collapsed: group && !!l.collapsed, level, frames,
  });
  /** A layer or group of the document, marked to find its zones again; `hidden` under its animation. */
  const source = (l: LayerInfo, level: number, frames: Uint32Array[], hidden: boolean): AseOutLayer => {
    const props: AseProps = { uid: uids.get(l.id)! };
    if (hidden && l.visible) props.hiddenForAnim = true;
    // Aseprite doesn't keep how a group mixes, and a layer's opacity is otherwise read as part of its pixels.
    if (isGroup(l) && (l.merged || !isPlain(l))) Object.assign(props, { blend: l.blend ?? "normal", opacity: opacityOf(l) });
    if (!isGroup(l) && opacityOf(l) < 255) props.ownOpacity = true;
    if (frames.length) {
      const box = drawnBox(frames[0], w, h);
      if (box) cels.set(l.id, { x: box.x, y: box.y, hash: celHash({ w: box.w, h: box.h, data: crop(frames[0], w, box) }) });
    }
    return { ...entry(l, level, isGroup(l), frames), ...(hidden ? { visible: false } : {}), props };
  };
  /** A layer that plays the animation of `l`, with what tells the extension whether it was painted on since. */
  const hashes: Record<string, string> = {};
  const playing = (l: LayerInfo, fx: boolean, layer: AseOutLayer) => {
    const src = uids.get(l.id)! + (fx ? ":fx" : "");
    hashes[src] = framesHash(layer.frames, w, h);
    out.push({ ...layer, name: `${l.name}${fx ? " FX" : ""}${ANIM}`, props: { role: "anim", src } });
  };

  const top: AseOutLayer = { name: "Source", visible: true, blend: "normal", group: true, collapsed: false, level: 0, frames: [] };
  out.push(top);
  const colours = new Set<number>();
  /** The loop of a layer or group animated as one (its layers' motion in it), or null if it doesn't move. */
  const loopOf = (l: LayerInfo) => {
    if (mergedParent(by, l) || (isGroup(l) && !l.merged)) return null;
    const got = dataOf(l.id);
    const inside = insideOf(doc, labelsVersion, l);
    if (!got || !(hasMotion(got.d) || inside?.some(moves))) return null;
    // shortcut: a hand-drawn layer with a blend mode gets its effects lifted all the same (they mix a little differently in Aseprite); upgrade if users ask.
    const loop = exportFrames(got.d, got.version, doc.settings, isPlain(l) || !!doc.art?.cels[l.id], scene, doc.art?.cels[l.id], inside, undefined, underOf(doc, labelsVersion, l, got.d, inside), { info: l, below: belowOf(doc, labelsVersion, l) });
    return { art: pick(loop.art), fx: loop.fx && pick(loop.fx) };
  };
  const walk = (parent: string | undefined, level: number) => {
    for (const l of kids.get(parent) ?? []) {
      const loop = loopOf(l);
      if (isGroup(l)) {
        out.push(source(l, level, [], !!loop));
        walk(l.id, level + 1);
      } else {
        const data = dataOf(l.id)?.d.image.data;
        if (!data) continue;
        const drawn = doc.art?.cels[l.id];
        if (drawn) {
          // Its own frames, played as drawn, with its effects above.
          out.push({ ...source(l, level, starts.map((k) => drawn[k % drawn.length].data), false), drawn: true });
          for (const c of new Set(drawn)) if (colours.size <= 256) for (let i = 0; i < c.data.length; i++) if (c.data[i] >>> 24) colours.add(c.data[i]);
          if (loop?.fx) playing(l, true, { ...entry(l, level, false, loop.fx), blend: "normal" });
          continue;
        }
        out.push(source(l, level, [data], !!loop));
        if (colours.size <= 256) for (let i = 0; i < data.length; i++) if (data[i] >>> 24) colours.add(data[i]);
      }
      if (!loop) continue;
      // Right above the original (a group animated as one: above the group).
      playing(l, false, entry(l, level, false, loop.art));
      if (loop.fx) playing(l, true, entry(l, level, false, loop.fx));
    }
  };
  walk(undefined, 1);
  top.props = {
    role: "source", ...inParts("project", docToProject(doc, cels, true)), hashes, frames: starts.length,
    ...(doc.art ? { artFrames: drawnFrames(doc.art) } : {}),
  };

  return {
    w, h,
    durations: doc.art?.split ? starts.map((k, i) => ((starts[i + 1] ?? n) - k) * doc.art!.ms) : frameDurations(doc.settings.loopSeconds, n),
    layers: out,
    palette: colours.size <= 256 ? Uint32Array.from(colours) : undefined,
    tag: "Loop",
  };
}

/** Text as properties: `name`, `name2`, `name3`… each cut at a whole UTF-8 character (as S.saveProject does). */
function inParts(name: string, text: string): AseProps {
  const bytes = new TextEncoder().encode(text);
  const out: AseProps = {};
  for (let at = 0, k = 1; at < bytes.length; k++) {
    let stop = Math.min(bytes.length, at + PART);
    while (stop < bytes.length && (bytes[stop] & 0xc0) === 0x80) stop--;
    out[k === 1 ? name : `${name}${k}`] = new TextDecoder().decode(bytes.subarray(at, stop));
    at = stop;
  }
  return out;
}

interface Box { x: number; y: number; w: number; h: number }

/** The bounds of a cel with what's drawn, or null when nothing is. */
function drawnBox(px: Uint32Array, w: number, h: number): Box | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[y * w + x] >>> 24) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  // A cel's place is a signed 16-bit number: further out, it starts there with clear pixels first.
  const x = Math.min(x0, 0x7fff), y = Math.min(y0, 0x7fff);
  return { x, y, w: x1 - x + 1, h: y1 - y + 1 };
}

function crop(px: Uint32Array, w: number, b: Box): Uint32Array {
  const out = new Uint32Array(b.w * b.h);
  for (let y = 0; y < b.h; y++) out.set(px.subarray((b.y + y) * w + b.x, (b.y + y) * w + b.x + b.w), y * b.w);
  return out;
}

/**
 * A layer's cels as one 64-bit number, worked out as the extension does
 * (hashLayer in sprite.lua): it compares them to notice painting on an
 * animated layer, and asks before replacing it.
 */
function framesHash(frames: Uint32Array[], w: number, h: number): string {
  let hi = 0xcbf29ce4, lo = 0x84222325;
  // h = (h ^ v) * 0x100000001b3, in two halves.
  const mix = (vhi: number, vlo: number) => {
    const a = (hi ^ vhi) >>> 0, b = (lo ^ vlo) >>> 0;
    const low = b * 0x1b3;
    lo = low >>> 0;
    hi = (a * 0x1b3 + Math.floor(low / 0x100000000) + ((b << 8) >>> 0)) >>> 0;
  };
  for (const px of frames) {
    const b = drawnBox(px, w, h);
    if (!b) {
      mix(0, 0x5a5a);
      continue;
    }
    const down = b.y * 131071;
    mix(Math.floor(down / 0x100000000), (b.x * 31) ^ (down >>> 0));
    mix(0, b.w);
    mix(0, b.h);
    const d = crop(px, w, b);
    const whole = d.length - (d.length % 16);
    for (let i = 0; i < whole; i += 2) mix(d[i + 1], d[i]);
    for (let i = whole; i < d.length; i++) for (let k = 0; k < 32; k += 8) mix(0, (d[i] >>> k) & 0xff);
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

class Bytes {
  parts: Uint8Array[] = [];
  length = 0;
  private put(n: number, write: (v: DataView) => void) {
    const b = new Uint8Array(n);
    write(new DataView(b.buffer));
    this.bytes(b);
  }
  bytes(b: Uint8Array) {
    this.parts.push(b);
    this.length += b.length;
  }
  u8(v: number) { this.put(1, (d) => d.setUint8(0, v)); }
  u16(v: number) { this.put(2, (d) => d.setUint16(0, v, true)); }
  i16(v: number) { this.put(2, (d) => d.setInt16(0, v, true)); }
  u32(v: number) { this.put(4, (d) => d.setUint32(0, v >>> 0, true)); }
  zeros(n: number) { this.bytes(new Uint8Array(n)); }
  str(s: string) {
    const b = new TextEncoder().encode(s);
    this.u16(b.length);
    this.bytes(b);
  }
  /** A property map: how many, then each one's name, type and value. */
  props(map: AseProps) {
    const list = Object.entries(map);
    this.u32(list.length);
    for (const [name, v] of list) {
      this.str(name);
      if (typeof v === "boolean") { this.u16(0x01); this.u8(v ? 1 : 0); }
      else if (typeof v === "number") { this.u16(0x06); this.u32(v); }
      else if (typeof v === "string") { this.u16(0x0d); this.str(v); }
      else { this.u16(0x12); this.props(v); }
    }
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

/** A chunk: size, type, then what `body` writes. */
function chunk(type: number, body: (b: Bytes) => void | Promise<void>) {
  return (async () => {
    const b = new Bytes();
    await body(b);
    const out = new Bytes();
    out.u32(b.length + 6);
    out.u16(type);
    out.bytes(b.done());
    return out.done();
  })();
}

function fnv(d: Uint32Array) {
  let h = 0x811c9dc5;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193);
  return h >>> 0;
}

const same = (a: Uint32Array, b: Uint32Array) => a === b || (a.length === b.length && a.every((v, i) => v === b[i]));

export async function writeAse(spec: AseOut): Promise<Uint8Array> {
  const { w, h, durations, layers } = spec;
  const n = durations.length;
  if (!(n > 0 && n <= 0xffff && w > 0 && w <= 0xffff && h > 0 && h <= 0xffff)) throw new Error("too big for an Aseprite file");

  /** chunks[frame] */
  const chunks: Uint8Array[][] = Array.from({ length: n }, () => []);
  // sRGB colour profile.
  chunks[0].push(await chunk(0x2007, (b) => { b.u16(1); b.u16(0); b.u32(0); b.zeros(8); }));
  const pal = spec.palette?.length ? spec.palette : null;
  if (pal) {
    chunks[0].push(await chunk(0x2019, (b) => {
      b.u32(pal.length); b.u32(0); b.u32(pal.length - 1); b.zeros(8);
      for (const c of pal) { b.u16(0); b.u8(c & 0xff); b.u8((c >>> 8) & 0xff); b.u8((c >>> 16) & 0xff); b.u8(c >>> 24); }
    }));
  }
  // Names the extension, for the layer properties below to refer to (as entry 1).
  if (layers.some((l) => l.props)) {
    chunks[0].push(await chunk(0x2008, (b) => { b.u32(1); b.zeros(8); b.u32(1); b.u8(2); b.zeros(7); b.str(EXTENSION); }));
  }
  for (const l of layers) {
    chunks[0].push(await chunk(0x2004, (b) => {
      b.u16((l.visible ? 1 : 0) | 2 | (l.collapsed ? 32 : 0));
      b.u16(l.group ? 1 : 0);
      b.u16(l.level);
      b.u16(0); b.u16(0);
      b.u16(Math.max(0, BLEND_MODES.findIndex((m) => m.id === l.blend)));
      b.u8(Math.max(0, Math.min(255, Math.round(l.opacity ?? 255))));
      b.zeros(3);
      b.str(l.name);
    }));
    if (l.props) {
      // User data of the layer just before it: one property map.
      const map = new Bytes();
      map.props(l.props);
      chunks[0].push(await chunk(0x2020, (b) => { b.u32(4); b.u32(12 + map.length); b.u32(1); b.u32(1); b.bytes(map.done()); }));
    }
  }
  if (spec.tag) {
    chunks[0].push(await chunk(0x2018, (b) => {
      b.u16(1); b.zeros(8);
      b.u16(0); b.u16(n - 1); b.u8(0); b.u16(0); b.zeros(6); b.zeros(3); b.u8(0);
      b.str(spec.tag!);
    }));
  }

  // Cels. A picture seen before on this layer links back to the frame that has it.
  for (let li = 0; li < layers.length; li++) {
    const { frames } = layers[li];
    if (!frames.length) continue;
    if (frames.length !== 1 && frames.length !== n) throw new Error(`layer "${layers[li].name}" has ${frames.length} frames, not ${n}`);
    const byHash = new Map<number, number[]>();
    /** Frame → where its cel was placed. */
    const celAt = new Map<number, [number, number]>();
    for (let f = 0; f < n; f++) {
      if (frames.length === 1 && f > 0) {
        if (celAt.has(0)) chunks[f].push(await linked(li, 0, celAt.get(0)!));
        continue;
      }
      const px = frames[f];
      const key = fnv(px);
      const list = byHash.get(key) ?? [];
      const earlier = list.find((k) => same(frames[k], px));
      if (earlier !== undefined) {
        if (celAt.has(earlier)) chunks[f].push(await linked(li, earlier, celAt.get(earlier)!));
        continue;
      }
      byHash.set(key, [...list, f]);
      const c = await imageCel(li, px, w, h);
      if (c) {
        chunks[f].push(c.chunk);
        celAt.set(f, c.at);
      }
    }
    // Drawn on frame 1 only: a clear pixel on frame 2 tells it from a picture that holds still.
    if (layers[li].drawn && frames.length > 1 && !frames.some((px, f) => f > 0 && drawnBox(px, w, h))) {
      chunks[1].push(await celChunk(li, new Uint32Array(1), { x: 0, y: 0, w: 1, h: 1 }));
    }
  }

  const body = new Bytes();
  for (let f = 0; f < n; f++) {
    const cs = chunks[f];
    let size = 16;
    for (const c of cs) size += c.length;
    body.u32(size);
    body.u16(0xf1fa);
    body.u16(Math.min(cs.length, 0xffff));
    body.u16(Math.min(0xffff, durations[f]));
    body.zeros(2);
    body.u32(cs.length);
    for (const c of cs) body.bytes(c);
  }

  const head = new Bytes();
  head.u32(128 + body.length);
  head.u16(0xa5e0);
  head.u16(n);
  head.u16(w);
  head.u16(h);
  head.u16(32);
  head.u32(1); // layer opacity is valid
  head.u16(Math.min(0xffff, durations[0]));
  head.u32(0); head.u32(0);
  head.u8(0); head.zeros(3);
  head.u16(pal ? pal.length % 256 : 0);
  head.u8(1); head.u8(1);
  head.i16(0); head.i16(0); head.u16(16); head.u16(16);
  head.zeros(84);
  const out = new Uint8Array(128 + body.length);
  out.set(head.done(), 0);
  out.set(body.done(), 128);
  return out;
}

/** A cel showing another frame's; Aseprite still wants it at the same spot. */
function linked(layer: number, frame: number, [x, y]: [number, number]) {
  return chunk(0x2005, (b) => {
    b.u16(layer); b.i16(x); b.i16(y); b.u8(255); b.u16(1); b.i16(0); b.zeros(5);
    b.u16(frame);
  });
}

/** A compressed cel cropped to what's drawn; null when nothing is. */
async function imageCel(layer: number, px: Uint32Array, w: number, h: number) {
  const box = drawnBox(px, w, h);
  return box && { at: [box.x, box.y] as [number, number], chunk: await celChunk(layer, crop(px, w, box), box) };
}

async function celChunk(layer: number, px: Uint32Array, { x, y, w, h }: Box) {
  // The engine's 0xAABBGGRR words are Aseprite's R,G,B,A bytes on little-endian machines.
  const z = await deflate(new Uint8Array(px.buffer));
  return chunk(0x2005, (b) => {
    b.u16(layer); b.i16(x); b.i16(y); b.u8(255); b.u16(2); b.i16(0); b.zeros(5);
    b.u16(w); b.u16(h);
    b.bytes(z);
  });
}

/** zlib-deflate with the platform's CompressionStream. */
async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
