import { EFFECTS } from "../engine/behaviours";
import type { BehaviourId } from "../engine/types";
import { kindHex, type ModeKind } from "../theme";

/**
 * A zone's colour in the UI follows its kind, so the lists read at a glance:
 * motion green, effects purple, presets blue. (On the canvas each zone keeps
 * a colour of its own, so neighbouring masks stay apart: zoneColor.)
 */
export const zoneKind = (z: { behaviour: BehaviourId; preset?: string }): ModeKind =>
  z.preset ? "preset" : EFFECTS.has(z.behaviour) ? "fx" : "move";

export const kindColor = (z: { behaviour: BehaviourId; preset?: string }) => kindHex(zoneKind(z));
