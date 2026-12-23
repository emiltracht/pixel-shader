/// <reference lib="webworker" />
/**
 * Compiles zones off the main thread (see `compiledFor` in runtime.ts).
 *
 * Images arrive once and stay until the main thread drops them; labels and
 * piece marks come with every request, copied at the moment it was sent.
 * Jobs run one zone at a time with a pause in between, so a newer request
 * for the same zone replaces an older one that hasn't started yet.
 */
import { compileZone, edgeDistance, type CompiledZone } from "./engine/compile";
import type { PixelImage, Zone } from "./engine/types";
import { fxOf, type FxMaps } from "./fx";

export type ToWorker =
  | { type: "image"; id: number; image: PixelImage }
  | { type: "drop"; id: number }
  | {
      type: "compile";
      imageId: number;
      version: number;
      labels: Uint8Array | null;
      /** Maps of the jobs with a mask of their own (`overlay`): effects, and moving zones painted over others. One never painted has none. */
      fx: FxMaps;
      pieces: Uint8Array;
      jobs: { zone: Zone; key: string; overlay: boolean; riders: number[] }[];
    };

export type FromWorker =
  | {
      imageId: number;
      zoneId: number;
      key: string;
      /** Without `edgeDist`: the layer's edge distances are shared, see `edge`. */
      cz: CompiledZone;
      edgeAny: boolean;
      /** The layer's edge distances, sent with the first zone of each image. */
      edge: ReturnType<typeof edgeDistance> | null;
    }
  | { imageId: number; zoneId: number; key: string; error: string };

const post = (msg: FromWorker, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

const images = new Map<number, PixelImage>();
const edgeSent = new Set<number>();
/** Latest key asked for, per image and zone. */
const wanted = new Map<string, string>();
type Job = { imageId: number; version: number; marks: Uint8Array; map: Uint8Array; zone: Zone; key: string; riders: number[] };
const queue: Job[] = [];
let running = false;

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === "image") {
    images.set(m.id, m.image);
    edgeSent.delete(m.id);
  } else if (m.type === "drop") {
    images.delete(m.id);
    edgeSent.delete(m.id);
    for (const k of [...wanted.keys()]) if (k.startsWith(`${m.id}:`)) wanted.delete(k);
  } else {
    for (const j of m.jobs) {
      wanted.set(`${m.imageId}:${j.zone.id}`, j.key);
      queue.push({ imageId: m.imageId, version: m.version, marks: m.pieces, map: j.overlay ? fxOf(m.fx, j.zone.id, m.pieces.length) : m.labels!, zone: j.zone, key: j.key, riders: j.riders });
    }
    if (!running) run();
  }
};

function run() {
  running = true;
  const job = queue.shift();
  if (!job) {
    running = false;
    return;
  }
  const img = images.get(job.imageId);
  if (img && wanted.get(`${job.imageId}:${job.zone.id}`) === job.key) {
    try {
      const cz = compileZone(img, job.map, job.zone, job.version, job.marks, job.riders);
      const edgeAny = cz.edgeDist !== null;
      cz.edgeDist = null;
      let edge: ReturnType<typeof edgeDistance> | null = null;
      if (!edgeSent.has(job.imageId)) {
        const e = edgeDistance(img);
        edge = { dist: e.dist.slice(), any: e.any, outside: e.outside.slice() };
        edgeSent.add(job.imageId);
      }
      post({ imageId: job.imageId, zoneId: job.zone.id, key: job.key, cz, edgeAny, edge }, buffersOf([cz, edge], new Set(), new Set(), new Set([img.data.buffer, job.map.buffer, job.marks.buffer])));
    } catch (err) {
      post({ imageId: job.imageId, zoneId: job.zone.id, key: job.key, error: String((err as Error)?.stack ?? err) });
    }
  }
  // Let newer requests in before the next job.
  setTimeout(run, 0);
}

/** Every typed array's buffer reachable from `v`, once each, except the inputs (still needed by later jobs). */
function buffersOf(v: unknown, out = new Set<ArrayBuffer>(), seen = new Set<object>(), keep = new Set<ArrayBufferLike>()): ArrayBuffer[] {
  if (v && typeof v === "object" && !seen.has(v)) {
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      if (v.buffer instanceof ArrayBuffer && !keep.has(v.buffer)) out.add(v.buffer);
    } else if (v instanceof Map) {
      for (const [k, x] of v) {
        buffersOf(k, out, seen, keep);
        buffersOf(x, out, seen, keep);
      }
    } else if (v instanceof Set) {
      for (const x of v) buffersOf(x, out, seen, keep);
    } else {
      for (const x of Object.values(v)) buffersOf(x, out, seen, keep);
    }
  }
  return [...out];
}
