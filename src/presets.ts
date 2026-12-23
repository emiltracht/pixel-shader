import type { BehaviourId } from "./engine/types";

/**
 * Ready-made idle animations: a behaviour plus settings that look right for
 * a common kind of object. Picking one creates a normal zone, so everything
 * stays adjustable afterwards.
 */
export interface Preset {
  id: string;
  label: string;
  blurb: string;
  behaviour: BehaviourId;
  params: Record<string, number>;
  /** Colour, for particle and shine presets. */
  color?: string;
}

export const PRESETS: { label: string; items: Preset[] }[] = [
  {
    label: "Creatures",
    items: [
      { id: "sleeping", label: "Sleeping animal", blurb: "Slow, deep breaths", behaviour: "breathe",
        params: { depth: 1, speed: 1, hold: 0.45, pivot: 0.35 } },
      { id: "idle-char", label: "Idle character", blurb: "Quick shallow breathing", behaviour: "breathe",
        params: { depth: 1, speed: 2, hold: 0.2, pivot: 0.5 } },
      { id: "slime", label: "Idle slime", blurb: "Wobbles in place", behaviour: "stretch",
        params: { strength: 1, speed: 2, shape: 1, volume: 0.8 } },
      { id: "hop", label: "Hopping slime", blurb: "Little hops with squash", behaviour: "bounce",
        params: { strength: 3, squash: 1, speed: 2, volume: 0.7 } },
      { id: "look", label: "Looking around", blurb: "Turns a little, then back", behaviour: "turn",
        params: { mode: 0, angle: 30, speed: 1, dwell: 0.6 } },
    ],
  },
  {
    label: "Objects",
    items: [
      { id: "embers", label: "Embers", blurb: "Glowing bits rise off a fire and fade", behaviour: "particles",
        params: { style: 1, source: 0, direction: 90, spread: 50, count: 18, speed: 2, travel: 20, fade: 0.5, gravity: -3, wobble: 1, drag: 0.3, pxSize: 2, shrink: 1, colours: 0 }, color: "#ffb36b" },
      { id: "sparks", label: "Sparks", blurb: "Bursts of sparks fly out and fall back", behaviour: "particles",
        params: { style: 1, source: 0, direction: 90, spread: 120, count: 30, speed: 2, travel: 16, fade: 0.4, gravity: 12, wobble: 0, drag: 0.5, bursts: 2, pxSize: 0, colours: 0, bounds: 1 }, color: "#fff3a8" },
      { id: "sign", label: "Hanging sign", blurb: "Creaks gently on its chain", behaviour: "rotate",
        params: { mode: 0, angle: 4, pivot: 1, speed: 1, dwell: 0.85 } },
      { id: "pendulum", label: "Pendulum", blurb: "Wide, steady swing", behaviour: "rotate",
        params: { mode: 0, angle: 20, pivot: 1, speed: 1, dwell: 0.9 } },
      { id: "flag", label: "Flag", blurb: "Ripples from the pole", behaviour: "wave",
        params: { strength: 1.5, waveLength: 20, speed: 2, direction: 0, pin: 1 } },
      { id: "windmill", label: "Windmill / fan", blurb: "Turns round its hub", behaviour: "rotate",
        params: { mode: 1, pivot: 0, speed: 1 } },
      { id: "coin", label: "Spinning coin", blurb: "Classic pickup spin", behaviour: "turn",
        params: { mode: 1, speed: 2, back: 0 } },
      { id: "crystal", label: "Floating crystal", blurb: "Hovers up and down", behaviour: "bob",
        params: { strength: 1, speed: 1, path: 0, direction: 90 } },
      { id: "heart", label: "Beating heart", blurb: "Two thumps, then rest", behaviour: "pulse",
        params: { strength: 1, speed: 2, beat: 1 } },
    ],
  },
  {
    label: "Environment",
    items: [
      { id: "tree", label: "Swaying tree", blurb: "Whole tree leans in the wind", behaviour: "lean",
        params: { strength: 1, speed: 1, stiffness: 1.6 } },
      { id: "breeze", label: "Breezy foliage", blurb: "Leaf clumps rustle", behaviour: "leaves",
        params: { strength: 1, speed: 2, gusts: 0.5 } },
      { id: "forest-rays", label: "Forest opening", blurb: "Thin, uneven shafts breathe through a gap", behaviour: "rays",
        params: { layout: 1, whole: 0, sourceX: 0.05, sourceY: 0.04, direction: 315, count: 3, width: 4, opening: 0.12, spread: 8, variety: 0.65, sway: 1, shimmer: 0.35, fade: 0.65, feather: 0.7 } },
      { id: "window-rays", label: "Window light", blurb: "A small opening casts soft parallel shafts", behaviour: "rays",
        params: { layout: 1, whole: 0, sourceX: 0.12, sourceY: 0.08, direction: 315, count: 3, width: 5, opening: 0.22, spread: 3, variety: 0.45, sway: 0, shimmer: 0.3, fade: 0.5, feather: 0.8 } },
      { id: "haze", label: "Heat haze", blurb: "Rows shimmer sideways", behaviour: "wave",
        params: { strength: 1, waveLength: 8, speed: 2, direction: 90 } },
      { id: "waterfall", label: "Waterfall", blurb: "Colours stream downward", behaviour: "shimmer",
        params: { intensity: 1, speed: 4, direction: 270, waveLength: 6 } },
      { id: "lava", label: "Lava flow", blurb: "Colours roll through the ramp", behaviour: "cycle",
        params: { ramp: 1, speed: 3, band: 3, direction: 0 } },
      { id: "neon", label: "Neon sign", blurb: "Colours loop, all together", behaviour: "cycle",
        params: { ramp: 0, speed: 6, band: 0 } },
      { id: "torch", label: "Torch", blurb: "Small lively flame", behaviour: "fire",
        params: { strength: 0.7, lick: 1, speed: 6, tongue: 1 } },
      { id: "candle", label: "Candle light", blurb: "Soft flicker", behaviour: "flicker",
        params: { intensity: 1, speed: 8, jitter: 0 } },
      { id: "twinkle", label: "Twinkling stars", blurb: "The stars you drew, twinkling", behaviour: "stars",
        params: { source: 0, twinkle: 0.7, speed: 2, sparkle: 0.2 } },
      { id: "starfield", label: "Starry sky", blurb: "Scatters stars, one shooting star", behaviour: "stars",
        params: { source: 1, count: 60, shape: 2, twinkle: 0.7, speed: 2, sparkle: 0.25, shooting: 1 }, color: "#f4f6ff" },
      { id: "snow", label: "Snowfall", blurb: "Flakes drift down", behaviour: "particles",
        params: { style: 0, motion: 1, count: 60, speed: 1, distance: 3, size: 0, glow: 0, blink: 0 }, color: "#ffffff" },
      { id: "fireflies", label: "Fireflies", blurb: "Glowing dots float and blink", behaviour: "particles",
        params: { style: 0, motion: 0, count: 18, speed: 1, distance: 5, size: 0, glow: 0.35, blink: 0.6 }, color: "#d9ff8c" },
      { id: "dust", label: "Dust motes", blurb: "Specks drift through the air and fade", behaviour: "particles",
        params: { style: 1, source: 2, direction: 20, spread: 90, count: 20, speed: 1, travel: 10, fade: 0.5, gravity: 0, wobble: 1.5, drag: 0, pxSize: 0, colours: 0 }, color: "#fff3a8" },
    ],
  },
  {
    label: "UI & items",
    items: [
      { id: "button-shine", label: "Button shine", blurb: "A glint sweeps across, then rests", behaviour: "shine",
        params: { mode: 0, light: 0, opacity: 1, speed: 1, pause: 0.6, direction: 0, slant: 35, width: 3, stripes: 1, area: 1 }, color: "#ffffff" },
      { id: "item-glint", label: "Item glint", blurb: "Quick thin flash over a sword or gem", behaviour: "shine",
        params: { mode: 0, light: 1, steps: 2, speed: 2, pause: 0.75, direction: 315, slant: 0, width: 1, stripes: 1, area: 0 } },
      { id: "marquee", label: "Marquee lights", blurb: "Lights chase round the frame", behaviour: "shine",
        params: { mode: 1, light: 0, opacity: 1, speed: 1, pause: 0, lights: 3, tail: 6, edges: 1 }, color: "#ffffff" },
      { id: "magic-glow", label: "Magic glow", blurb: "Soft glow comes and goes", behaviour: "shine",
        params: { mode: 2, light: 2, opacity: 1, speed: 1, pause: 0.4, area: 0, edges: 1 }, color: "#9fe8ff" },
      { id: "gem-sparkle", label: "Sparkling gem", blurb: "Twinkles pop up on the facets", behaviour: "sparkle",
        params: { where: 0, count: 3, size: 2, speed: 2, life: 0.35, rays: 1, light: 0, edges: 0 }, color: "#ffffff" },
      { id: "loot-sparkle", label: "Shiny loot", blurb: "Big slow sparkles round the edge", behaviour: "sparkle",
        params: { where: 2, count: 2, size: 3, speed: 1, life: 0.5, rays: 1, light: 0, edges: 1 }, color: "#fff3a8" },
      { id: "claim-glow", label: "Claim button", blurb: "A ring pulses out, then rests", behaviour: "glow",
        params: { mode: 0, reach: 4, rings: 1, thickness: 1, corners: 1, fade: 1, opacity: 0.9, speed: 1, pause: 0.4 }, color: "#fff3a8" },
      { id: "aura", label: "Item aura", blurb: "A soft halo breathes around it", behaviour: "glow",
        params: { mode: 1, reach: 3, corners: 0, fade: 1, opacity: 0.6, speed: 1, pause: 0 }, color: "#9fe8ff" },
      { id: "wavy-title", label: "Wavy title", blurb: "Letters bob in a rolling wave", behaviour: "letters",
        params: { motion: 0, strength: 1, speed: 1, spread: 0.08 } },
      { id: "hop-text", label: "Hopping label", blurb: "A hop runs along the text, then rests", behaviour: "letters",
        params: { motion: 1, strength: 2, speed: 1, spread: 0.15, pause: 0.5 } },
    ],
  },
];

export const ALL_PRESETS = PRESETS.flatMap((g) => g.items);
