import { BLEND_MODES, type BlendMode } from "./engine/blend";
import type { PixelImage } from "./engine/types";
import { MAX_LAYER_PIXELS, MAX_PIXELS } from "./io";

/**
 * Reader for Aseprite files (.ase / .aseprite), following the published
 * file-format spec (docs/ase-file-specs.md in the Aseprite repository).
 *
 * One frame is read (the first by default), or with `allFrames` every one
 * (for art animated by hand, see artFrames.ts), and every image layer
 * becomes a full-canvas picture:
 * - RGBA, grayscale and indexed colour modes
 * - raw, zlib-compressed and linked cels, placed at their offset and clipped
 *   to the canvas
 * - layer and cel opacity baked into the pixels (see AseLayer.opacity)
 * - layer blend modes
 * - groups, nested too, with their name, visibility and whether they are
 *   collapsed; groups with nothing in them are left out
 * Reference layers are skipped; tilemap layers aren't supported.
 */
export interface AseLayer {
  name: string;
  /** Its own eye; a layer in a hidden group can itself be visible. */
  visible: boolean;
  blend: BlendMode;
  /**
   * Set when the opacity isn't in the pixels: on layers the app exported
   * with one, so their effects still fade with them (see docToAse).
   */
  opacity?: number;
  /** The picture; null on a group. */
  image: PixelImage | null;
  /**
   * With `allFrames`, on a layer whose picture changes over the frames: the
   * picture on every frame (repeats are the same object, a frame without a
   * cel is empty). A cel on frame 1 only holds still, as Pixel Shader's
   * exports leave the art. Never on a layer an export of Pixel Shader made.
   */
  frames?: PixelImage[];
  group: boolean;
  /** Group: shown closed in the timeline. */
  collapsed: boolean;
  /** Index in `layers` of the group this is in, or -1. */
  parent: number;
  /**
   * The layer's properties saved by an Aseprite extension, by extension
   * ("" for the user's own). The Pixel Shader extension keeps the saved
   * animation here.
   */
  props?: Record<string, Record<string, unknown>>;
}

export interface AseFile {
  w: number;
  h: number;
  /** Frames in the file. */
  frames: number;
  /** How long each frame shows, in milliseconds. */
  durations: number[];
  /** Bottom first, like the Aseprite timeline read upward. A group comes before its contents. */
  layers: AseLayer[];
  /** Things the reader left out or simplified, in plain words. */
  notes: string[];
}

const MAGIC = 0xa5e0;
const FRAME_MAGIC = 0xf1fa;

export function isAse(bytes: Uint8Array) {
  return bytes.length >= 6 && (bytes[4] | (bytes[5] << 8)) === MAGIC;
}

interface LayerDef {
  name: string;
  visible: boolean;
  type: number; // 0 image, 1 group, 2 tilemap
  collapsed: boolean;
  level: number;
  blend: number;
  opacity: number;
  background: boolean;
  reference: boolean;
  props?: Record<string, Record<string, unknown>>;
}

interface Cel {
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  /** Raw cel pixels in the file's colour mode (null for a linked cel). */
  pixels: Uint8Array | null;
  /** Frame this cel links to, or -1. */
  link: number;
}

export async function parseAse(buf: ArrayBuffer, frame = 0, allFrames = false): Promise<AseFile> {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  if (buf.byteLength < 128 || dv.getUint16(4, true) !== MAGIC) throw new Error("not an Aseprite file");
  const frames = dv.getUint16(6, true);
  const w = dv.getUint16(8, true);
  const h = dv.getUint16(10, true);
  const depth = dv.getUint16(12, true);
  const flags = dv.getUint32(14, true);
  const transparentIndex = dv.getUint8(28);
  if (!w || !h) throw new Error("the sprite has no size");
  if (w * h > MAX_PIXELS) throw new Error("the sprite is too big");
  if (depth !== 32 && depth !== 16 && depth !== 8) throw new Error(`unsupported colour depth ${depth}`);
  const layerOpacityValid = (flags & 1) !== 0;
  const want = Math.min(Math.max(0, frame), Math.max(0, frames - 1));

  const layers: LayerDef[] = [];
  const palette = new Uint32Array(256);
  for (let i = 0; i < 256; i++) palette[i] = (0xff000000 | (i << 16) | (i << 8) | i) >>> 0;
  let newPalette = false;
  /** cels[frame][layer] */
  const cels: Map<number, Cel>[] = [];
  const durations: number[] = [];
  const notes: string[] = [];
  let tilemaps = 0;
  const decoder = new TextDecoder();
  // Decompressed cel bytes so far: a small file mustn't inflate into gigabytes.
  let inflated = 0;

  /** External files (0x2008): extension names their property maps refer to. */
  const external = new Map<number, string>();
  /** User data (0x2020) belongs to the chunk right before it: here, the last layer read. */
  let lastLayer = -1;
  let pos = 128;
  for (let f = 0; f < frames && pos + 16 <= buf.byteLength; f++) {
    const frameBytes = dv.getUint32(pos, true);
    if (dv.getUint16(pos + 4, true) !== FRAME_MAGIC) throw new Error("the file is damaged (bad frame header)");
    // Every frame moves on, and its chunks stay inside it.
    const frameEnd = pos + frameBytes;
    if (frameBytes < 16 || frameEnd > buf.byteLength) throw new Error("the file is damaged (bad frame size)");
    const oldCount = dv.getUint16(pos + 6, true);
    const newCount = dv.getUint32(pos + 12, true);
    durations.push(dv.getUint16(pos + 8, true) || 100);
    const count = newCount || oldCount;
    const frameCels = new Map<number, Cel>();
    cels.push(frameCels);
    let p = pos + 16;
    for (let c = 0; c < count && p + 6 <= frameEnd; c++) {
      const size = dv.getUint32(p, true);
      const type = dv.getUint16(p + 4, true);
      const d = p + 6;
      const end = p + size;
      if (size < 6 || end > frameEnd) throw new Error("the file is damaged (bad chunk size)");

      if (type !== 0x2020) lastLayer = -1;
      if (type === 0x2008) {
        const entries = dv.getUint32(d, true);
        let q = d + 12;
        for (let k = 0; k < entries && q + 14 <= end; k++) {
          const id = dv.getUint32(q, true);
          const kind = dv.getUint8(q + 4);
          const len = dv.getUint16(q + 12, true);
          const name = decoder.decode(u8.subarray(q + 14, q + 14 + len));
          if (kind === 3 || kind === 2) external.set(id, name);
          q += 14 + len;
        }
      } else if (type === 0x2020) {
        const li = lastLayer;
        lastLayer = -1;
        if (li >= 0) {
          try {
            const props = readUserProps(dv, u8, d, end, decoder, external);
            if (props) layers[li].props = props;
          } catch {
            // Properties we can't read are left out; the layer still opens.
          }
        }
      } else if (type === 0x2004) {
        const lf = dv.getUint16(d, true);
        const ltype = dv.getUint16(d + 2, true);
        const level = dv.getUint16(d + 4, true);
        const blend = dv.getUint16(d + 10, true);
        const opacity = dv.getUint8(d + 12);
        const nameLen = dv.getUint16(d + 16, true);
        const name = decoder.decode(u8.subarray(d + 18, d + 18 + nameLen));
        if (ltype === 2) tilemaps++;
        layers.push({
          name, visible: (lf & 1) !== 0, type: ltype, level, blend,
          opacity: layerOpacityValid ? opacity : 255,
          background: (lf & 8) !== 0, reference: (lf & 64) !== 0, collapsed: (lf & 32) !== 0,
        });
        lastLayer = layers.length - 1;
      } else if (type === 0x2005 && (allFrames || f <= want)) {
        // Cels of later frames aren't needed; earlier ones may be link targets.
        const layerIndex = dv.getUint16(d, true);
        const x = dv.getInt16(d + 2, true);
        const y = dv.getInt16(d + 4, true);
        const opacity = dv.getUint8(d + 6);
        const celType = dv.getUint16(d + 7, true);
        const body = d + 16;
        if (celType === 1) {
          frameCels.set(layerIndex, { x, y, w: 0, h: 0, opacity, pixels: null, link: dv.getUint16(body, true) });
        } else if ((celType === 0 || celType === 2) && !layers[layerIndex]?.reference) {
          // (Reference layers aren't imported, so a big reference picture isn't unpacked or limited.)
          const cw = dv.getUint16(body, true);
          const ch = dv.getUint16(body + 2, true);
          const bpp = depth / 8;
          if (cw * ch > MAX_PIXELS) throw new Error("the file is damaged (cel too big)");
          let raw: Uint8Array = u8.subarray(body + 4, end);
          let need = cw * ch * bpp;
          if (celType === 2) {
            // Only rows that land on the canvas are read below.
            need = Math.min(ch, Math.max(0, h - y)) * cw * bpp;
            inflated += need;
            if (inflated > MAX_LAYER_PIXELS * 4) throw new Error("the sprite is too big");
            raw = await inflate(raw, need);
          }
          if (raw.length < need) throw new Error("the file is damaged (short cel data)");
          frameCels.set(layerIndex, { x, y, w: cw, h: ch, opacity, pixels: raw, link: -1 });
        }
        // celType 3 (tilemap) is skipped.
      } else if (type === 0x2019) {
        newPalette = true;
        const first = dv.getUint32(d + 4, true);
        const last = dv.getUint32(d + 8, true);
        let q = d + 20;
        for (let i = first; i <= last && q + 6 <= end; i++) {
          const ef = dv.getUint16(q, true);
          if (i < 256) palette[i] = dv.getUint32(q + 2, true); // bytes R,G,B,A = packed 0xAABBGGRR
          q += 6;
          if (ef & 1) q += 2 + dv.getUint16(q, true);
        }
      } else if ((type === 0x0004 || type === 0x0011) && !newPalette) {
        // Old palette chunks (0x0011 stores 6-bit components).
        const packets = dv.getUint16(d, true);
        let q = d + 2;
        let idx = 0;
        for (let k = 0; k < packets && q + 2 <= end; k++) {
          idx += u8[q];
          const n = u8[q + 1] || 256;
          q += 2;
          for (let i = 0; i < n && q + 3 <= end; i++, idx++, q += 3) {
            let r = u8[q], g = u8[q + 1], b = u8[q + 2];
            if (type === 0x0011) { r = (r << 2) | (r >> 4); g = (g << 2) | (g >> 4); b = (b << 2) | (b >> 4); }
            if (idx < 256) palette[idx] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          }
        }
      }
      p = end;
    }
    pos = frameEnd;
  }

  const ownOpacity = (L: LayerDef) => L.props?.["pixel-shader"]?.ownOpacity === true;
  /** An animation is saved in the file: a layer with nothing drawn on it can still have some. */
  const animated = layers.some((L) => typeof L.props?.["pixel-shader"]?.project === "string");

  /** A cel on a full canvas, with layer and cel opacity baked in; null if nothing shows. */
  const decode = (cel: Cel, L: LayerDef): Uint32Array | null => {
    const data = new Uint32Array(w * h);
    const raw = cel.pixels!;
    // A linked cel shares the target's image, position and opacity.
    const ox = cel.x;
    const oy = cel.y;
    const alphaMul = (ownOpacity(L) ? 1 : L.opacity / 255) * (cel.opacity / 255);
    let any = false;
    for (let y = 0; y < cel.h; y++) {
      const Y = oy + y;
      if (Y < 0 || Y >= h) continue;
      for (let x = 0; x < cel.w; x++) {
        const X = ox + x;
        if (X < 0 || X >= w) continue;
        const i = y * cel.w + x;
        let r: number, g: number, b: number, a: number;
        if (depth === 32) {
          r = raw[i * 4]; g = raw[i * 4 + 1]; b = raw[i * 4 + 2]; a = raw[i * 4 + 3];
        } else if (depth === 16) {
          r = g = b = raw[i * 2]; a = raw[i * 2 + 1];
        } else {
          const idx = raw[i];
          if (idx === transparentIndex && !L.background) continue;
          const c = palette[idx];
          r = c & 0xff; g = (c >>> 8) & 0xff; b = (c >>> 16) & 0xff; a = c >>> 24;
        }
        if (alphaMul < 1) a = Math.round(a * alphaMul);
        if (a === 0) continue;
        data[Y * w + X] = ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
        any = true;
      }
    }
    return any ? data : null;
  };

  // Follow links back to the cel that holds the pixels.
  const resolve = (f: number, layer: number): Cel | null => {
    for (let guard = 0; guard < frames + 1; guard++) {
      const c = cels[f]?.get(layer);
      if (!c) return null;
      if (c.link < 0) return c;
      f = c.link;
    }
    return null;
  };

  let out: AseLayer[] = [];
  let empty = 0;
  let allocated = 0;
  // Groups are stored before their children: the latest group at each level
  // (its index in `out`) is the parent of what follows one level deeper.
  const groupAt: number[] = [];
  /** The layers (by index in `layers`) of the groups each level is in. */
  const within: number[] = [];
  /**
   * Made by an export of Pixel Shader: what the extension marks as such, or
   * (a file the app wrote before it marked them) "… [ANIM]" in an unmarked Source group.
   */
  const generated = (li: number) => {
    const path = [...within.slice(0, layers[li].level), li];
    const role = (k: number) => layers[k].props?.["pixel-shader"]?.role;
    return path.some((k) => role(k) === "anim" || role(k) === "previous")
      || (/\[ANIM\]( \(previous\))?$/.test(layers[li].name) && path.some((k) => layers[k].type === 1 && layers[k].name === "Source" && role(k) !== "source"));
  };
  for (let li = 0; li < layers.length; li++) {
    const L = layers[li];
    within[L.level] = li;
    const parent = L.level > 0 ? (groupAt[L.level - 1] ?? -1) : -1;
    if (L.type === 1) {
      groupAt[L.level] = out.length;
      groupAt.length = L.level + 1;
      out.push({ name: L.name || "Group", visible: L.visible, blend: "normal", image: null, group: true, collapsed: L.collapsed, parent, ...(L.props && { props: L.props }) });
      continue;
    }
    if (L.type !== 0 || L.reference) continue;
    // A linked cel is the same picture: decoded once.
    const decoded = new Map<Cel, PixelImage | null>();
    const pictureAt = (f: number) => {
      const cel = resolve(f, li);
      if (!cel || !cel.pixels) return null;
      if (!decoded.has(cel)) {
        const data = decode(cel, L);
        if (data) {
          allocated += w * h;
          if (allocated > MAX_LAYER_PIXELS) throw new Error("the sprite has too many layers at this size");
        }
        decoded.set(cel, data && { w, h, data });
      }
      return decoded.get(cel)!;
    };
    let image = pictureAt(want);
    let frameImages: PixelImage[] | undefined;
    if (allFrames && frames > 1 && !generated(li)) {
      const list = Array.from({ length: frames }, (_, f) => (f === 0 || resolve(f, li) ? pictureAt(f) : undefined));
      // A cel on a later frame makes the gaps blank frames; then it changes if any frame isn't frame 1's picture.
      if (list.slice(1).some((p) => p !== undefined) && list.some((p) => p !== list[0])) {
        const blank: PixelImage = { w, h, data: new Uint32Array(w * h) };
        frameImages = list.map((p) => p ?? blank);
      }
    }
    if (!image && !frameImages) {
      if (!animated || typeof L.props?.["pixel-shader"]?.uid !== "string") { empty++; continue; }
      allocated += w * h;
      if (allocated > MAX_LAYER_PIXELS) throw new Error("the sprite has too many layers at this size");
      image = { w, h, data: new Uint32Array(w * h) };
    }
    out.push({
      name: L.name || `Layer ${out.length + 1}`, visible: L.visible, blend: BLEND_MODES[L.blend]?.id ?? "normal",
      image: frameImages?.[want] ?? image!, group: false, collapsed: false, parent,
      ...(ownOpacity(L) && { opacity: L.opacity }), ...(frameImages && { frames: frameImages }), ...(L.props && { props: L.props }),
    });
  }

  // Leave out groups that ended up with no layers in them.
  const used = out.map((l) => !l.group);
  for (let i = out.length - 1; i >= 0; i--) if (used[i] && out[i].parent >= 0) used[out[i].parent] = true;
  if (used.includes(false)) {
    const moved = used.map(((n) => (u: boolean) => (u ? n++ : -1))(0));
    out = out.filter((_, i) => used[i]).map((l) => ({ ...l, parent: l.parent >= 0 ? moved[l.parent] : -1 }));
  }

  if (frames > 1 && !allFrames) notes.push(`it has ${frames} frames; frame ${want + 1} was imported`);
  if (empty) notes.push(`${empty} empty layer${empty === 1 ? " was" : "s were"} left out`);
  if (tilemaps) notes.push(`${tilemaps} tilemap layer${tilemaps === 1 ? " isn't" : "s aren't"} supported`);
  if (!out.some((l) => !l.group)) throw new Error("no image layers with pixels in that frame");
  return { w, h, frames, durations, layers: out, notes };
}

/**
 * A user data chunk's property maps (Aseprite 1.3), by extension name ("" for
 * the user's own map), or null when it has none.
 */
function readUserProps(dv: DataView, u8: Uint8Array, d: number, end: number, decoder: TextDecoder, external: Map<number, string>) {
  const flags = dv.getUint32(d, true);
  let q = d + 4;
  const str = () => {
    const n = dv.getUint16(q, true);
    const v = decoder.decode(u8.subarray(q + 2, q + 2 + n));
    q += 2 + n;
    return v;
  };
  if (flags & 1) str();
  if (flags & 2) q += 4;
  if (!(flags & 4) || q + 8 > end) return null;
  q += 4; // size of all the maps
  const maps = dv.getUint32(q, true);
  q += 4;
  const value = (type: number): unknown => {
    switch (type) {
      case 0x01: return dv.getUint8(q++) !== 0;
      case 0x02: return dv.getInt8(q++);
      case 0x03: return dv.getUint8(q++);
      case 0x04: { const v = dv.getInt16(q, true); q += 2; return v; }
      case 0x05: { const v = dv.getUint16(q, true); q += 2; return v; }
      case 0x06: { const v = dv.getInt32(q, true); q += 4; return v; }
      case 0x07: { const v = dv.getUint32(q, true); q += 4; return v; }
      case 0x08: { const v = Number(dv.getBigInt64(q, true)); q += 8; return v; }
      case 0x09: { const v = Number(dv.getBigUint64(q, true)); q += 8; return v; }
      case 0x0a: { const v = dv.getInt32(q, true) / 65536; q += 4; return v; }
      case 0x0b: { const v = dv.getFloat32(q, true); q += 4; return v; }
      case 0x0c: { const v = dv.getFloat64(q, true); q += 8; return v; }
      case 0x0d: return str();
      case 0x0e: case 0x0f: { const v = [dv.getInt32(q, true), dv.getInt32(q + 4, true)]; q += 8; return v; }
      case 0x10: { const v = [0, 4, 8, 12].map((o) => dv.getInt32(q + o, true)); q += 16; return v; }
      case 0x11: {
        const n = dv.getUint32(q, true);
        const t = dv.getUint16(q + 4, true);
        q += 6;
        const out: unknown[] = [];
        for (let i = 0; i < n; i++) {
          let et = t;
          if (!t) { et = dv.getUint16(q, true); q += 2; }
          out.push(value(et));
        }
        return out;
      }
      case 0x12: return map();
      case 0x13: { const v = Array.from(u8.subarray(q, q + 16)); q += 16; return v; }
      default: throw new Error(`unknown property type ${type}`);
    }
  };
  const map = () => {
    const n = dv.getUint32(q, true);
    q += 4;
    const out: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const name = str();
      const type = dv.getUint16(q, true);
      q += 2;
      out[name] = value(type);
    }
    return out;
  };
  const out: Record<string, Record<string, unknown>> = {};
  for (let m = 0; m < maps && q + 8 <= end; m++) {
    const key = dv.getUint32(q, true);
    q += 4;
    out[key === 0 ? "" : (external.get(key) ?? String(key))] = map();
  }
  return out;
}

/**
 * zlib-inflate with the platform's DecompressionStream, up to `limit` bytes
 * (what the cel shows on the canvas): a tiny damaged or hostile file can't
 * unpack to gigabytes. It's fed a slice at a time, each only once the output
 * so far was read, because one write is unpacked whole.
 */
async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate");
  const writer = ds.writable.getWriter();
  const SLICE = 16 * 1024;
  (async () => {
    for (let o = 0; o < data.length; o += SLICE) await writer.write(data.subarray(o, o + SLICE) as unknown as BufferSource);
    await writer.close();
  })().catch(() => {});
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = ds.readable.getReader();
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    if (total >= limit) reader.cancel().catch(() => {});
  } catch {
    reader.cancel().catch(() => {});
    throw new Error("the file is damaged (cel data won't decompress)");
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
