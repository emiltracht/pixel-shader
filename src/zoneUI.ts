import { LIGHT_MODES, param, type BehaviourDef, type ParamDef } from "./engine/behaviours";
import type { BehaviourId, Zone } from "./engine/types";
import { cycles } from "./engine/util";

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
export type GroupId = "main" | "direction" | "pieces" | "smoothing" | "more";
const GROUP_PARAMS: Partial<Record<GroupId, Set<string>>> = {
  // Where it goes, and how the wind behaves on the way.
  direction: new Set(["direction", "gusts", "spread"]),
  pieces: new Set(["split", "pieceSize", "variation", "stagger"]),
  // Both take the stiffness out: Wave rolls through each piece, Feather fades each step.
  smoothing: new Set(["wave", "waveFrom", "waveDir", "waveHold", "waveBand", "feather", "inbetween"]),
};
export const GROUP_ORDER: GroupId[] = ["main", "direction", "pieces", "smoothing", "more"];
/** Behaviours that light or recolour instead of moving pixels: their first group is the Effect. */
const EFFECT_ONLY = new Set<BehaviourId>(["shine", "sparkle", "glow", "shimmer", "cycle", ...LIGHT_MODES]);

export function groupOf(p: ParamDef, def: BehaviourDef): GroupId {
  // Which way it goes is never a fine detail: the dial gets its own group, near the top.
  if (p.id === "direction" && p.kind === "angle") return "direction";
  if (def.id === "rays" && ["layout", "sourceX", "sourceY", "opening", "variety"].includes(p.id)) return "direction";
  if (p.advanced) return "more";
  if (GROUP_PARAMS.smoothing!.has(p.id)) return "smoothing";
  // The direction's own group, named after it ("Wind", "Falls toward"…), when it has a dial.
  if (GROUP_PARAMS.direction!.has(p.id) && def.params.some((q) => q.id === "direction" && q.kind === "angle")) return "direction";
  // Variation, stagger… only make a Pieces group where there are pieces to split.
  if (GROUP_PARAMS.pieces!.has(p.id) && def.params.some((q) => q.id === "split")) return "pieces";
  return "main";
}

export function groupTitle(g: GroupId, def: BehaviourDef) {
  switch (g) {
    case "main":
      return EFFECT_ONLY.has(def.id) ? "Effect" : "Motion";
    case "direction":
      return def.params.find((p) => p.id === "direction")!.label;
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

/** Whether the zone draws in its own colour (rain and snow, and stars, aside: they pick shapes too). */
export const usesColour = (zone: Zone, def: BehaviourDef) =>
  (zone.behaviour === "particles" && (param(zone.params, def, "style") === 0 || param(zone.params, def, "colours") === 1)) || zone.behaviour === "glow" ||
  (zone.behaviour === "falling" && param(zone.params, def, "colours") === 1) ||
  (zone.behaviour === "drip" && param(zone.params, def, "colours") === 1) ||
  (zone.behaviour === "smoke" && param(zone.params, def, "colours") === 3) ||
  ((zone.behaviour === "shine" || zone.behaviour === "sparkle") && param(zone.params, def, "light") !== 1) ||
  (LIGHT_MODES.includes(zone.behaviour) && param(zone.params, def, "tint") === 1);
