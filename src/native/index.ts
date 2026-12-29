import { docToPixels, docToProject, isNewer, spriteToDoc, type SpriteHeader } from "../bridge/convert";
import { EFFECTS, defaultParams, getBehaviour, isWholeLayer, param, paramVisible, type ParamDef } from "../engine/behaviours";
import { BLEND_MODES, isBlendMode } from "../engine/blend";
import { isKeyed, keyable, zoneAt } from "../engine/keys";
import { stateOf } from "../engine/modes";
import { graphForMode, plugged } from "../engine/sockets";
import { frameCount, type BehaviourId, type Zone } from "../engine/types";
import { fxPlane } from "../fx";
import { hasMotion, indexLayers, isGroup, mergedParent, depthOf } from "../layers";
import { ALL_PRESETS, PRESETS } from "../presets";
import { compiledZones, renderComposite } from "../runtime";
import { defaultColour, dropMarks, effectOnly, handDrawn, isOverlay, nextZoneId, releaseOrphans, zoneName } from "../store";
import { GROUPS, GROUP_ORDER, atMost, formatValue, groupOf, groupTitle, canColour, colourSlots, wantsShapes, withColour, withoutColour } from "../zoneUI";
import { pixelsOf } from "./paint";
import { areaSize, change, commit, zoneOf, type Picked, type Session } from "./session";
import { clipTo, putKey, setClipTo } from "./tracks";
import { seen } from "./tree";

/**
 * The editor inside Aseprite: what its window (aseprite/pixel-shader/editor.lua)
 * asks of the engine. This file and everything it reaches is compiled to Lua
 * (scripts/lua/compile.mjs), so the extension plays the same modes as the web
 * app, and a sprite animated in one opens in the other.
 *
 * Areas are drawn on the window's own canvas (paint.ts), or taken from
 * Aseprite's selection.
 */

export { areaOf, redo, setLayer, undo, type Picked, type Session } from "./session";
export { addShape, beginStroke, brushOutline, cancelStroke, clearArea, dropShape, endStroke, grow, marks, outline, pickColour, pieces, setArea, setMarks, strokeColour, strokeHas, strokeLasso, strokePixels, strokeRect, strokeTo, tint, wand } from "./paint";
export { easeKey, moveKey, toggleKey, tracks } from "./tracks";
export { dragGuide, guides } from "./guides";
export { hit, layerAt, setEye, setMerged, thumbnail, tree } from "./tree";

/** Whether a sprite's saved animation needs a newer extension than this one. */
export const newer = (project: string) => isNewer(project);

export function open(head: SpriteHeader, blobs: Uint8Array[]): Session {
  const { doc, cels, notes } = spriteToDoc(head, blobs);
  return { doc, cels, version: 1, zone: doc.zones.at(-1)?.id ?? null, notes, past: [], future: [], eyes: {}, stroke: null, tag: "" };
}

/**
 * The sprite's art as it is now, under the zones as they are here: after
 * drawing on it, or before writing the animation.
 */
export function refresh(s: Session, head: SpriteHeader, blobs: Uint8Array[], project: string) {
  const was = s.doc;
  const { doc, cels } = spriteToDoc({ ...head, project }, blobs);
  s.cels = cels;
  s.doc = doc;
  if (s.zone !== null && !doc.zones.some((z) => z.id === s.zone)) s.zone = doc.zones.at(-1)?.id ?? null;
  s.version++;
  s.tag = "";
  // Undo steps hold masks as big as the canvas was, for the layers there were.
  if (doc.image!.w === was.image!.w && doc.image!.h === was.image!.h && [...s.past, ...s.future].every((t) => t.layer === doc.activeLayer || doc.others[t.layer])) return;
  s.past = [];
  s.future = [];
}

/** The animation as it's saved in the sprite. */
export const project = (s: Session) => docToProject(s.doc, s.cels);

// ---- what there is to pick from ---------------------------------------------

export interface ModeItem {
  id: BehaviourId;
  label: string;
  blurb: string;
  /** The built-in 10×10 icon, for a mode without a drawn one. */
  icon: string[];
  preset?: string;
  effect: boolean;
}

/** Modes and presets by group, in the web app's order. On art animated by hand, only effects. */
export function menu(s: Session): { label: string; items: ModeItem[] }[] {
  const hand = handDrawn(s.doc);
  const ok = (b: BehaviourId) => !hand || effectOnly(b);
  const modes = GROUPS.map((g) => ({
    label: g.label,
    items: g.ids.filter(ok).map((id) => ({ id, label: getBehaviour(id).label, blurb: getBehaviour(id).blurb, icon: getBehaviour(id).icon, effect: EFFECTS.has(id) })),
  }));
  const presets = PRESETS.map((g) => ({
    label: `Presets: ${g.label}`,
    items: g.items.filter((p) => ok(p.behaviour)).map((p) => ({
      id: p.behaviour, label: p.label, blurb: `${p.blurb} (${getBehaviour(p.behaviour).label})`, icon: getBehaviour(p.behaviour).icon, preset: p.id, effect: EFFECTS.has(p.behaviour),
    })),
  }));
  return [...modes, ...presets].filter((g) => g.items.length > 0);
}

/** Layers that can be animated, top first, as Aseprite lists them. */
export function layers(s: Session) {
  const by = indexLayers(s.doc.layers);
  return s.doc.layers
    .filter((l) => (!isGroup(l) || l.merged) && !mergedParent(by, l))
    .map((l) => {
      const d = l.id === s.doc.activeLayer ? s.doc : s.doc.others[l.id];
      return { id: l.id, name: l.name, depth: depthOf(by, l), active: l.id === s.doc.activeLayer, moving: !!d && hasMotion(d) };
    })
    .reverse();
}

// ---- zones --------------------------------------------------------------------

/** The zones of the active layer, front first. */
export function zones(s: Session) {
  return s.doc.zones.map((z) => ({ id: z.id, name: z.name, visible: z.visible, selected: z.id === s.zone, pixels: areaSize(s, z) })).reverse();
}

/** Null: none, to just watch. */
export function selectZone(s: Session, id: number | null) {
  s.zone = id;
  s.tag = "";
}

const presetOf = (id: string | undefined) => (id ? ALL_PRESETS.find((p) => p.id === id) : undefined);

/**
 * A new zone on the picked pixels; without any on everything the layer has
 * drawn, or with `empty` on nothing yet, to paint. Returns why not, or nothing.
 */
export function addZone(s: Session, behaviour: BehaviourId, presetId: string | undefined, picked: Picked | null, seed: number, empty = false): string | undefined {
  if (handDrawn(s.doc) && !effectOnly(behaviour)) return "This layer is animated by hand: it takes effects only.";
  const id = nextZoneId(s.doc.zones);
  if (id < 0) return "This layer has as many zones as it can hold.";
  const preset = presetOf(presetId);
  const zone: Zone = {
    id, name: zoneName(s.doc.zones, behaviour, preset?.label), behaviour, visible: true, seed,
    params: { ...defaultParams(behaviour), ...preset?.params },
    color: preset?.color ?? defaultColour(behaviour),
    ...(preset ? { preset: preset.id } : {}),
  };
  const blank = empty && !picked;
  const pixels = blank ? [] : pixelsOf(s, behaviour, picked);
  if (!blank && !pixels.length && !isWholeLayer(zone)) return picked ? "The selection is outside the canvas." : "This layer is empty.";
  commit(s);
  // Something picked is what it should cover, also for an effect that starts out covering the layer.
  if (picked && isWholeLayer(zone) && getBehaviour(behaviour).params.some((p) => p.id === "whole")) zone.params.whole = 0;
  if (pixels.length) {
    const map = fxPlane(s.doc.fx, id, s.doc.labels.length);
    for (const p of pixels) map[p] = id;
  }
  s.doc = { ...s.doc, zones: releaseOrphans([...s.doc.zones, zone]) };
  s.zone = id;
  s.version++;
  return undefined;
}

export function setMode(s: Session, id: number, behaviour: BehaviourId, presetId: string | undefined): string | undefined {
  const old = zoneOf(s, id);
  if (!old) return undefined;
  if (handDrawn(s.doc) && !effectOnly(behaviour)) return "This layer is animated by hand: it takes effects only.";
  commit(s);
  const preset = presetOf(presetId);
  const { labels, pieces } = s.doc;
  if (isOverlay(behaviour) && !isOverlay(old.behaviour)) {
    dropMarks(s.doc, id);
    const to = fxPlane(s.doc.fx, id, labels.length);
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] !== id) continue;
      labels[i] = 0;
      pieces[i] = 0;
      to[i] = id;
    }
  }
  const auto = old.name.startsWith(getBehaviour(old.behaviour).label) || ALL_PRESETS.some((p) => old.name.startsWith(p.label));
  change(s, id, (z) => ({
    ...z, behaviour, name: auto ? zoneName(s.doc.zones.filter((o) => o.id !== id), behaviour, preset?.label) : z.name, preset: preset?.id,
    params: { ...defaultParams(behaviour), ...preset?.params },
    keys: behaviour === z.behaviour ? z.keys : undefined,
    colors: behaviour === z.behaviour ? z.colors : undefined,
    graph: graphForMode(z.graph, z.behaviour, behaviour),
    opacity: isOverlay(behaviour) ? z.opacity : undefined,
    blend: isOverlay(behaviour) ? z.blend : undefined,
    color: preset?.color ?? (defaultColour(behaviour) !== defaultColour(z.behaviour) ? defaultColour(behaviour) : z.color),
  }));
  s.doc = { ...s.doc, zones: releaseOrphans(s.doc.zones) };
  s.version++;
  return undefined;
}

/** A copy of a zone's settings right above it, to paint where it should apply. Returns why not, or nothing. */
export function duplicate(s: Session, id: number, seed: number): string | undefined {
  const at = s.doc.zones.findIndex((z) => z.id === id), next = nextZoneId(s.doc.zones);
  if (at < 0) return undefined;
  if (next < 0) return "This layer has as many zones as it can hold.";
  commit(s);
  const src = s.doc.zones[at];
  const copy: Zone = { ...src, id: next, name: `${src.name} copy`, seed, tree: undefined, on: undefined };
  s.doc = { ...s.doc, zones: releaseOrphans([...s.doc.zones.slice(0, at + 1), copy, ...s.doc.zones.slice(at + 1)]) };
  s.zone = next;
  s.version++;
  return undefined;
}

export function deleteZone(s: Session, id: number) {
  if (!zoneOf(s, id)) return;
  commit(s);
  dropMarks(s.doc, id);
  const { labels, pieces, fx } = s.doc;
  for (let i = 0; i < labels.length; i++) if (labels[i] === id) labels[i] = pieces[i] = 0;
  delete fx[id];
  s.doc = { ...s.doc, zones: releaseOrphans(s.doc.zones.filter((z) => z.id !== id)) };
  s.zone = s.doc.zones.at(-1)?.id ?? null;
  s.version++;
}

/** Forward (1) or back (-1) in the drawing order. */
export function moveZone(s: Session, id: number, by: number) {
  const list = [...s.doc.zones];
  const i = list.findIndex((z) => z.id === id), j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return;
  commit(s);
  const z = list[i];
  list[i] = list[j];
  list[j] = z;
  s.doc = { ...s.doc, zones: releaseOrphans(list) };
}

export function setVisible(s: Session, id: number, visible: boolean) {
  commit(s);
  change(s, id, (z) => ({ ...z, visible }));
}

export function rename(s: Session, id: number, name: string) {
  commit(s, `name:${id}`);
  change(s, id, (z) => ({ ...z, name: name || getBehaviour(z.behaviour).label }));
}

/** New random pieces and timing. */
export function reroll(s: Session, id: number, seed: number) {
  commit(s);
  change(s, id, (z) => ({ ...z, seed }));
}

export function resetZone(s: Session, id: number) {
  commit(s);
  change(s, id, (z) => ({ ...z, params: { ...defaultParams(z.behaviour), ...presetOf(z.preset)?.params }, keys: undefined }));
}

/** Sets a setting; one with keys, at frame `f`. */
export function setParam(s: Session, id: number, key: string, value: number, f = 0) {
  const zone = zoneOf(s, id);
  if (!zone) return;
  if (key === "clip") return setClipTo(s, id, value === 1);
  if (isKeyed(zone, key)) return putKey(s, id, key, f, value, `param:${id}:${key}`);
  commit(s, `param:${id}:${key}`);
  change(s, id, (z) => ({ ...z, params: { ...z.params, [key]: value } }));
}

/** One of the zone's colours (see colourSlots); "" leaves it to be worked out. */
export function setColour(s: Session, id: number, slot: string, color: string) {
  commit(s, `colour:${id}:${slot}`);
  change(s, id, (z) => ({ ...z, ...(color ? withColour(z, slot, color) : withoutColour(z, slot)) }));
}

/** How strongly an effect shows (0 to 255), and how it mixes with what's below. */
export function setMix(s: Session, id: number, opacity: number, blend: string) {
  commit(s, `mix:${id}:${blend}`);
  change(s, id, (z) => ({ ...z, opacity: opacity >= 255 ? undefined : opacity, blend: blend === "normal" || !isBlendMode(blend) ? undefined : blend }));
}

export const blends = () => BLEND_MODES.map((b) => ({ id: b.id as string, label: b.label as string }));

// ---- settings ----------------------------------------------------------------------

/** One setting as a control: a slider counts whole steps, so it lands on the values the web app's does. */
export interface Control {
  id: string;
  label: string;
  hint: string;
  kind: "slider" | "select";
  value: number;
  text: string;
  /** Sliders: the position, 0..`steps`. */
  at: number;
  /** Where the mode or its preset starts out. */
  start: number;
  steps: number;
  options: { value: number; label: string }[];
  /** Played by nodes made in the web app: shown, not changed here. */
  locked: string;
  /** Keyframes: "no" (it can't have any), "" (none yet), "on", or "here" (one at the frame asked about). */
  keys: "no" | "" | "on" | "here";
}

const stepsOf = (p: ParamDef) => Math.max(1, Math.round((p.max - p.min) / p.step));
const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

export const valueAt = (p: ParamDef, at: number) => tidy(Math.min(p.max, p.min + at * p.step));

/** Whether a setting has a key at frame `f`. */
function keysOf(s: Session, zone: Zone, p: ParamDef, f: number): Control["keys"] {
  if (!keyable(p)) return "no";
  if (!isKeyed(zone, p.id)) return "";
  const n = frameCount(s.doc.settings);
  return zone.keys![p.id].some((k) => Math.min(n - 1, Math.round(k.t * n)) === f) ? "here" : "on";
}

/** The keyed settings of the selected zone as they are at frame `f`. */
export function keyed(s: Session, f: number) {
  const zone = zoneOf(s, s.zone);
  if (!zone?.keys) return [];
  const def = getBehaviour(zone.behaviour), now = zoneAt(zone, f / frameCount(s.doc.settings));
  return def.params.filter((p) => isKeyed(zone, p.id)).map((p) => {
    const v = param(now.params, def, p.id);
    return { id: p.id, at: Math.round((v - p.min) / p.step), text: formatValue(p, v, s.doc.settings.loopSeconds), keys: keysOf(s, zone, p, f) };
  });
}

/** The selected zone's settings by group, as the web app's inspector has them, at frame `f`. */
export function settings(s: Session, f = 0): { id: string; title: string; controls: Control[] }[] {
  const zone = zoneOf(s, s.zone);
  if (!zone) return [];
  const def = getBehaviour(zone.behaviour);
  const seconds = s.doc.settings.loopSeconds;
  const first: Record<string, number> = { ...defaultParams(zone.behaviour), ...presetOf(zone.preset)?.params };
  const now = zoneAt(zone, f / frameCount(s.doc.settings));
  const clip = clipTo(s, zone.id);
  const most = atMost(zone).params;
  const shown = def.params.filter((p) => (p.kind === "clip" ? !!clip : paramVisible(p, most, def)));
  return GROUP_ORDER.map((g) => {
    const list = shown.filter((p) => groupOf(p, def) === g);
    // How it's split comes before what the pieces then do.
    const ordered = [...list.filter((p) => p.id === "split"), ...list.filter((p) => p.id !== "split")];
    return {
      id: g as string,
      title: list.length ? groupTitle(g, def) : "",
      controls: ordered.map((p): Control => {
        if (p.kind === "clip") {
          return {
            id: p.id, label: "Clip to", hint: p.hint ?? "", value: clip!.on ? 1 : 0, text: "", kind: "select", at: 0, start: 0, steps: 1,
            options: [{ value: 0, label: "Off" }, { value: 1, label: clip!.name }], locked: "", keys: "no",
          };
        }
        const wired = !!zone.graph?.plugs[p.id] && plugged(zone, p.id);
        const value = param(now.params, def, p.id);
        return {
          id: p.id, label: p.label, hint: p.hint ?? "", value, text: formatValue(p, value, seconds),
          kind: p.kind === "select" ? "select" : "slider",
          at: Math.round((value - p.min) / p.step), start: Math.round(((first[p.id] ?? p.default) - p.min) / p.step), steps: stepsOf(p),
          options: (p.options ?? []).filter((o) => !o.showIf || paramVisible({ ...p, showIf: o.showIf }, most, def)).map((o) => ({ value: o.value, label: o.label })),
          locked: wired ? "nodes" : "", keys: wired ? "no" : keysOf(s, zone, p, f),
        };
      }),
    };
  }).filter((g) => g.controls.length > 0);
}

/** How a slider reads at step `at`. */
export function reads(s: Session, id: number, key: string, at: number): string {
  const zone = zoneOf(s, id);
  const p = zone && getBehaviour(zone.behaviour).params.find((q) => q.id === key);
  return p ? formatValue(p, valueAt(p, at), s.doc.settings.loopSeconds) : "";
}

/** A slider moved to step `at`: sets it, and returns how the value reads. */
export function slide(s: Session, id: number, key: string, at: number, f = 0): string {
  const zone = zoneOf(s, id);
  const p = zone && getBehaviour(zone.behaviour).params.find((q) => q.id === key);
  if (!p) return "";
  const v = valueAt(p, at);
  setParam(s, id, key, v, f);
  return formatValue(p, v, s.doc.settings.loopSeconds);
}

/** What the window shows about the selected zone, besides its settings. */
export function zoneInfo(s: Session) {
  const zone = zoneOf(s, s.zone);
  if (!zone) return null;
  const def = getBehaviour(zone.behaviour);
  return {
    id: zone.id, name: zone.name, visible: zone.visible, mode: zone.behaviour, preset: zone.preset ?? "", label: def.label, blurb: def.blurb, tip: def.tip, icon: def.icon,
    pixels: areaSize(s, zone), whole: isWholeLayer(zone),
    mix: isOverlay(zone.behaviour) ? { opacity: zone.opacity ?? 255, blend: (zone.blend ?? "normal") as string } : null,
    // Set to draw shapes picked from the art: those there are.
    shapes: wantsShapes(zone) ? (zone.stamps ?? []).map((t) => ({ w: t.w, h: t.h, data: Uint32Array.from(t.data, (c) => c >>> 0) })) : null,
    colours: colourSlots(zone), canColour: canColour(zone),
  };
}

// ---- the loop ------------------------------------------------------------------------

/** Longest loop the extension writes. */
const MAX_FRAMES = 2000;

export function loop(s: Session) {
  const { loopSeconds, fps } = s.doc.settings;
  return { seconds: loopSeconds, fps, frames: frameCount(s.doc.settings), fixed: !!s.doc.art, clip: !!s.doc.settings.clip };
}

export function setLoop(s: Session, seconds: number, fps: number) {
  // Art animated by hand keeps its own frames.
  if (s.doc.art || !Number.isFinite(seconds) || !Number.isFinite(fps)) return;
  const rate = Math.min(60, Math.max(1, Math.round(fps)));
  const length = Math.min(MAX_FRAMES / rate, Math.max(2 / rate, seconds));
  commit(s, "loop");
  s.doc = { ...s.doc, settings: { ...s.doc.settings, loopSeconds: length, fps: rate } };
}

/** Animate only the picked pixels, whatever the zones cover; null: the whole canvas. */
export function setClip(s: Session, picked: Picked | null) {
  commit(s);
  const { clip: _clip, ...rest } = s.doc.settings;
  if (!picked) {
    s.doc = { ...s.doc, settings: rest };
    return;
  }
  const clip = new Uint8Array(s.doc.labels.length);
  for (const p of pixelsOf(s, "leaves", picked)) clip[p] = 1;
  s.doc = { ...s.doc, settings: { ...rest, clip } };
}

/** What the selected zone found in the art, when it works from what's drawn there. */
export function found(s: Session): string {
  const zone = zoneOf(s, s.zone);
  if (!zone) return "";
  const kind = zone.behaviour;
  if ((kind !== "stars" && kind !== "rain" && kind !== "snow") || param(zone.params, getBehaviour(kind), "source") === 1) return "";
  if (!isWholeLayer(zone) && !areaSize(s, zone)) return "";
  const n = stateOf(compiledZones(s.doc, s.version, true).get(zone.id), kind)?.count ?? 0;
  const what = kind === "stars" ? "star" : kind === "rain" ? "drop" : "flake";
  return n ? `${n} ${what}${n === 1 ? "" : "s"} found` : `No ${what}s found here`;
}

/** What frames are drawn into, one after another. */
let canvas = new Uint32Array(0);

/**
 * Frame `f` of the loop as canvas pixels; `solo` plays only the selected zone, `original` none.
 * They're good until the next frame is drawn: into the same memory, as making
 * a new picture's worth each time takes longer than drawing many a mode.
 */
export function frame(s: Session, f: number, solo: boolean, original = false): Uint32Array {
  // (All read before anything is drawn: another zone can be selected while a frame is half done.)
  const { version, zone } = s, doc = seen(s);
  const { w, h } = doc.image!;
  if (canvas.length !== w * h) canvas = new Uint32Array(w * h);
  renderComposite(doc, version, f / frameCount(doc.settings), canvas, { sync: true, original, solo: solo ? zone : null });
  return canvas;
}

export const moving = (s: Session) => layers(s).some((l) => l.moving);

/** Everything to write into the sprite: what the web app sends, with the frames as plain pixels. */
export const result = (s: Session) => docToPixels(s.doc, s.version, s.cels);
