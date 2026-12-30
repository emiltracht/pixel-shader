/// <reference lib="webworker" />
/** Writes one export for Aseprite off the main thread (see aseExport.ts): an .aseprite file, or what the extension writes into its sprite. */
import { docToAse, writeAse } from "./aseWrite";
import { docToResult } from "./bridge/convert";
import type { Doc } from "./store";

export interface AseJob {
  doc: Doc;
  version: number;
  /** For the extension: the last two arguments of docToResult. Absent: a file. */
  link?: [cels: Parameters<typeof docToResult>[2], can: Parameters<typeof docToResult>[3]];
}

self.onmessage = async (e: MessageEvent<AseJob>) => {
  const { doc, version, link } = e.data;
  try {
    if (link) {
      const made = docToResult(doc, version, ...link);
      self.postMessage(made, made.blobs.map((b) => b.buffer as ArrayBuffer));
    } else {
      const bytes = await writeAse(docToAse(doc, version));
      self.postMessage(bytes, [bytes.buffer as ArrayBuffer]);
    }
  } catch (err) {
    console.error("Pixel Shader: an export for Aseprite failed in a worker", err);
    self.postMessage(null);
  }
};
