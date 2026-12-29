import { EFFECTS, LIGHT_MODES, getBehaviour, param, type BehaviourDef, type ParamDef } from "./engine/behaviours";
import type { BehaviourId, Stamp, Zone } from "./engine/types";
import { zoneTracks } from "./engine/keys";
import { NIGHT, cycles, darkerShade, hexToPacked, mixColour, packedToHex } from "./engine/util";

/**
 * How modes and their settings are grouped and written out, shared by the
 * web editor (ZonesPanel, Inspector) and the editor inside Aseprite
 * (native/index.ts), so a setting is found and reads the same in both.
 */

export const GROUPS: { tab: "natural" | "classic"; label: string; ids: BehaviourId[] }[] = [
  { tab: "natural", label: "Nature", ids: ["leaves", "falling", "rain", "snow", "drip", "grass", "hanging", "wind", "water", "clouds"] },
  { tab: "natural", label: "Life", ids: ["breathe", "bob", "boil"] },
  { tab: "natural", label: "Light", ids: LIGHT_MODES },
  { tab: "natural", label: "Fire, smoke & sparkle", ids: ["fire", "smoke", "flicker", "shimmer", "cycle", "stars", "particles"] },
  { tab: "natural", label: "UI & items", ids: ["shine", "sparkle", "glow", "letters"] },
  { tab: "classic", label: "Stretch & squash", ids: ["stretch", "bounce", "pulse"] },
  { tab: "classic", label: "Turn & sway", ids: ["rotate", "lean", "turn", "wave"] },
  { tab: "classic", label: "Fade", ids: ["dissolve"] },
];

/**
 * The zone's settings, in groups that read the same in every behaviour.
 * Anything not claimed by another group belongs to the first one.
 */
export type GroupId = "main" | "direction" | "look" | "pieces" | "smoothing" | "more";
const GROUP_PARAMS: Partial<Record<GroupId, Set<string>>> = {
  // Where it goes, and how the wind behaves on the way.
  direction: new Set(["direction", "gusts", "spread"]),
  pieces: new Set(["split", "pieceSize", "variation", "stagger"]),
  // Both take the stiffness out: Wave rolls through each piece, Feather fades each step.
  smoothing: new Set(["wave", "waveFrom", "waveDir", "waveHold", "waveBand", "feather", "inbetween"]),
};
export const GROUP_ORDER: GroupId[] = ["main", "direction", "look", "pieces", "smoothing", "more"];
/** Behaviours that light or recolour instead of moving pixels: their first group is the Effect. */
const EFFECT_ONLY = new Set<BehaviourId>([...EFFECTS, "shimmer"]);

export function groupOf(p: ParamDef, def: BehaviourDef): GroupId {
  if (p.advanced) return "more";
  // Which way it goes is never a fine detail: the dial gets its own group, near the top.
  if (p.id === "direction" && p.kind === "angle") return "direction";
  if (def.id === "rays" && ["layout", "sourceX", "sourceY", "opening", "variety"].includes(p.id)) return "direction";
  if (GROUP_PARAMS.smoothing!.has(p.id)) return "smoothing";
  // The direction's own group, named after it ("Wind", "Falls toward"…), when it has a dial.
  if (GROUP_PARAMS.direction!.has(p.id) && def.params.some((q) => q.id === "direction" && q.kind === "angle")) return "direction";
  // Variation, stagger… only make a Pieces group where there are pieces to split.
  if (GROUP_PARAMS.pieces!.has(p.id) && def.params.some((q) => q.id === "split")) return "pieces";
  return p.group === "look" ? "look" : "main";
}

export function groupTitle(g: GroupId, def: BehaviourDef) {
  switch (g) {
    case "main":
      return EFFECT_ONLY.has(def.id) ? "Effect" : "Motion";
    case "direction":
      return def.params.find((p) => p.id === "direction" && !p.advanced)?.label ?? "Direction";
    case "look":
      return "Look";
    case "pieces":
      return "Pieces";
    case "smoothing":
      return "Smoothing";
    case "more":
      return "Fine-tune";
  }
}

export function formatValue(p: ParamDef, v: number, loopSeconds: number) {
  switch (p.format) {
    case "px":
      // A keyed value can sit just below 0: never show "-0".
      return `${(p.step >= 1 ? Math.round(v) : Math.round(v * 10) / 10) || 0} px`;
    case "cycles": {
      // What actually plays: the speed snapped to whole cycles of this loop.
      const n = cycles(v, loopSeconds);
      const period = loopSeconds / n;
      return `every ${period < 1 ? period.toFixed(2) : period.toFixed(1)}s`;
    }
    case "pct":
      // Fine steps show a decimal while small.
      return p.step < 0.01 && v < 0.1 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`;
    case "deg":
      return `${p.step >= 1 ? v.toFixed(0) : v.toFixed(1)}°`;
    case "steps":
      return `${v} step${v === 1 ? "" : "s"}`;
    case "rows":
      return `${v} ${p.id === "waveLength" ? "px" : v === 1 ? "row" : "rows"}`;
    default:
      return p.step >= 1 ? String(Math.round(v)) : v.toFixed(2);
  }
}

/**
 * The zone with each keyed setting as high as its keys take it: what the
 * choice of settings to show goes by, so one a keyed setting needs is there
 * whatever the playhead is on.
 */
export function atMost(zone: Zone): Zone {
  const tracks = zoneTracks(zone), ids = Object.keys(tracks);
  if (!ids.length) return zone;
  const params = { ...zone.params };
  for (const id of ids) params[id] = Math.max(...tracks[id].map((k) => k.v));
  return { ...zone, params };
}

// ---- shapes picked from the art ----------------------------------------------

/** How a mode takes shapes picked from the art: the setting that says so, and what to call one. Null when it doesn't. */
export function shapeSetting(zone: Zone): { param: string; value: number; also?: Record<string, number>; what: string } | null {
  switch (zone.behaviour) {
    case "stars": return { param: "shape", value: 3, also: { source: 1 }, what: "a star" };
    case "rain": return { param: "shape", value: 3, also: { source: 1 }, what: "a raindrop" };
    case "snow": return { param: "shape", value: 3, also: { source: 1 }, what: "a snowflake" };
    case "falling": return { param: "shape", value: 3, what: "a leaf or petal" };
    case "particles":
      return param(zone.params, getBehaviour("particles"), "style") === 1 ? { param: "pxSize", value: 4, what: "a small shape" } : { param: "size", value: 3, what: "a small shape" };
    default: return null;
  }
}

/** Whether it's set to draw picked shapes (none picked yet counts). */
export function wantsShapes(zone: Zone) {
  const s = shapeSetting(zone), def = getBehaviour(zone.behaviour);
  return !!s && param(zone.params, def, s.param) === s.value && Object.entries(s.also ?? {}).every(([id, v]) => param(zone.params, def, id) === v);
}
/** Whether what it draws are picked shapes, in their own colours. */
const drawsShapes = (zone: Zone) => wantsShapes(zone) && !!zone.stamps?.length;

/** The most shapes a zone keeps. */
const MAX_SHAPES = 6;
/** The zone with another shape picked, drawing its picked shapes. */
export function withShape(zone: Zone, stamp: Stamp): Pick<Zone, "stamps" | "params"> {
  const s = shapeSetting(zone);
  return { stamps: [...(zone.stamps ?? []), stamp].slice(-MAX_SHAPES), params: { ...zone.params, ...(s ? { ...s.also, [s.param]: s.value } : {}) } };
}
/** The zone without its shape `k`; with none left, back to its built-in ones. */
export function withoutShape(zone: Zone, k: number): Pick<Zone, "stamps" | "params"> {
  const stamps = (zone.stamps ?? []).filter((_, i) => i !== k);
  const s = shapeSetting(zone);
  if (stamps.length || !s) return { stamps, params: zone.params };
  return { stamps, params: { ...zone.params, [s.param]: getBehaviour(zone.behaviour).params.find((p) => p.id === s.param)?.default ?? 0 } };
}

// ---- colours -------------------------------------------------------------------

/** The settings that make a zone draw in a colour of its own. Null: as it's set, it has no use for one. */
function pickSettings(set: Zone): Record<string, number> | null {
  const zone = atMost(set);
  const def = getBehaviour(zone.behaviour);
  const P = (id: string) => param(zone.params, def, id);
  if (drawsShapes(zone)) return null;
  switch (zone.behaviour) {
    case "rain": case "snow": return P("source") === 1 ? { colours: 2 } : null;
    case "stars": return P("source") === 1 ? {} : null;
    case "falling": case "drip": case "fire": return { colours: 1 };
    case "smoke": return { colours: 3 };
    case "water": return P("glints") > 0 ? { glintColours: 1 } : null;
    case "shine": case "sparkle": return P("light") === 1 ? { light: 0 } : {};
    case "glow": return {};
    case "particles": return P("style") === 1 ? { colours: 1 } : {};
    case "dissolve": return P("pattern") === 3 ? { glow: 2 } : null;
    default: return LIGHT_MODES.includes(zone.behaviour) ? { tint: 1 } : null;
  }
}

/** Whether the zone can be given a colour, as it's set. */
export const canColour = (zone: Zone) => pickSettings(zone) !== null;

/** Whether the zone draws in its own colour now. */
export function usesColour(zone: Zone) {
  const to = pickSettings(zone), def = getBehaviour(zone.behaviour);
  return !!to && Object.entries(to).every(([id, v]) => param(zone.params, def, id) === v);
}

/** One colour a zone draws in: `main` is Zone.color, the others are in Zone.colors. */
export interface ColourSlot {
  id: string;
  label: string;
  /** What shows now; "" when it's taken from the art. */
  hex: string;
  /** Picked, not worked out from the others. */
  set: boolean;
}

const MAIN_LABEL: Partial<Record<BehaviourId, string>> = { fire: "Core", water: "Glints", shadows: "Shadow", dissolve: "Glow" };

/** The colours a zone draws in, as it's set, the main one first. */
export function colourSlots(set: Zone): ColourSlot[] {
  const zone = atMost(set);
  const def = getBehaviour(zone.behaviour);
  const P = (id: string) => param(zone.params, def, id);
  const out: ColourSlot[] = [];
  const more = (id: string, label: string, auto: string) => out.push({ id, label, hex: zone.colors?.[id] ?? auto, set: !!zone.colors?.[id] });
  const main = usesColour(zone), own = hexToPacked(zone.color);
  const far = (zone.behaviour === "rain" || zone.behaviour === "snow") && P("depth") > 0 && P("layers") > 1;
  if (main) out.push({ id: "main", label: far ? "Near" : MAIN_LABEL[zone.behaviour] ?? (LIGHT_MODES.includes(zone.behaviour) ? "Light" : "Colour"), hex: zone.color, set: true });
  /** A few colours, one after another: those picked, and the next to pick. */
  const few = () => {
    const ids = ["c2", "c3", "c4"], next = ids.find((id) => !zone.colors?.[id]);
    ids.forEach((id, k) => {
      if (zone.colors?.[id] || id === next) more(id, `Colour ${k + 2}`, "");
    });
  };
  switch (zone.behaviour) {
    case "rain": case "snow":
      if (main && far) more("far", "Far", P("shaded") === 1 ? packedToHex(darkerShade(own)) : zone.color);
      break;
    case "falling":
      if (main) few();
      break;
    case "stars":
      if (main && P("colours") === 2) few();
      break;
    case "fire":
      if (main) {
        const edge = zone.colors?.edge ? hexToPacked(zone.colors.edge) : darkerShade(own, 3);
        more("middle", "Middle", packedToHex(mixColour(edge, own, 0.55)));
        more("edge", "Tips", packedToHex(edge));
      }
      break;
    case "smoke":
      if (main) more("shadow", "Shadow", "");
      break;
    case "glow":
      more("outer", "Outer", zone.color);
      break;
    case "particles":
      if (main && P("style") === 1) more("end", "Fades to", zone.color);
      break;
    case "rays":
      if (P("motes") > 0) more("motes", "Motes", "");
      break;
    case "light": case "relight": case "emit": case "wander":
      if (P("shadowTint") > 0 && (zone.behaviour === "light" || P("darkness") > 0)) more("shadow", "Shadows", NIGHT);
      break;
  }
  return out;
}

/** The zone with colour `slot` picked, drawing in it. */
export function withColour(zone: Zone, slot: string, hex: string): Partial<Zone> {
  if (slot !== "main") return { colors: { ...zone.colors, [slot]: hex } };
  const to = pickSettings(zone);
  return { color: hex, ...(to && !usesColour(zone) ? { params: { ...zone.params, ...to } } : {}) };
}
/** The zone with colour `slot` worked out again. */
export function withoutColour(zone: Zone, slot: string): Partial<Zone> {
  const { [slot]: _, ...rest } = zone.colors ?? {};
  return { colors: rest };
}
