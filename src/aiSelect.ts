import { create } from "zustand";
import type { PixelImage } from "./engine/types";
import { guessBits, modelInput, patchesOf, pointOf, scaleOf, selectionOf, type AiSize, type Patches } from "./aiSegment";

/**
 * The object finder behind the desktop app's Object wand (a small Segment
 * Anything model, run natively there, see desktop/aiModel.mjs; in a browser
 * it was far too slow, so the browser keeps smartSelect.ts). Like the object
 * finder in a big art app, it reads the layer as soon as it opens, then,
 * while the wand is out, answers ahead of time for the art's biggest patches,
 * so hovering and clicking mostly just look an answer up. Anything else it
 * asks about one patch at a time: a click first, then the patch under the
 * pointer, then the next one ahead. If the model fails, the wand falls back
 * to smartSelect.ts until another layer is shown.
 */

const model = typeof window !== "undefined" ? window.pixelShaderDesktop?.ai : undefined;
export const aiAvailable = !!model;

export type AiStatus = "off" | "reading" | "ready" | "error";
/** The model's state, and a tick that moves whenever an answer the stage waits for arrives. */
export const useAi = create(() => ({ status: "off" as AiStatus, error: "", tick: 0 }));

interface Answer { bits: Uint8Array; scores: Float32Array }
interface Reading {
  img: PixelImage;
  key: string;
  s: number;
  patches: Patches;
  ready: boolean;
  /** By patch, oldest first. */
  answers: Map<number, Answer>;
  /** How many answers to keep: about 64 MB of them. */
  keep: number;
  /** The next patch to answer ahead of time (they're biggest first). */
  ahead: number;
}

/** Patches smaller than this aren't worth answering before anyone asks. */
const AHEAD_MIN = 4;
/** Nor more than this many: each answer costs one run of the model. */
const AHEAD_MAX = 256;

let reading: Reading | null = null;
/** A model call is out; `job` tells a call's answer from one a release made stale. */
let busy = false;
let job = 0;
let hovered: number | null = null;
let clicks: { r: Reading; k: number; done: (a: Answer | null) => void }[] = [];
let startTimer: ReturnType<typeof setTimeout> | undefined;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

/** The layer's fingerprint, so the model keeps what it read of it while other layers come and go. */
function keyOf(img: PixelImage) {
  let h = 0x811c9dc5;
  for (let i = 0; i < img.data.length; i++) h = Math.imul(h ^ img.data[i], 0x01000193);
  return `${img.w}x${img.h}:${(h >>> 0).toString(36)}`;
}

function settle(a: Answer | null, r?: Reading, k?: number) {
  clicks = clicks.filter((c) => (r === undefined || (c.r === r && c.k === k) ? (c.done(a), false) : true));
}

/** The layer the model failed on: it isn't tried again, so a crash can't loop. */
let failedOn: PixelImage | null = null;
/** Answer ahead of time (while the wand is out). */
let aheadOn = false;

function fail(error: string) {
  console.warn("Object finder:", error);
  failedOn = reading?.img ?? null;
  aiRelease();
  useAi.setState((a) => ({ status: "error", error, tick: a.tick + 1 }));
}

function start(img: PixelImage) {
  clearTimeout(startTimer);
  const patches = patchesOf(img);
  reading = { img, key: keyOf(img), s: scaleOf(img.w, img.h), patches, ready: false, answers: new Map(), keep: Math.max(8, Math.floor(64e6 / (img.w * img.h))), ahead: 0 };
  hovered = null;
  settle(null);
  useAi.setState({ status: "reading", error: "" });
  pump();
}

function pump() {
  const r = reading;
  if (busy || !r || !model) return;
  if (!r.ready) {
    busy = true;
    const j = job;
    const input = modelInput(r.img, r.s);
    model.encode(r.key, input.w, input.h, input.data).then(() => {
      if (j !== job) return;
      busy = false;
      if (r !== reading) return pump();
      r.ready = true;
      useAi.setState((a) => ({ status: "ready", tick: a.tick + 1 }));
      pump();
    }, (err) => failed(j, r, err));
    return;
  }
  const { sizes } = r.patches;
  let k = clicks.find((c) => c.r === r && !r.answers.has(c.k))?.k ?? (hovered !== null && !r.answers.has(hovered) ? hovered : undefined);
  if (k === undefined) {
    if (!aheadOn) return;
    while (r.ahead < Math.min(AHEAD_MAX, r.keep, sizes.length) && sizes[r.ahead] >= AHEAD_MIN && r.answers.has(r.ahead)) r.ahead++;
    if (r.ahead >= Math.min(AHEAD_MAX, r.keep, sizes.length) || sizes[r.ahead] < AHEAD_MIN) return;
    k = r.ahead;
  }
  const patch = k;
  const seed = r.patches.seeds[patch];
  const [X, Y] = pointOf(seed % r.img.w, Math.floor(seed / r.img.w), r.s);
  busy = true;
  const j = job;
  model.decode(r.key, X, Y).then(({ masks, scores }) => {
    if (j !== job) return;
    busy = false;
    if (r !== reading) return pump();
    const a = { bits: guessBits(r.img, r.s, r.patches, masks), scores };
    r.answers.set(patch, a);
    if (r.answers.size > r.keep) r.answers.delete(r.answers.keys().next().value!);
    // Only answers someone is waiting for redraw the stage.
    if (patch === hovered || clicks.some((c) => c.r === r && c.k === patch)) useAi.setState((s) => ({ tick: s.tick + 1 }));
    settle(a, r, patch);
    pump();
  }, (err) => failed(j, r, err));
}

/** A model call failed: the model may be broken, unless the call was for a layer that's gone since. */
function failed(j: number, r: Reading, err: unknown) {
  if (j !== job) return;
  busy = false;
  if (r === reading) fail(err instanceof Error ? err.message : String(err));
  else pump();
}

/**
 * Gets the model reading this layer, a moment after it settles (art animated
 * by hand changes it every frame while it plays).
 */
export function aiPrepare(img: PixelImage) {
  if (!model) return;
  clearTimeout(releaseTimer);
  clearTimeout(startTimer);
  if (useAi.getState().status === "error") {
    if (img === failedOn) return;
    useAi.setState({ status: "off", error: "" });
  }
  if (reading?.img === img) return;
  startTimer = setTimeout(() => start(img), 150);
}

/** Stops the model and frees its memory (what it read goes too). */
export function aiRelease() {
  clearTimeout(startTimer);
  clearTimeout(releaseTimer);
  if (reading || busy) model?.release();
  reading = null;
  busy = false;
  job++;
  hovered = null;
  settle(null);
  useAi.setState({ status: "off", error: "" });
}

/** Whether to answer ahead of time: while the wand is out. */
export function aiAhead(on: boolean) {
  aheadOn = on;
  pump();
}

/** Releases the model unless the Object wand is picked again within a minute. */
export function aiReleaseSoon() {
  clearTimeout(startTimer);
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(aiRelease, 60_000);
}

function now(img: PixelImage) {
  if (reading?.img !== img) start(img);
  return reading!;
}

/** The object at (x, y), an opaque pixel, or null while the model works on it. */
export function aiObjectAt(img: PixelImage, x: number, y: number, size: AiSize): number[] | null {
  // After a failure only Retry (or a new layer) starts the model again, so a crash can't loop.
  if (!model || useAi.getState().status === "error") return [];
  const r = now(img);
  const k = r.patches.of[y * img.w + x];
  if (k < 0) return [];
  const a = r.answers.get(k);
  if (a) return selectionOf(img, a.bits, a.scores, x, y, size);
  hovered = k;
  pump();
  return null;
}

/** The object at (x, y) once the model has it; empty if the layer changes first or the model fails. */
export function aiObjectLater(img: PixelImage, x: number, y: number, size: AiSize): Promise<number[]> {
  const ready = aiObjectAt(img, x, y, size);
  if (ready) return Promise.resolve(ready);
  const r = reading!;
  return new Promise((resolve) => {
    settle(null); // only the latest click can still paint, so older ones needn't wait for the model
    clicks.push({ r, k: r.patches.of[y * img.w + x], done: (a) => resolve(a && reading === r ? selectionOf(img, a.bits, a.scores, x, y, size) : []) });
    pump();
  });
}
