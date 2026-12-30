/// <reference lib="webworker" />
/** Turns frames into PNGs off the main thread, one at a time. Several run at once for an export (see exportZip). */
import { upscale } from "./io";

export interface PngJob {
  frame: Uint32Array;
  w: number;
  h: number;
  scale: number;
}

let canvas: OffscreenCanvas | undefined;

self.onmessage = async (e: MessageEvent<PngJob>) => {
  const { frame, w, h, scale } = e.data;
  let png: Blob | null = null;
  try {
    canvas ??= new OffscreenCanvas(w * scale, h * scale);
    const px = upscale(frame, w, h, scale);
    const bytes = new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, px.byteLength);
    canvas.getContext("2d")!.putImageData(new ImageData(bytes, w * scale, h * scale), 0, 0);
    png = await canvas.convertToBlob();
  } catch (err) {
    console.error("Pixel Shader: a frame couldn't be encoded in a worker", err);
  }
  self.postMessage(png);
};
