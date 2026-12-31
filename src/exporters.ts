import { encodeGif } from "./engine/gif";
import { canvasToBlob, pixelsToCanvas, upscale } from "./io";
import type { PngJob } from "./pngWorker";
import { MAX_SHEET, sheetData, sheetLayout } from "./sheet";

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
  const { w, h, scale, frames } = job;
  const layout = sheetLayout({ ...job, count: frames.length });
  if (Math.max(layout.w, layout.h) > MAX_SHEET) throw new Error(`sprite sheet would exceed ${MAX_SHEET} px. Lower the scale`);
  const sheet = document.createElement("canvas");
  sheet.width = layout.w;
  sheet.height = layout.h;
  const ctx = sheet.getContext("2d")!;
  frames.forEach((f, i) => ctx.drawImage(pixelsToCanvas(upscale(f, w, h, scale), layout.fw, layout.fh), ...layout.at(i)));
  return canvasToBlob(sheet);
}

/** The sheet with a JSON file that says where its frames are and how long each shows (see sheetData), in a ZIP. */
export async function exportSheetWithData(job: ExportJob, name: string, sheetName: string): Promise<Blob> {
  const png = await exportSheet(job);
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const data = sheetData({ ...job, count: job.frames.length }, job.loopSeconds, name, `${sheetName}.png`);
  zip.file(`${sheetName}.png`, png);
  zip.file(`${sheetName}.json`, JSON.stringify(data, null, 1));
  return zip.generateAsync({ type: "blob" });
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
