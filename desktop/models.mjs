// The object finder's model files (aiModel.mjs), which the app ships so the wand
// works offline: MobileSAM (Apache-2.0) in the ONNX export by Acly (MIT),
// pinned to one revision and checked against these fingerprints.
// build.mjs downloads them into desktop/models once.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BASE = "https://huggingface.co/Acly/MobileSAM/resolve/0d3b403339b4674a82493d5e97964dd78089ddc8/";
const FILES = {
  "mobile_sam_image_encoder.onnx": "580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749",
  "sam_mask_decoder_multi.onnx": "8976b90a87ba50a6a72217a5ff994f7d25ce16f2229fcc1ed259e1294c622ffe",
};

/** For the app's third-party licences. */
export const MODEL_NOTICE = `MobileSAM (model weights, in the magic wand)
-----------------------------------------
Copyright 2023 Chaoning Zhang et al., https://github.com/ChaoningZhang/MobileSAM
Built on Segment Anything, copyright Meta Platforms, Inc. and affiliates.
Licensed under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0
ONNX export by Acly (https://huggingface.co/Acly/MobileSAM), MIT licence.`;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function fetchModels(dir) {
  mkdirSync(dir, { recursive: true });
  for (const [file, hash] of Object.entries(FILES)) {
    const path = join(dir, file);
    if (existsSync(path) && sha256(readFileSync(path)) === hash) continue;
    console.log(`Downloading ${file}…`);
    const res = await fetch(BASE + file);
    if (!res.ok) throw new Error(`${file}: download failed (${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (sha256(bytes) !== hash) throw new Error(`${file}: not the pinned file (its fingerprint differs)`);
    writeFileSync(path, bytes);
  }
}
