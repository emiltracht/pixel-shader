/// <reference lib="webworker" />
/**
 * Draws frames of the loop off the main thread (see the render pool in
 * runtime.ts). Several of these run at once, each drawing whole frames with
 * the same code the page uses (composite.ts), so the loop fills in parallel
 * while the page stays free.
 *
 * What a frame is drawn from (images, compiled zones, zone lists, scene
 * settings, and the snapshot tying them together) arrives once as numbered
 * items and stays until a newer snapshot no longer uses it.
 */
import type { CompiledZone } from "./engine/compile";
import type { BlendMode } from "./engine/blend";
import type { PixelImage, Zone } from "./engine/types";
import { drawFrame, type FrameLayer, type FrameScene } from "./composite";

/** A picture and what's compiled from it: zone id → compiled zone item. */
interface CelDesc {
  imageKey: number;
  image: number;
  compiled: [number, number][];
}

/** A layer's makings, by item number (see FrameLayer). */
interface LayerDesc extends CelDesc {
  zones: number;
  opacity: number;
  blend: BlendMode;
  snow: boolean;
  /** An empty layer with effects that work on what's below it. */
  parts?: (CelDesc & { zones: number; over: boolean; cels?: CelDesc[] })[];
  /** Art animated by hand: each frame's picture and its compiled zones. */
  cels?: CelDesc[];
  /** A group animated as one: its layers. */
  inside?: LayerDesc[];
}

/** A frame's makings, by item number. */
export interface SnapshotDesc {
  layers: LayerDesc[];
  scene: number;
  original: boolean;
}

export type ToRender =
  /** Items: images, compiled zones, zone lists, scene settings, snapshots. What those sent together share arrives once. */
  | { type: "put"; items: [number, unknown][]; keep?: number[] }
  /** Draw the snapshot at loop phase `ph`. `keep`: every item still in use (others are dropped), when it changed. */
  | { type: "frame"; job: number; snap: number; ph: number; size: number; keep: number[] | null };

export type FromRender = { job: number; pixels: Uint32Array } | { job: number; error: string };

const items = new Map<number, unknown>();
/** Snapshots made ready to draw. */
const ready = new Map<number, { layers: FrameLayer[]; scene: FrameScene; original: boolean }>();

function snapshot(id: number) {
  let s = ready.get(id);
  if (s) return s;
  const d = items.get(id) as SnapshotDesc;
  const cel = (c: CelDesc) => ({
    imageKey: c.imageKey,
    image: items.get(c.image) as PixelImage,
    compiled: new Map(c.compiled.map(([z, k]) => [z, items.get(k) as CompiledZone])),
  });
  const layer = (l: LayerDesc): FrameLayer => ({
    ...cel(l),
    zones: items.get(l.zones) as Zone[],
    opacity: l.opacity,
    blend: l.blend,
    snow: l.snow,
    ...(l.parts ? { parts: l.parts.map((p) => ({ ...cel(p), zones: items.get(p.zones) as Zone[], over: p.over, ...(p.cels ? { cels: p.cels.map(cel) } : {}) })) } : {}),
    ...(l.cels ? { cels: l.cels.map(cel) } : {}),
    ...(l.inside ? { inside: l.inside.map(layer) } : {}),
  });
  s = {
    layers: d.layers.map(layer),
    scene: items.get(d.scene) as FrameScene,
    original: d.original,
  };
  ready.set(id, s);
  return s;
}

function keepOnly(ids: number[]) {
  const keep = new Set(ids);
  for (const id of [...items.keys()]) if (!keep.has(id)) items.delete(id);
  for (const id of [...ready.keys()]) if (!keep.has(id)) ready.delete(id);
}

self.onmessage = (e: MessageEvent<ToRender>) => {
  const m = e.data;
  if (m.type === "put") {
    for (const [id, value] of m.items) items.set(id, value);
    if (m.keep) keepOnly(m.keep);
    return;
  }
  if (m.keep) keepOnly(m.keep);
  const post = (msg: FromRender, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(msg, transfer);
  try {
    const s = snapshot(m.snap);
    const out = new Uint32Array(m.size);
    drawFrame(s.layers, s.scene, m.ph, out, s.original);
    post({ job: m.job, pixels: out }, [out.buffer]);
  } catch (err) {
    post({ job: m.job, error: String((err as Error)?.stack ?? err) });
  }
};
