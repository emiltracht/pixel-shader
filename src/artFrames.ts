import { create } from "zustand";
import type { PixelImage, SceneSettings } from "./engine/types";

/**
 * Art that was animated by hand in Aseprite (restricted mode). Its frames
 * play as they were drawn and the loop is a whole number of passes of them;
 * the layers that change frame to frame only take effects on top (see
 * `effectOnly` in store.ts), so the drawing itself is never altered.
 *
 * Pixel Shader's own exports hold the source art still across the loop, so
 * they never read as hand-animated and open as before.
 */
export interface ArtFrames {
  /** Frames in one pass of the art. */
  frames: number;
  /** How long each frame shows, in milliseconds. */
  ms: number;
  /** Layer id → its picture on each frame of a pass (index 0 is the layer's own image). Layers that hold still aren't listed. */
  cels: Record<string, PixelImage[]>;
  /**
   * How many of the loop's frames each frame of the drawing spans, when they
   * aren't all as long. The file keeps its own frames: effects are written
   * once per frame of it.
   */
  split?: number[];
}

/** Shortest step frame lengths may share (62.5 fps): finer timing opens as a still. */
const MIN_MS = 16;
/** Longest loop, in frames (what the Aseprite extension writes). */
export const MAX_ART_FRAMES = 2000;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

function samePixels(a: PixelImage, b: PixelImage) {
  if (a === b) return true;
  if (a.w !== b.w || a.h !== b.h) return false;
  const x = a.data, y = b.data;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/**
 * The hand-drawn animation in a file's frames, or nothing when every layer
 * holds still (a still, or a file Pixel Shader exported). `layers`: each
 * layer's picture on every frame of the file (`durations` in ms). `drawn`:
 * how many of the frames are the drawing, as the extension noted at its last
 * export (the frames after them only repeat it); absent, all of them.
 *
 * The drawing keeps its own frames and their lengths: the loop's frames are
 * one step of time that every frame's length is a whole number of, and the
 * drawing is never cut short to a repeat inside it.
 */
export function readArt(
  durations: number[], layers: { id: string; frames: PixelImage[] }[], drawn?: number,
): { art?: ArtFrames; notes: string[] } {
  const notes: string[] = [];
  const count = durations.length;
  if (count < 2 || !layers.some((l) => l.frames.length === count)) return { notes };
  // The same picture is the same object, so frames compare (and compile) as one.
  const seqs = layers.filter((l) => l.frames.length === count).map((l) => {
    const kept: PixelImage[] = [];
    return { id: l.id, seq: l.frames.map((img) => kept.find((k) => samePixels(k, img)) ?? (kept.push(img), img)) };
  });
  if (seqs.every(({ seq }) => seq.every((img) => img === seq[0]))) return { notes };
  let d = drawn !== undefined && Number.isInteger(drawn) && drawn >= 2 && drawn < count && count % drawn === 0 ? drawn : count;
  if (!seqs.every(({ seq }) => seq.every((img, f) => img === seq[f % d]))) d = count;

  const lengths = durations.slice(0, d).map((x) => Math.max(1, Math.round(x)));
  const ms = lengths.reduce(gcd);
  const split = lengths.map((x) => x / ms);
  const frames = split.reduce((a, b) => a + b, 0);
  if (ms < MIN_MS) {
    notes.push(`its frame lengths have no common step of ${MIN_MS} ms or more, so it opens as a still (frame 1)`);
    return { notes };
  }
  if (frames > MAX_ART_FRAMES) {
    notes.push(`its animation is more than ${MAX_ART_FRAMES} frames long, so it opens as a still (frame 1)`);
    return { notes };
  }
  const slots: number[] = [];
  split.forEach((k, f) => { for (let i = 0; i < k; i++) slots.push(f); });
  const cels: Record<string, PixelImage[]> = {};
  for (const { id, seq } of seqs) {
    const pass = slots.map((f) => seq[f]);
    if (pass.some((img) => img !== pass[0])) cels[id] = pass;
  }
  return { art: { frames, ms, cels, ...(split.some((k) => k > 1) ? { split } : {}) }, notes };
}

/** How many frames of the file one pass of the drawing is (a long frame spans several of the loop's). */
export const drawnFrames = (art: ArtFrames) => art.split?.length ?? art.frames;

/**
 * Where each frame of the file starts in a loop of `n` frames: every frame of
 * the loop when the drawing's frames are all as long, else the first of
 * each run a long frame spans.
 */
export function frameStarts(art: ArtFrames | undefined, n: number): number[] {
  if (!art?.split) return Array.from({ length: n }, (_, f) => f);
  const out: number[] = [];
  for (let at = 0; at < n;) for (const k of art.split) { out.push(at); at += k; }
  return out;
}

/** One pass of the art: what a file animated by hand starts with. */
export const onePass = (settings: SceneSettings, art: ArtFrames | undefined) => (art ? fitLoop({ ...settings, loopSeconds: 0 }, art) : settings);

/** Frames per second of the art. */
export const artFps = (art: ArtFrames) => 1000 / art.ms;

/**
 * Settings that fit the art: its frame rate, and a loop of whole passes
 * (the nearest to what was asked, at least one).
 */
export function fitLoop(settings: SceneSettings, art: ArtFrames | undefined): SceneSettings {
  if (!art) return settings;
  const fps = artFps(art);
  const asked = settings.loopSeconds * fps;
  const most = Math.max(1, Math.floor(MAX_ART_FRAMES / art.frames));
  const passes = Math.min(most, Math.max(1, Math.round(asked / art.frames)));
  const loopSeconds = (passes * art.frames) / fps;
  return settings.fps === fps && settings.loopSeconds === loopSeconds ? settings : { ...settings, fps, loopSeconds };
}

/** How many passes of the art one loop plays. */
export const passesOf = (settings: SceneSettings, art: ArtFrames) => Math.max(1, Math.round((settings.loopSeconds * artFps(art)) / art.frames));

/** A layer's picture at frame `f` of the loop (its own image when it holds still). */
export function celAt(art: ArtFrames | undefined, id: string, image: PixelImage, f: number) {
  const cels = art?.cels[id];
  return cels ? cels[((f % cels.length) + cels.length) % cels.length] : image;
}

/** The restricted-mode notice: shown when a file with art animated by hand opens, and from the stage's badge. */
export const useArtNotice = create<{ open: boolean }>(() => ({ open: false }));

/** A frame rate for display: whole, or to one decimal. */
export const fpsText = (fps: number) => (Number.isInteger(fps) ? String(fps) : fps.toFixed(1));
