// The object finder's model (MobileSAM, a small Segment Anything) in a process of
// its own: main.mjs starts one per editor window that uses the wand, and
// stops it when that window lets go. It runs natively on every core, so a
// layer is read in a fraction of a second and each click after that takes a
// few milliseconds. The art never leaves this computer.
//
// Messages, answered in order, each with its id:
//   { type: "encode", key, w, h, rgb }  reads a layer (the model's input, src/aiSegment.ts)
//   { type: "decode", key, x, y }       the model's three guesses for a click there (in the input's pixels)
// Recently read layers are kept, so switching back to one is instant.
import ort from "onnxruntime-node";
import { join } from "node:path";

const [dir] = process.argv.slice(2);
/** Layers read (by key): each embedding is 4 MB. */
const KEEP = 8;
const LOW = 256;

let sessions = null;
const read = new Map();
const f32 = (data, dims) => new ort.Tensor("float32", Float32Array.from(data), dims);

async function handle(m) {
  sessions ??= Promise.all(
    ["mobile_sam_image_encoder.onnx", "sam_mask_decoder_multi.onnx"].map((f) => ort.InferenceSession.create(join(dir, f))),
  );
  const [encoder, decoder] = await sessions;
  if (m.type === "encode") {
    const known = read.get(m.key);
    read.delete(m.key);
    if (known) return void read.set(m.key, known);
    const out = await encoder.run({ input_image: new ort.Tensor("float32", Float32Array.from(m.rgb), [m.h, m.w, 3]) });
    read.set(m.key, { embedding: out.image_embeddings, w: m.w, h: m.h });
    if (read.size > KEEP) read.delete(read.keys().next().value);
    return;
  }
  const layer = read.get(m.key);
  if (!layer) throw new Error("that layer isn't read");
  const out = await decoder.run(
    {
      image_embeddings: layer.embedding,
      // The click, plus the padding point SAM expects when there's no box.
      point_coords: f32([m.x, m.y, 0, 0], [1, 2, 2]),
      point_labels: f32([1, -1], [1, 2]),
      mask_input: f32(new Float32Array(LOW * LOW), [1, 1, LOW, LOW]),
      has_mask_input: f32([0], [1]),
      orig_im_size: f32([layer.h, layer.w], [2]),
    },
    { low_res_masks: null, iou_predictions: null },
  );
  // Guess 0 is the single-answer mode; 1–3 are the three sizes.
  return { masks: out.low_res_masks.data.slice(LOW * LOW), scores: out.iou_predictions.data.slice(1) };
}

let queue = Promise.resolve();
process.parentPort.on("message", ({ data: m }) => {
  queue = queue
    .then(() => handle(m))
    .then(
      (value) => process.parentPort.postMessage({ id: m.id, value }),
      (err) => process.parentPort.postMessage({ id: m.id, error: err instanceof Error ? err.message : String(err) }),
    );
});
