import { celAt } from "../artFrames";
import { getBehaviour, isClipped, isWholeLayer, markedPaint, param, zoneColor } from "../engine/behaviours";
import { frameCount, type BehaviourId, type PixelImage, type Zone } from "../engine/types";
import { packedToHex } from "../engine/util";
import { fxPlane } from "../fx";
import { edgeRuns, hsl, markHue, paintPieces } from "../overlay";
import { artFrame, compiledFor, renderComposite, shapeAt } from "../runtime";
import { brushOffsets, lassoIndices, magicWand, rectIndices, strokeIndices } from "../selection";
import { objectAt } from "../smartSelect";
import { dropMarks, isOverlay, moverAt } from "../store";
import { shapeSetting, withColour, withShape, withoutShape } from "../zoneUI";
import { areaOf, change, commit, zoneOf, type Picked, type Session } from "./session";
import { seen } from "./tree";

/**
 * Drawing on the window's canvas: a zone's area, the pieces it splits into,
 * and the second paint some modes take. A stroke collects the pixels it went
 * over first and changes the zone when it ends, as one undo step, so a frame
 * being drawn meanwhile never sees it half done.
 */

export interface Stroke {
  /** The zone's area; the pieces it's split into; or its tree, ground, ledges or roots. */
  kind: "area" | "pieces" | "marks";
  zone: number;
  erase: boolean;
  /** Pieces: the number this stroke marks. */
  piece: number;
  on: Uint8Array;
  /** Pieces and marks only count inside the area. */
  within: Uint8Array | null;
  count: number;
}

// ---- areas ------------------------------------------------------------------

/** Effects that fill the air rather than sit on the art: everything is the whole canvas, not only what's drawn. */
const IN_THE_AIR = new Set<BehaviourId>(["rain", "snow", "falling", "particles", "stars", "smoke", ...["emit", "caustics", "rays", "shadows", "lightning"] as BehaviourId[]]);

export function pixelsOf(s: Session, behaviour: BehaviourId, picked: Picked | null): number[] {
  const { w, h, data } = s.doc.image!;
  const out: number[] = [];
  if (picked) {
    for (let y = 0; y < picked.h; y++) for (let x = 0; x < picked.w; x++) {
      const X = picked.x + x, Y = picked.y + y;
      if (X >= 0 && Y >= 0 && X < w && Y < h && picked.mask[y * picked.w + x]) out.push(Y * w + X);
    }
    return out;
  }
  const air = IN_THE_AIR.has(behaviour);
  for (let i = 0; i < w * h; i++) if (air || data[i] >>> 24) out.push(i);
  return out;
}

/** Takes pixels from a zone, and the piece marks they had. */
function takeAway(s: Session, zone: Zone, pixels: ArrayLike<number>) {
  const { labels, pieces, fx } = s.doc;
  const plane = fx[zone.id];
  const kept = moverAt(s.doc, zone.id);
  const moves = !isOverlay(zone.behaviour);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    if (plane) plane[p] = 0;
    if (labels[p] === zone.id) labels[p] = 0;
    if (moves && !kept(p)) pieces[p] = 0;
  }
}

/** An effect that covers its whole layer keeps to its area once that's drawn. */
function toArea(s: Session, zone: Zone, erase: boolean) {
  if (!isWholeLayer(zone) || isClipped(zone) || !getBehaviour(zone.behaviour).params.some((p) => p.id === "whole")) return;
  const plane = fxPlane(s.doc.fx, zone.id, s.doc.labels.length);
  if (erase && !plane.some((v) => v > 0)) plane.fill(zone.id);
  change(s, zone.id, (z) => ({ ...z, params: { ...z.params, whole: 0 } }));
}

/** Gives a zone the picked pixels (null: everything): instead of its own ("set"), as well ("add"), or takes them away ("cut"). */
export function setArea(s: Session, id: number, picked: Picked | null, how: "set" | "add" | "cut") {
  const zone = zoneOf(s, id);
  if (!zone) return;
  commit(s);
  const pixels = pixelsOf(s, zone.behaviour, picked);
  if (picked) toArea(s, zone, how === "cut");
  if (how === "set") {
    const had = areaOf(s, id);
    const all: number[] = [];
    for (let p = 0; p < had.length; p++) if (had[p]) all.push(p);
    takeAway(s, zone, all);
  }
  if (how === "cut") takeAway(s, zone, pixels);
  else {
    const plane = fxPlane(s.doc.fx, id, s.doc.labels.length);
    for (const p of pixels) plane[p] = id;
  }
  s.version++;
}

/** The area a pixel larger (1) or smaller (-1) all around. */
export function grow(s: Session, id: number, by: number) {
  const zone = zoneOf(s, id);
  if (!zone) return;
  commit(s);
  const { w, h } = s.doc.image!;
  const src = areaOf(s, id);
  const out: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (by > 0) {
      if (!src[i] && ((x > 0 && src[i - 1]) || (x < w - 1 && src[i + 1]) || (y > 0 && src[i - w]) || (y < h - 1 && src[i + w]))) out.push(i);
    } else if (src[i] && !(x > 0 && x < w - 1 && y > 0 && y < h - 1 && src[i - 1] && src[i + 1] && src[i - w] && src[i + w])) out.push(i);
  }
  if (by < 0) takeAway(s, zone, out);
  else {
    const plane = fxPlane(s.doc.fx, id, src.length);
    for (const p of out) plane[p] = id;
  }
  s.version++;
}

export function clearArea(s: Session, id: number) {
  const { labels, pieces, fx } = s.doc;
  commit(s);
  dropMarks(s.doc, id);
  for (let i = 0; i < labels.length; i++) if (labels[i] === id) labels[i] = pieces[i] = 0;
  delete fx[id];
  s.version++;
}

// ---- pieces and marks -----------------------------------------------------------

const pieceIds = (s: Session, id: number) => {
  const area = areaOf(s, id), used = new Uint8Array(256);
  for (let i = 0; i < area.length; i++) if (area[i]) used[s.doc.pieces[i]] = 1;
  used[0] = 0;
  return used;
};

/** What the marking tool draws for a zone: its second paint, or the pieces it splits into. Null: nothing. */
export function marks(s: Session, id: number) {
  const zone = zoneOf(s, id);
  if (!zone) return null;
  const def = getBehaviour(zone.behaviour);
  const m = markedPaint(zone.behaviour);
  if (m) return { what: m.what, on: param(zone.params, def, m.param) === m.value, count: zone.tree?.length ?? 0 };
  if (!def.params.some((p) => p.id === "split") || (zone.behaviour === "clouds" && param(zone.params, def, "mode") === 1)) return null;
  let count = 0;
  for (const u of pieceIds(s, id)) count += u;
  return { what: "pieces", on: param(zone.params, def, "split") === 1, count };
}

/** Switches the setting on that makes a zone use its marks. */
function useMarks(s: Session, zone: Zone) {
  const m = markedPaint(zone.behaviour);
  const key = m ? m.param : "split", value = m ? m.value : 1;
  if (param(zone.params, getBehaviour(zone.behaviour), key) !== value) change(s, zone.id, (z) => ({ ...z, params: { ...z.params, [key]: value } }));
}

export function setMarks(s: Session, id: number, picked: Picked | null) {
  const zone = zoneOf(s, id);
  if (!zone) return 0;
  const area = areaOf(s, id);
  const whole = isWholeLayer(zone);
  const tree = picked ? pixelsOf(s, zone.behaviour, picked).filter((p) => whole || area[p]) : [];
  commit(s);
  change(s, id, (z) => ({ ...z, tree: tree.length ? tree : undefined }));
  if (!picked && !markedPaint(zone.behaviour)) for (let i = 0; i < area.length; i++) if (area[i]) s.doc.pieces[i] = 0;
  s.version++;
  return tree.length;
}

// ---- strokes --------------------------------------------------------------------

/** Starts a stroke on a zone. `more` goes on with the piece marked last. */
export function beginStroke(s: Session, id: number, kind: "area" | "marks", erase: boolean, more: boolean) {
  const zone = zoneOf(s, id);
  if (!zone) return false;
  const n = s.doc.labels.length;
  const split = kind === "marks" && !markedPaint(zone.behaviour);
  let piece = 0;
  if (split) {
    const used = pieceIds(s, id);
    let top = 0;
    for (let k = 1; k < 256; k++) if (used[k]) top = k;
    piece = more && top ? top : top < 255 ? top + 1 : 255;
  }
  const whole = isWholeLayer(zone);
  s.stroke = { kind: split ? "pieces" : kind, zone: id, erase, piece, on: new Uint8Array(n), within: kind === "marks" && !whole ? areaOf(s, id) : null, count: 0 };
  return true;
}

/** Adds pixels to the stroke; returns those it didn't have, for the canvas to show. */
function add(s: Session, pixels: ArrayLike<number>): number[] {
  const { on, within } = s.stroke!;
  const fresh: number[] = [];
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    if (on[p] || (within && !within[p])) continue;
    on[p] = 1;
    fresh.push(p);
  }
  s.stroke!.count += fresh.length;
  return fresh;
}

/** The brush from one canvas pixel to the next. */
export function strokeTo(s: Session, x0: number, y0: number, x1: number, y1: number, size: number): number[] {
  const { w, h } = s.doc.image!;
  return s.stroke ? add(s, strokeIndices(w, h, x0, y0, x1, y1, size)) : [];
}

export function strokeRect(s: Session, x0: number, y0: number, x1: number, y1: number): number[] {
  const { w, h } = s.doc.image!;
  return s.stroke ? add(s, rectIndices(w, h, x0, y0, x1, y1)) : [];
}

/** `points`: x and y in turns. */
export function strokeLasso(s: Session, points: number[]): number[] {
  const { w, h } = s.doc.image!;
  const at: [number, number][] = [];
  for (let i = 0; i + 1 < points.length; i += 2) at.push([points[i], points[i + 1]]);
  return s.stroke ? add(s, lassoIndices(w, h, at)) : [];
}

export function strokePixels(s: Session, pixels: number[]): number[] {
  return s.stroke ? add(s, pixels) : [];
}

/** Whether the stroke, or else the zone, has this pixel: a drag with the wand only picks what isn't. */
export function strokeHas(s: Session, x: number, y: number) {
  const { w, h } = s.doc.image!;
  if (!s.stroke || x < 0 || y < 0 || x >= w || y >= h) return true;
  const p = y * w + x, { on, zone, erase } = s.stroke;
  if (on[p]) return true;
  const has = s.doc.labels[p] === zone || !!s.doc.fx[zone]?.[p];
  return erase ? !has : has;
}

export function cancelStroke(s: Session) {
  s.stroke = null;
}

/** Ends the stroke and gives the zone what it went over. Returns whether that changed anything. */
export function endStroke(s: Session) {
  const k = s.stroke;
  s.stroke = null;
  const zone = k && zoneOf(s, k.zone);
  // (The canvas may have another size by now.)
  if (!k || !zone || !k.count || k.on.length !== s.doc.labels.length) return false;
  const pixels: number[] = [];
  for (let p = 0; p < k.on.length; p++) if (k.on[p]) pixels.push(p);
  commit(s);
  if (k.kind === "area") {
    toArea(s, zone, k.erase);
    if (k.erase) takeAway(s, zone, pixels);
    else {
      const plane = fxPlane(s.doc.fx, zone.id, k.on.length);
      for (const p of pixels) plane[p] = zone.id;
    }
  } else {
    useMarks(s, zone);
    if (k.kind === "pieces") for (const p of pixels) s.doc.pieces[p] = k.erase ? 0 : k.piece;
    else {
      const had = new Uint8Array(k.on.length);
      for (const p of zone.tree ?? []) had[p] = 1;
      for (const p of pixels) had[p] = k.erase ? 0 : 1;
      const tree: number[] = [];
      for (let p = 0; p < had.length; p++) if (had[p]) tree.push(p);
      change(s, zone.id, (z) => ({ ...z, tree: tree.length ? tree : undefined }));
    }
  }
  s.version++;
  return true;
}

// ---- the wand and the eyedropper ---------------------------------------------------

/** The active layer's art, on the frame shown when it's animated by hand. */
const artOf = (s: Session, f: number): PixelImage => celAt(s.doc.art, s.doc.activeLayer, s.doc.image!, f);

/**
 * What the wand picks at a pixel: the object there (`tolerance` below 0:
 * worked out), or the colour, touching or everywhere on the layer.
 */
export function wand(s: Session, x: number, y: number, f: number, object: boolean, tolerance: number, touching: boolean): number[] {
  const img = artOf(s, f);
  if (x < 0 || y < 0 || x >= img.w || y >= img.h) return [];
  return object ? objectAt(img, x, y, tolerance < 0 ? null : tolerance).pixels : magicWand(img, x, y, tolerance, touching);
}

/** One of the zone's colours from the art, on any layer; with `shown`, with the effects on it. Returns why not, or nothing. */
export function pickColour(s: Session, id: number, slot: string, x: number, y: number, f: number, shown = false, look: { solo?: boolean; original?: boolean } = {}): string | undefined {
  const { w, h } = s.doc.image!, zone = zoneOf(s, id), doc = seen(s);
  if (!zone || x < 0 || y < 0 || x >= w || y >= h) return "";
  const opts = { sync: true, original: !!look.original, solo: look.solo ? s.zone : null };
  let c = shown ? 0 : artFrame(doc, s.version, f, opts).data[y * w + x];
  // Nothing of the art's there: the colour as it shows.
  if (c >>> 24 === 0) {
    const out = new Uint32Array(w * h);
    renderComposite(doc, s.version, f / frameCount(doc.settings), out, opts);
    c = out[y * w + x];
  }
  if (c >>> 24 === 0) return "Nothing there to pick a colour from.";
  commit(s);
  change(s, id, (z) => ({ ...z, ...withColour(z, slot, packedToHex(c)) }));
  return undefined;
}

/** A small shape from the art, on any layer, for the zone to draw. Returns why not, or nothing. */
export function addShape(s: Session, id: number, x: number, y: number, f: number, look: { solo?: boolean; original?: boolean } = {}): string | undefined {
  const zone = zoneOf(s, id);
  if (!zone) return "";
  const stamp = shapeAt(seen(s), s.version, x, y, f, { sync: true, original: !!look.original, solo: look.solo ? s.zone : null });
  if (!stamp) return `Click right on ${shapeSetting(zone)?.what ?? "a small shape"}: a small shape that stands out from what's around it.`;
  commit(s);
  change(s, id, (z) => ({ ...z, ...withShape(z, stamp) }));
  return undefined;
}

export function dropShape(s: Session, id: number, k: number) {
  const zone = zoneOf(s, id);
  if (!zone?.stamps?.[k]) return;
  commit(s);
  change(s, id, (z) => ({ ...z, ...withoutShape(z, k) }));
}

// ---- what the canvas shows over the art ------------------------------------------------

const packed = (r: number, g: number, b: number, a: number) => ((Math.round(a * 255) << 24) | (b << 16) | (g << 8) | r) >>> 0;
const colourOf = (id: number, a: number) => {
  const hex = zoneColor(id);
  return packed(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), a);
};

/** The colour a stroke paints with on the canvas. */
export function strokeColour(s: Session): number {
  const k = s.stroke;
  if (!k || k.erase) return 0;
  if (k.kind !== "pieces") return colourOf(k.zone, k.kind === "marks" ? 0.85 : 0.45);
  const [r, g, b] = hsl(markHue(k.piece), 0.8, 0.62);
  return packed(r, g, b, 0.9);
}

/** The zones' areas as a see-through picture: the selected one, and the others faintly. With `marked`, its marks too. */
export function tint(s: Session, id: number | null, others: boolean, marked: boolean): Uint32Array {
  const { labels, pieces, fx, zones } = s.doc;
  const out = new Uint32Array(labels.length);
  const cover = (z: Zone, c: number) => {
    const plane = fx[z.id];
    for (let i = 0; i < out.length; i++) if (labels[i] === z.id || plane?.[i]) out[i] = c;
  };
  if (others) for (const z of zones) if (z.id !== id && z.visible) cover(z, colourOf(z.id, 0.16));
  const zone = zoneOf(s, id);
  if (!zone) return out;
  cover(zone, colourOf(zone.id, marked ? 0.2 : 0.45));
  if (!marked) return out;
  if (markedPaint(zone.behaviour)) {
    const c = colourOf(zone.id, 0.85);
    for (const p of zone.tree ?? []) if (p < out.length) out[p] = c;
  } else {
    const area = areaOf(s, zone.id);
    for (let i = 0; i < out.length; i++) {
      if (!area[i] || !pieces[i]) continue;
      const [r, g, b] = hsl(markHue(pieces[i]), 0.8, 0.62);
      out[i] = packed(r, g, b, 0.9);
    }
  }
  return out;
}

/** How the selected zone is split, each piece in its own colour, with the marks made by hand over them. */
export function pieces(s: Session, id: number, marked: boolean): Uint32Array {
  const out = new Uint32Array(s.doc.labels.length);
  const zone = zoneOf(s, id);
  const cz = zone && !isOverlay(zone.behaviour) ? compiledFor(s.doc as Parameters<typeof compiledFor>[0], s.version, true).get(id) : undefined;
  if (!cz) return tint(s, id, false, marked);
  paintPieces(cz, s.doc.pieces, s.doc.image!.w, (i, c, a) => {
    out[i] = packed(c[0], c[1], c[2], a);
  });
  if (marked) for (let k = 0; k < cz.px.length; k++) {
    const i = cz.px[k];
    if (!s.doc.pieces[i]) continue;
    const [r, g, b] = hsl(markHue(s.doc.pieces[i]), 0.8, 0.62);
    out[i] = packed(r, g, b, 0.9);
  }
  return out;
}

/** The outline of a zone's area, on any layer: see `edgeRuns`. */
export function outline(s: Session, id: number, layer = s.doc.activeLayer): number[] {
  const { w, h } = s.doc.image!;
  return edgeRuns(areaOf(s, id, layer), w, h);
}

/** The outline of the brush, from its middle pixel's corner: see `edgeRuns`. */
export function brushOutline(_: Session, size: number): number[] {
  const inside = new Uint8Array(size * size), half = Math.floor(size / 2);
  for (const [x, y] of brushOffsets(size)) inside[(y + half) * size + x + half] = 1;
  return edgeRuns(inside, size, size).map((v, i) => (i % 4 < 2 ? v - half : v));
}
