import type { BlendMode } from "./blend";
import type { SceneSignal, ZoneGraph } from "./sockets";
// Core engine types. The engine is plain TypeScript with no DOM access so it
// can run identically in the live preview, the exporter and the node tests.

/** An RGBA image stored as packed little-endian 0xAABBGGRR words. */
export interface PixelImage {
  w: number;
  h: number;
  data: Uint32Array;
}

export type BehaviourId =
  | "leaves"
  | "grass"
  | "hanging"
  | "wind"
  | "breathe"
  | "bob"
  | "water"
  | "clouds"
  | "flicker"
  | "fire"
  | "smoke"
  | "shimmer"
  | "shine"
  | "sparkle"
  | "glow"
  | "light"
  | "relight"
  | "wander"
  | "emit"
  | "lightning"
  | "shadows"
  | "caustics"
  | "rays"
  | "letters"
  | "cycle"
  | "boil"
  | "particles"
  | "falling"
  | "rain"
  | "snow"
  | "drip"
  | "stars"
  | "wave"
  | "stretch"
  | "rotate"
  | "lean"
  | "pulse"
  | "turn"
  | "bounce"
  | "dissolve";

/** How a keyframe eases toward the next one. See keys.ts. */
export type Ease = "smooth" | "linear" | "in" | "out" | "hold";

/** A keyframe: a setting's value at a point of the loop (0..1). */
export interface Key {
  t: number;
  v: number;
  /** The way out of this key, toward the next. Smooth when left out. */
  ease?: Ease;
}

/**
 * A zone is a painted region of the image plus the behaviour that animates it.
 * Which pixels belong to a zone lives in the shared label map (one zone id per
 * pixel), so zones never overlap. A zone stacked on another (`on`) is the
 * exception: its pixels count for the zone below too, which carries it along.
 */
export interface Zone {
  /** 1..255, the value written into the label map. */
  id: number;
  name: string;
  behaviour: BehaviourId;
  visible: boolean;
  /** Random seed for piece splitting and per-piece variation ("Reroll"). */
  seed: number;
  params: Record<string, number>;
  /** Particle / star colour as #rrggbb. */
  color: string;
  /** More colours a mode can use besides that one, by what they're for (see colourSlots in zoneUI.ts). Absent: worked out from it or the art. */
  colors?: Record<string, string>;
  /** The preset it was made from, if any (only for its colour and tag in the UI). */
  preset?: string;
  /** Stars: shapes picked from the art to scatter. */
  stamps?: Stamp[];
  /** Falling leaves: image pixels painted as the tree, where leaves let go; rain and snow: as the ground they land on (sorted). */
  tree?: number[];
  /**
   * The zone this one is stacked on: this one animates first, then that one
   * moves the result, so both play. See `stackBases` for when it holds.
   */
  on?: number;
  /**
   * Keyframed settings: param id → keys over the loop (sorted). An empty
   * list un-keys a setting the behaviour keys by default. See keys.ts.
   */
  keys?: Record<string, Key[]>;
  /**
   * Nodes plugged into the zone's sockets (see sockets.ts): a setting, its
   * Timing, Reach, Time, or a part of its mode's motion. Absent: the mode
   * plays its built-in way.
   */
  graph?: ZoneGraph;
  /** Effects: how strongly what it draws shows over the picture, 0..255 (absent: 255). */
  opacity?: number;
  /** Effects: how what it draws mixes with the picture (absent: normal). */
  blend?: BlendMode;
}

/** A small picture picked from the art (packed colours, 0 = empty). */
export interface Stamp {
  w: number;
  h: number;
  data: number[];
}

export interface SceneSettings {
  /** Length of one seamless loop, in seconds. */
  loopSeconds: number;
  /** Export (and preview) frame rate. */
  fps: number;
  /**
   * Only these pixels animate (1 per canvas pixel, 1 = may change), e.g. the
   * selection in Aseprite; everything else shows the art as it is. Absent:
   * the whole canvas.
   */
  clip?: Uint8Array;
  /** Signals the whole scene shares (Scene wind), plugged into zones' sockets. */
  signals?: SceneSignal[];
}

export function frameCount(s: SceneSettings) {
  return Math.max(2, Math.round(s.loopSeconds * s.fps));
}
