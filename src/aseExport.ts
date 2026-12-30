import { docToAse, writeAse } from "./aseWrite";
import type { AseJob } from "./aseWorker";
import { docToResult } from "./bridge/convert";
import { cloneFx } from "./fx";
import type { Doc, LayerData } from "./store";

/**
 * Exports for Aseprite, made in a worker so the page stays usable: drawing
 * and packing every layer takes seconds on a big picture. They're made from
 * the document as it is when they start, whatever happens to it meanwhile. The
 * page makes one from a copy too: what it has compiled for the pictures on the
 * stage may be from later.
 */

/** The document's .aseprite file. */
export async function aseFile(doc: Doc, version: number): Promise<Uint8Array> {
  const now = asItIs(doc);
  return (await inWorker<Uint8Array>({ doc: now, version })) ?? writeAse(docToAse(structuredClone(now), version));
}

/** docToResult, for the extension. */
export async function aseResult(doc: Doc, version: number, ...link: NonNullable<AseJob["link"]>): Promise<ReturnType<typeof docToResult>> {
  const now = asItIs(doc);
  return (await inWorker<ReturnType<typeof docToResult>>({ doc: now, version, link })) ?? docToResult(structuredClone(now), version, ...link);
}

/** The document alone, out of the store. Painting changes masks in place, so they're copied; everything else is replaced when it changes. */
function asItIs({ layers, activeLayer, others, image, imageName, nativeScale, labels, fx, pieces, zones, settings, art }: Doc): Doc {
  const masks = (d: Pick<LayerData, "labels" | "fx" | "pieces">) => ({ labels: d.labels.slice(), fx: cloneFx(d.fx), pieces: d.pieces.slice() });
  return {
    layers, activeLayer, image, imageName, nativeScale, zones, settings, art, ...masks({ labels, fx, pieces }),
    others: Object.fromEntries(Object.entries(others).map(([id, d]) => [id, { ...d, ...masks(d) }])),
  };
}

/** How long a worker may take before it counts as stuck. */
const STUCK_MS = 5 * 60_000;

/** What a worker of its own makes of the job; null if it can't, for the page to do it. */
async function inWorker<T>(job: AseJob): Promise<T | null> {
  let worker: Worker | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T | null>((resolve, reject) => {
      worker = new Worker(new URL("./aseWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<T | null>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message));
      worker.onmessageerror = () => reject(new Error("the export couldn't be read"));
      timer = setTimeout(() => reject(new Error("no answer")), STUCK_MS);
      worker.postMessage(job);
    });
  } catch (err) {
    console.error("Pixel Shader: exporting for Aseprite on the page instead", err);
    return null;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
