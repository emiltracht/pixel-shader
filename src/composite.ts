import { edgeDistance, seedEdgeDistance, type CompiledZone } from "./engine/compile";
import { composite, type BlendMode } from "./engine/blend";
import { setBelow } from "./engine/emitter";
import { setLightScene } from "./engine/precip";
import { renderFrame } from "./engine/render";
import { setFrames, setSignals, type SceneSignal } from "./engine/sockets";
import type { PixelImage, Zone } from "./engine/types";

/** Whether a layer has visible snow, or rain lit by the scene. */
export const hasSnow = (zones: Zone[]) => zones.some((z) => z.visible && (z.behaviour === "snow" || (z.behaviour === "rain" && z.params.colours === 3)));
import { A, repainted, setLoopSeconds } from "./engine/util";
import { fade } from "./layers";

/**
 * Drawing one frame of the whole picture from plain data, shared by the
 * page (runtime.ts) and the render workers (renderWorker.ts), so a frame
 * drawn in either place is the same pixels.
 */

/** One visible layer, bottom first, ready to draw. */
export interface FrameLayer {
  /** Stands for the image in cache keys (the same image, the same key). */
  imageKey: number;
  image: PixelImage;
  /** The zones to animate (soloing leaves some out). */
  zones: Zone[];
  compiled: Map<number, CompiledZone>;
  opacity: number;
  blend: BlendMode;
  /** Whether the layer, or one inside it, has visible snow or lit rain (soloing aside): it then reads the flattened art. */
  snow: boolean;
  /** Art animated by hand: the picture and its compiled zones on each frame of the art, played in turn. */
  cels?: Pick<FrameLayer, "imageKey" | "image" | "compiled">[];
  /** A group animated as one: its layers, bottom first, animated and stacked before its own zones run on the result. */
  inside?: FrameLayer[];
  /**
   * An empty layer with effects that work on what the layers below show, as
   * if drawn on it: its zones in runs of a kind, bottom first, stacked on
   * their own before the layer's opacity and blend go on.
   */
  parts?: LayerPart[];
}

/** A run of an empty layer's zones: ones that work on the picture below (`over`), or on nothing but themselves. */
export interface LayerPart extends Pick<FrameLayer, "imageKey" | "image" | "zones" | "compiled" | "cels"> {
  /** `image` (or each of `cels`) is the still picture of what's below, what they're compiled from. Only what they change is theirs. */
  over: boolean;
}

/** What a frame needs from the scene settings. */
export interface FrameScene {
  loopSeconds: number;
  clip?: Uint8Array;
  signals?: SceneSignal[];
  /** Frames in the loop. */
  frames: number;
}

/** What zones' sockets read from the scene: its shared signals, frames per loop (Hold), the loop's length (cycles). */
export function sceneSockets(scene: FrameScene) {
  setSignals(scene.signals);
  setFrames(scene.frames);
  setLoopSeconds(scene.loopSeconds);
}

let scratch = new Uint32Array(0);

/**
 * One frame at loop phase `ph`: every layer animated on its own and the
 * results stacked, bottom first. `original` shows the untouched art.
 */
export function drawFrame(layers: FrameLayer[], scene: FrameScene, ph: number, out: Uint32Array, original: boolean) {
  sceneSockets(scene);
  if (!original) setLightScene(sceneOf(layers, out.length));
  try {
    stackLayers(layers, scene, ph, out, original);
  } finally {
    setLightScene(null);
    setBelow(null);
  }
}

/** `under`: what's below the bottom layer (a group's layers have what's below the group). */
export function stackLayers(layers: FrameLayer[], scene: FrameScene, ph: number, out: Uint32Array, original: boolean, under: Uint32Array | null = null) {
  // (The first layer covers all of it.)
  if (!layers.length) out.fill(0);
  if (scratch.length !== out.length) scratch = new Uint32Array(out.length);
  let first = true;
  for (const l of layers) {
    const target = first ? out : scratch;
    const below = first ? under : under ? backdrop(under, out) : out;
    const { image, compiled } = l.cels ? celAt(l.cels, ph, scene.frames) : l;
    if (original) target.set(image.data);
    else if (l.parts) drawParts(l.parts, scene, ph, first ? null : out, under, target);
    else {
      // Its zones were compiled from the group's still picture and animate its layers' frame.
      const picture = l.inside ? insideAt(l, scene, ph, below) : image;
      setBelow(below);
      renderFrame(picture, l.zones, compiled, ph, target, scene.loopSeconds);
      clipTo(scene.clip, picture, target);
      if (l.cels) keepDrawing(target, image);
    }
    const op = l.opacity;
    if (first && op < 255) for (let i = 0; i < out.length; i++) out[i] = fade(out[i], op);
    if (!first) {
      const mode = l.blend;
      for (let i = 0; i < out.length; i++) {
        const c = fade(scratch[i], op);
        const a = A(c);
        if (a === 0) continue;
        out[i] = a === 255 && mode === "normal" ? c : composite(out[i], c, mode);
      }
    }
    first = false;
  }
}

let seen = new Uint32Array(0), run = new Uint32Array(0);

/**
 * One frame of an empty layer whose effects work on what's `beneath` it: what
 * they add up to, into `target`. The picture and the exports both draw it here.
 */
export function drawParts(parts: LayerPart[], scene: FrameScene, ph: number, beneath: Uint32Array | null, under: Uint32Array | null, target: Uint32Array) {
  if (seen.length !== target.length) {
    seen = new Uint32Array(target.length);
    run = new Uint32Array(target.length);
  }
  if (beneath) seen.set(beneath);
  else seen.fill(0);
  target.fill(0);
  for (const p of parts) {
    const { image, compiled } = p.cels ? celAt(p.cels, ph, scene.frames) : p;
    if (p.over) {
      const picture = workingCopy(image);
      picture.data.set(seen);
      repainted(picture);
      setBelow(under);
      renderFrame(picture, p.zones, compiled, ph, run, scene.loopSeconds);
      clipTo(scene.clip, picture, run);
      for (let i = 0; i < run.length; i++) run[i] = run[i] === seen[i] ? 0 : recolour(run[i], seen[i]);
    } else {
      setBelow(under ? backdrop(under, seen) : seen);
      renderFrame(image, p.zones, compiled, ph, run, scene.loopSeconds);
      clipTo(scene.clip, image, run);
    }
    for (let i = 0; i < run.length; i++) {
      const c = run[i], a = A(c);
      if (a === 0) continue;
      target[i] = a === 255 ? c : composite(target[i], c, "normal");
      seen[i] = a === 255 ? c : composite(seen[i], c, "normal");
    }
  }
  setBelow(null);
}

/** How far apart (per channel) two colours may be and still pass for the same. */
const NEAR = 8;
const near = (a: number, b: number) => {
  for (let s = 0; s < 24; s += 8) if (Math.abs(((a >>> s) & 255) - ((b >>> s) & 255)) > NEAR) return false;
  return true;
};

/**
 * What an effect drew over see-through art: nothing drawn on top gives that
 * exactly when it's no less see-through, so then it's the colour it became,
 * as see-through as it is.
 */
function recolour(want: number, under: number) {
  const o = lift(want, under), ua = A(under);
  if (ua === 0 || ua === 255 || A(want) === 0 || near(o ? composite(under, o, "normal") : under, want)) return o;
  return want;
}

/** The layers under one that's exported on its own, animated and stacked, as what's below it (see setBelow). */
export function drawBelow(layers: FrameLayer[], scene: FrameScene, ph: number, out: Uint32Array) {
  stackLayers(layers, scene, ph, out, false);
  setBelow(out);
}

/** What's below a layer inside a group: the layers under it in the group, over what's below the group. */
function backdrop(under: Uint32Array, group: Uint32Array) {
  const b = new Uint32Array(group.length);
  for (let i = 0; i < b.length; i++) {
    const c = group[i], a = A(c);
    b[i] = a === 255 ? c : a === 0 ? under[i] : composite(under[i], c, "normal");
  }
  return b;
}

/** Per still picture: the one its zones animate, repainted every frame (its edges are the still's). */
const working = new WeakMap<PixelImage, PixelImage>();
function workingCopy(still: PixelImage) {
  let picture = working.get(still);
  if (!picture) {
    picture = { w: still.w, h: still.h, data: new Uint32Array(still.data.length) };
    seedEdgeDistance(picture, edgeDistance(still));
    working.set(still, picture);
  }
  return picture;
}

/**
 * A group animated as one at loop phase `ph`: its layers animated and
 * stacked, as the picture its own zones then animate. `under`: what's below
 * the group, left as what's below when it returns.
 */
export function insideAt(l: Pick<FrameLayer, "image" | "inside">, scene: FrameScene, ph: number, under: Uint32Array | null) {
  const picture = workingCopy(l.image);
  stackLayers(l.inside ?? [], scene, ph, picture.data, false, under);
  repainted(picture);
  setBelow(under);
  return picture;
}

/**
 * The pixel that, drawn over `under` (normal blend), gives `want`; 0 when
 * none does (where an effect would clear or thin the drawing). Pixels are
 * 0xAABBGGRR.
 */
export function lift(want: number, under: number): number {
  const wa = A(want) / 255, ua = A(under) / 255;
  if (wa === 0) return 0;
  if (ua === 0) return want;
  if (ua >= 1) return wa >= 1 ? want : 0;
  const oa = (wa - ua) / (1 - ua);
  if (oa <= 0) return 0;
  let out = Math.round(oa * 255) << 24;
  for (let s = 0; s < 24; s += 8) {
    const c = ((((want >>> s) & 255) * wa) - (((under >>> s) & 255) * ua * (1 - oa))) / oa;
    out |= Math.max(0, Math.min(255, Math.round(c))) << s;
  }
  return out >>> 0;
}

/**
 * A layer animated by hand keeps its drawing: what its effects draw goes
 * over it, as on the effects layer an export writes, so nothing they do
 * clears, moves or thins the art (and the preview is what the export gives).
 */
function keepDrawing(out: Uint32Array, image: PixelImage) {
  const d = image.data;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === d[i]) continue;
    const o = lift(out[i], d[i]);
    out[i] = o ? composite(d[i], o, "normal") : d[i];
  }
}

/** The frame of art animated by hand at loop phase `ph` (the loop is a whole number of its passes). */
function celAt<T>(cels: T[], ph: number, frames: number): T {
  const f = Math.round((ph - Math.floor(ph)) * frames) % frames;
  return cels[f % cels.length];
}

let sceneKey = "";
let sceneArt: Uint32Array | null = null;

/**
 * The untouched art of the visible layers, flattened, for lit snow to read
 * its light from (a lamp's glow on a layer of its own lights the snow on
 * another). Kept until a layer, its blend or its visibility changes; null
 * when no layer has snow.
 */
export function sceneOf(layers: Still[], n: number) {
  if (!layers.some((l) => l.snow)) return null;
  const key = stillKey(layers);
  if (key !== sceneKey || sceneArt?.length !== n) {
    sceneArt = flattenStill(layers, n);
    sceneKey = key;
  }
  return sceneArt;
}

type Still = Pick<FrameLayer, "imageKey" | "image" | "snow" | "opacity" | "blend">;
/** What a flattened still depends on. */
export const stillKey = (layers: Still[]) => layers.map((l) => `${l.imageKey}:${l.blend}:${l.opacity}`).join(",");

/** The untouched art of these layers, bottom first, flattened. */
export function flattenStill(layers: Still[], n: number) {
  const out = new Uint32Array(n);
  let first = true;
  for (const l of layers) {

    const d = l.image.data;
    const op = l.opacity;
    for (let i = 0; i < n; i++) {
      const c = fade(d[i], op);
      if (first) out[i] = c;
      else if (A(c)) out[i] = A(c) === 255 && l.blend === "normal" ? c : composite(out[i], c, l.blend);
    }
    first = false;
  }
  return out;
}

/** Outside the clip (see SceneSettings), a frame shows the art as it is. */
export function clipTo(clip: Uint8Array | undefined, image: PixelImage, out: Uint32Array) {
  if (!clip || clip.length !== out.length) return;
  const src = image.data;
  for (let i = 0; i < out.length; i++) if (!clip[i]) out[i] = src[i];
}
