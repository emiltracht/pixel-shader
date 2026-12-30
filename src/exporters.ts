import { encodeGif } from "./engine/gif";
import { canvasToBlob, pixelsToCanvas, upscale } from "./io";
import type { PngJob } from "./pngWorker";

export type ExportKind = "gif" | "sheet" | "zip";

export interface ExportJob {
  frames: Uint32Array[];
  w: number;
  h: number;
  scale: number;
  loopSeconds: number;
  /** Spritesheet frames per line (0 = all in one line). */
  columns: number;
  /** Spritesheet lines run top to bottom (columns of frames) instead of left to right. */
  vertical?: boolean;
}

export async function exportGif(job: ExportJob): Promise<Blob> {
  const { w, h, scale } = job;
  // Encoding is synchronous; give the UI a beat to show progress first.
  await new Promise((r) => setTimeout(r, 30));
  const bytes = encodeGif(job.frames, { w, h, scale, loopSeconds: job.loopSeconds });
  return new Blob([bytes as BlobPart], { type: "image/gif" });
}

/** All frames in a grid: left to right then down, or top to bottom then right when vertical. Ready for game engines. */
export async function exportSheet(job: ExportJob): Promise<Blob> {
  const { w, h, scale, frames, vertical } = job;
  const n = frames.length;
  let along = job.columns > 0 ? Math.min(job.columns, n) : n;
  // Browsers refuse canvases wider/taller than ~16k px: wrap into more lines.
  const MAX = 16384;
  along = Math.max(1, Math.min(along, Math.floor(MAX / ((vertical ? h : w) * scale))));
  const lines = Math.ceil(n / along);
  if (lines * (vertical ? w : h) * scale > MAX) throw new Error("sprite sheet would exceed 16384 px. Lower the scale");
  const sheet = document.createElement("canvas");
  sheet.width = w * scale * (vertical ? lines : along);
  sheet.height = h * scale * (vertical ? along : lines);
  const ctx = sheet.getContext("2d")!;
  frames.forEach((f, i) => {
    const c = pixelsToCanvas(upscale(f, w, h, scale), w * scale, h * scale);
    const [col, row] = vertical ? [Math.floor(i / along), i % along] : [i % along, Math.floor(i / along)];
    ctx.drawImage(c, col * w * scale, row * h * scale);
  });
  return canvasToBlob(sheet);
}

/** Scaled pixels encoded at once, in bytes, so memory stays as low as one by one: huge frames still go one by one. */
const IN_FLIGHT = 64 * 1024 * 1024;
/** Scaled pixels that make up for starting a worker, in bytes: small exports are quicker without. */
const WORTH_A_WORKER = 2 * 1024 * 1024;

/** The frames as PNGs, encoded in several workers at once; null if the browser can't or it wouldn't help. */
async function encodeInWorkers({ frames, w, h, scale }: ExportJob): Promise<Blob[] | null> {
  const size = w * h * scale * scale * 4;
  const cores = navigator.hardwareConcurrency || 4;
  const count = Math.floor(Math.min(4, cores - 1, frames.length, IN_FLIGHT / size, (frames.length * size) / WORTH_A_WORKER));
  if (count < 2 || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  const workers: Worker[] = [];
  const pngs: Blob[] = [];
  let next = 0;
  const encode = () => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL("./pngWorker.ts", import.meta.url), { type: "module" });
    workers.push(worker);
    let i = 0;
    const send = () => {
      i = next++;
      if (i < frames.length) worker.postMessage({ frame: frames[i], w, h, scale } satisfies PngJob);
      else resolve();
    };
    worker.onmessage = (e: MessageEvent<Blob | null>) => {
      if (!e.data) return reject(new Error("encode failed"));
      pngs[i] = e.data;
      send();
    };
    worker.onerror = (e) => reject(new Error(e.message));
    send();
  });
  try {
    await Promise.all(Array.from({ length: count }, encode));
    return pngs;
  } catch (err) {
    console.error("Pixel Shader: encoding PNGs one by one instead", err);
    return null;
  } finally {
    for (const worker of workers) worker.terminate();
  }
}

/** One PNG per frame. Drag the unzipped frames into Aseprite to get an animation. */
export async function exportZip(job: ExportJob, name: string): Promise<Blob> {
  const { w, h, scale, frames } = job;
  // Loaded only when a ZIP is exported, so the app itself starts smaller.
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const pad = String(frames.length).length;
  const pngs = await encodeInWorkers(job);
  for (let i = 0; i < frames.length; i++) {
    const png = pngs?.[i] ?? await canvasToBlob(pixelsToCanvas(upscale(frames[i], w, h, scale), w * scale, h * scale));
    zip.file(`${name}_${String(i).padStart(Math.max(3, pad), "0")}.png`, png);
  }
  return zip.generateAsync({ type: "blob" });
}
