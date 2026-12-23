import type { CompiledZone } from "./compile";
import type { BehaviourId, PixelImage, Zone } from "./types";
import { boilMode } from "./boil";
import { cycleMode } from "./cycle";
import { dripMode } from "./drip";
import { fallingMode } from "./falling";
import { glowMode } from "./glow";
import { lightMode, relightMode } from "./light";
import { lightsMode } from "./lights";
import { particlesMode } from "./particles";
import { precipMode } from "./precip";
import { shineMode } from "./shine";
import { smokeMode } from "./smoke";
import { sparkleMode } from "./sparkle";
import { starsMode } from "./stars";
import { wanderMode } from "./wander";

/**
 * A behaviour that works something out of its own when the zone compiles
 * and draws from it every frame. What `compile` returns is kept on the
 * compiled zone (`mode`) and handed back to `render`.
 */
export interface Mode<S> {
  /** Draws over every zone's pieces (pass 3) rather than in zone order with them (pass 2). */
  overlay: boolean;
  /** `tree`: the painted tree or ground (the K paint), when it's on. */
  compile(img: PixelImage, zone: Zone, c: CompiledZone, tree: Uint8Array | null): S | null;
  /** `t`: the zone's own moment; `soft`: the moment Feather draws it at (Light shafts' beams). */
  render(img: PixelImage, z: Zone, c: CompiledZone, s: S, t: number, out: Uint32Array, soft: number): void;
}

const MODES = {
  particles: particlesMode,
  falling: fallingMode,
  rain: precipMode,
  snow: precipMode,
  drip: dripMode,
  smoke: smokeMode,
  stars: starsMode,
  shine: shineMode,
  sparkle: sparkleMode,
  glow: glowMode,
  light: lightMode,
  relight: relightMode,
  wander: wanderMode,
  emit: lightsMode,
  lightning: lightsMode,
  shadows: lightsMode,
  caustics: lightsMode,
  rays: lightsMode,
  cycle: cycleMode,
  boil: boilMode,
} satisfies Partial<Record<BehaviourId, Mode<unknown>>>;

type ModeId = keyof typeof MODES;
type StateOf<K extends ModeId> = NonNullable<ReturnType<(typeof MODES)[K]["compile"]>>;
/** What a zone's behaviour worked out (see `Mode`), with the behaviour it is for. */
export type ModeState = { [K in ModeId]: { id: K; state: StateOf<K> } }[ModeId];

const table: Partial<Record<BehaviourId, Mode<unknown>>> = MODES;

export const hasMode = (b: BehaviourId) => b in table;
export const drawsOverlay = (b: BehaviourId) => table[b]?.overlay === true;

export function compileMode(img: PixelImage, zone: Zone, c: CompiledZone, tree: Uint8Array | null): ModeState | null {
  const state = table[zone.behaviour]?.compile(img, zone, c, tree);
  // Made by the entry for zone.behaviour, so it is that behaviour's state.
  return state ? ({ id: zone.behaviour, state } as ModeState) : null;
}

/** Draws the zone's mode, if it draws in this pass and was compiled for it. */
export function renderMode(overlay: boolean, img: PixelImage, z: Zone, c: CompiledZone, t: number, out: Uint32Array, soft: number) {
  const m = table[z.behaviour];
  if (m?.overlay === overlay && c.mode?.id === z.behaviour) m.render(img, z, c, c.mode.state, t, out, soft);
}

/** What `c` worked out for behaviour `id` (null when it was compiled for another). */
export function stateOf<K extends ModeId>(c: CompiledZone | undefined, id: K): StateOf<K> | null {
  return c?.mode?.id === id ? (c.mode.state as StateOf<K>) : null;
}
