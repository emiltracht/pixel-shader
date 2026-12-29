import type { BehaviourId } from "./types";

/**
 * How a parameter value is displayed:
 * - px: pixel distance
 * - cycles: a speed (cycles per SPEED_REF seconds), shown as its period
 * - pct: 0..1 shown as a percentage
 * - num: plain number
 */
export type ParamFormat = "px" | "cycles" | "pct" | "num" | "steps" | "rows" | "deg";

/**
 * What a setting is about, for laying out a panel. `what`: what there is and
 * where (source, count, layers); `motion`: how it moves; `timing`: how often
 * and when; `look`: shapes, sizes and colours; `pieces`: how the area is cut
 * up; `smoothing`: Wave and Feather.
 */
export type ParamGroup = "what" | "motion" | "timing" | "look" | "pieces" | "smoothing";

export interface ParamDef {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  /** clip: the "Clip to zone below" switch, which names the zone it clips onto. */
  kind?: "slider" | "angle" | "select" | "clip";
  /** An option with `showIf` is only offered when that holds. */
  options?: { value: number; label: string; showIf?: Condition | Condition[] }[];
  format?: ParamFormat;
  /** Lives under the "More" fold in the inspector. */
  advanced?: boolean;
  /** Filled in for every setting (see GROUP). */
  group?: ParamGroup;
  /** No longer offered: shown only in zones where it isn't at its default (older files). */
  retired?: boolean;
  /** Changing it requires re-splitting the zone into pieces. */
  structural?: boolean;
  hint?: string;
  /** Only shown when another param has one of these values (all, if several). */
  showIf?: Condition | Condition[];
  /** Slider curve: the value at the slider's halfway point, for finer control at the low end. */
  mid?: number;
}

/** A param having one of `values`, or being greater than `above`; or else any of `or` holding. */
export interface Condition {
  param: string;
  values?: number[];
  above?: number;
  or?: Condition[];
}

export interface BehaviourDef {
  id: BehaviourId;
  label: string;
  /** One line, shown on the picker card. */
  blurb: string;
  /** Painting guidance shown while the zone is empty. */
  tip: string;
  /** 10×10 pixel icon, '#' = filled. */
  icon: string[];
  params: ParamDef[];
}

// ---------------------------------------------------------------------------
// Shared parameter builders. Directions use screen-friendly math angles:
// 0° = right, 90° = up.
// ---------------------------------------------------------------------------

const strength = (label: string, def: number, max = 4, hint?: string): ParamDef => ({
  id: "strength", label, min: 0.5, max, step: 0.1, default: def, format: "px",
  hint: hint ?? "How far pieces travel. Motion is snapped to whole pixels, so 1–2 px reads as calm.",
});
const speed = (def: number, max = 8, label = "Speed"): ParamDef => ({
  id: "speed", label, min: 1, max, step: 1, default: def, format: "cycles",
  hint: "How often it repeats. Changing the loop length keeps this pace; it is only nudged so whole cycles fit and the loop stays seamless.",
});
const direction = (label: string, def: number): ParamDef => ({
  id: "direction", label, min: 0, max: 360, step: 1, default: def, kind: "angle", format: "deg",
});
const variation = (def: number): ParamDef => ({
  id: "variation", label: "Variation", min: 0, max: 1, step: 0.01, default: def, format: "pct",
  hint: "Each piece gets its own timing, reach and angle. 0 = all in lockstep.",
});
const gusts = (def: number): ParamDef => ({
  id: "gusts", label: "Gusts", min: 0, max: 1, step: 0.01, default: def, format: "pct",
  hint: "Wind swells and calms over the loop, so pieces sometimes rest.",
});
const spread = (def: number): ParamDef => ({
  id: "spread", label: "Spread", min: 0, max: 1, step: 0.01, default: def, format: "pct",
  hint: "How much the motion rolls across the zone in the wind direction.",
});
const pieceSize = (label: string, def: number, min = 3, max = 40): ParamDef => ({
  id: "pieceSize", label, min, max, step: 1, default: def, format: "px", structural: true,
  hint: "Target size of the pieces the zone is split into. Splits follow dark outlines.",
  showIf: { param: "split", values: [0] },
});
/**
 * Grass: how long the blades are. Each blade finds every blade in the art;
 * Auto measures their length and cuts tufts that long.
 */
const blades: ParamDef[] = [
  {
    id: "blades", label: "Blades", min: 0, max: 2, step: 1, default: 2, kind: "select", structural: true,
    options: [
      { value: 2, label: "Each blade" },
      { value: 0, label: "Auto length" },
      { value: 1, label: "Set length" },
    ],
    hint: "Each blade: finds every blade in the art, root to tip, also where blades cross, and bends each from its root as one piece, the tip swinging most; the dark ground between them stays put. Auto length cuts the zone into tufts as long as the blades. Set length if Auto gets it wrong.",
  },
  {
    id: "bladeLength", label: "Length", min: 3, max: 120, step: 1, default: 24, format: "px", structural: true,
    showIf: { param: "blades", values: [1] },
    hint: "About how tall one blade is, from root to tip.",
  },
];
const split: ParamDef = {
  id: "split", label: "Split", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
  options: [{ value: 0, label: "Auto" }, { value: 1, label: "Manual" }],
  hint: "Auto cuts the zone into pieces along the art's outlines: best for big fields of grass or foliage. Manual: draw a stroke across each piece yourself, e.g. one across each of five big leaf clumps; the rest joins the nearest piece along the outlines. Until you mark one, it splits automatically.",
};
/**
 * Whole-object behaviours can opt into pieces: Off (default) moves the zone
 * as one object; Auto/Manual split it so each piece moves on its own.
 */
const objectSplit: ParamDef[] = [
  {
    id: "split", label: "Split", min: 0, max: 2, step: 1, default: 0, kind: "select", structural: true,
    options: [{ value: 0, label: "Off" }, { value: 2, label: "Auto" }, { value: 1, label: "Manual" }],
    hint: "Off moves the whole zone as one object. Auto makes every separate object in the zone (a row of trees, several flags, a group of slimes) move on its own, a little differently. Manual: draw a stroke across each piece yourself, e.g. when the objects touch; the rest joins the nearest piece along the outlines. Until you mark one, it splits automatically.",
  },
  {
    id: "variation", label: "Variation", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
    showIf: { param: "split", values: [1, 2] },
    hint: "How differently the pieces move: each gets its own timing and a slightly different size of motion.",
  },
  {
    id: "stagger", label: "Stagger", min: 0, max: 1, step: 0.01, default: 0, format: "pct",
    showIf: { param: "split", values: [1, 2] },
    hint: "The motion rolls across the pieces from left to right, like a breeze moving along a row.",
  },
];

/** Particles: settings of one style. */
const EMITTER: Condition = { param: "style", values: [1] };
const FIREFLIES: Condition = { param: "style", values: [0] };

/**
 * Wave: the motion rolls through each piece instead of moving it rigidly.
 * `dir` is where the wave travels by default. `outward` starts it in the
 * middle of each piece by default, `also` are extra conditions for showing
 * it at all, and `rows` is for pieces that are single rows (water), where it
 * can only run along them.
 *
 * `effect` is for behaviours that change colours or draw light instead of
 * moving pieces (shine, glow, palette cycle…): the effect reaches each slice
 * of the area a little later, so it rolls through instead of happening all
 * at once. There is nothing to hold still, so "Wave start" is left out.
 *
 * EVERY behaviour gets these params (scripts/test-engine.ts checks it and
 * that turning the wave up actually changes the result).
 */
const wave = (dir: number, opt: { outward?: boolean; also?: Condition[]; rows?: boolean; effect?: boolean; stem?: "bottom" | "top" } = {}): ParamDef[] => {
  const also = opt.also ?? [];
  const on: Condition[] = [{ param: "wave", above: 0 }, ...also];
  const amount: ParamDef = {
    id: "wave", label: "Wave", min: 0, max: 1, step: 0.01, default: 0, format: "pct", showIf: also,
    hint: "Lets the motion roll through each piece instead of moving it as one stiff block: the piece is cut into thin slices and each follows the one before a little later. 0 keeps pieces rigid; 100% fits one whole wave into a piece.",
  };
  const slice: ParamDef = {
    id: "waveBand", label: "Slice size", min: 1, max: 12, step: 1, default: 3, format: "px", showIf: on,
    hint: "Thickness of the slices that move together. Small is smooth, large looks chunkier and more hand-cut. The cuts stay where they are.",
  };
  if (opt.effect) {
    amount.hint = "Lets the effect roll through the area instead of happening everywhere at once: the area is cut into thin slices and each gets it a little later than the one before. 0 = all together; 100% spreads it over one whole cycle.";
  }
  if (opt.rows) {
    return [{ ...amount, hint: "Lets the ripple roll along each row instead of sliding the row as one stiff strip: it's cut into short runs and each follows the one before a little later." }, slice];
  }
  return [
    amount,
    {
      id: "waveFrom", label: "Wave runs", min: 0, max: opt.stem ? 2 : 1, step: 1, default: opt.stem ? 2 : opt.outward ? 1 : 0, kind: "select", showIf: on,
      options: [
        { value: 0, label: "Across" }, { value: 1, label: "Outward" },
        ...(opt.stem ? [{ value: 2, label: "Along the stem" }] : []),
      ],
      hint: "Across: the wave travels through each piece in one direction, e.g. from a leaf's stem to its tip. Outward: it starts deep inside each piece and reaches its edge last." +
        (opt.stem ? ` Along the stem: it follows each connected shape from its ${opt.stem} to its tips, around every bend, so a whole plant moves as one living thing; 100% is one wave from root to tips.` : ""),
    },
    {
      id: "waveDir", label: "Wave dir", min: 0, max: 360, step: 1, default: dir, kind: "angle", format: "deg",
      showIf: [...on, { param: "waveFrom", values: [0] }],
      hint: "Where the wave travels. The side it comes from moves first. Along the motion, a piece squeezes and stretches; across it, the piece wobbles like a flag.",
    },
    ...(opt.effect ? [] : [{
      id: "waveHold", label: "Wave start", min: 0, max: 1, step: 1, default: 0, kind: "select" as const, showIf: on,
      options: [{ value: 0, label: "Moves" }, { value: 1, label: "Held still" }],
      hint: "Held still: where the wave starts stays put and the motion grows from there, like a leaf attached at its stem.",
    }]),
    slice,
  ];
};

/**
 * Feather: each whole-pixel step fades over a few frames instead of
 * snapping, the pixels that change passing through a colour in between, like
 * an edge sliding across a pixel. Offered by every behaviour that moves
 * pixels (render.ts `renderFrame`; Breathe fades each column itself).
 */
const feather = (def: number): ParamDef[] => [
  {
    id: "feather", label: "Feather", min: 0, max: 1, step: 0.01, default: def, format: "pct",
    hint: "Fades each pixel step over a few frames: the pixels that change pass through a colour in between, like an edge sliding across a pixel. 0 snaps.",
  },
  {
    id: "inbetween", label: "Tweening", min: 0, max: 1, step: 1, default: 0, kind: "select",
    showIf: { param: "feather", above: 0 },
    options: [{ value: 0, label: "Art colours" }, { value: 1, label: "Blend" }],
    hint: "Art colours: the nearest colour the art already has. Blend: mixes new colours, smoother but outside your palette.",
  },
];

const gapParam = (def: number): ParamDef => ({
  id: "gap", label: "Gap fill", min: 0, max: 3, step: 1, default: def, kind: "select", advanced: true,
  options: [
    { value: 0, label: "Original" },
    { value: 3, label: "Fill" },
    { value: 1, label: "Shadow" },
    { value: 2, label: "Clear" },
  ],
  hint: "What shows where the art moved away. Original leaves the untouched art behind (like copy/paste in Aseprite). Fill extends the surrounding colours inward, best when a whole object shrinks or turns. Shadow darkens, Clear makes it transparent. On a layer with transparency this applies inside the art only: along its edge the art moves freely and the layer below shows.",
});
const gap = gapParam(0);
/** Whole-object transforms uncover their surroundings, so they fill by default. */
const gapFill = gapParam(3);

const delay: ParamDef = {
  id: "delay", label: "Delay", min: 0, max: 1, step: 0.01, default: 0, format: "pct", advanced: true,
  hint: "Shifts this zone's timing, e.g. a head that follows the body.",
};
const dwell: ParamDef = {
  id: "dwell", label: "Ease", min: 0.4, max: 2.5, step: 0.05, default: 1, format: "num", advanced: true,
  hint: "Below 1 lingers at the ends of the motion, above 1 lingers at rest.",
};

/**
 * For colours you pick: plain, or with darker shades of them where the
 * built-in colours have some (dim tips, layers further back). Files from
 * before it had them plain.
 */
const shaded = (hint: string, showIf: Condition | Condition[]): ParamDef => ({
  id: "shaded", label: "Shading", min: 0, max: 1, step: 1, default: 1, kind: "select", showIf,
  options: [{ value: 1, label: "Shaded" }, { value: 0, label: "Flat" }], hint,
});

const appliesTo: ParamDef = {
  id: "whole", label: "Applies to", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
  options: [{ value: 0, label: "Painted area" }, { value: 1, label: "Whole layer" }],
  hint: "Whole layer: the effect covers everything on this layer, nothing to paint. Handy for a button or item on its own layer with several effects on it (a shine, sparkles and a glow). Painted effects can overlap too: painting one over another takes nothing from it.",
};

/**
 * Clipping, as in Photoshop: a light effect clipped to the zone below it
 * only lights what that zone draws in each frame, e.g. a Relight lamp that
 * lights the falling snow but leaves the painted night scene as it is.
 * Several effects in a row above one zone all clip to it.
 */
const clip: ParamDef = {
  id: "clip", label: "Clip to zone below", min: 0, max: 1, step: 1, default: 0, kind: "clip", structural: true,
  hint: "Only lights what the zone right below this one draws: the falling snow, rain, drips, leaves, particles, smoke or stars, not the art behind them. Stack several above the same zone, e.g. one Relight per lantern.",
};
const unclipped: Condition = { param: "clip", values: [0] };

/** Rain and snow share one engine (precip.ts) and most of their settings. */
function precipParams(kind: "rain" | "snow"): ParamDef[] {
  const rain = kind === "rain";
  const what = rain ? "drops" : "flakes";
  const scatter: Condition = { param: "source", values: [1] };
  const builtIn: Condition = { param: "shape", values: [0, 1, 2] };
  const streaks: Condition = { param: "shape", values: [0] };
  const layered: Condition = { param: "depth", above: 0 };
  const lands: Condition[] = [{ param: "source", values: [0, 1] }, { param: "land", values: [1, 2] }];
  return [
    {
      id: "source", label: rain ? "Rain" : "Snow", min: 0, max: 2, step: 1, default: 1, kind: "select", structural: true,
      options: [{ value: 1, label: "Scatter" }, { value: 0, label: "From the art" }, { value: 2, label: "Whole layer" }],
      hint: `Scatter: new ${what} fall through the painted area. From the art: the ${what} you drew in the painted area are found and fall from where they are. Whole layer: for a layer that holds only ${rain ? "rain" : "snow"}; every shape on it falls across the canvas in its own colours.`,
    },
    { id: "sensitivity", label: "Sensitivity", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", structural: true, advanced: true,
      showIf: { param: "source", values: [0] },
      hint: `How much brighter than the sky around it a speck must be to count as one of your ${what}. Raise it to catch faint ones.` },
    { id: "maxSize", label: "Max size", min: 1, max: 60, step: 1, default: rain ? 16 : 12, format: "px", structural: true, advanced: true,
      showIf: { param: "source", values: [0] },
      hint: "Bright shapes with more pixels than this stay put: the moon, clouds, lit windows." },
    {
      id: "shape", label: "Shapes", min: 0, max: 3, step: 1, default: 0, kind: "select", showIf: scatter,
      options: rain
        ? [{ value: 0, label: "Streaks" }, { value: 1, label: "Drizzle" }, { value: 2, label: "Teardrop" }, { value: 3, label: "Picked" }]
        : [{ value: 0, label: "Dots" }, { value: 1, label: "Flakes" }, { value: 2, label: "Mixed" }, { value: 3, label: "Picked" }],
      hint: rain
        ? "Streaks: lines along the fall direction. Drizzle: fine specks. Teardrop: a round drop with a thin tail. Picked: drops you pick from your art, in their own colours."
        : "Dots: single pixels. Flakes: crystals of the Flake size in front, smaller ones further back, with softer edges. Mixed: plus-shapes and squares in front, dots behind. Picked: shapes you pick from your art, in their own colours.",
    },
    ...(rain ? [] : [
      { id: "flakeSize", label: "Flake size", min: 3, max: 7, step: 1, default: 5, format: "px",
        showIf: [scatter, { param: "shape", values: [1] }],
        hint: "How big the front flakes are: 3 px diamonds and crosses up to a 7 px crystal (6 mixes the 5 and 7 px ones). Each layer further back is a size smaller, down to dim specks." } satisfies ParamDef,
    ]),
    ...(rain ? [
      { id: "length", label: "Length", min: 1, max: 24, step: 1, default: 6, format: "px", showIf: [scatter, { param: "shape", values: [0, 2] }],
        hint: "Length of a front streak. Further back they're shorter." } satisfies ParamDef,
      { id: "thickness", label: "Thickness", min: 1, max: 3, step: 1, default: 1, format: "px", showIf: [scatter, builtIn],
        hint: "How thick the front drops are. Further back they're a pixel thinner." } satisfies ParamDef,
      { id: "tail", label: "Tail", min: 0, max: 2, step: 1, default: 1, kind: "select", showIf: [scatter, streaks],
        options: [{ value: 1, label: "Fading" }, { value: 2, label: "See-through" }, { value: 0, label: "Even" }],
        hint: "Fading: the head of each streak is brightest and the back of its tail a shade fainter, so the drops read as falling. See-through: the tail thins out to nothing, showing what's behind it. Even: one colour all the way." } satisfies ParamDef,
    ] : [
      { id: "dotSize", label: "Dot size", min: 1, max: 3, step: 1, default: 1, format: "px", showIf: [scatter, streaks],
        hint: "How big the front dots are. Further back they're a pixel smaller." } satisfies ParamDef,
    ]),
    {
      id: "colours", label: "Colour", min: 0, max: rain ? 3 : 2, step: 1, default: 0, kind: "select",
      showIf: [scatter, builtIn],
      options: rain
        ? [{ value: 0, label: "Lighter sky" }, { value: 3, label: "Lit by the scene" }, { value: 1, label: "Lightest" }, { value: 2, label: "Pick" }]
        : [{ value: 0, label: "Lit by the scene" }, { value: 1, label: "Lightest" }, { value: 2, label: "Pick" }],
      hint: rain
        ? "Lighter sky: each streak is the sky it passes over, one or two shades lighter, like light catching the rain. Lit by the scene: brighter and in their tint near lamps, faint in the dark. Lightest: the lightest colour in the painted area (a shade darker further back). Pick: a colour of your choice."
        : "Lit by the scene: each flake is the colour behind it, made lighter where the art is bright, so flakes glow and take the tint near lamps and fade away in the dark. Lightest: the lightest colour in the painted area, a shade darker for the flakes furthest back. Pick: a colour of your choice.",
    },
    shaded(rain
      ? "Shaded: darker shades of your colour on the tails and further back. Flat: your colour everywhere."
      : "Shaded: darker shades of your colour inside the flakes and further back. Flat: your colour everywhere.",
      [scatter, builtIn, { param: "colours", values: [2] }]),
    { id: "glare", label: "Glare", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
      showIf: [scatter, builtIn, { param: "colours", values: [rain ? 3 : 0] }],
      hint: `How much brighter ${what} get where the art is lit. 0: each just a little lighter than what's behind it. Higher: near lamps and windows they stand out strongly in the lamp's tint, in the dark they stay faint.` },
    ...(rain ? [
      { id: "bright", label: "Contrast", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct", showIf: [scatter, builtIn, { param: "colours", values: [0] }],
        hint: "How much lighter than what's behind them the streaks are, at least: higher shows them over dark trees and hills too, in the art's own lighter colours. Further back, a little less." } satisfies ParamDef,
    ] : []),
    { id: "farOpacity", label: "Far opacity", min: 0.1, max: 1, step: 0.01, default: 1, format: "pct", showIf: [layered, { param: "layers", above: 1 }],
      hint: `How solid the ${what} furthest back are; the middle ones sit in between. 100%: all of them solid.` },
    { id: "count", label: rain ? "Drops" : "Flakes", min: 1, max: rain ? 400 : 600, step: 1, default: rain ? 40 : 50, format: "num", showIf: scatter,
      hint: `About how many ${what} fall through the painted area at once.` },
    { ...direction("Falls toward", rain ? 297 : 275),
      hint: rain
        ? "Where the drops travel. Straight down is 270°. For clean pixel lines pick 297° (two down, one across) or 315° (diagonal); 243° and 225° slant the other way."
        : "Where the flakes travel. Straight down is 270°; a little more drifts them to the right, a little less to the left." },
    { id: "fall", label: "Speed", min: rain ? 20 : 2, max: rain ? 400 : 80, step: 1, default: rain ? 140 : 18, format: "num",
      hint: `Pixels per second the front ${what} fall. Each must cross the area at least once per loop, so in a short loop slow ones are sped up a little; make the loop longer for slower ${rain ? "rain" : "snow"}.` },
    {
      id: "land", label: rain ? "Splash" : "Land", min: 0, max: 2, step: 1, default: 0, kind: "select", structural: true,
      showIf: { param: "source", values: [0, 1] },
      options: [{ value: 0, label: "Off" }, { value: 2, label: "Area's bottom" }, { value: 1, label: "Painted ground" }],
      hint: `Off: the ${what} fall through the whole painted area and out of it. Area's bottom: they ${rain ? "splash" : "settle"} on its lowest pixels. Painted ground: paint the ground inside the area; ${what} that reach it ${rain ? "land and splash" : "settle"} there.`,
    },
    ...(rain
      ? [
          { id: "splashes", label: "Splashes", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: lands,
            hint: "Share of drops that splash; the rest vanish into the ground. On painted ground, drops further back land higher up it, as if further away." } satisfies ParamDef,
          { id: "splashStyle", label: "Splash shape", min: 0, max: 2, step: 1, default: 0, kind: "select", showIf: [...lands, { param: "splashes", above: 0 }],
            options: [{ value: 0, label: "Specks" }, { value: 1, label: "Crown" }, { value: 2, label: "Ring" }],
            hint: "Specks: two drops jump up to the sides. Crown: a little burst of them, the middle one highest. Ring: a flat ring spreads, as on a puddle." } satisfies ParamDef,
          { id: "splashSize", label: "Splash size", min: 1, max: 4, step: 1, default: 1, format: "num", showIf: [...lands, { param: "splashes", above: 0 }],
            hint: "How far a splash spreads." } satisfies ParamDef,
          { id: "sheets", label: "Sheets", min: 0, max: 1, step: 0.01, default: 0.35, format: "pct", showIf: scatter, advanced: true,
            hint: "Rain comes in curtains: heavier and lighter bands drift across with the wind. 0 = even everywhere." } satisfies ParamDef,
          { id: "lightning", label: "Lightning", min: 0, max: 3, step: 1, default: 0, format: "num", showIf: { param: "source", values: [0, 1] }, retired: true,
            hint: "How many times every 4 seconds the sky flashes: twice in quick succession, a shade or two lighter in its own colours." } satisfies ParamDef,
        ]
      : [
          { id: "rest", label: "Lies for", min: 0, max: 1, step: 0.01, default: 0, format: "pct", showIf: lands,
            hint: "How long a flake lies where it landed before it melts, as part of a 4-second round. 0: it's gone at once." } satisfies ParamDef,
          { id: "sway", label: "Sway", min: 0, max: 8, step: 0.1, default: 0, format: "px",
            hint: "How far flakes swing side to side as they fall. Each has its own rhythm." } satisfies ParamDef,
          { id: "jitter", label: "Jitter", min: 0, max: 1, step: 0.01, default: 0.2, format: "pct", advanced: true, showIf: scatter,
            hint: "Now and then a flake steps a pixel to the side as it falls, at random, like snow in still air. 0 = straight lines." } satisfies ParamDef,
        ]),
    { id: "depth", label: "Depth", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct",
      hint: `${rain ? "Drops" : "Flakes"} spread over three layers: in front they're faster${rain ? " and longer" : " and bigger"}, further back slower, and the back-most a shade darker. Drawn ones: the smaller, the further back.` },
    { id: "layers", label: "Layers", min: 1, max: 3, step: 1, default: 3, format: "num", showIf: [scatter, layered],
      hint: "How many of those layers there are. 1: only the front one." },
    { ...variation(0.5), advanced: rain, hint: `Each of the ${what} gets its own speed${rain ? " and length" : " and sway"}. 0 = all alike.` },
    ...wave(270, { effect: true }),
  ];
}

/** How Light and Relight read the art's shape and draw the light. */
const surface: ParamDef[] = [
  { id: "roundness", label: "Roundness", min: 0, max: 3, step: 0.05, default: 1, format: "num", advanced: true,
    hint: "How much every shape bulges from its outline, like a pillow. 0 lights it as if flat apart from its shading." },
  { id: "detail", label: "Detail", min: 0, max: 2, step: 0.05, default: 1, format: "num", advanced: true,
    hint: "How much the painted shading reads as relief: light pixels as raised, dark ones as dents." },
  {
    id: "blend", label: "Shading", min: 0, max: 2, step: 1, default: 0, kind: "select",
    options: [{ value: 0, label: "Bands" }, { value: 1, label: "Dither" }, { value: 2, label: "Smooth" }],
    hint: "Bands: the light falls in clean bands of colour, like hand shading. Dither: a checker pattern blends one step into the next. Smooth: the light shades the art in a smooth gradient instead of stepping along your palette, which adds new colours.",
  },
  {
    id: "tint", label: "Colour", min: 0, max: 1, step: 1, default: 0, kind: "select",
    options: [{ value: 0, label: "From the art" }, { value: 1, label: "Pick" }],
    hint: "From the art keeps the art's own colours. Pick also tints the lit side, like warm firelight, which adds new colours.",
  },
  { id: "opacity", label: "Tint", min: 0.1, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: { param: "tint", values: [1, 2] },
    hint: "How much of the light's colour the lit side takes." },
];
/** The dark parts tinted too, for modes that darken. */
const shadowTint = (showIf: Condition): ParamDef => ({
  id: "shadowTint", label: "Shadow tint", min: 0, max: 1, step: 0.01, default: 0, format: "pct", showIf,
  hint: "Mixes a colour of your choice into what the light leaves dark, like blue night shadows. 0 keeps the art's own dark colours.",
});
/** For effects that can be clipped to the zone below: what it drew has no relief to read. */
const reliefUnclipped = (list: ParamDef[]) => list.map((p) => (p.id === "roundness" || p.id === "detail" ? { ...p, showIf: unclipped } : p));

/** Just how the light is drawn, for effects that don't read the art's shape. */
const look = surface.filter((p) => p.id === "blend" || p.id === "tint" || p.id === "opacity");
const stepsOnly = surface.find((p) => p.id === "blend")!;
/** For whole scenes: a picture filling the layer isn't one round shape, so only its shading reads as relief by default. */
const flatSurface = surface.map((p) => (p.id === "roundness" ? { ...p, default: 0 } : p));

/** Which way colours step where a wave of light passes (flicker, shimmer). */
const shift: ParamDef = {
  id: "shift", label: "Steps", min: 0, max: 2, step: 1, default: 0, kind: "select", showIf: { param: "intensity", above: 0 },
  options: [{ value: 0, label: "Both ways" }, { value: 1, label: "Brighter" }, { value: 2, label: "Darker" }],
  hint: "Whether colours step brighter and darker, or only one of the two from how they're painted.",
};
/** The Light category: modes that light the art from its shape (normals) and step it along its own palette. */
export const LIGHT_MODES: BehaviourId[] = ["light", "relight", "wander", "emit", "lightning", "shadows", "caustics", "rays"];

/**
 * Effects draw over the art or recolour it without moving it (snow, shine,
 * a palette cycle…); every other zone moves the art's pixels.
 */
export const EFFECTS = new Set<BehaviourId>([
  "particles", "smoke", "falling", "rain", "snow", "drip", "stars", "shine", "sparkle", "glow", "shimmer", "cycle",
  ...LIGHT_MODES,
]);

/** Falling leaves drawn by the mode, not picked from the art. */
const DRAWN_LEAF: Condition = { param: "shape", values: [0, 1, 2] };

const DEFS: BehaviourDef[] = [
  {
    id: "leaves",
    label: "Leaves",
    blurb: "Clumps rustle independently",
    tip: "Paint over foliage. It's split into leaf clumps along the dark gaps, and each clump sways on its own.",
    icon: [
      "...##.....",
      "..####.##.",
      ".#####.###",
      ".####.####",
      "..##.#####",
      ".##..####.",
      "####..##..",
      "#####.....",
      ".###..#...",
      "......#...",
    ],
    params: [
      strength("Sway", 1.3),
      speed(2),
      direction("Wind", 0),
      variation(0.6),
      gusts(0.35),
      spread(0.5),
      split,
      pieceSize("Clump size", 11),
      {
        id: "depth", label: "Depth", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct",
        hint: "Clumps on the outside and in the light sway fully, deep shadowed ones barely move. Gives the canopy volume.",
      },
      {
        id: "path", label: "Path", min: 0, max: 2, step: 1, default: 1, kind: "select", advanced: true,
        options: [
          { value: 0, label: "Sway" },
          { value: 1, label: "Arc" },
          { value: 2, label: "Orbit" },
        ],
        hint: "Arc lifts slightly at the ends of the swing, like a pendulum. Orbit traces a small loop.",
      },
      ...wave(90),
      gap, delay, dwell,
      ...feather(0),
    ],
  },
  {
    id: "falling",
    label: "Falling leaves",
    blurb: "Leaves let go and sweep down in layers",
    tip: "Paint over the tree and generously around and below it. Big leaves come off the tree and sweep down a slope in layers: bigger and faster in front, smaller and paler behind.",
    icon: [
      "..........",
      ".....####.",
      "...######.",
      "..#####...",
      "..........",
      "......##..",
      "....####..",
      "...##.....",
      "..........",
      "..........",
    ],
    params: [
      {
        id: "source", label: "Fall from", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "The tree" }, { value: 2, label: "Painted tree" }, { value: 1, label: "Blown in" }],
        hint: "The tree: leaves let go of the art in the painted area (everything but its background). Painted tree: paint the tree inside the area, and leaves let go only from there (until you paint it, from the tree found by its colours). Blown in: they come in from outside the area, from the side the wind blows from, for a tree that's out of frame.",
      },
      {
        id: "colours", label: "Colours", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "From the tree" }, { value: 2, label: "Dark" }, { value: 1, label: "Pick" }],
        hint: "From the tree: each leaf has the colour of the spot it falls from, and the next darker colour of the art as its underside. Dark: the tree's deepest colour, leaves as silhouettes. Pick: a colour of your choice, or a few.",
      },
      shaded("Shaded: each leaf's underside is a darker shade of its colour. Flat: your colour on both sides.", { param: "colours", values: [1] }),
      {
        id: "shape", label: "Shape", min: 0, max: 3, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Leaf" }, { value: 1, label: "Petal" }, { value: 2, label: "Round" }, { value: 3, label: "Picked" }],
        hint: "Leaf: a pointed blade. Petal: narrow at the stem and round at the end, for blossom. Round: discs. Picked: shapes you pick from your art, in their own colours; they turn in quarter turns.",
      },
      { id: "count", label: "Leaves", min: 1, max: 80, step: 1, default: 5, format: "num",
        hint: "About how many leaves are in sight at once." },
      { ...direction("Blows toward", 300),
        hint: "Where the leaves travel. Straight down is 270°; 300° drifts down to the right. Point it sideways or up for a windy scene: the leaves are swept off the tree and fly away." },
      { id: "fall", label: "Speed", min: 2, max: 60, step: 1, default: 16, format: "num",
        hint: "Pixels per second a front leaf travels. Leaves further back are slower." },
      { ...gusts(0.6), hint: "Wind swells and calms: in a gust the leaves rush along and are lifted a little, then slow down again." },
      { id: "depth", label: "Depth", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct",
        hint: "Leaves spread over three layers: in front they're bigger and faster, further back smaller, slower and paler. 0 puts them all in one layer, in the art's own colours." },
      { id: "seeThrough", label: "Far fade", min: 0, max: 1, step: 0.01, default: 0, format: "pct", showIf: { param: "depth", above: 0 },
        hint: "How see-through the back leaves are. The front layer always stays solid." },
      { id: "leafSize", label: "Leaf size", min: 1, max: 24, step: 1, default: 9, format: "px", showIf: DRAWN_LEAF,
        hint: "Length of a front leaf. With Variation, some are smaller." },
      { id: "width", label: "Width", min: 0.15, max: 0.7, step: 0.01, default: 0.4, format: "pct", showIf: { param: "shape", values: [0, 1] },
        hint: "How wide a leaf is for its length: slim blades or round blobs." },
      { id: "flutter", label: "Flutter", min: 0, max: 10, step: 0.1, default: 3, format: "px",
        hint: "How far a leaf swings side to side on its way. It lifts a little at the end of each swing and tips with it, like a real leaf." },
      { id: "tumble", label: "Tumble", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct", advanced: true,
        hint: "How fast leaves spin round and flip over (edge-on they turn thin). 0 keeps them flat, turning only with their swing." },
      { id: "loops", label: "Loops", min: 0, max: 1, step: 0.01, default: 0.25, format: "pct", advanced: true,
        hint: "Share of leaves that do a loop on the way down: once round, up and over in the direction they travel." },
      { id: "loopSize", label: "Loop size", min: 2, max: 16, step: 1, default: 6, format: "px", advanced: true, showIf: { param: "loops", above: 0 },
        hint: "Radius of the loop (smaller for leaves further back)." },
      { ...variation(0.5), hint: "Each leaf gets its own speed, size and swing. 0 = all alike." },
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "rain",
    label: "Rain",
    blurb: "Streaks, splashes and lightning",
    tip: "Paint over the sky. Scatter: streaks fall through the painted area, lighter than the sky they cross. For splashes, set Splash to Painted ground and paint the ground. From the art: the drops you drew fall from where they are. Whole layer: everything on this layer is rain, nothing to paint.",
    icon: [
      "..#.....#.",
      "..#..#..#.",
      ".#...#..#.",
      ".#..#..#..",
      "....#..#..",
      "#..#......",
      "#..#..#...",
      "#.....#...",
      "......#...",
      "##.##.##..",
    ],
    params: precipParams("rain"),
  },
  {
    id: "snow",
    label: "Snow",
    blurb: "Flakes that sway down in layers",
    tip: "Paint over the sky. Scatter: flakes fall through the painted area, lit by the scene (they glow near lamps and in their colour, and fade in the dark), or as shapes you pick from the art. To have them settle on the ground, set Land to Painted ground and paint it. From the art: the flakes you drew fall from where they are. Whole layer: everything on this layer is snow, nothing to paint.",
    icon: [
      "..#.......",
      ".###...#..",
      "..#.......",
      "......#...",
      ".#...###..",
      "......#...",
      "...#......",
      "..###...#.",
      "...#......",
      ".......#..",
    ],
    params: precipParams("snow"),
  },
  {
    id: "drip",
    label: "Drip",
    blurb: "Caves, taps, icicles: drops form, fall and splash",
    tip: "Paint the column the drops fall through, from the underside of the ledge down to where they land. Drops form along the top edge of the area and splash on its bottom edge.",
    icon: [
      "##########",
      "##.####.##",
      "..........",
      "..#....#..",
      "..........",
      "..#.......",
      ".......#..",
      "..#.......",
      ".#.#......",
      "##########",
    ],
    params: [
      {
        id: "source", label: "Drips from", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
        options: [{ value: 0, label: "Top edge" }, { value: 1, label: "Painted" }],
        hint: "Top edge: drops form along the top of the area and land on its bottom. Painted: paint the ledges yourself. What you paint where it meets the top of the area (a ceiling, a branch's underside) drips; what you paint lower down with air above it (a puddle, a rock) is where drops land, else they fall to the bottom of the area.",
      },
      { id: "count", label: "Drips", min: 1, max: 12, step: 1, default: 2, format: "num",
        hint: "How many places drip. They spread out over the edge or the painted ledges." },
      speed(1, 6),
      { id: "splash", label: "Splash", min: 0, max: 2, step: 1, default: 1, kind: "select",
        options: [{ value: 1, label: "Specks" }, { value: 2, label: "Ring" }, { value: 0, label: "Off" }],
        hint: "Specks: two of them jump up to the sides where a drop lands. Ring: a flat ring spreads there, as on a puddle. Off: the drop just vanishes, e.g. into water." },
      { id: "dropSize", label: "Drop size", min: 1, max: 3, step: 1, default: 1, format: "px",
        hint: "How thick a drop is." },
      { id: "trail", label: "Trail", min: 0, max: 8, step: 1, default: 0, format: "px",
        hint: "How far a thin trail runs behind a falling drop, for something thick like honey or slime." },
      {
        id: "colours", label: "Colour", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Lightest" }, { value: 1, label: "Pick" }],
        hint: "Lightest: the lightest colour in the painted area, with its next darker one for the top of a falling drop. Pick: a colour of your choice.",
      },
      shaded("Shaded: a darker shade of your colour at the top of a falling drop and along its trail. Flat: your colour everywhere.", { param: "colours", values: [1] }),
      { ...variation(0.6), hint: "Each drip forms at its own moment. 0 = evenly one after another." },
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "grass",
    label: "Grass",
    blurb: "Blades bend, roots stay put",
    tip: "Paint the grass including where it meets the ground. The bottom of each painted column stays anchored.",
    icon: [
      "..........",
      ".#......#.",
      ".#...#..#.",
      "..#..#.#..",
      "..#.#..#.#",
      "#.#.#.#..#",
      "#.#.#.#.#.",
      ".##.#.#.#.",
      ".##.##.##.",
      "##########",
    ],
    params: [
      strength("Bend", 1.6, 5),
      speed(2),
      direction("Wind", 0),
      variation(0.3),
      gusts(0.5),
      spread(0.7),
      split,
      { ...pieceSize("Tuft size", 7, 2, 24), hint: "How wide the bunches of blades that move together are. Cuts follow the blades' edges.", showIf: [{ param: "split", values: [0] }, { param: "blades", values: [0, 1] }] },
      ...blades,
      {
        id: "anchor", label: "Anchor", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
        options: [{ value: 0, label: "Each tuft" }, { value: 1, label: "Zone bottom" }], showIf: { param: "blades", values: [0, 1], or: [{ param: "split", values: [1] }] },
        hint: "Each tuft: every tuft bends from its own base, so big painted fields animate everywhere. Zone bottom: one root line at the bottom of the painted area, for a single strip of tall grass.",
      },
      {
        id: "stiffness", label: "Stiffness", min: 0.5, max: 3, step: 0.05, default: 1.4, format: "num", advanced: true,
        hint: "Higher keeps the lower part of each blade still and bends only the tips.",
      },
      // Each blade (with Auto split) bends every blade whole: the wave only sets how far the bend rolls up it.
      ...wave(90, { stem: "bottom" }).map((p): ParamDef => p.id === "wave"
        ? { ...p, hint: `${p.hint} With Each blade, it lets the bend roll up every blade from its root, the tip following a little later.` }
        : { ...p, showIf: [...([] as Condition[]).concat(p.showIf ?? []), { param: "blades", values: [0, 1], or: [{ param: "split", values: [1] }] }] }),
      gap, delay, dwell,
      ...feather(0),
    ],
  },
  {
    id: "hanging",
    label: "Hanging",
    blurb: "Vines, moss, lanterns on strings",
    tip: "Paint hanging things. The top of each painted column is the anchor and the lower ends swing.",
    icon: [
      "##########",
      ".#..#..#..",
      ".#..#..#..",
      ".#..##.#..",
      ".##..#.##.",
      "..#..#..#.",
      "..#.##..#.",
      "..#.#...##",
      ".##.#....#",
      ".#.......#",
    ],
    params: [
      strength("Swing", 1.2, 5),
      speed(1),
      direction("Wind", 0),
      variation(0.4),
      gusts(0.3),
      spread(0.4),
      split,
      { ...pieceSize("Piece size", 8, 2, 24), showIf: [{ param: "split", values: [0] }, { param: "blades", values: [0] }] },
      {
        id: "blades", label: "Strands", min: 0, max: 2, step: 1, default: 0, kind: "select", structural: true, showIf: { param: "split", values: [0] },
        options: [{ value: 0, label: "Tufts" }, { value: 2, label: "Each strand" }],
        hint: "Tufts: the area is cut into tufts that swing together. Each strand: finds every strand in the art, from where it hangs to its end, and bends each as one piece.",
      },
      {
        id: "anchor", label: "Anchor", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true, showIf: { param: "blades", values: [0], or: [{ param: "split", values: [1] }] },
        options: [{ value: 0, label: "Each tuft" }, { value: 1, label: "Zone top" }],
        hint: "Each tuft: every strand swings from its own top. Zone top: one anchor line at the top of the painted area.",
      },
      {
        id: "stiffness", label: "Stiffness", min: 0.5, max: 3, step: 0.05, default: 1.2, format: "num", advanced: true,
        hint: "Higher keeps the part near the anchor still.",
      },
      // Each strand bends every strand whole: the wave only sets how far the bend rolls down it.
      ...wave(270).map((p): ParamDef => p.id === "wave" ? p
        : { ...p, showIf: [...([] as Condition[]).concat(p.showIf ?? []), { param: "blades", values: [0], or: [{ param: "split", values: [1] }] }] }),
      gap, delay, dwell,
      ...feather(0),
    ],
  },
  {
    id: "wind",
    label: "Wind",
    blurb: "Hair, ribbons, strings: strands blow",
    tip: "Paint the strands. Roots hold; ends blow furthest. Key Wind to steer them.",
    icon: [
      "###.......",
      "####......",
      ".####.....",
      "..#####...",
      "...######.",
      "....###.##",
      ".....###..",
      "......###.",
      ".......##.",
      "........#.",
    ],
    params: [
      strength("Blow", 2, 6, "How far the ends travel. The roots hold and the ends move most."),
      speed(1, 6),
      { ...direction("Wind", 0), hint: "Where the wind blows. Key it to steer the strands over the loop: the turn runs down each strand from root to tip." },
      { ...gusts(0.7), hint: "0 = a steady wind holding the strands out. Higher: gusts push them out and they settle back to rest." },
      { id: "flutter", label: "Flutter", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
        hint: "A ripple that runs down each strand to its end, like a ribbon flapping." },
      { id: "follow", label: "Follow", min: 0, max: 1, step: 0.01, default: 0.45, format: "pct",
        hint: "How late the ends follow the roots, so they trail and swing past." },
      { ...variation(0.6), hint: "Each lock gets its own timing and reach. 0 = every strand moves as one." },
      {
        id: "roots", label: "Roots", min: 0, max: 5, step: 1, default: 0, kind: "select", structural: true,
        options: [
          { value: 0, label: "Top" }, { value: 1, label: "Bottom" }, { value: 2, label: "Left" }, { value: 3, label: "Right" },
          { value: 4, label: "Ends" }, { value: 5, label: "Painted" },
        ],
        hint: "Where each strand is attached. Ends: strings and garlands tied at each end swing in the middle. Painted: paint the roots yourself.",
      },
      {
        id: "stiffness", label: "Stiffness", min: 0.5, max: 3, step: 0.05, default: 1.2, format: "num", advanced: true,
        hint: "Higher keeps the part near the roots still and bends only the ends.",
      },
      ...wave(270),
      gap, delay,
      ...feather(0),
    ],
  },
  {
    id: "breathe",
    label: "Breathe",
    blurb: "Chest rises, shoulders follow",
    tip: "Paint the whole creature or character. Rows above the stretch point lift by a pixel, everything below stays planted.",
    icon: [
      "...####...",
      "..######..",
      "..##.#.#..",
      "...####...",
      "....##....",
      ".########.",
      "##########",
      "##.####.##",
      "...####...",
      "...#..#...",
    ],
    params: [
      { id: "depth", label: "Rise", min: 0, max: 3, step: 0.1, default: 1, format: "px",
        hint: "How many pixels the upper body lifts on the in-breath." },
      { id: "widen", label: "Widen", min: 0, max: 3, step: 0.1, default: 0, format: "px",
        hint: "Chest expansion sideways, mirrored around the centre." },
      speed(1, 6, "Breaths"),
      { id: "pivot", label: "Pivot", min: 0, max: 1, step: 0.01, default: 0.4, format: "pct",
        hint: "Height (from the planted side) where the body stretches. Chest height usually looks right." },
      { id: "flow", label: "Flow", min: 0, max: 1, step: 0.01, default: 1, format: "pct",
        hint: "The breath reaches the middle of the body first and rolls outward, a column at a time, instead of the whole outline jumping on one frame." },
      ...feather(0.6),
      { id: "softness", label: "Spread", min: 0, max: 0.6, step: 0.01, default: 0.2, format: "pct", showIf: { param: "depth", above: 1 },
        hint: "With a Rise of 2 px or more, how far apart the stretch rows sit. Each seam stays on a fixed row." },
      { id: "hold", label: "Pause", min: 0, max: 0.8, step: 0.01, default: 0.15, format: "pct",
        hint: "Rest at the top and bottom of each breath." },
      { ...direction("Rise toward", 90), advanced: true,
        hint: "Up for standing characters, sideways for animals lying down." },
      ...objectSplit,
      ...wave(90),
      delay,
    ],
  },
  {
    id: "bob",
    label: "Float",
    blurb: "The whole area bobs as one",
    tip: "Paint something that should drift as a single piece: a boat, a lantern, a floating rock, a tail tip.",
    icon: [
      "....##....",
      "...####...",
      "..######..",
      "..######..",
      "...####...",
      "..........",
      "....##....",
      "..........",
      ".#.#..#.#.",
      "#.#.##.#.#",
    ],
    params: [
      strength("Distance", 1, 6),
      direction("Direction", 90),
      speed(1, 6),
      {
        id: "path", label: "Path", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [
          { value: 0, label: "Line" },
          { value: 1, label: "Arc" },
          { value: 2, label: "Orbit" },
        ],
      },
      ...objectSplit,
      ...wave(0),
      gap, delay, dwell,
      ...feather(0),
    ],
  },
  {
    id: "water",
    label: "Water",
    blurb: "Rows ripple, highlights glint, drops ring",
    tip: "Paint the water surface. Rows slide sideways in bands and bright pixels glint on and off. Turn up Ripples for rain rings.",
    icon: [
      "..........",
      ".###...##.",
      "#...###..#",
      "..........",
      "..###..###",
      "##...##...",
      "..........",
      ".##..###..",
      "#..##...##",
      "..........",
    ],
    params: [
      { ...strength("Ripple", 1, 3), min: 0 },
      speed(2),
      { id: "waveLength", label: "Length", min: 2, max: 60, step: 1, default: 14, format: "rows",
        hint: "Rows between two crests." },
      { id: "perspective", label: "Perspective", min: 0, max: 1, step: 0.01, default: 0, format: "pct",
        hint: "Water that runs away from you: crests sit closer together and ripple less toward the top of the area, and rings there are smaller. 0: seen flat." },
      { id: "band", label: "Band", min: 1, max: 8, step: 1, default: 1, format: "rows", structural: true, advanced: true,
        hint: "Rows that move together." },
      variation(0.3),
      { id: "glints", label: "Glints", min: 0, max: 1, step: 0.01, default: 0.35, format: "pct",
        hint: "How many highlight pixels sparkle." },
      { id: "glintColours", label: "Glint colour", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "glints", above: 0 },
        options: [{ value: 0, label: "From the art" }, { value: 1, label: "Pick" }],
        hint: "From the art: a glint is the next lighter colour of the water. Pick: a colour of your choice, e.g. sunset gold." },
      { id: "glintSize", label: "Glint length", min: 1, max: 6, step: 1, default: 3, format: "px", showIf: { param: "glints", above: 0 },
        hint: "How long the longest glints are." },
      { id: "glintSpeed", label: "Glint speed", min: 1, max: 12, step: 1, default: 3, format: "cycles", advanced: true, showIf: { param: "glints", above: 0 } },
      { id: "ripples", label: "Ripples", min: 0, max: 12, step: 1, default: 0, format: "num",
        hint: "Rings spreading where drops land, like rain on a pond: a step lighter than the water, widening and breaking up as they fade. How many drops land per cycle. 0 = none." },
      { id: "rippleSize", label: "Ring size", min: 2, max: 20, step: 1, default: 6, format: "px", showIf: { param: "ripples", above: 0 },
        hint: "How wide a ring grows before it's gone." },
      { id: "ringShape", label: "Ring shape", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "ripples", above: 0 },
        options: [{ value: 0, label: "Flat" }, { value: 1, label: "Round" }],
        hint: "Flat: as on water seen from the side. Round: seen from above." },
      { id: "rippleSpeed", label: "Ripple rate", min: 1, max: 6, step: 1, default: 1, format: "cycles", advanced: true, showIf: { param: "ripples", above: 0 } },
      ...wave(0, { rows: true }),
      gap, delay,
      ...feather(0),
    ],
  },
  {
    id: "clouds",
    label: "Sky",
    blurb: "Clouds drift, or parallax layers scroll",
    tip: "Paint clouds to let them drift as separate puffs, or paint a full-width background strip (sky, mountains, hills) and switch to Parallax.",
    icon: [
      "..........",
      "...###....",
      "..#####.#.",
      ".########.",
      "##########",
      "..........",
      "......##..",
      "....#####.",
      "...#######",
      "..........",
    ],
    params: [
      {
        id: "mode", label: "Mode", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
        options: [
          { value: 0, label: "Drift" },
          { value: 1, label: "Parallax" },
        ],
        hint: "Parallax scrolls the painted strip sideways and wraps it around itself, in layers: the top slowest, the bottom fastest, like a side-scroller's background. It looks best on art that tiles horizontally.",
      },
      { id: "layers", label: "Layers", min: 1, max: 6, step: 1, default: 3, format: "num", structural: true,
        showIf: { param: "mode", values: [1] },
        hint: "How many bands the strip is cut into, top to bottom. Cuts go where the rows change least (along a horizon), so shapes are rarely cut through. 1 scrolls it all as one." },
      { id: "depth", label: "Depth", min: 0, max: 1, step: 0.01, default: 0.7, format: "pct",
        showIf: [{ param: "mode", values: [1] }, { param: "layers", above: 1 }],
        hint: "How much slower the back layers go. 0 = all at the same speed; 100% keeps the top layer still." },
      { ...strength("Drift", 2, 8), showIf: { param: "mode", values: [0] } },
      { ...speed(1, 4), showIf: { param: "mode", values: [0] } },
      { id: "pace", label: "Speed", min: 1, max: 80, step: 1, default: 8, format: "num", showIf: { param: "mode", values: [1] },
        hint: "Pixels per second the front layer scrolls. Each layer moves whole tiles per loop so the loop stays seamless, so this is nudged a little; a layer that doesn't repeat has to cross its whole width each loop, so a longer loop lets it go slower." },
      { ...direction("Direction", 0), showIf: { param: "mode", values: [0] } },
      { ...variation(0.5), showIf: { param: "mode", values: [0] } },
      { ...split, showIf: { param: "mode", values: [0] } },
      { ...pieceSize("Puff size", 20, 6, 80), showIf: [{ param: "mode", values: [0] }, { param: "split", values: [0] }] },
      { id: "reverse", label: "Direction", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "→ Right" }, { value: 1, label: "← Left" }],
        showIf: { param: "mode", values: [1] } },
      { id: "order", label: "Fastest", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Bottom" }, { value: 1, label: "Top" }],
        showIf: [{ param: "mode", values: [1] }, { param: "layers", above: 1 }],
        hint: "Which layer is in front. Bottom: the ground, as in a side-scroller. Top: clouds that pass overhead." },
      ...wave(0, { also: [{ param: "mode", values: [0] }] }),
      gap, delay,
      ...feather(0.6),
    ],
  },
  {
    id: "flicker",
    label: "Flicker",
    blurb: "Candles, lanterns, glowing windows",
    tip: "Paint a small light source. Small pieces brighten, dim and hop at random. For real flames use Fire.",
    icon: [
      "....#.....",
      "...##.....",
      "...###....",
      "....#.....",
      "..######..",
      "..#....#..",
      "..#....#..",
      "..#....#..",
      "..#....#..",
      ".########.",
    ],
    params: [
      { id: "intensity", label: "Intensity", min: 0, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps colours jump brighter or darker. 0: only the hop." },
      shift,
      { id: "speed", label: "Speed", min: 2, max: 32, step: 1, default: 12, format: "cycles" },
      { id: "jitter", label: "Hop", min: 0, max: 2, step: 0.1, default: 0.6, format: "px",
        hint: "Pieces hop upward, like a flame licking." },
      variation(0.7),
      split,
      pieceSize("Piece size", 4, 2, 16),
      ...wave(90),
      gap,
      ...feather(0),
    ],
  },
  {
    id: "fire",
    label: "Fire",
    blurb: "Campfires, torches: flames rise and lick",
    tip: "Paint the flames down to where they meet the wood or torch. The bottom of each painted column stays put, tips sway and stretch upward, and hot spots rise through the flame colours. Add a Particles zone set to Rise for embers.",
    icon: [
      "....#.....",
      "....##....",
      "...###....",
      "...####.#.",
      "..#####.#.",
      "..######..",
      ".###.###..",
      ".##...##..",
      "..##.##...",
      "...###....",
    ],
    params: [
      { ...strength("Sway", 1, 3, "How far the flame bends sideways. The wave travels up the flame."), min: 0 },
      { id: "lick", label: "Reach", min: 0, max: 4, step: 0.1, default: 1.5, format: "px",
        hint: "How far tongues of flame stretch up from the tips." },
      speed(4, 16),
      { id: "waveLength", label: "Sway length", min: 2, max: 30, step: 1, default: 7, format: "px",
        hint: "Rows between two sway crests travelling up the flame." },
      { id: "tongue", label: "Tongue width", min: 1, max: 8, step: 1, default: 2, format: "px", showIf: { param: "lick", above: 0 },
        hint: "Columns that stretch up together as one tongue." },
      { id: "intensity", label: "Heat", min: 0, max: 2, step: 1, default: 1, format: "steps",
        hint: "Hot spots stepping brighter and darker along the flame's own colours." },
      { id: "colours", label: "Colour", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "From the art" }, { value: 1, label: "Pick" }],
        hint: "Pick: recolours the flame, its brightest colours to your core colour, its darkest to your edge colour, e.g. for a blue or green fire." },
      { ...variation(0.4), showIf: { param: "intensity", above: 0 }, hint: "How unevenly the hot spots are spread. 0: they rise in even bands." },
      gap,
      ...feather(0),
    ],
  },
  {
    id: "smoke",
    label: "Smoke",
    blurb: "Chimneys, mugs, campfires: a plume twists up and breaks into wisps",
    tip: "Paint the air the smoke rises through, starting right where it comes out (the chimney top, the rim of the mug). It rises out of the bottom of the area and fades into wisps before its far edge.",
    icon: [
      "....#.....",
      ".....#....",
      "...##.....",
      "....##....",
      "...###....",
      "....###...",
      "...####...",
      "..####....",
      "...#####..",
      "..#####...",
    ],
    params: [
      {
        id: "source", label: "Source", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Area's bottom" }, { value: 1, label: "A point" }],
        hint: "Area's bottom: out of the middle of the area's bottom edge (or of the chimney under it). A point: from wherever you put its marker on the canvas, drag it onto the chimney.",
      },
      { id: "srcX", label: "Source X", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: { param: "source", values: [1] },
        hint: "Where the smoke comes out, from the left edge. You can also drag its marker on the canvas." },
      { id: "srcY", label: "Source Y", min: 0, max: 1, step: 0.01, default: 0.8, format: "pct", showIf: { param: "source", values: [1] },
        hint: "Where the smoke comes out, from the top edge." },
      { id: "density", label: "Thickness", min: 0.1, max: 1, step: 0.01, default: 0.85, format: "pct",
        hint: "How dense the smoke is. Thicker smoke shows its lightest shade further up and rises higher before it breaks up." },
      speed(1, 6),
      { id: "size", label: "Puff size", min: 2, max: 14, step: 0.5, default: 9, format: "px",
        hint: "How big the puffs are as they leave the mouth, so how wide the plume is. They shrink as they rise." },
      { ...direction("Drifts toward", 90),
        hint: "Where the smoke goes. Straight up is 90°; a little less leans it right, as in a breeze. It comes out of the opposite side of the area." },
      { id: "sway", label: "Sway", min: 0, max: 8, step: 0.1, default: 2, format: "px",
        hint: "How far the plume sways side to side. The sway rolls up it and grows with height." },
      { id: "variation", label: "Twist", min: 0, max: 2, step: 0.01, default: 0.8, format: "pct",
        hint: "Each puff sits a little to the other side of the one before, so the plume twists like a rope, with lumpy edges. 0 = a smooth, straight column; past 100% it coils hard." },
      { id: "breakup", label: "Break-up", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
        hint: "How much the puffs wear holes as they rise, so the top of the plume tears into loose wisps. 0 = it just thins away." },
      { id: "shades", label: "Shades", min: 1, max: 5, step: 1, default: 4, format: "num",
        hint: "How many colours the smoke uses, from the faint rim to the light core at the mouth." },
      { id: "fade", label: "Fade", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
        hint: "How much the sky shows through the faint outer shades and the smoke higher up, so it melts into the sky as it fades. 0 = solid colours." },
      { id: "edges", label: "Edges", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "fade", above: 0 },
        options: [{ value: 0, label: "Soft" }, { value: 1, label: "Dither" }],
        hint: "Soft: it fades through in-between colours. Dither: every pixel is solid smoke or none, fewer of them the fainter it gets." },
      { id: "lighting", label: "Lighting", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", advanced: true,
        hint: "How much each puff is lit from one side, so the plume looks round. 0 = shaded evenly from the middle out." },
      { ...direction("Lit from", 150), id: "lit", advanced: true, showIf: { param: "lighting", above: 0 },
        hint: "Where the light comes from: the moon, a lamp. The puffs are lighter on that side." },
      {
        id: "colours", label: "Colour", min: 1, max: 3, step: 1, default: 2, kind: "select",
        options: [{ value: 2, label: "Lightest" }, { value: 1, label: "Darker" }, { value: 3, label: "Pick" }],
        hint: "Lightest: towards the art's lightest colour, like the smoke from a winter chimney. Darker: towards its darkest, for soot. The shades are the art's own colours. Pick: shades of a colour of your choice.",
      },
      { id: "puffRate", label: "Puff rate", min: 0.5, max: 2, step: 0.1, default: 1, advanced: true,
        hint: "More overlapping puffs, or slower individual billows." },
      { id: "riseCurve", label: "Rise curve", min: 0.5, max: 2, step: 0.05, default: 1.15, advanced: true,
        hint: "Below 1 accelerates upward; above 1 slows and gathers into wisps." },
      { id: "spread", label: "Spread", min: 0, max: 1, step: 0.01, default: 0, format: "pct", advanced: true,
        hint: "Puffs drift apart sideways as they rise, so the column fans out at the top." },
      { id: "gusts", label: "Wind gusts", min: 0, max: 1, step: 0.01, default: 0, format: "pct", advanced: true,
        hint: "Now and then the wind pushes the upper smoke aside; the base stays put." },
      ...wave(90, { effect: true }),
    ],
  },
  {
    id: "shimmer",
    label: "Shimmer",
    blurb: "Colours flow along the palette",
    tip: "Paint waterfalls, heat haze, magic or neon. No pixels move. Colours step along the zone's own palette in a travelling wave.",
    icon: [
      "#.#.#.#.#.",
      ".#.#.#.#.#",
      "..........",
      "##..##..##",
      "..##..##..",
      "..........",
      "#..#..#..#",
      ".#..#..#..",
      "..#..#..#.",
      "..........",
    ],
    params: [
      { id: "intensity", label: "Intensity", min: 1, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps the wave shifts a colour." },
      shift,
      speed(2),
      direction("Flow", 270),
      { id: "waveLength", label: "Length", min: 2, max: 60, step: 1, default: 10, format: "px" },
      variation(0.3),
      delay,
    ],
  },
  {
    id: "shine",
    label: "Shine",
    blurb: "Glints sweep over buttons, items, gems",
    tip: "Paint the button or item (painting a bit past it is fine: empty pixels never light up). A band of light crosses it, lights run around its edge, or it flashes. Works over a zone that moves, too.",
    icon: [
      "..........",
      "##########",
      "#...##.#.#",
      "#..##.#..#",
      "#.##.#...#",
      "###.#....#",
      "##.#.....#",
      "##########",
      "..........",
      "..........",
    ],
    params: [
      clip,
      { ...appliesTo, showIf: unclipped },
      {
        id: "mode", label: "Shine", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Sweep" }, { value: 1, label: "Outline", showIf: unclipped }, { value: 2, label: "Flash" }],
        hint: "Sweep: a band of light crosses the area. Outline: lights run around the art's edge, like bulbs round a sign. Flash: the whole area lights up for a moment.",
      },
      {
        id: "light", label: "Light", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Solid" }, { value: 1, label: "Brighten" }, { value: 2, label: "Overlay" }],
        hint: "Solid: the shine colour on top, the classic flat glint. Brighten: steps up your art's own palette, so no new colours appear (the brightest colours stay as they are). Overlay: the shine colour mixed in like Aseprite's Overlay blend, softer on dark colours.",
      },
      { id: "opacity", label: "Strength", min: 0.1, max: 1, step: 0.01, default: 1, format: "pct", advanced: true,
        showIf: { param: "light", values: [0, 2] }, hint: "How strongly the light covers the art." },
      { id: "steps", label: "Brighten", min: 1, max: 3, step: 1, default: 2, format: "steps",
        showIf: { param: "light", values: [1] }, hint: "How many palette steps brighter the light makes a colour." },
      speed(1, 8, "Shines"),
      { id: "pause", label: "Pause", min: 0, max: 0.9, step: 0.01, default: 0.5, format: "pct",
        hint: "Rest between shines, as part of each cycle. A glint that comes now and then reads better than one that never stops." },
      { ...direction("Sweeps toward", 0), showIf: { param: "mode", values: [0] } },
      { id: "slant", label: "Slant", min: -60, max: 60, step: 1, default: 45, format: "deg", advanced: true, showIf: { param: "mode", values: [0] },
        hint: "Leans the band. 0 is straight across the sweep; 45° makes a clean one-pixel staircase." },
      { id: "width", label: "Width", min: 1, max: 16, step: 1, default: 3, format: "px", showIf: { param: "mode", values: [0] } },
      {
        id: "stripes", label: "Stripes", min: 0, max: 1, step: 1, default: 1, kind: "select", showIf: { param: "mode", values: [0] },
        options: [{ value: 0, label: "Single" }, { value: 1, label: "Double" }],
        hint: "Double trails a thin stripe behind the band, the classic pixel-art glint.",
      },
      { id: "lights", label: "Lights", min: 1, max: 6, step: 1, default: 1, format: "num", showIf: { param: "mode", values: [1] },
        hint: "How many lights run around each outline, evenly spaced." },
      { id: "tail", label: "Length", min: 1, max: 32, step: 1, default: 6, format: "px", showIf: { param: "mode", values: [1] },
        hint: "How many outline pixels each light covers." },
      {
        id: "turn", label: "Runs", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "mode", values: [1] },
        options: [{ value: 0, label: "Clockwise" }, { value: 1, label: "Counter-clockwise" }],
      },
      {
        id: "area", label: "Lights up", min: 0, max: 2, step: 1, default: 0, kind: "select", showIf: [{ param: "mode", values: [0, 2] }, unclipped],
        options: [{ value: 0, label: "Everything" }, { value: 1, label: "Inside" }, { value: 2, label: "Outline" }],
        hint: "Inside keeps the art's outline untouched so the shape stays crisp. Outline lights only the edge.",
      },
      {
        id: "edges", label: "Edges", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Crisp" }, { value: 1, label: "Soft" }],
        hint: "Soft adds a half-strength step: around the band, along a light's tail, or as the flash fades in and out.",
      },
      delay,
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "sparkle",
    label: "Sparkle",
    blurb: "Twinkles pop up on gems, coins, loot",
    tip: "Paint the item, a little past its edge so the twinkles can reach out. Every cycle each sparkle appears at a new spot on the art.",
    icon: [
      "....#.....",
      "....#.....",
      "..#####...",
      "....#.....",
      "....#...#.",
      "........#.",
      ".#.....###",
      "###.....#.",
      ".#......#.",
      "..........",
    ],
    params: [
      appliesTo,
      {
        id: "where", label: "Appear on", min: 0, max: 2, step: 1, default: 0, kind: "select", structural: true,
        options: [{ value: 0, label: "Bright spots" }, { value: 1, label: "Anywhere" }, { value: 2, label: "Edges" }],
        hint: "Bright spots: the lit facets and highlights, where a real glint would be. Edges: along the outline, for a sparkle that reaches past the item.",
      },
      {
        id: "shape", label: "Shape", min: 0, max: 3, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Star" }, { value: 1, label: "Diamond" }, { value: 2, label: "X" }, { value: 3, label: "Dot" }],
        hint: "Star: four arms. Diamond: a filled one. X: diagonal arms. Dot: a round speck.",
      },
      { id: "count", label: "Sparkles", min: 1, max: 20, step: 1, default: 3, format: "num",
        hint: "How many sparkles take turns. Each appears once per cycle, at its own moment." },
      { id: "size", label: "Size", min: 1, max: 5, step: 1, default: 2, format: "px", hint: "Arm length at the brightest moment." },
      speed(2, 8, "Rate"),
      { id: "life", label: "Lasts", min: 0.1, max: 1, step: 0.01, default: 0.4, format: "pct",
        hint: "How much of each cycle a sparkle is visible. Short reads as a quick glint." },
      {
        id: "rays", label: "Rays", min: 0, max: 1, step: 1, default: 1, kind: "select", showIf: [{ param: "shape", values: [0] }, { param: "size", above: 1 }],
        options: [{ value: 0, label: "Off" }, { value: 1, label: "On" }],
        hint: "At its brightest a sparkle also flashes short diagonal rays.",
      },
      {
        id: "light", label: "Colour", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Pick" }, { value: 1, label: "From the art" }],
        hint: "From the art draws sparkles in the item's own brightest colours, so nothing new is added.",
      },
      { id: "opacity", label: "Strength", min: 0.1, max: 1, step: 0.01, default: 1, format: "pct", advanced: true, showIf: { param: "light", values: [0] },
        hint: "How strongly the sparkles cover the art." },
      {
        id: "edges", label: "Tips", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "size", above: 1 },
        options: [{ value: 0, label: "Crisp" }, { value: 1, label: "Soft" }],
        hint: "Soft draws the tips of the arms and the rays at half strength.",
      },
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "glow",
    label: "Pulse glow",
    blurb: "Rings pulse out from a button or item",
    tip: "Paint the button or item. Rings of light leave its outline and spread past the painted area, or a halo breathes around it. The art itself is never covered.",
    icon: [
      "##########",
      "#........#",
      "#.######.#",
      "#.#....#.#",
      "#.#.##.#.#",
      "#.#.##.#.#",
      "#.#....#.#",
      "#.######.#",
      "#........#",
      "##########",
    ],
    params: [
      appliesTo,
      {
        id: "mode", label: "Glow", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Ripple" }, { value: 1, label: "Breathe" }, { value: 2, label: "Steady" }],
        hint: "Ripple: thin rings travel outward and fade, a \"tap here\" highlight. Breathe: a halo grows out and shrinks back. Steady: the halo stays where it is and swells a little brighter and dimmer.",
      },
      { id: "reach", label: "Reach", min: 1, max: 16, step: 1, default: 4, format: "px", hint: "How far from the outline the glow gets." },
      { id: "rings", label: "Rings", min: 1, max: 3, step: 1, default: 1, format: "num", showIf: { param: "mode", values: [0] } },
      { id: "thickness", label: "Thickness", min: 1, max: 4, step: 1, default: 1, format: "px", showIf: { param: "mode", values: [0] } },
      {
        id: "corners", label: "Shape", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
        options: [{ value: 0, label: "Round" }, { value: 1, label: "Square" }],
        hint: "Round follows the outline with rounded corners; Square keeps them sharp, good for boxy UI.",
      },
      {
        id: "fade", label: "Fade", min: 0, max: 2, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Off" }, { value: 1, label: "In steps" }, { value: 2, label: "Dither" }],
        hint: "In steps: the glow dims in three crisp steps as it spreads. Dither: it stays solid and thins out in a pattern instead, so there are no see-through pixels.",
      },
      { id: "opacity", label: "Strength", min: 0.1, max: 1, step: 0.01, default: 0.85, format: "pct", advanced: true,
        hint: "How strong the glow is right at the outline." },
      speed(1, 8, "Pulses"),
      { id: "pause", label: "Pause", min: 0, max: 0.9, step: 0.01, default: 0.4, format: "pct", hint: "Rest between pulses, as part of each cycle." },
      delay,
      ...wave(90, { effect: true, outward: true }),
    ],
  },
  {
    id: "light",
    label: "Light",
    blurb: "A light moves round the art, shading its shape",
    tip: "Paint the object, or set Applies to: Whole layer. Its shape is worked out from its outline and shading, then a light moves round it: the side facing the light steps up your palette, the far side steps down.",
    icon: [
      "#.........",
      ".#..###...",
      "...#####..",
      "..###.###.",
      "..##.#.##.",
      "..#.#.#.#.",
      "...#.#.#..",
      "....#.#...",
      "..........",
      "..........",
    ],
    params: [
      appliesTo,
      {
        id: "motion", label: "Light", min: 0, max: 2, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Orbit" }, { value: 1, label: "Swing" }, { value: 2, label: "Still" }],
        hint: "Orbit: the light circles the art. Swing: it moves across and back, like the sun over a day. Still: it stays where you point it, to relight the art from a new side.",
      },
      direction("Light from", 90),
      { id: "arc", label: "Arc", min: 10, max: 180, step: 1, default: 120, format: "deg", showIf: { param: "motion", values: [1] },
        hint: "How far the light swings, centred on Light from." },
      {
        id: "turn", label: "Runs", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "motion", values: [0] },
        options: [{ value: 0, label: "Clockwise" }, { value: 1, label: "Counter-clockwise" }],
      },
      { id: "height", label: "Height", min: 5, max: 85, step: 1, default: 35, format: "deg",
        hint: "How high the light stands above the art. Low light rakes across it and shows every bump; high light falls flat on it." },
      { id: "steps", label: "Strength", min: 1, max: 3, step: 1, default: 1, format: "steps",
        hint: "Most palette steps a pixel moves brighter or darker." },
      {
        id: "shadows", label: "Far side", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Unchanged" }, { value: 1, label: "Darker" }],
        hint: "Darker: the side turned away from the light steps down the palette too.",
      },
      shadowTint({ param: "shadows", values: [1] }),
      { ...speed(1), showIf: { param: "motion", values: [0, 1] } },
      ...surface,
      { ...delay, showIf: { param: "motion", values: [0, 1] } },
      ...wave(0, { effect: true, also: [{ param: "motion", values: [0, 1] }] }),
    ],
  },
  {
    id: "relight",
    label: "Relight",
    blurb: "Light a scene from a lamp you place",
    tip: "Covers the whole layer, nothing to paint. Drag the lamp marker on the canvas to place it. Near it the art brightens, further away it sinks into the dark, all in your own palette. To light only part of the art, switch Applies to: Painted area.",
    icon: [
      "....##....",
      "...#..#...",
      "...#..#...",
      "....##....",
      "..........",
      ".#.#..#.#.",
      "..........",
      "#.#.##.#.#",
      ".#.####.#.",
      "##########",
    ],
    params: [
      clip,
      { ...appliesTo, default: 1, showIf: unclipped },
      { id: "lightX", label: "Lamp X", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", advanced: true,
        hint: "Where the lamp is, from the left edge. You can also drag its marker on the canvas." },
      { id: "lightY", label: "Lamp Y", min: 0, max: 1, step: 0.01, default: 0.4, format: "pct", advanced: true,
        hint: "Where the lamp is, from the top edge." },
      { id: "height", label: "Lamp Z", min: 1, max: 64, step: 1, default: 8, format: "px", advanced: true,
        hint: "How far the lamp floats in front of the art. Close, it lights a small pool and rakes across bumps; far, it lights everything evenly." },
      { id: "reach", label: "Reach", min: 0.1, max: 1.5, step: 0.01, default: 0.6, format: "pct",
        hint: "How far the light carries, as part of the picture's size." },
      { id: "darkness", label: "Darkness", min: 0, max: 4, step: 1, default: 2, format: "steps",
        hint: "How many palette steps darker the art gets out of the light. 0 keeps the scene as it is and only adds the light." },
      { id: "brighten", label: "Brighten", min: 0, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps brighter the art gets right by the lamp." },
      { id: "edge", label: "Edge", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Soft" }, { value: 1, label: "Hard" }],
        hint: "Soft: the light fades toward its reach. Hard: a clean pool of light with the dark right outside it." },
      shadowTint({ param: "darkness", above: 0 }),
      {
        id: "motion", label: "Lamp", min: 0, max: 2, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Still" }, { value: 1, label: "Sway" }, { value: 2, label: "Flicker" }],
        hint: "Sway: the lamp swings gently like a lantern. Flicker: it dims and brightens like a torch or campfire.",
      },
      { id: "drift", label: "Sway", min: 0.5, max: 8, step: 0.5, default: 2, format: "px", showIf: { param: "motion", values: [1] } },
      { id: "flicker", label: "Flicker", min: 0.1, max: 1, step: 0.01, default: 0.4, format: "pct", showIf: { param: "motion", values: [2] } },
      { ...speed(1), showIf: { param: "motion", values: [1, 2] } },
      ...reliefUnclipped(surface),
      { ...delay, showIf: { param: "motion", values: [1, 2] } },
      ...wave(0, { effect: true, also: [{ param: "motion", values: [1, 2] }] }),
    ],
  },
  {
    id: "wander",
    label: "Wandering light",
    blurb: "Highlights band to and fro",
    tip: "Covers the whole layer, nothing to paint. A soft light drifts from side to side and only the highlights take it: they band through your palette, brighter near the light and darker away from it, while the rest of the scene stays as painted. To limit it to part of the art, switch Applies to: Painted area.",
    icon: [
      ".#......#.",
      "##########",
      "##########",
      ".#......#.",
      "...####...",
      "..##..##..",
      "..##..##..",
      "...#..#...",
      "....##....",
      "....##....",
    ],
    params: [
      { ...appliesTo, default: 1 },
      { id: "highlights", label: "Highlights", min: 0.05, max: 1, step: 0.01, default: 0.25, format: "pct",
        hint: "How much of the area takes the light: the brightest pixels, and those that stand out from what's around them, first. 100% bands everything." },
      direction("Drift toward", 0),
      { id: "drift", label: "Drift", min: 0, max: 1, step: 0.001, default: 0.02, mid: 0.15, format: "pct",
        hint: "How far the light drifts to each side, as part of the picture's size." },
      { id: "centre", label: "Centre", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
        hint: "Where along the drift the light swings around. 50% is the middle of the picture. You can also drag its line on the canvas." },
      { id: "reach", label: "Reach", min: 0.1, max: 1.5, step: 0.01, default: 0.5, format: "pct",
        hint: "How wide the light is, as part of the picture's size. Narrow gives more bands across the highlights." },
      { id: "height", label: "Height", min: 1, max: 64, step: 1, default: 16, format: "px",
        hint: "How far the light stands in front of the art. Close, it rakes across bumps; far, it bands evenly." },
      { id: "darkness", label: "Darkness", min: 0, max: 4, step: 1, default: 2, format: "steps",
        hint: "How many palette steps darker the highlights get away from the light." },
      { id: "brighten", label: "Brighten", min: 0, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps brighter the highlights get right in the light (the brightest shade can't go higher)." },
      shadowTint({ param: "darkness", above: 0 }),
      { ...speed(1), showIf: { param: "drift", above: 0 } },
      ...surface,
      delay,
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "emit",
    label: "Glowing lights",
    blurb: "Painted lamps light up what's around them",
    tip: "Paint the lights themselves: windows, lanterns, a fire, glowing eyes. Each separate spot is a lamp that lights the art around it, brighter on the sides that face it. Darkness sinks the rest into night.",
    icon: [
      "..........",
      "....##....",
      "...####...",
      "..#.##.#..",
      ".#..##..#.",
      "#...##...#",
      "..........",
      ".#.#..#.#.",
      "#.#.##.#.#",
      "##########",
    ],
    params: [
      { id: "reach", label: "Reach", min: 2, max: 64, step: 1, default: 18, format: "px",
        hint: "How far each lamp's light carries." },
      { id: "brighten", label: "Brighten", min: 0, max: 3, step: 1, default: 2, format: "steps",
        hint: "How many palette steps brighter the art gets right by a lamp." },
      { id: "darkness", label: "Darkness", min: 0, max: 4, step: 1, default: 1, format: "steps",
        hint: "How many palette steps darker the art gets out of the light. 0 keeps the scene as it is and only adds the glow." },
      shadowTint({ param: "darkness", above: 0 }),
      { id: "height", label: "Lamp Z", min: 1, max: 32, step: 1, default: 4, format: "px", advanced: true,
        hint: "How far the lamps stand in front of the art. Close, the light rakes across bumps; far, it falls evenly." },
      {
        id: "motion", label: "Lamps", min: 0, max: 2, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Steady" }, { value: 1, label: "Flicker" }, { value: 2, label: "Pulse" }],
        hint: "Flicker: they dim and brighten like flames. Pulse: they swell and fade slowly, like magic.",
      },
      { id: "flicker", label: "Amount", min: 0.1, max: 1, step: 0.01, default: 0.4, format: "pct", showIf: { param: "motion", values: [1, 2] } },
      {
        id: "together", label: "Timing", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "motion", values: [1, 2] },
        options: [{ value: 0, label: "Each its own" }, { value: 1, label: "Together" }],
        hint: "Each its own: every separate lamp flickers on its own. Together: they all dim at once, like lights on one circuit.",
      },
      { ...speed(1), showIf: { param: "motion", values: [1, 2] } },
      ...surface.map((p) => p.id !== "tint" ? p : {
        ...p, max: 2,
        options: [{ value: 0, label: "From the art" }, { value: 2, label: "Each lamp's own" }, { value: 1, label: "Pick" }],
        hint: "From the art keeps the art's own colours. Each lamp's own tints what a lamp lights with the colour that lamp is painted in. Pick tints it with a colour of your choice. Both tints add new colours.",
      }),
      { ...delay, showIf: { param: "motion", values: [1, 2] } },
      ...wave(0, { effect: true, also: [{ param: "motion", values: [1, 2] }] }),
    ],
  },
  {
    id: "lightning",
    label: "Lightning",
    blurb: "Hard flashes light the scene from one side",
    tip: "Covers the whole layer, nothing to paint. Now and then lightning flashes from one side, lighting the faces that turn toward it; between flashes the scene can sit in a dim storm light. Goes well with Rain.",
    icon: [
      ".....##...",
      "....##....",
      "...##.....",
      "..######..",
      ".....##...",
      "....##....",
      "...##.....",
      "..##......",
      ".#........",
      "..........",
    ],
    params: [
      { ...appliesTo, default: 1 },
      { id: "count", label: "Flashes", min: 1, max: 4, step: 1, default: 1, format: "num",
        hint: "How many strikes in each stretch of How often. Reroll moves them." },
      { ...speed(1, 4, "How often"), hint: "How long a stretch with Flashes strikes lasts. A longer loop fits more stretches, each with strikes at other moments." },
      {
        id: "double", label: "Strike", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Single" }, { value: 1, label: "Double" }],
        hint: "Double: a flash, a flicker of dark, then a second flash, the way real lightning often looks.",
      },
      { id: "flash", label: "Flash length", min: 0.25, max: 3, step: 0.05, default: 1, format: "pct",
        hint: "How long a flash lasts and takes to fade. 100% is about 0.8 seconds." },
      direction("Light from", 60),
      { id: "steps", label: "Strength", min: 1, max: 3, step: 1, default: 2, format: "steps",
        hint: "How many palette steps brighter a flash makes the faces turned toward it." },
      { id: "darkness", label: "Storm", min: 0, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps darker the scene sits between flashes. 0 keeps it as painted." },
      ...flatSurface,
      delay,
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "shadows",
    label: "Cast shadows",
    blurb: "Shapes cast shadows that move with the light",
    tip: "Paint the objects that cast a shadow: a tree, a house, a character. Each stands on its lowest pixel and throws its shape along the ground, away from the light, onto the art around it. A swinging light sweeps the shadows round like the sun over a day. The shadow falls on this layer only.",
    icon: [
      "..........",
      "...##.....",
      "..####....",
      "..####....",
      "...##.....",
      "...##.....",
      "...######.",
      "..#.#.#.#.",
      "##########",
      "..........",
    ],
    params: [
      {
        id: "motion", label: "Light", min: 0, max: 2, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Orbit" }, { value: 1, label: "Swing" }, { value: 2, label: "Still" }],
        hint: "Orbit: the light circles the art. Swing: it moves across and back, like the sun over a day. Still: it stays where you point it.",
      },
      direction("Light from", 120),
      { id: "arc", label: "Arc", min: 10, max: 180, step: 1, default: 90, format: "deg", showIf: { param: "motion", values: [1] },
        hint: "How far the light swings, centred on Light from." },
      {
        id: "turn", label: "Runs", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: { param: "motion", values: [0] },
        options: [{ value: 0, label: "Clockwise" }, { value: 1, label: "Counter-clockwise" }],
      },
      { id: "height", label: "Height", min: 5, max: 85, step: 1, default: 30, format: "deg",
        hint: "How high the light stands. Low light casts long shadows; high light short ones." },
      { id: "ground", label: "Ground", min: 0.1, max: 1, step: 0.01, default: 0.25, format: "pct",
        hint: "How much of the ground you see: low, looking along it, shadows lie flat. 100%, looking down on it, they reach as far up and down as sideways." },
      { id: "fade", label: "Fade", min: 0, max: 1, step: 0.01, default: 0.4, format: "pct",
        hint: "How much the shadow pales toward its far end. With Shading: Bands it only shows from Strength 2." },
      { id: "steps", label: "Strength", min: 1, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps darker the shadows are." },
      { ...speed(1), showIf: { param: "motion", values: [0, 1] } },
      { ...stepsOnly, default: 1 },
      { ...surface.find((p) => p.id === "tint")!, hint: "From the art keeps the art's own darker colours. Pick also mixes a colour of your choice into the shadows, like evening blue, which adds new colours." },
      { ...surface.find((p) => p.id === "opacity")!, hint: "How much of your colour the shadows take." },
      { ...delay, showIf: { param: "motion", values: [0, 1] } },
      ...wave(0, { effect: true, also: [{ param: "motion", values: [0, 1] }] }),
    ],
  },
  {
    id: "caustics",
    label: "Caustics",
    blurb: "A net of light from water above",
    tip: "Paint where the light falls: a pool floor, the wall of a cave by the sea, the hull of a boat. A bright wobbling net plays over it, like sunlight through waves.",
    icon: [
      "..........",
      ".#...#....",
      "..#.#.#..#",
      "...#...##.",
      "..#.#..#..",
      ".#...##...",
      "#...#..#..",
      ".#.#....#.",
      "..#......#",
      "..........",
    ],
    params: [
      appliesTo,
      { id: "scale", label: "Size", min: 4, max: 32, step: 1, default: 12, format: "px",
        hint: "How big the cells of the net are." },
      { id: "amount", label: "Lines", min: 0.05, max: 0.6, step: 0.01, default: 0.28, format: "pct",
        hint: "How thick the bright lines are." },
      { id: "flatten", label: "Tilt", min: 0, max: 0.8, step: 0.01, default: 0, format: "pct",
        hint: "Squashes the net flat, as on a pool floor you look along. 0: seen straight on, like a wall." },
      { id: "steps", label: "Strength", min: 1, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps brighter the lines are." },
      direction("Flow", 0),
      speed(1),
      ...look,
      delay,
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "rays",
    label: "Light shafts",
    blurb: "Beams of light fall through the air",
    tip: "Covers the whole layer, nothing to paint, or paint where the beams fall: a forest clearing, a church window, a cave opening. Beams sway and shimmer and fade along their length.",
    icon: [
      "#.#.......",
      ".#.#.#....",
      "..#.#.#...",
      "...#.#.#..",
      "....#.#.#.",
      ".....#.#.#",
      "......#.#.",
      ".......#.#",
      "........#.",
      "..........",
    ],
    params: [
      { ...appliesTo, default: 1 },
      direction("Shine toward", 300),
      { id: "layout", label: "Source", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Scattered" }, { value: 1, label: "Placed" }],
        hint: "Scattered spreads beams across the area. Placed uses an opening." },
      { id: "sourceX", label: "Origin X", min: -1, max: 2, step: 0.01, default: 0.2, format: "pct", advanced: true,
        showIf: { param: "layout", values: [1] }, hint: "Across the area: 0% is left, 100% is right. Can sit outside. You can also drag its marker on the canvas." },
      { id: "sourceY", label: "Origin Y", min: -1, max: 2, step: 0.01, default: -0.05, format: "pct", advanced: true,
        showIf: { param: "layout", values: [1] }, hint: "Down the area: 0% is top, 100% is bottom. Can sit outside." },
      { id: "spread", label: "Spread", min: 0, max: 120, step: 1, default: 8, format: "deg",
        showIf: [{ param: "layout", values: [1] }, { param: "count", above: 1 }], hint: "Angle between the outer beams. Zero brings them together." },
      { id: "opening", label: "Opening", min: 0, max: 1, step: 0.01, default: 0.2, format: "pct",
        showIf: [{ param: "layout", values: [1] }, { param: "count", above: 1 }], hint: "Width of the opening, across the beams, as a share of the area. Zero is one point." },
      { id: "variety", label: "Variation", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct",
        showIf: { param: "layout", values: [1] }, hint: "Uneven spacing, widths and brightness. Reroll changes the grouping." },
      { id: "count", label: "Beams", min: 1, max: 8, step: 1, default: 3, format: "num",
        hint: "How many beams. Reroll moves scattered beams and varies their timing." },
      { id: "width", label: "Width", min: 1, max: 24, step: 1, default: 8, format: "px",
        hint: "How wide a beam is; each varies a little." },
      { id: "steps", label: "Strength", min: 1, max: 3, step: 1, default: 1, format: "steps",
        hint: "How many palette steps brighter the beams make the art." },
      { id: "fade", label: "Fade", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct",
        hint: "How much the beams fade along their length." },
      { id: "shimmer", label: "Shimmer", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct",
        hint: "How much each beam brightens and dims on its own." },
      { id: "sway", label: "Sway", min: 0, max: 6, step: 0.5, default: 1, format: "px",
        hint: "How far the beams drift sideways." },
      { id: "motes", label: "Motes", min: 0, max: 1, step: 0.05, default: 0.5, format: "pct",
        hint: "Specks of dust that drift down the beams and catch the light." },
      { id: "moteSize", label: "Mote size", min: 1, max: 3, step: 1, default: 1, format: "px", showIf: { param: "motes", above: 0 },
        hint: "How big the largest specks are." },
      speed(1),
      ...look,
      delay,
      ...wave(0, { effect: true }),
      ...feather(0),
    ],
  },
  {
    id: "letters",
    label: "Text wave",
    blurb: "Letters bob one after another",
    tip: "Paint the text with a little of the background around it: the background is what the painted area's border is mostly made of, everything else is letters. Each letter moves whole, with its outline and shadow.",
    icon: [
      "..........",
      "......##..",
      ".##..#..#.",
      "#..#.####.",
      "####.#..#.",
      "#..#.#..#.",
      "#..#......",
      "..........",
      ".#.#.#.#..",
      "#.#.#.#.#.",
    ],
    params: [
      {
        id: "motion", label: "Motion", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Wave" }, { value: 1, label: "Hop" }],
        hint: "Wave: every letter rises and settles, each a little after the one before. Hop: a bump runs along the text once, then the text rests.",
      },
      strength("Height", 1, 4, "How far a letter rises, in whole pixels."),
      speed(1, 8),
      { id: "spread", label: "Spread", min: 0.02, max: 0.5, step: 0.01, default: 0.12, format: "pct",
        hint: "Wave: how far behind each letter follows the one before. Hop: how many letters the bump lifts at once." },
      {
        id: "order", label: "Runs", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "→ Left to right" }, { value: 1, label: "← Right to left" }],
      },
      { id: "pause", label: "Pause", min: 0, max: 0.9, step: 0.01, default: 0.4, format: "pct", showIf: { param: "motion", values: [1] },
        hint: "Rest after the hop has run along the text, as part of each cycle." },
      delay,
      ...wave(0),
      ...feather(0),
    ],
  },
  {
    id: "cycle",
    label: "Palette cycle",
    blurb: "Lava, neon, energy: colours cycle",
    tip: "Paint the pixels whose colours should cycle (the magic wand in colour mode picks every pixel of a colour). Their colours, dark to bright, form the ramp they step along.",
    icon: [
      "..........",
      "##..##..##",
      "#..#..#..#",
      "..##..##..",
      ".#..#..#..",
      "##..##..##",
      "#..#..#..#",
      "..##..##..",
      ".#..#..#..",
      "..........",
    ],
    params: [
      {
        id: "ramp", label: "Cycle", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Loop" }, { value: 1, label: "Ping-pong" }],
        hint: "Loop: brightest wraps back to darkest, the classic look for neon and conveyors. Ping-pong: up the ramp and back down, never jumping, for lava and glows.",
      },
      {
        id: "pick", label: "Colours", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "All" }, { value: 1, label: "Brightest" }, { value: 2, label: "Darkest" }],
        hint: "Which of the area's colours take part. Brightest: only the glow of a sign, say; its frame stays as painted.",
      },
      { id: "share", label: "Share", min: 0.1, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: { param: "pick", values: [1, 2] },
        hint: "How many of the area's colours that is." },
      speed(2, 16, "Speed"),
      { id: "band", label: "Band", min: 0, max: 16, step: 1, default: 3, format: "px",
        hint: "Width of each colour band as the colours flow. 0: the whole area changes together." },
      { ...direction("Flows toward", 270), showIf: { param: "band", above: 0 } },
      delay,
      ...wave(270, { effect: true }),
    ],
  },
  {
    id: "boil",
    label: "Line boil",
    blurb: "Hand-drawn wobble along the edges",
    tip: "Paint a background, a title or a whole drawing. It's traced a few times by hand: in each drawing some steps along the colour borders slip a pixel, and flipping through them makes the edges shimmer like paper in a cartoon. Edges against other zones stay put; for a title on its own layer, paint a pixel or two past its outline so the edge can wobble.",
    icon: [
      "..........",
      ".####.....",
      ".#####....",
      "..#####...",
      "...#####..",
      "....####..",
      "...#####..",
      "..######..",
      ".######...",
      "..........",
    ],
    params: [
      {
        id: "drawings", label: "Drawings", min: 2, max: 4, step: 1, default: 3, kind: "select", structural: true,
        options: [{ value: 2, label: "2" }, { value: 3, label: "3" }, { value: 4, label: "4" }],
        hint: "How many times it's traced. The first drawing is your art; the others each slip a little differently. 3 is the classic boil, 2 a lazier flicker.",
      },
      { id: "rate", label: "FPS", min: 1, max: 12, step: 1, default: 4, format: "num",
        hint: "How often the next drawing shows. 4 (a quarter second each) reads hand-drawn; faster gets jittery. Nudged so whole passes fit the loop." },
      { id: "amount", label: "Wobble", min: 0.05, max: 1, step: 0.01, default: 0.6, format: "pct", structural: true,
        hint: "How many of the steps along the borders slip in each drawing." },
      {
        id: "edges", label: "Edges", min: 0, max: 1, step: 1, default: 0, kind: "select", structural: true,
        options: [{ value: 0, label: "Every colour" }, { value: 1, label: "Silhouette" }],
        hint: "Every colour: every border between two colours wobbles, like a painted background. Silhouette: only where the art meets transparency, e.g. a title on its own layer.",
      },
      delay,
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "stars",
    label: "Stars",
    blurb: "Twinkle the stars in your sky, a star layer, or scatter new ones",
    tip: "Paint over the sky. From the art: the stars you drew are found and twinkle in place. Scatter: new stars are placed in the painted area, as dots, plus-shapes or shapes you pick from the art. Whole layer: everything on this layer is a star, nothing to paint.",
    icon: [
      "....#.....",
      "...###....",
      "....#.....",
      "........#.",
      ".#........",
      "###...#...",
      ".#...###..",
      "......#...",
      "...#......",
      "..........",
    ],
    params: [
      {
        id: "source", label: "Stars", min: 0, max: 2, step: 1, default: 0, kind: "select", structural: true,
        options: [{ value: 0, label: "From the art" }, { value: 1, label: "Scatter" }, { value: 2, label: "Whole layer" }],
        hint: "From the art animates the stars already drawn in the painted area, in place. Scatter places new ones. Whole layer is for a layer that holds only stars: every shape on it twinkles, and big drawn stars shrink and grow in their own colours.",
      },
      { id: "sensitivity", label: "Sensitivity", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", structural: true, advanced: true,
        showIf: { param: "source", values: [0] },
        hint: "How much brighter than the sky around it a speck must be to count as a star. Raise it to catch faint stars." },
      { id: "maxSize", label: "Max size", min: 1, max: 60, step: 1, default: 12, format: "px", structural: true, advanced: true,
        showIf: { param: "source", values: [0] },
        hint: "Bright shapes with more pixels than this are left alone: the moon, clouds, lit windows." },
      { id: "count", label: "Count", min: 1, max: 600, step: 1, default: 40, format: "num", structural: true,
        showIf: { param: "source", values: [1] } },
      {
        id: "shape", label: "Shapes", min: 0, max: 3, step: 1, default: 2, kind: "select", structural: true,
        showIf: { param: "source", values: [1] },
        options: [
          { value: 0, label: "Dots" },
          { value: 1, label: "Plus" },
          { value: 2, label: "Mixed" },
          { value: 3, label: "Picked" },
        ],
        hint: "Mixed is mostly dots with some plus-shapes and a few big sparkles. Picked uses the shapes you pick from the art below.",
      },
      {
        id: "colours", label: "Colours", min: 0, max: 2, step: 1, default: 0, kind: "select", structural: true,
        showIf: [{ param: "source", values: [1] }, { param: "shape", values: [0, 1, 2] }],
        options: [{ value: 0, label: "One" }, { value: 1, label: "Warm & cool" }, { value: 2, label: "A few" }],
        hint: "One: every star in your colour. Warm & cool: some lean orange, some blue, as in a real sky. A few: each star takes one of the colours you pick.",
      },
      { id: "spacing", label: "Spacing", min: 0, max: 16, step: 1, default: 3, format: "px", structural: true, advanced: true,
        showIf: { param: "source", values: [1] },
        hint: "Smallest gap between two stars, so they don't clump." },
      { id: "depth", label: "Depth", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct",
        showIf: { param: "source", values: [1] },
        hint: "Some stars are fainter than others, as if further away." },
      { id: "twinkle", label: "Twinkle", min: 0, max: 1, step: 0.01, default: 0.7, format: "pct",
        hint: "How far stars dim: down to a small core, or winking out completely. Below about 30% only some of them do; at 0 they all hold still." },
      speed(2, 8),
      { id: "variation", label: "Variation", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct", structural: true,
        hint: "Some stars twinkle two or three times as fast as others." },
      { id: "sparkle", label: "Sparkle", min: 0, max: 1, step: 0.01, default: 0.2, format: "pct",
        hint: "Share of stars that flash a little cross when they're brightest." },
      { id: "shooting", label: "Meteors", min: 0, max: 3, step: 1, default: 0, format: "num",
        hint: "How many streak across the painted area every 4 seconds." },
      { id: "meteorTail", label: "Meteor tail", min: 2, max: 24, step: 1, default: 7, format: "px", showIf: { param: "shooting", above: 0 },
        hint: "How long the streak behind a meteor is." },
      { id: "meteorWay", label: "Meteors fly", min: 0, max: 3, step: 1, default: 0, kind: "select", showIf: { param: "shooting", above: 0 },
        options: [{ value: 0, label: "Both ways" }, { value: 1, label: "→ Right" }, { value: 2, label: "← Left" }, { value: 3, label: "Straight down" }] },
      ...wave(0, { effect: true }),
    ],
  },
  {
    id: "particles",
    label: "Particles",
    blurb: "Sparks, embers, dust, fireflies",
    tip: "Paint the air the particles fly through. They come out of a point (drag its marker), a line or the whole area, and fade out on their way. Fireflies: paint where they may wander.",
    icon: [
      "..........",
      ".#.....#..",
      "...#......",
      "......#...",
      ".#........",
      "....#...#.",
      "..........",
      "..#....#..",
      "......#...",
      ".#........",
    ],
    params: [
      {
        id: "style", label: "Style", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 1, label: "Emitter" }, { value: 0, label: "Fireflies" }],
        hint: "Emitter: particles come out of a point, a line or the whole area, fly off in a direction and fade out. Fireflies: they live in the area, float or drift, blink and glow.",
      },
      {
        id: "source", label: "Source", min: 0, max: 2, step: 1, default: 2, kind: "select", showIf: EMITTER,
        options: [{ value: 2, label: "Area" }, { value: 0, label: "Point" }, { value: 1, label: "Line" }],
        hint: "Area: anywhere in the painted area, like dust. Point: all from one spot, like sparks from a torch. Line: anywhere along a line, like embers off a log.",
      },
      {
        id: "place", label: "Position", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: [EMITTER, { param: "source", values: [0, 1] }],
        options: [{ value: 0, label: "Auto" }, { value: 1, label: "Placed" }],
        hint: "Auto: on the side of the area they fly away from (its bottom, when they rise). Placed: where you drag the markers on the canvas.",
      },
      { id: "srcX", label: "Source X", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: [EMITTER, { param: "source", values: [0, 1] }, { param: "place", values: [1] }],
        hint: "Where they come out (the line's start), from the left edge. You can also drag its marker on the canvas." },
      { id: "srcY", label: "Source Y", min: 0, max: 1, step: 0.01, default: 0.8, format: "pct", showIf: [EMITTER, { param: "source", values: [0, 1] }, { param: "place", values: [1] }],
        hint: "Where they come out (the line's start), from the top edge." },
      { id: "endX", label: "Line end X", min: 0, max: 1, step: 0.01, default: 0.7, format: "pct", showIf: [EMITTER, { param: "source", values: [1] }, { param: "place", values: [1] }],
        hint: "Where the line ends, from the left edge. You can also drag its marker on the canvas." },
      { id: "endY", label: "Line end Y", min: 0, max: 1, step: 0.01, default: 0.8, format: "pct", showIf: [EMITTER, { param: "source", values: [1] }, { param: "place", values: [1] }],
        hint: "Where the line ends, from the top edge." },
      {
        id: "motion", label: "Motion", min: 0, max: 2, step: 1, default: 0, kind: "select", showIf: FIREFLIES,
        options: [
          { value: 0, label: "Float" },
          { value: 1, label: "Fall" },
          { value: 2, label: "Rise" },
        ],
      },
      { id: "count", label: "Count", min: 1, max: 300, step: 1, default: 18, format: "num", structural: true,
        hint: "How many particles. Emitter: about how many are in the air at once." },
      { ...speed(1, 6), hint: "How often it repeats. Emitter: how quickly each particle lives and fades; a faster one is reborn sooner. Changing the loop length keeps this pace." },
      { id: "travel", label: "Distance", min: 1, max: 96, step: 1, default: 20, format: "px", mid: 24, showIf: EMITTER,
        hint: "How far a particle flies before it's gone." },
      { id: "distance", label: "Wander", min: 0, max: 24, step: 1, default: 5, format: "px", showIf: FIREFLIES,
        hint: "How far each particle drifts from its home (Float) or sways while travelling." },
      { id: "fade", label: "Fade", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: EMITTER,
        hint: "How much of its life a particle spends fading out: 100% fades the whole way, 0 stays solid and pops out at the end. It always fades in as it comes out." },
      { ...variation(0.5), showIf: { param: "style", values: [1], or: [{ param: "motion", values: [1, 2] }] },
        hint: "Emitter: each particle gets its own timing, distance and size; some live twice as fast. 0 = all alike. Fireflies: above 30% some cross the area faster than others." },
      { ...direction("Flies toward", 90), showIf: EMITTER,
        hint: "Where the particles fly. Straight up is 90°." },
      { id: "spread", label: "Spread", min: 0, max: 360, step: 1, default: 50, format: "deg", showIf: EMITTER,
        hint: "How wide the cone they fly out in is. 360° sends them out all around, like a burst of sparks." },
      { id: "gravity", label: "Gravity", min: -16, max: 16, step: 0.5, default: 0, format: "px", advanced: true, showIf: EMITTER,
        hint: "Bends their path: they sink this far by the end of their life, like sparks falling back. Below 0 they float up, like embers." },
      { id: "wobble", label: "Wobble", min: 0, max: 4, step: 0.1, default: 0, format: "px", advanced: true, showIf: EMITTER,
        hint: "How far they weave side to side on their way, like embers in hot air." },
      { id: "bursts", label: "Bursts", min: 0, max: 4, step: 1, default: 0, format: "num", advanced: true, showIf: EMITTER,
        hint: "0: a steady stream. 1 to 4: they come out in that many puffs per cycle." },
      {
        id: "pxSize", label: "Shape", min: 0, max: 4, step: 1, default: 2, kind: "select", showIf: EMITTER,
        options: [{ value: 0, label: "1 px" }, { value: 1, label: "2 px" }, { value: 2, label: "Mix" }, { value: 3, label: "Plus" }, { value: 4, label: "Picked" }],
        hint: "1 px or 2 px squares, a mix of both, a little plus, or shapes you pick from your art in their own colours.",
      },
      { id: "trail", label: "Trail", min: 0, max: 8, step: 1, default: 0, format: "px", showIf: EMITTER,
        hint: "How far a fading streak runs behind each particle, like a spark's." },
      { id: "halo", label: "Glow", min: 0, max: 1, step: 0.01, default: 0, format: "pct", showIf: EMITTER,
        hint: "A soft ring of its own colour around each particle." },
      {
        id: "size", label: "Shape", min: 0, max: 3, step: 1, default: 0, kind: "select", showIf: FIREFLIES,
        options: [
          { value: 0, label: "1 px" },
          { value: 1, label: "2 px" },
          { value: 2, label: "Plus" },
          { value: 3, label: "Picked" },
        ],
        hint: "Picked: shapes you pick from your art, in their own colours: butterflies, fish, petals.",
      },
      {
        id: "colours", label: "Colour", min: 0, max: 1, step: 1, default: 0, kind: "select", showIf: [EMITTER, { param: "pxSize", values: [0, 1, 2, 3] }],
        options: [{ value: 0, label: "From the art" }, { value: 1, label: "Pick" }],
        hint: "From the art: each particle takes the brightest colours where it comes out (a torch gives off its flame's colours) and fades through the art's own colours into what's behind it. Pick: a colour of your choice, fading in its own shades into what's behind it.",
      },
      { id: "glow", label: "Glow", min: 0, max: 1, step: 0.01, default: 0.35, format: "pct", showIf: FIREFLIES },
      { id: "blink", label: "Blink", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct", showIf: FIREFLIES },
      { id: "drag", label: "Drag", min: 0, max: 1, step: 0.01, default: 0.4, format: "pct", advanced: true, showIf: EMITTER,
        hint: "They slow down as they go: 0 keeps an even speed, 100% shoots out and settles." },
      {
        id: "shrink", label: "Shrink", min: 0, max: 1, step: 1, default: 1, kind: "select", advanced: true, showIf: [EMITTER, { param: "pxSize", values: [1, 2, 3, 4] }],
        options: [{ value: 1, label: "On" }, { value: 0, label: "Off" }],
        hint: "On: anything bigger becomes a single pixel as it fades.",
      },
      {
        id: "look", label: "Fade look", min: 0, max: 3, step: 1, default: 0, kind: "select", advanced: true, showIf: EMITTER,
        options: [{ value: 0, label: "Both" }, { value: 1, label: "Colours" }, { value: 2, label: "Dither" }, { value: 3, label: "See-through" }],
        hint: "See-through: it simply lets more and more of what's behind it show, which adds new colours. Colours: a particle steps down through the art's colours toward what's behind it. Dither: its pixels drop out in a pattern. Both: first the colours, then the dither.",
      },
      {
        id: "bounds", label: "Edges", min: 0, max: 1, step: 1, default: 0, kind: "select", advanced: true, showIf: EMITTER,
        options: [{ value: 0, label: "Stay in the area" }, { value: 1, label: "Fly past it" }],
        hint: "Stay in the area: particles only show inside the painted area, so its edges cut them off cleanly. Fly past it: they go anywhere on the canvas.",
      },
      ...wave(0, { effect: true }).map((p) => (p.id === "wave" ? { ...p, hint: `${p.hint} Emitter: it rolls along a Line (point Wave dir along it) or across the Area. Fireflies: each one a little later.` } : p)),
    ],
  },
  // ---- Classic whole-object transforms ------------------------------------
  {
    id: "wave",
    label: "Wave",
    blurb: "Flags, banners, heat haze",
    tip: "Paint the object. A sine wave travels through it in the chosen direction and moves the pixels sideways to it: right for a flag, up for heat haze.",
    icon: [
      "..........",
      "##....##..",
      "###..####.",
      "##########",
      "##########",
      "##########",
      "#.####..##",
      "...##.....",
      "..........",
      "..........",
    ],
    params: [
      strength("Amplitude", 1, 8, "How far rows or columns move from rest."),
      speed(1),
      { id: "waveLength", label: "Length", min: 4, max: 128, step: 1, default: 24, format: "px",
        hint: "Distance between two crests." },
      { ...direction("Travels toward", 0),
        hint: "The direction the wave travels. Pixels move across it: right makes columns bob like a flag, up makes rows slide like heat haze." },
      {
        id: "pin", label: "Pinned", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [
          { value: 0, label: "Free" },
          { value: 1, label: "Start" },
          { value: 2, label: "Both ends" },
        ],
        hint: "Start: still where the wave begins and growing toward the end, like a flag on its pole. Both ends: like a rope held at each end.",
      },
      { id: "band", label: "Band", min: 1, max: 8, step: 1, default: 1, format: "rows", advanced: true,
        hint: "Rows or columns that move together. Thicker bands look chunkier." },
      ...objectSplit,
      gapFill, delay,
      ...feather(0),
    ],
  },
  {
    id: "stretch",
    label: "Squash & stretch",
    blurb: "Slimes, jelly, springy things",
    tip: "Paint the whole object. It stretches away from its base and gets a little thinner to keep its volume. Rows are doubled at fixed seams, never resampled.",
    icon: [
      "....##....",
      "...####...",
      "..######..",
      "..##.#.#..",
      "..######..",
      ".########.",
      ".########.",
      "##########",
      "##########",
      "..........",
    ],
    params: [
      strength("Stretch", 1, 6, "How far the free end moves at the peak."),
      speed(1, 8),
      {
        id: "shape", label: "Motion", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [
          { value: 0, label: "Stretch" },
          { value: 1, label: "Squash & stretch" },
        ],
        hint: "Stretch only grows and comes back. Squash & stretch also squashes below its resting size.",
      },
      {
        id: "direction", label: "Grows", min: 0, max: 3, step: 1, default: 0, kind: "select",
        options: [
          { value: 0, label: "Up" },
          { value: 1, label: "Down" },
          { value: 2, label: "Left" },
          { value: 3, label: "Right" },
        ],
      },
      {
        id: "anchor", label: "Anchor", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Base" }, { value: 1, label: "Centre" }],
        hint: "Base keeps the opposite side planted. Centre stretches both ends outward.",
      },
      { id: "volume", label: "Volume", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct", advanced: true,
        hint: "Gets thinner when taller and wider when squashed." },
      ...objectSplit,
      ...wave(90),
      gapFill, delay, dwell,
      ...feather(0),
    ],
  },
  {
    id: "rotate",
    label: "Rotate",
    blurb: "Signs, pendulums, windmills",
    tip: "Paint the object. It swings or spins around the pivot. Edges are rotated RotSprite-style and the outline is kept closed, so the art stays clean at any angle.",
    icon: [
      "#########.",
      "....#.....",
      "....#.....",
      "....#.....",
      "...###....",
      "..#####...",
      "..#####...",
      "...###....",
      "..........",
      "..........",
    ],
    params: [
      {
        id: "mode", label: "Mode", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Swing" }, { value: 1, label: "Spin" }],
        hint: "Swing rocks back and forth. Spin turns all the way round.",
      },
      { id: "angle", label: "Swing", min: 0.5, max: 45, step: 0.5, default: 6, format: "deg",
        hint: "How far it rocks to each side.", showIf: { param: "mode", values: [0] } },
      speed(1, 8),
      {
        id: "pivot", label: "Pivot", min: 0, max: 5, step: 1, default: 1, kind: "select",
        options: [
          { value: 0, label: "Centre" },
          { value: 1, label: "Top" },
          { value: 2, label: "Bottom" },
          { value: 3, label: "Left" },
          { value: 4, label: "Right" },
          { value: 5, label: "Placed" },
        ],
        hint: "Top for hanging signs and pendulums, Bottom for things planted in the ground, Centre for wheels and fans. Placed: wherever you drag its marker on the canvas, e.g. the hub of a windmill or an elbow.",
      },
      { id: "pivotX", label: "Pivot X", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", advanced: true, showIf: { param: "pivot", values: [5] },
        hint: "Where the pivot is, from the left edge of the picture. You can also drag its marker on the canvas." },
      { id: "pivotY", label: "Pivot Y", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", advanced: true, showIf: { param: "pivot", values: [5] },
        hint: "Where the pivot is, from the top edge of the picture." },
      { id: "reverse", label: "Direction", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "↻ Clockwise" }, { value: 1, label: "↺ Counter" }],
        showIf: { param: "mode", values: [1] } },
      { id: "quality", label: "Method", min: 1, max: 3, step: 1, default: 1, kind: "select", structural: true, advanced: true,
        options: [
          { value: 1, label: "RotSprite" },
          { value: 3, label: "Shear" },
          { value: 2, label: "Nearest" },
        ],
        hint: "RotSprite keeps outlines smooth and tidy at any angle. Shear slides whole rows and columns, so every pixel of the art is kept exactly. Nearest is the raw pixel rotation." },
      ...objectSplit,
      ...wave(270),
      gapFill, delay, { ...dwell, showIf: { param: "mode", values: [0] } },
      ...feather(0),
    ],
  },
  {
    id: "lean",
    label: "Lean",
    blurb: "Trees, posts, tall plants sway as one",
    tip: "Paint the whole tall object. The top leans side to side and the base stays put; each row slides as a whole, so nothing tears.",
    icon: [
      ".....###..",
      "....#####.",
      "....#####.",
      "....####..",
      ".....##...",
      ".....#....",
      "....##....",
      "....#.....",
      "....#.....",
      "..######..",
    ],
    params: [
      strength("Lean", 1, 6, "How far the top moves to each side."),
      speed(1, 8),
      {
        id: "anchor", label: "Anchor", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Bottom" }, { value: 1, label: "Top" }],
        hint: "Bottom for things standing up, Top for things hanging down.",
      },
      {
        id: "toward", label: "Leans", min: 0, max: 2, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Both ways" }, { value: 1, label: "→ Right" }, { value: 2, label: "← Left" }],
        hint: "Both ways: it swings through its resting pose. Right or Left: it's pushed over to that side and comes back, as in a steady wind.",
      },
      { ...gusts(0), hint: "The wind swells and calms over the loop, so it sometimes barely moves. 0: every swing goes as far." },
      { id: "stiffness", label: "Stiffness", min: 0.5, max: 3, step: 0.05, default: 1.3, format: "num", advanced: true,
        hint: "1 leans like a straight pole. Higher bends only the upper part, like a tree trunk." },
      ...objectSplit,
      ...wave(90),
      gapFill, delay, dwell,
      ...feather(0),
    ],
  },
  {
    id: "pulse",
    label: "Pulse",
    blurb: "Hearts, crystals, glowing orbs",
    tip: "Paint the object. It grows evenly from its centre and settles back, at fixed seams so the art stays intact.",
    icon: [
      "..........",
      ".##...##..",
      "####.####.",
      "#########.",
      "#########.",
      ".#######..",
      "..#####...",
      "...###....",
      "....#.....",
      "..........",
    ],
    params: [
      strength("Grow", 1, 4, "How far each edge moves out."),
      speed(2, 8, "Beats"),
      {
        id: "beat", label: "Rhythm", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Smooth" }, { value: 1, label: "Heartbeat" }],
        hint: "Heartbeat: two quick thumps, then rest.",
      },
      ...objectSplit,
      ...wave(90, { outward: true }),
      { ...gapFill, retired: true }, delay, { ...dwell, showIf: { param: "beat", values: [0] } },
      ...feather(0),
    ],
  },
  {
    id: "turn",
    label: "Turn",
    blurb: "Coins, pickups, looking around",
    tip: "Paint the object. Turn narrows it a little like it's rotating in 3D and back; Spin flips it all the way round like a coin.",
    icon: [
      "...####...",
      "..#....#..",
      ".#..##..#.",
      ".#.#..#.#.",
      ".#.#..#.#.",
      ".#.#..#.#.",
      ".#..##..#.",
      "..#....#..",
      "...####...",
      "..........",
    ],
    params: [
      {
        id: "mode", label: "Mode", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Turn" }, { value: 1, label: "Spin" }],
      },
      { id: "angle", label: "Turn", min: 5, max: 80, step: 1, default: 35, format: "deg",
        hint: "How far it turns away before coming back.", showIf: { param: "mode", values: [0] } },
      speed(1, 8),
      {
        id: "axis", label: "Axis", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Vertical" }, { value: 1, label: "Horizontal" }],
        hint: "Vertical turns left and right like a coin. Horizontal flips top over bottom.",
      },
      { id: "back", label: "Back side", min: 0, max: 1, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Mirrored" }, { value: 1, label: "Same" }],
        showIf: { param: "mode", values: [1] } },
      ...objectSplit,
      ...wave(90),
      gapFill, delay, { ...dwell, showIf: { param: "mode", values: [0] } },
      ...feather(0),
    ],
  },
  {
    id: "bounce",
    label: "Bounce",
    blurb: "Hops with squash on landing",
    tip: "Paint the whole object. It hops, stretches while in the air and squashes when it lands. Give it some room above.",
    icon: [
      "...####...",
      "..######..",
      "..#.##.#..",
      "..######..",
      "..........",
      "....#.....",
      "..........",
      ".########.",
      "##########",
      "..........",
    ],
    params: [
      strength("Height", 2, 12, "How high it hops."),
      speed(1, 8, "Hops"),
      { id: "squash", label: "Squash", min: 0, max: 4, step: 0.1, default: 1, format: "px",
        hint: "How much it flattens on landing and stretches in the air." },
      { id: "pause", label: "Pause", min: 0, max: 0.8, step: 0.01, default: 0, format: "pct",
        hint: "Rest on the ground between hops, as part of each cycle." },
      { id: "volume", label: "Volume", min: 0, max: 1, step: 0.01, default: 0.6, format: "pct", advanced: true, showIf: { param: "squash", above: 0 },
        hint: "Gets wider when squashed and thinner in the air." },
      ...objectSplit,
      ...wave(90),
      gapFill, delay,
      ...feather(0),
    ],
  },
  {
    id: "dissolve",
    label: "Dissolve",
    blurb: "Ghosts, teleports, fading in and out",
    tip: "Paint the whole object. It dissolves pixel by pixel in a dither pattern, stays gone for a while and comes back. Gap fill decides what shows where it was.",
    icon: [
      "...####...",
      "..#.##.#..",
      ".##.#.##..",
      ".#.#.#.#..",
      "#.#...#.#.",
      ".#..#...#.",
      "#...#.#...",
      "..#.....#.",
      "#...#.....",
      "..........",
    ],
    params: [
      speed(1, 4),
      {
        id: "pattern", label: "Pattern", min: 0, max: 4, step: 1, default: 0, kind: "select",
        options: [{ value: 0, label: "Dither" }, { value: 1, label: "Noise" }, { value: 2, label: "Wipe" }, { value: 3, label: "Burn" }, { value: 4, label: "Fade" }],
        hint: "Dither: an even checker pattern thins it out, like a classic fade. Noise: pixels go at random. Wipe: it dissolves from one side to the other with a dithered edge. Burn: it burns away like paper, a glowing edge with a charred band behind it and sparks lifting off, only on the art itself, then fades back in. Fade: the whole of it goes see-through, which adds new colours.",
      },
      { ...direction("Wipes toward", 0), showIf: { param: "pattern", values: [2, 3] },
        hint: "Where the dissolve travels: the opposite side goes first." },
      { id: "embers", label: "Embers", min: 0, max: 1, step: 0.01, default: 0.5, format: "pct", showIf: { param: "pattern", values: [3] },
        hint: "How many sparks lift off the burning edge." },
      {
        id: "glow", label: "Colours", min: 0, max: 2, step: 1, default: 0, kind: "select", showIf: { param: "pattern", values: [3] },
        options: [{ value: 0, label: "Fire" }, { value: 1, label: "From the art" }, { value: 2, label: "Pick" }],
        hint: "Fire: a yellow and orange glowing edge, sparks that cool from white-hot through yellow and orange to red (adds those colours). From the art: the art's warmest bright colour for the edge and sparks. Pick: your colour. The charred band is always the art's darkest colour.",
      },
      { id: "edge", label: "Edge width", min: 1, max: 4, step: 1, default: 1, format: "px", showIf: { param: "pattern", values: [3] },
        hint: "How wide the glowing edge is. The charred band behind it grows with it." },
      { id: "fade", label: "Fade time", min: 0.05, max: 0.5, step: 0.01, default: 0.2, format: "pct",
        hint: "How much of each cycle dissolving out takes (coming back takes as long)." },
      { id: "gone", label: "Gone for", min: 0, max: 0.9, step: 0.01, default: 0.2, format: "pct",
        hint: "How much of each cycle it stays gone. The rest of the cycle it's fully there." },
      ...objectSplit,
      ...wave(0),
      gapFill, delay,
    ],
  },
];

/**
 * Effects on an empty layer (rain on a layer of its own) work with the
 * picture under it: they light, tint and take their colours from what you
 * see there. Zones from before this saw an empty layer, and keep doing so.
 */
const beneath: ParamDef = {
  id: "beneath", label: "Reads", min: 0, max: 1, step: 1, default: 1, kind: "select", advanced: true, retired: true,
  options: [{ value: 1, label: "Layers below" }, { value: 0, label: "This layer" }],
  hint: "On an empty layer: whether the effect works with the picture on the layers below it, or only with its own.",
};

/** Shimmer and Palette cycle change the art's own pixels: they need some on their layer. */
export const readsBelow = (id: BehaviourId) => EFFECTS.has(id) && id !== "shimmer" && id !== "cycle";

/** How a mode plays now (On), or as zones from before that keep playing (Off; see ADDED_PARAMS in persist.ts). */
const nowOn = (id: string, label: string, hint: string): ParamDef => ({
  id, label, min: 0, max: 1, step: 1, default: 1, kind: "select", advanced: true, retired: true,
  options: [{ value: 1, label: "On" }, { value: 0, label: "Off" }], hint,
});
const tintAlone = nowOn("tintAlone", "Tint alone", "Whether a picked colour lights the scene while Darkness and Brighten are both 0.");
const NOW_ON: Partial<Record<BehaviourId, ParamDef>> = {
  relight: tintAlone, emit: tintAlone, wander: tintAlone,
  smoke: nowOn("clearSky", "See-through", "Over nothing, a picked colour fades by being see-through."),
  stars: nowOn("faintTwinkle", "Faint twinkle", "At a low Twinkle, a few of the stars still dim."),
};

/** What each setting is about, where it means the same in every mode. */
const GROUP: Record<ParamGroup, string[]> = {
  what: ["source", "sensitivity", "maxSize", "whole", "clip", "where", "highlights", "count", "depth", "layers", "spacing", "style", "place", "srcX", "srcY",
    "endX", "endY", "lightX", "lightY", "sourceX", "sourceY", "layout", "variation", "variety", "pick", "share", "drawings", "motes", "shooting", "glints", "ripples",
    "embers", "beneath", "reach", "splashes", "sparkle", "lights", "rings"],
  motion: ["strength", "direction", "gusts", "spread", "path", "flutter", "follow", "stiffness", "roots", "pivot", "pivotX", "pivotY", "flow", "softness", "widen",
    "sway", "jitter", "fall", "land", "travel", "distance", "gravity", "wobble", "drag", "bounds", "arc", "turn", "motion", "reverse", "order", "drift", "centre",
    "tumble", "loops", "loopSize", "lick", "waveLength", "tongue", "squash", "volume", "angle", "axis", "toward", "pin", "band", "sheets", "riseCurve", "meteorWay",
    "perspective", "amount", "mode", "ramp", "opening"],
  timing: ["speed", "pace", "pause", "delay", "dwell", "hold", "life", "rate", "rest", "gone", "together", "glintSpeed", "rippleSpeed", "puffRate", "bursts", "double",
    "flash", "beat", "twinkle", "blink", "flicker", "shimmer", "lightning"],
  look: [],
  pieces: ["split", "pieceSize", "stagger", "blades", "bladeLength", "anchor"],
  smoothing: ["wave", "waveFrom", "waveDir", "waveHold", "waveBand", "feather", "inbetween"],
};
const GROUP_OF = new Map(Object.entries(GROUP).flatMap(([g, ids]) => ids.map((id) => [id, g as ParamGroup])));
/** Where a mode uses a setting for something else. */
const GROUP_HERE: Partial<Record<BehaviourId, Record<string, ParamGroup>>> = {
  breathe: { depth: "motion" },
  stretch: { anchor: "motion", direction: "motion", shape: "motion" },
  lean: { anchor: "motion" },
  dissolve: { fade: "timing" },
  shine: { mode: "what", turn: "motion" },
  glow: { mode: "what" },
  sparkle: { direction: "motion" },
  boil: { amount: "motion" },
  caustics: { amount: "look" },
  cycle: { ramp: "what" },
  wave: { spread: "motion" },
  letters: { spread: "timing" },
  clouds: { mode: "what", depth: "motion" },
};

function groupHere(def: BehaviourDef, p: ParamDef): ParamGroup {
  const here = GROUP_HERE[def.id]?.[p.id];
  if (here) return here;
  // Variation belongs to the pieces where there are pieces to vary.
  if (p.id === "variation" && def.params.some((q) => q.id === "split")) return "pieces";
  return GROUP_OF.get(p.id) ?? "look";
}

export const BEHAVIOURS: BehaviourDef[] = DEFS.map((def) => ({
  ...def,
  params: [...def.params, ...(NOW_ON[def.id] ? [NOW_ON[def.id]!] : []), ...(readsBelow(def.id) ? [beneath] : [])].map((p) => ({ ...p, group: groupHere(def, p) })),
}));

const BY_ID = new Map(BEHAVIOURS.map((b) => [b.id, b]));

export function getBehaviour(id: BehaviourId): BehaviourDef {
  return BY_ID.get(id)!;
}

export function defaultParams(id: BehaviourId): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of getBehaviour(id).params) out[p.id] = p.default;
  return out;
}

/** Whether a param's control is shown, given the zone's other settings. */
export function paramVisible(p: ParamDef, params: Record<string, number>, def: BehaviourDef) {
  if (p.retired && param(params, def, p.id) === p.default) return false;
  if (!p.showIf) return true;
  const holds = (c: Condition): boolean => {
    const v = param(params, def, c.param);
    return ((!c.values || c.values.includes(v)) && (c.above === undefined || v > c.above)) || !!c.or?.some(holds);
  };
  return (Array.isArray(p.showIf) ? p.showIf : [p.showIf]).every(holds);
}

/** Read a param, falling back to the behaviour default (old saves, new params). */
export function param(params: Record<string, number>, def: BehaviourDef, id: string): number {
  const v = params[id];
  if (v !== undefined && Number.isFinite(v)) return v;
  return def.params.find((p) => p.id === id)?.default ?? 0;
}

/**
 * Mask tint per zone slot. Bright enough to read over dark and light art, and
 * clear of the UI's own meanings: no mint (the accent and selection), amber
 * (warnings), violet (effects) or red (errors).
 */
export const ZONE_COLORS = [
  "#5cc8ff", "#d4b483", "#f772d8", "#c6f25a", "#8f9bff",
  "#4be3e3", "#ff9a7a", "#ffe066", "#b8e0ff", "#e0a3c8",
];

export function zoneColor(zoneId: number) {
  return ZONE_COLORS[(zoneId - 1) % ZONE_COLORS.length];
}

/**
 * A second paint inside the area, with the marking tool (stored as `zone.tree`):
 * Falling leaves' tree, the ground rain and snow land on. The setting that
 * turns it on, what the paint is called, and the note when painting turns it on.
 */
export function markedPaint(behaviour: BehaviourId) {
  if (behaviour === "falling") return { param: "source", value: 2, what: "tree", note: "Fall from switched to Painted tree: leaves let go where you paint" };
  if (behaviour === "rain") return { param: "land", value: 1, what: "ground", note: "Splash switched to Painted ground: drops splash where you paint" };
  if (behaviour === "snow") return { param: "land", value: 1, what: "ground", note: "Land switched to Painted ground: flakes settle where you paint" };
  if (behaviour === "drip") return { param: "source", value: 1, what: "ledges", note: "Drips from switched to Painted: paint ledges at the top of the area, and puddles lower down to land on" };
  if (behaviour === "wind") return { param: "roots", value: 5, what: "roots", note: "Roots switched to Painted: strands hold where you paint" };
  return null;
}

/** Zones that cover their whole layer instead of a painted area. */
export function isWholeLayer(z: { behaviour: BehaviourId; params: Record<string, number> }) {
  if (isClipped(z)) return true;
  // Through `param`: a zone saved before a setting existed has its default.
  const P = (id: string) => param(z.params, getBehaviour(z.behaviour), id);
  if (z.behaviour === "stars" || z.behaviour === "rain" || z.behaviour === "snow") return P("source") === 2;
  if (z.behaviour === "relight") return P("whole") !== 0;
  // Whole layer by default.
  if (z.behaviour === "lightning" || z.behaviour === "rays") return P("whole") !== 0;
  return (z.behaviour === "shine" || z.behaviour === "sparkle" || z.behaviour === "glow" || z.behaviour === "light" || z.behaviour === "wander" ||
    z.behaviour === "caustics") && P("whole") === 1;
}

/** Effects that can be clipped to the zone below, and the zones they can clip onto. */
export const CLIPPABLE = new Set<BehaviourId>(["relight", "shine"]);
export const CLIP_BASES = new Set<BehaviourId>(["snow", "rain", "drip", "falling", "particles", "smoke", "stars"]);

export function isClipped(z: { behaviour: BehaviourId; params: Record<string, number> }) {
  return CLIPPABLE.has(z.behaviour) && param(z.params, getBehaviour(z.behaviour), "clip") === 1;
}

/**
 * The zone `zones[i]` clips onto: the nearest zone below it that isn't
 * clipped itself. Undefined when it isn't clipped or there is nothing it
 * can clip onto (then it draws nothing).
 */
export function clipBase<Z extends { behaviour: BehaviourId; params: Record<string, number> }>(zones: Z[], i: number): Z | undefined {
  if (!isClipped(zones[i])) return undefined;
  let j = i - 1;
  while (j >= 0 && isClipped(zones[j])) j--;
  return j >= 0 && CLIP_BASES.has(zones[j].behaviour) ? zones[j] : undefined;
}

/** A zone with the zone it clips onto and the effects clipped to it, as soloing shows them. */
export function clipGroup<Z extends { id: number; behaviour: BehaviourId; params: Record<string, number> }>(zones: Z[], id: number): Set<number> {
  const out = new Set([id]);
  const i = zones.findIndex((z) => z.id === id);
  if (i < 0) return out;
  const base = clipBase(zones, i) ?? zones[i];
  out.add(base.id);
  for (let j = 0; j < zones.length; j++) if (clipBase(zones, j) === base) out.add(zones[j].id);
  return out;
}

/**
 * Day & night, parked: not offered for now. The engine is renderDaynight in
 * lights.ts; its comment says how to bring the mode back.
 */
export const DAYNIGHT_PARKED: Omit<BehaviourDef, "id"> & { id: string } = {
    id: "daynight",
    label: "Day & night",
    blurb: "The scene sinks into night and wakes again",
    tip: "Covers the whole layer, nothing to paint. Over the loop the day passes: the sun crosses the sky shading the art, dusk falls, night holds, and dawn comes back. Add Stars or Glowing lights above it for the night.",
    icon: [
      "......##..",
      ".......##.",
      ".......##.",
      "......##..",
      "..........",
      "..#.......",
      ".###......",
      "..#.......",
      "##########",
      "#.#.#.#.#.",
    ],
    params: [
      { ...appliesTo, default: 1 },
      { id: "darkness", label: "Night", min: 1, max: 4, step: 1, default: 2, format: "steps",
        hint: "How many palette steps darker the scene gets at night." },
      { id: "night", label: "Night length", min: 0, max: 0.6, step: 0.01, default: 0.3, format: "pct",
        hint: "How much of the day is full night." },
      { id: "dusk", label: "Dusk length", min: 0.05, max: 0.4, step: 0.01, default: 0.15, format: "pct",
        hint: "How long dusk and dawn each take. The rest of the day is daylight." },
      {
        id: "sun", label: "Sun", min: 0, max: 1, step: 1, default: 1, kind: "select",
        options: [{ value: 0, label: "Off" }, { value: 1, label: "Shading" }],
        hint: "Shading: during the day a sun crosses from left to right and shades the art's shape.",
      },
      { ...speed(1, 4, "Day length"), hint: "How long one day lasts. A longer loop fits more days." },
      ...flatSurface,
      delay,
      ...wave(0, { effect: true }),
    ],
  };


/**
 * Zones other zones can be stacked on: every one that moves pixels. They
 * take their colours from the picture as it is (fire and flicker step
 * brighter from there), so what the zones on them did comes along.
 */
export const CARRIERS = new Set<BehaviourId>(BEHAVIOURS.map((b) => b.id).filter((id) => !EFFECTS.has(id)));

type Stackable = { id: number; behaviour: BehaviourId; params: Record<string, number>; on?: number };

/** Whether a zone can be stacked on another at all. */
export const canRide = (z: Stackable) => !isClipped(z) && !isWholeLayer(z);

/**
 * For each zone, the zone it is stacked on, or undefined. A stack holds when
 * the base is a carrier lower in the list, with only zones already stacked
 * on it (or clipped to those) in between, the way clipping works. So the
 * list order decides, and a stack can never loop.
 */
export function stackBases<Z extends Stackable>(zones: Z[]): (Z | undefined)[] {
  const out: (Z | undefined)[] = [];
  const at = new Map<number, number>();
  // Whether zones[k] sits (directly or further up) on the zone with id `id`.
  const above = (k: number, id: number): boolean => {
    for (let m: number | undefined = k; m !== undefined;) {
      const z: Z = zones[m];
      const b = out[m] ?? (isClipped(z) ? clipBase(zones, m) : undefined);
      if (!b) return false;
      if (b.id === id) return true;
      m = at.get(b.id);
    }
    return false;
  };
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const j = z.on === undefined ? undefined : at.get(z.on);
    let base: Z | undefined;
    if (j !== undefined && canRide(z) && CARRIERS.has(zones[j].behaviour)) {
      let ok = true;
      for (let k = j + 1; k < i && ok; k++) ok = above(k, zones[j].id);
      if (ok) base = zones[j];
    }
    out.push(base);
    at.set(z.id, i);
  }
  return out;
}

/**
 * How deep each zone sits in a stack (0 = on nothing). Effects clipped to a
 * zone go with it. Deeper zones animate first.
 */
export function stackDepths<Z extends Stackable>(zones: Z[], bases = stackBases(zones)): number[] {
  const at = new Map(zones.map((z, i) => [z.id, i]));
  const depth: number[] = [];
  for (let i = 0; i < zones.length; i++) {
    const b = bases[i] ?? (isClipped(zones[i]) ? clipBase(zones, i) : undefined);
    depth.push(b ? depth[at.get(b.id)!] + (bases[i] ? 1 : 0) : 0);
  }
  return depth;
}

/** Ids of every zone stacked on `id`, however far up. */
export function stackRiders<Z extends Stackable>(zones: Z[], id: number, bases = stackBases(zones)): number[] {
  const on = new Set([id]);
  const out: number[] = [];
  for (let i = 0; i < zones.length; i++) {
    const b = bases[i];
    if (b && on.has(b.id)) on.add(zones[i].id), out.push(zones[i].id);
  }
  return out;
}

/**
 * What soloing a zone shows: the zone, the zones it is stacked on and the
 * ones stacked on it, each with the effects clipped to it.
 */
export function soloGroup<Z extends Stackable>(zones: Z[], id: number): Set<number> {
  const bases = stackBases(zones);
  const at = new Map(zones.map((z, i) => [z.id, i]));
  const ids = [id, ...stackRiders(zones, id, bases)];
  for (let i = at.get(id); i !== undefined && bases[i];) {
    ids.push(bases[i]!.id);
    i = at.get(bases[i]!.id);
  }
  const out = new Set<number>();
  for (const k of ids) for (const j of clipGroup(zones, k)) out.add(j);
  return out;
}

