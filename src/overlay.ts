import { getBehaviour, param } from "./engine/behaviours";
import type { CompiledZone } from "./engine/compile";
import { stateOf } from "./engine/modes";
import type { PixelImage, Zone } from "./engine/types";
import { hash } from "./engine/util";

/**
 * What the canvas shows over the art, shared by the web editor's stage and
 * the window inside Aseprite: a zone's outline, and the pieces it's split into.
 */

/** Settings that are one spot on the canvas, to drag a handle on: shares of a box, from `min` to `max`. */
export interface Spot { x: string; y: string; label: string; box: { x0: number; y0: number; x1: number; y1: number }; min: number; max: number }

/** Light shafts' opening and a pivot placed by hand. */
export function spotOf(zone: Zone, image: PixelImage, cz: CompiledZone | undefined): Spot | null {
  const P = (id: string) => param(zone.params, getBehaviour(zone.behaviour), id);
  if (zone.behaviour === "rays" && P("layout") === 1) {
    const box = cz?.mask.length ? stateOf(cz, "rays")?.bbox : undefined;
    return box ? { x: "sourceX", y: "sourceY", label: "light", box, min: -1, max: 2 } : null;
  }
  if (zone.behaviour === "rotate" && P("pivot") === 5) return { x: "pivotX", y: "pivotY", label: "pivot", box: { x0: 0, y0: 0, x1: image.w - 1, y1: image.h - 1 }, min: 0, max: 1 };
  return null;
}
/** A spot's setting for canvas position `v`, along a side of its box from `lo` to `hi`: exactly the pixel there. */
export const spotShare = (s: Spot, v: number, lo: number, hi: number) => Math.min(s.max, Math.max(s.min, (Math.round(v) - lo) / Math.max(1, hi - lo)));
/** The pixel a spot's setting `share` is, along that side. */
export const spotPixel = (share: number, lo: number, hi: number) => Math.round(lo + share * (hi - lo));

/** Every pixel edge between inside and outside as runs, four numbers each: x, y, length, and 1 for a run going down (0: across). */
export function edgeRuns(inside: Uint8Array, w: number, h: number): number[] {
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? inside[y * w + x] : 0);
  const runs: number[] = [];
  for (let y = 0; y <= h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const edge = x < w && at(x, y - 1) !== at(x, y);
      if (edge && start < 0) start = x;
      else if (!edge && start >= 0) {
        runs.push(start, y, x - start, 0);
        start = -1;
      }
    }
  }
  for (let x = 0; x <= w; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const edge = y < h && at(x - 1, y) !== at(x, y);
      if (edge && start < 0) start = y;
      else if (!edge && start >= 0) {
        runs.push(x, start, y - start, 1);
        start = -1;
      }
    }
  }
  return runs;
}

export function hsl(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** The colour of a mark made by hand, which the piece it makes takes too. */
export const markHue = (mark: number) => hash(mark, 7) * 360;

/** Each piece of a zone in a colour of its own, with a light line where two meet. */
export function paintPieces(cz: CompiledZone, marks: Uint8Array, w: number, put: (i: number, c: [number, number, number], a: number) => void) {
  // Pieces grown from a hand-made mark take that mark's colour, so a
  // stroke and the piece it makes match (also while still drawing).
  const markOf = new Map<number, number>();
  const pieceAt = new Int32Array(cz.inZone.length).fill(-1);
  for (let k = 0; k < cz.px.length; k++) {
    pieceAt[cz.px[k]] = cz.piece[k];
    const m = marks[cz.px[k]];
    if (m && !markOf.has(cz.piece[k])) markOf.set(cz.piece[k], m);
  }
  for (let k = 0; k < cz.px.length; k++) {
    const p = cz.piece[k];
    const i = cz.px[k];
    // Lighten the piece border so adjacent pieces read as separate.
    const edge = (cz.xs[k] > 0 && cz.inZone[i - 1] && pieceAt[i - 1] !== p) || (i >= w && cz.inZone[i - w] && pieceAt[i - w] !== p);
    if (edge) put(i, [255, 255, 255], 0.7);
    else put(i, hsl(markOf.has(p) ? markHue(markOf.get(p)!) : hash(p + 1000, 7) * 360, 0.75, 0.6), 0.3);
  }
}
