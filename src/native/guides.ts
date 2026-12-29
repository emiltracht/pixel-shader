import { getBehaviour, param } from "../engine/behaviours";
import { emitterSource } from "../engine/emitter";
import { trackValue, zoneAt, zoneTracks } from "../engine/keys";
import { stateOf } from "../engine/modes";
import { smokeMouth } from "../engine/smoke";
import { frameCount, type BehaviourId, type Zone } from "../engine/types";
import { spotOf, spotPixel, spotShare } from "../overlay";
import { compiledZones } from "../runtime";
import { change, commit, zoneOf, type Session } from "./session";
import { putKey } from "./tracks";

/**
 * Handles on the canvas for settings that are places: Relight's lamp, where
 * smoke and particles come out, the line Breathe stretches at, the middle of
 * Wandering light, the opening of Light shafts, a placed pivot. In canvas pixels; (0, 0) is the middle of the first one.
 */

interface Guides {
  /** `along`: one that slides on a line, as its direction and how far it goes back and ahead from here. `free`: it can leave the canvas. */
  handles: { id: string; x: number; y: number; label: string; along?: number[]; free?: boolean }[];
  /** x0, y0, x1, y1 of each line. */
  lines: number[];
  /** Arrows from a place on: x, y, degrees (90: up). */
  arrows: number[];
  /** A circle: x, y, radius. */
  ring: number[];
  /** The way a keyed place goes: x and y in turns, closed. */
  path: number[];
}

const PLACES: Partial<Record<BehaviourId, [string, string]>> = { relight: ["lightX", "lightY"], smoke: ["srcX", "srcY"], particles: ["srcX", "srcY"] };

const compiled = (s: Session, id: number) => compiledZones(s.doc, s.version, true).get(id);

/** Where particles come out as they are set at loop time `t`. */
function emitter(s: Session, zone: Zone, t: number) {
  const def = getBehaviour("particles"), at = zoneAt(zone, t);
  const P = (id: string) => param(at.params, def, id);
  if (P("style") !== 1 || P("source") === 2) return null;
  const cz = compiled(s, zone.id);
  return emitterSource(P, s.doc.image!, cz?.mask ?? new Int32Array(0), stateOf(cz, "particles")?.art ?? null);
}

export function guides(s: Session, f: number): Guides | null {
  const zone = zoneOf(s, s.zone), img = s.doc.image!;
  if (!zone) return null;
  const n = frameCount(s.doc.settings), t = f / n;
  const def = getBehaviour(zone.behaviour), at = zoneAt(zone, t);
  const P = (id: string) => param(at.params, def, id);
  const g: Guides = { handles: [], lines: [], arrows: [], ring: [], path: [] };
  const W = img.w - 1, H = img.h - 1;
  const place = PLACES[zone.behaviour];
  if (place) {
    const tracks = zoneTracks(zone), a = tracks[place[0]], b = tracks[place[1]];
    if (a || b) for (let k = 0; k < Math.max(24, n); k++) {
      const u = k / Math.max(24, n);
      g.path.push((a ? trackValue(a, u) : P(place[0])) * W, (b ? trackValue(b, u) : P(place[1])) * H);
    }
  }
  if (zone.behaviour === "relight") {
    const x = P("lightX") * W, y = P("lightY") * H;
    g.handles.push({ id: "place", x, y, label: "lamp" });
    g.ring.push(x, y, P("reach") * Math.max(img.w, img.h));
  } else if (zone.behaviour === "smoke") {
    const cz = compiled(s, zone.id), smoke = stateOf(cz, "smoke"), placed = P("source") === 1;
    if (!placed && (!smoke || !cz?.mask.length)) return null;
    const m = smoke && cz?.mask.length
      ? smokeMouth(smoke, img, cz.mask, P("direction"), placed ? [P("srcX"), P("srcY")] : null)
      : { x: Math.round(P("srcX") * W), y: Math.round(P("srcY") * H) };
    g.handles.push({ id: "place", x: m.x, y: m.y, label: "smoke" });
    g.arrows.push(m.x, m.y, P("direction"));
  } else if (zone.behaviour === "particles") {
    const src = emitter(s, zone, t);
    if (!src) return null;
    const line = src.kind === 1;
    g.handles.push({ id: "place", x: src.ax, y: src.ay, label: line ? "start" : "particles" });
    if (line) {
      g.handles.push({ id: "end", x: src.bx, y: src.by, label: "end" });
      g.lines.push(src.ax, src.ay, src.bx, src.by);
    }
    g.arrows.push((src.ax + src.bx) / 2, (src.ay + src.by) / 2, P("direction"));
  } else if (zone.behaviour === "wander") {
    const a = (P("direction") * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
    const size = Math.max(img.w, img.h), long = Math.hypot(img.w, img.h);
    const line = (d: number) => {
      const x = W / 2 + d * ux, y = H / 2 + d * uy;
      g.lines.push(x + uy * long, y - ux * long, x - uy * long, y + ux * long);
    };
    const centre = (P("centre") - 0.5) * size, drift = P("drift") * size;
    line(centre);
    if (drift > 0) line(centre - drift), line(centre + drift);
    g.handles.push({ id: "centre", x: W / 2 + centre * ux, y: H / 2 + centre * uy, label: "centre", along: [ux, uy, P("centre") * size, (1 - P("centre")) * size] });
  } else if (zone.behaviour === "breathe") {
    const ax = compiled(s, zone.id)?.axis;
    if (!ax) return null;
    const bx = -ax.ay, by = ax.ax;
    const pt = (v: number) => [ax.ax * at0 + bx * v, ax.ay * at0 + by * v];
    const at0 = ax.tMin + P("pivot") * Math.max(1, ax.tMax - ax.tMin) - 0.5;
    const [x0, y0] = pt(ax.sMin - 2), [x1, y1] = pt(ax.sMax + 2);
    g.lines.push(x0, y0, x1, y1);
    const long = Math.max(1, ax.tMax - ax.tMin);
    g.handles.push({ id: "pivot", x: x1, y: y1, label: "stretch", along: [ax.ax, ax.ay, P("pivot") * long, (1 - P("pivot")) * long] });
  } else {
    const spot = spotOf(zone, img, zone.behaviour === "rays" ? compiled(s, zone.id) : undefined);
    if (!spot) return null;
    const { x0, y0, x1, y1 } = spot.box;
    g.handles.push({ id: "spot", x: spotPixel(P(spot.x), x0, x1), y: spotPixel(P(spot.y), y0, y1), label: spot.label, ...(spot.min < 0 ? { free: true } : {}) });
  }
  return g;
}

const share = (v: number, size: number) => Math.min(1, Math.max(0, v / Math.max(1, size - 1)));
const round = (v: number) => Math.round(v * 100) / 100;

/** A handle dragged to (x, y): keyed at frame `f` when the setting is, as the settings are. */
export function dragGuide(s: Session, handle: string, x: number, y: number, f: number) {
  const zone = zoneOf(s, s.zone), img = s.doc.image!;
  if (!zone) return;
  const def = getBehaviour(zone.behaviour), tag = `guide:${zone.id}:${handle}`;
  const P = (id: string) => param(zone.params, def, id);
  const put = (values: Record<string, number>) => {
    commit(s, tag);
    const tracks = zoneTracks(zone);
    const plain: Record<string, number> = {};
    for (const [k, v] of Object.entries(values)) {
      if (tracks[k]) putKey(s, zone.id, k, f, v, tag);
      else plain[k] = v;
    }
    change(s, zone.id, (z) => ({ ...z, params: { ...z.params, ...plain } }));
  };
  if (handle === "pivot") {
    const ax = compiled(s, zone.id)?.axis;
    if (ax) put({ pivot: round(Math.min(1, Math.max(0, (x * ax.ax + y * ax.ay + 0.5 - ax.tMin) / Math.max(1, ax.tMax - ax.tMin)))) });
    return;
  }
  if (handle === "spot") {
    const spot = spotOf(zone, img, zone.behaviour === "rays" ? compiled(s, zone.id) : undefined);
    if (spot) put({ [spot.x]: spotShare(spot, x, spot.box.x0, spot.box.x1), [spot.y]: spotShare(spot, y, spot.box.y0, spot.box.y1) });
    return;
  }
  if (handle === "centre") {
    const a = (P("direction") * Math.PI) / 180;
    const along = (x - (img.w - 1) / 2) * Math.cos(a) - (y - (img.h - 1) / 2) * Math.sin(a);
    put({ centre: round(Math.min(1, Math.max(0, 0.5 + along / Math.max(img.w, img.h)))) });
    return;
  }
  // Whole pixels for particles (a percent can miss one on a big canvas).
  const exact = zone.behaviour === "particles";
  const X = exact ? share(Math.round(x), img.w) : round(share(x, img.w)), Y = exact ? share(Math.round(y), img.h) : round(share(y, img.h));
  if (zone.behaviour === "relight") return put({ lightX: X, lightY: Y });
  if (zone.behaviour === "smoke") return put({ source: 1, srcX: X, srcY: Y });
  // Picking up one end places the other where it is now.
  const src = P("place") === 1 ? null : emitter(s, zone, f / frameCount(s.doc.settings));
  const now: Record<string, number> = src
    ? { place: 1, srcX: share(src.ax, img.w), srcY: share(src.ay, img.h), endX: share(src.bx, img.w), endY: share(src.by, img.h) } : {};
  put(handle === "end" ? { ...now, endX: X, endY: Y } : { ...now, srcX: X, srcY: Y });
}
