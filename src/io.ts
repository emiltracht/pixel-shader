import type { PixelImage } from "./engine/types";

/** Largest canvas the app opens (4000×4000): far beyond pixel art, and a crafted file can't ask for gigabytes. */
export const MAX_PIXELS = 16_000_000;
/** All layers of one file together (about 2 GB with their masks). */
export const MAX_LAYER_PIXELS = 256_000_000;
/** Largest picture decoded: an 8× export of a 1024×1024 sprite, before it's scaled back down. */
export const MAX_DECODE_PIXELS = 8192 * 8192;

/**
 * A picture's stored size, read from its header without decoding its pixels:
 * PNG, GIF, JPEG, WebP and BMP; null for anything else.
 */
export function encodedSize(b: Uint8Array): { w: number; h: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number, t: string) => o + t.length <= b.length && [...t].every((c, i) => b[o + i] === c.charCodeAt(0));
  if (b.length >= 24 && b[0] === 0x89 && tag(1, "PNG") && tag(12, "IHDR")) return { w: dv.getUint32(16), h: dv.getUint32(20) };
  if (b.length >= 10 && tag(0, "GIF8")) return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  if (b.length >= 26 && tag(0, "BM")) {
    // The oldest header (12 bytes) has 16-bit sizes; the others 32-bit.
    const dib = dv.getUint32(14, true);
    if (dib === 12) return { w: dv.getUint16(18, true), h: dv.getUint16(20, true) };
    if (dib >= 40) return { w: Math.abs(dv.getInt32(18, true)), h: Math.abs(dv.getInt32(22, true)) };
    return null;
  }
  if (b.length >= 30 && tag(0, "RIFF") && tag(8, "WEBP")) {
    if (tag(12, "VP8X")) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (tag(12, "VP8 ")) return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
    if (tag(12, "VP8L")) return { w: 1 + (b[21] | ((b[22] & 0x3f) << 8)), h: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0xf) << 10)) };
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // JPEG: walk the segments to the frame header (SOF0–15, not DHT/JPG/DAC).
    let o = 2;
    while (o + 9 <= b.length) {
      if (b[o] !== 0xff) return null;
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: dv.getUint16(o + 7), h: dv.getUint16(o + 5) };
      if (m === 0xd9 || m === 0xda) return null;
      o += 2 + (m >= 0xd0 && m <= 0xd7 || m === 0x01 ? 0 : dv.getUint16(o + 2));
    }
  }
  return null;
}

/** The size a picture will decode at: from its header, or else as the browser reports it. */
async function imageSize(blob: Blob): Promise<{ w: number; h: number } | null> {
  const known = encodedSize(new Uint8Array(await blob.slice(0, 256 * 1024).arrayBuffer()));
  if (known) return known;
  const url = URL.createObjectURL(blob);
  const img = new Image();
  return new Promise<{ w: number; h: number } | null>((res) => {
    img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => res(null);
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

/** Decode any browser-supported image blob into packed pixels. */
export async function blobToPixels(blob: Blob): Promise<PixelImage> {
  // Checked before decoding: a small file can unpack to gigabytes.
  const size = await imageSize(blob);
  if (!size) throw new Error("this isn't an image the browser can open");
  if (size.w * size.h > MAX_DECODE_PIXELS) throw new Error("the image is too big");
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  if (bmp.width * bmp.height > MAX_DECODE_PIXELS) {
    bmp.close();
    throw new Error("the image is too big");
  }
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const id = ctx.getImageData(0, 0, bmp.width, bmp.height);
  bmp.close();
  return { w: id.width, h: id.height, data: new Uint32Array(id.data.buffer.slice(0)) };
}

/**
 * Detect pixel art that was exported upscaled (every art pixel is an N×N
 * block). Returns the largest such N, or 1. Working at native resolution
 * matters here: motion is snapped to whole art pixels, not screen pixels.
 */
export function detectUpscale(img: PixelImage): number {
  const { w, h, data } = img;
  for (let n = 16; n >= 2; n--) {
    if (w % n || h % n) continue;
    let ok = true;
    for (let by = 0; by < h && ok; by += n) {
      for (let bx = 0; bx < w && ok; bx += n) {
        const c = data[by * w + bx];
        for (let y = 0; y < n && ok; y++) {
          const row = (by + y) * w + bx;
          for (let x = 0; x < n; x++) {
            if (data[row + x] !== c) { ok = false; break; }
          }
        }
      }
    }
    // The largest block size wins. If the native result would be tiny, it's
    // more likely flat art than an upscale, so leave it alone.
    if (ok) return w / n < 16 || h / n < 16 ? 1 : n;
  }
  return 1;
}

export function downscale(img: PixelImage, n: number): PixelImage {
  const w = img.w / n;
  const h = img.h / n;
  const data = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = img.data[y * n * img.w + x * n];
  return { w, h, data };
}

export function upscale(data: Uint32Array, w: number, h: number, n: number): Uint32Array {
  if (n === 1) return data;
  const W = w * n;
  const out = new Uint32Array(W * h * n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = data[y * w + x];
      for (let dy = 0; dy < n; dy++) {
        const row = (y * n + dy) * W + x * n;
        for (let dx = 0; dx < n; dx++) out[row + dx] = c;
      }
    }
  }
  return out;
}

/** Load a dropped/pasted image, reducing it to native pixels if upscaled. */
export async function importImage(blob: Blob): Promise<{ img: PixelImage; scale: number }> {
  const raw = await blobToPixels(blob);
  const scale = detectUpscale(raw);
  const img = scale > 1 ? downscale(raw, scale) : raw;
  if (img.w * img.h > MAX_PIXELS) throw new Error("the image is too big");
  return { img, scale };
}

/**
 * Decode an image meant as a layer of a w×h document. An upscaled export of
 * the same canvas (e.g. 4×) is reduced to match.
 */
export async function importLayer(blob: Blob, w: number, h: number): Promise<PixelImage> {
  const raw = await blobToPixels(blob);
  if (raw.w === w && raw.h === h) return raw;
  const k = raw.w / w;
  if (Number.isInteger(k) && k > 1 && raw.h === h * k && detectUpscale(raw) % k === 0) return downscale(raw, k);
  return raw;
}

/**
 * A picture smaller than the canvas (a copied selection, say) becomes a
 * full-size layer with the picture centred. Null if it's larger.
 */
export function centreOnCanvas(img: PixelImage, w: number, h: number): PixelImage | null {
  if (img.w === w && img.h === h) return img;
  if (img.w > w || img.h > h) return null;
  const data = new Uint32Array(w * h);
  const ox = Math.floor((w - img.w) / 2);
  const oy = Math.floor((h - img.h) / 2);
  for (let y = 0; y < img.h; y++) data.set(img.data.subarray(y * img.w, (y + 1) * img.w), (oy + y) * w + ox);
  return { w, h, data };
}

export function pixelsToCanvas(data: Uint32Array, w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  const bytes = new Uint8ClampedArray(w * h * 4);
  bytes.set(new Uint8Array(data.buffer, data.byteOffset, w * h * 4));
  ctx.putImageData(new ImageData(bytes, w, h), 0, 0);
  return c;
}

export function canvasToBlob(c: HTMLCanvasElement, type = "image/png"): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), type));
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function baseName(name: string) {
  return (name || "animation").replace(/\.[a-z0-9]+$/i, "").replace(/[^\w\- ]+/g, "").trim() || "animation";
}
