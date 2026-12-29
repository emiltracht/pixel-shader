import { BLEND_MODES, type BlendMode } from "./engine/blend";
import { frameCount } from "./engine/types";
import { frameStarts } from "./artFrames";
import { hasMotion, indexLayers, isGroup, isPlain, mergedParent, opacityOf, type LayerInfo } from "./layers";
import { belowOf, exportFrames, insideOf, lightScene, moves, type LayerLike } from "./runtime";
import type { Doc } from "./store";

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
 */
/** After the name of a layer that plays the animation, to tell it from the art (as the Aseprite extension does). */
const ANIM = " [ANIM]";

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
  const entry = (l: LayerInfo, level: number, group: boolean, frames: Uint32Array[]): AseOutLayer => ({
    name: l.name, visible: l.visible, blend: l.blend ?? "normal", opacity: opacityOf(l), group, collapsed: group && !!l.collapsed, level, frames,
  });

  out.push({ name: "Source", visible: true, blend: "normal", group: true, collapsed: false, level: 0, frames: [] });
  const colours = new Set<number>();
  /** The loop of a layer or group animated as one (its layers' motion in it), or null if it doesn't move. */
  const loopOf = (l: LayerInfo) => {
    if (mergedParent(by, l) || (isGroup(l) && !l.merged)) return null;
    const got = dataOf(l.id);
    const inside = insideOf(doc, labelsVersion, l);
    if (!got || !(hasMotion(got.d) || inside?.some(moves))) return null;
    const loop = exportFrames(got.d, got.version, doc.settings, isPlain(l), scene, doc.art?.cels[l.id], inside, { info: l, below: belowOf(doc, labelsVersion, l) });
    return { art: pick(loop.art), fx: loop.fx && pick(loop.fx) };
  };
  const walk = (parent: string | undefined, level: number) => {
    for (const l of kids.get(parent) ?? []) {
      const loop = loopOf(l);
      if (isGroup(l)) {
        out.push({ ...entry(l, level, true, []), ...(loop ? { visible: false } : {}) });
        walk(l.id, level + 1);
      } else {
        const data = dataOf(l.id)?.d.image.data;
        if (!data) continue;
        const cels = doc.art?.cels[l.id];
        if (cels) {
          // Its own frames, played as drawn, with its effects above.
          out.push(entry(l, level, false, starts.map((k) => cels[k % cels.length].data)));
          for (const c of new Set(cels)) if (colours.size <= 256) for (let i = 0; i < c.data.length; i++) if (c.data[i] >>> 24) colours.add(c.data[i]);
          if (loop?.fx) out.push({ name: `${l.name} FX${ANIM}`, visible: l.visible, blend: "normal", opacity: opacityOf(l), group: false, collapsed: false, level, frames: loop.fx });
          continue;
        }
        out.push({ ...entry(l, level, false, [data]), ...(loop ? { visible: false } : {}) });
        if (colours.size <= 256) for (let i = 0; i < data.length; i++) if (data[i] >>> 24) colours.add(data[i]);
      }
      if (!loop) continue;
      // Right above the original (a group animated as one: above the group).
      out.push({ ...entry(l, level, false, loop.art), name: `${l.name}${ANIM}` });
      if (loop.fx) out.push({ name: `${l.name} FX${ANIM}`, visible: l.visible, blend: "normal", group: false, collapsed: false, level, frames: loop.fx });
    }
  };
  walk(undefined, 1);

  return {
    w, h,
    durations: doc.art?.split ? starts.map((k, i) => ((starts[i + 1] ?? n) - k) * doc.art!.ms) : frameDurations(doc.settings.loopSeconds, n),
    layers: out,
    palette: colours.size <= 256 ? Uint32Array.from(colours) : undefined,
    tag: "Loop",
  };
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
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const raw = new Uint8Array(cw * ch * 4);
  const words = new Uint32Array(raw.buffer);
  // The engine's 0xAABBGGRR words are Aseprite's R,G,B,A bytes on little-endian machines.
  for (let y = 0; y < ch; y++) words.set(px.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + cw), y * cw);
  const z = await deflate(raw);
  const at: [number, number] = [x0, y0];
  return { at, chunk: await chunk(0x2005, (b) => {
    b.u16(layer); b.i16(x0); b.i16(y0); b.u8(255); b.u16(2); b.i16(0); b.zeros(5);
    b.u16(cw); b.u16(ch);
    b.bytes(z);
  }) };
}

/** zlib-deflate with the platform's CompressionStream. */
async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
