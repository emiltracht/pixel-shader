import { useEffect, useRef } from "react";

/**
 * Landing-page backdrop: sharks seen from above, swimming across a dark pool
 * drawn as a grid of glyph tiles. A hammerhead, a spotted shark, a dark reef
 * shark, a small pup and a few dim little ones further down each wander on
 * their own heading, leave the screen and come back in from another edge;
 * far off, small groups keep company, each following its leader at its own
 * spot and pace. Their bodies follow the path the head took,
 * so they bend through turns, and a tailbeat runs down them on top of that.
 * Each shark is a dense cloud of samples over its outline, shaded with its
 * markings; samples are binned into cells, and a cell the body fills becomes
 * a tile with a glyph for its tone, while thin edges and fin tips are loose
 * rings. Backs are lit green, edges fall off darker and bluer. Under it all,
 * a dim ASCII nebula of currents drifts by (after emil.art's). Everything dims a little behind elements marked `data-quiet` (its
 * value, 0–1, is how much light gets through; 0.3 if empty) and around the
 * middle, where a frosted haze sits behind the content.
 */

const CELL = 12;
const FONT = '600 9px ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace';
/** Dark to light: our greens, from --color-accent-ink up through --color-accent to pale mint. */
const RAMP = ["#06231a", "#083223", "#0a422e", "#0c573c", "#0b704d", "#0a8f62", "#0aa874", "#0dc888", "#0fe69e", "#5ef0bb", "#a4f7d7", "#d8fcee"];
/** The same steps in deep-water blue, for the shadowed edges. */
const BLUE = ["#061826", "#082236", "#0a2d48", "#0c3a5e", "#0e4a78", "#105c92", "#1470aa", "#1f88c2", "#36a2d8", "#62bde6", "#9ad5f0", "#d0ecf9"];
/** A yellower green, for sharks tinted that way. */
const LIME = ["#11230a", "#18330c", "#22450f", "#2e5c12", "#3c7614", "#4c9416", "#5cad18", "#70c81c", "#8ae324", "#aef060", "#cdf79f", "#e9fcd6"];
/**
 * Our green, a step towards lime, and four small steps towards blue (never all
 * the way). A cell takes the step nearest its samples' blueness, nudged by its
 * shark's own tint.
 */
const GREENS = [
  RAMP.map((c, i) => mix(c, LIME[i], 0.2)),
  RAMP,
  ...[0.11, 0.22, 0.33, 0.45].map((t) => RAMP.map((c, i) => mix(c, BLUE[i], t))),
];
/** Where plain green sits in GREENS, and how many blue steps follow it. */
const GREEN = 1;
const BLUES = GREENS.length - 1 - GREEN;
/** Quieter colours to draw from: grey, brown, ochre, rust. */
const GREY = ["#141716", "#1c201f", "#252a29", "#313736", "#3f4645", "#4f5755", "#616a68", "#747d7b", "#8a9290", "#a3aaa8", "#bfc4c3", "#dde0df"];
const BROWN = ["#1c140e", "#261b13", "#33241a", "#433022", "#553e2c", "#6a4e38", "#7f5f45", "#957255", "#ab876a", "#c1a085", "#d6bba5", "#ebd9cb"];
const OCHRE = ["#1e1a0c", "#2a2410", "#383015", "#483e1b", "#5a4e22", "#6e602b", "#827236", "#978643", "#ac9b57", "#c1b173", "#d5c897", "#eae1c2"];
const RUST = ["#22140c", "#2f1b10", "#3e2415", "#50301b", "#643d22", "#7a4b2b", "#8f5a35", "#a46b43", "#b88058", "#cb9875", "#ddb59c", "#eed6c7"];
/** Our green pulled some way towards another colour, so every shark keeps a green tint. */
const towards = (other: string[], t: number) => RAMP.map((c, i) => mix(c, other[i], t));
/**
 * Most sharks get one of these instead of plain green: sage, olive and moss
 * greens, and now and then a green-tinted grey, brown, ochre or rust (only
 * plain green is bright). The odds are per shark; whatever's left stays plain
 * green, with its slight lime or blue lean.
 */
const FAMILIES = [towards(GREY, 0.45), towards(OCHRE, 0.4), towards(BROWN, 0.4), towards(GREY, 0.65), towards(BROWN, 0.62), towards(OCHRE, 0.6), towards(RUST, 0.58)];
const FAMILY_ODDS = [0.17, 0.14, 0.12, 0.07, 0.06, 0.05, 0.04];
/** From this one on, the families are the quieter colours, which big sharks take half as often. */
const QUIET = 3;
const HUES = [...GREENS, ...FAMILIES];
/** Glyph on each tile, light marks on dark tiles through to dense ones on bright tiles. */
const TILE = ":;tts%%SSX88";
/** Loose marks for edges and drifting specks. */
const LOOSE = "o°·'-";
const STEP = 1 / 60;
/** Samples per cell side, so bodies fill without holes. */
const DENSE = 2.2;
/** Fraction of a cell a body must cover to get a full tile. */
const SOLID = 0.42;
const SPECKS = 0.006; // per grid cell
/** All the sharks are drawn this much dimmer, so they stay in the background. */
const SHARK_LIGHT = 0.64;

type Kind = {
  /** Length, in units of the screen's shorter side. */
  len: number;
  speed: number;
  /** Half-width at the widest, as a fraction of the length. */
  girth: number;
  hammer?: boolean;
  /** Tone of the back (0–1 on the ramp), and of the darker edges and fins. */
  back: number;
  edge: number;
  spots?: number;
  /** Lighter fin tips, as on a whitetip. */
  tips?: boolean;
  /** Tailbeats per second. */
  beat: number;
  /** How much light gets through to a shark swimming deeper down. */
  dim?: number;
  /** Sharks with the same group swim together: the first one listed leads. */
  group?: number;
};

const KINDS: Kind[] = [
  { len: 0.34, speed: 0.055, girth: 0.085, hammer: true, back: 0.66, edge: 0.32, beat: 0.75 },
  { len: 0.26, speed: 0.05, girth: 0.095, back: 0.8, edge: 0.44, spots: 0.4, beat: 0.9 },
  { len: 0.3, speed: 0.06, girth: 0.09, back: 0.42, edge: 0.16, tips: true, beat: 0.8 },
  { len: 0.18, speed: 0.07, girth: 0.09, back: 0.62, edge: 0.32, beat: 1.1 },
  // Deeper down: small, slow and dim.
  { len: 0.13, speed: 0.04, girth: 0.09, back: 0.55, edge: 0.26, beat: 1.3, dim: 0.36 },
  { len: 0.1, speed: 0.035, girth: 0.09, back: 0.5, edge: 0.24, beat: 1.4, dim: 0.28 },
  { len: 0.15, speed: 0.04, girth: 0.085, hammer: true, back: 0.5, edge: 0.24, beat: 1.1, dim: 0.3 },
  // Further still.
  { len: 0.08, speed: 0.03, girth: 0.09, back: 0.5, edge: 0.24, beat: 1.6, dim: 0.22 },
  { len: 0.09, speed: 0.03, girth: 0.09, back: 0.55, edge: 0.26, spots: 0.3, beat: 1.5, dim: 0.2 },
  { len: 0.07, speed: 0.025, girth: 0.09, back: 0.5, edge: 0.24, beat: 1.7, dim: 0.18 },
  { len: 0.11, speed: 0.035, girth: 0.085, hammer: true, back: 0.5, edge: 0.24, beat: 1.3, dim: 0.22 },
  // Far off, in company: a three, a pair of hammerheads and a four.
  { len: 0.13, speed: 0.04, girth: 0.09, back: 0.6, edge: 0.28, beat: 1.2, dim: 0.34, group: 1 },
  { len: 0.12, speed: 0.04, girth: 0.09, back: 0.55, edge: 0.26, beat: 1.35, dim: 0.3, group: 1 },
  { len: 0.14, speed: 0.04, girth: 0.09, back: 0.62, edge: 0.3, spots: 0.3, beat: 1.1, dim: 0.32, group: 1 },
  { len: 0.15, speed: 0.042, girth: 0.085, hammer: true, back: 0.58, edge: 0.28, beat: 1.05, dim: 0.3, group: 2 },
  { len: 0.14, speed: 0.042, girth: 0.085, hammer: true, back: 0.54, edge: 0.26, beat: 1.2, dim: 0.27, group: 2 },
  { len: 0.1, speed: 0.035, girth: 0.09, back: 0.55, edge: 0.26, beat: 1.5, dim: 0.25, group: 3 },
  { len: 0.09, speed: 0.035, girth: 0.09, back: 0.5, edge: 0.24, beat: 1.65, dim: 0.22, group: 3 },
  { len: 0.11, speed: 0.035, girth: 0.09, back: 0.58, edge: 0.26, beat: 1.4, dim: 0.24, group: 3 },
  { len: 0.095, speed: 0.035, girth: 0.09, back: 0.5, edge: 0.24, spots: 0.3, beat: 1.55, dim: 0.22, group: 3 },
  { len: 0.12, speed: 0.038, girth: 0.09, back: 0.58, edge: 0.27, beat: 1.3, dim: 0.3, group: 4 },
  { len: 0.11, speed: 0.038, girth: 0.09, back: 0.54, edge: 0.25, spots: 0.3, beat: 1.45, dim: 0.27, group: 4 },
  { len: 0.13, speed: 0.04, girth: 0.085, hammer: true, back: 0.56, edge: 0.26, beat: 1.15, dim: 0.29, group: 5 },
  { len: 0.12, speed: 0.04, girth: 0.085, hammer: true, back: 0.52, edge: 0.25, beat: 1.25, dim: 0.26, group: 5 },
  { len: 0.11, speed: 0.04, girth: 0.085, hammer: true, back: 0.5, edge: 0.24, beat: 1.35, dim: 0.24, group: 5 },
  { len: 0.1, speed: 0.033, girth: 0.09, back: 0.52, edge: 0.25, tips: true, beat: 1.5, dim: 0.24, group: 6 },
  { len: 0.11, speed: 0.033, girth: 0.09, back: 0.55, edge: 0.26, beat: 1.4, dim: 0.26, group: 6 },
  { len: 0.09, speed: 0.033, girth: 0.09, back: 0.5, edge: 0.24, beat: 1.6, dim: 0.22, group: 6 },
  { len: 0.1, speed: 0.033, girth: 0.09, back: 0.53, edge: 0.25, beat: 1.55, dim: 0.23, group: 6 },
];

/** Two #rrggbb colours mixed, t of the way from a to b. */
function mix(a: string, b: string, t: number) {
  const ch = (c: string, i: number) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16);
  return "#" + [0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, "0")).join("");
}

function hash(n: number) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 2D value noise in 0–1. */
function noise(x: number, y: number, seed: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (i: number, j: number) => hash(((xi + i) * 73856093) ^ ((yi + j) * 19349663) ^ seed);
  const a = at(0, 0) + (at(1, 0) - at(0, 0)) * sx;
  const b = at(0, 1) + (at(1, 1) - at(0, 1)) * sx;
  return a + (b - a) * sy;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Is (u, v) inside the triangle a, b, c? Points are [u, v]. */
function inTri(u: number, v: number, a: number[], b: number[], c: number[]) {
  const d1 = (u - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (v - b[1]);
  const d2 = (u - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (v - c[1]);
  const d3 = (u - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (v - a[1]);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/** Half-width of the trunk at u (0 = snout, 1 = tail tip), as a fraction of the length. */
function trunk(k: Kind, u: number) {
  const g = k.girth;
  if (k.hammer && u < 0.09) return g * 0.45;
  if (u < 0.2) return g * Math.pow(Math.sin((u / 0.2) * (Math.PI / 2)), 0.55);
  if (u < 0.78) return g * (0.16 + 0.84 * Math.pow(1 - (u - 0.2) / 0.58, 1.3));
  // The tail fin, seen edge-on from above: a thin blade.
  return g * 0.16 * (1 - (u - 0.78) / 0.22) + 0.006;
}

/**
 * The shark's outline from above, filled with samples: u along the body, v
 * across it (both in lengths), the tone there and how blue. `n` is samples along the
 * length; they're spaced the same across.
 */
function model(k: Kind, n: number, seed: number) {
  const out: number[] = [];
  const g = k.girth;
  // Pectorals swept back from the shoulders; small pelvics further down.
  const pecRoot = trunk(k, 0.24);
  const pec = [
    [0.22, pecRoot * 0.8],
    [0.42, g * 2.7],
    [0.35, pecRoot * 0.7],
  ];
  const pelRoot = trunk(k, 0.6);
  const pel = [
    [0.58, pelRoot * 0.6],
    [0.67, pelRoot + g * 0.75],
    [0.65, pelRoot * 0.5],
  ];
  const span = k.hammer ? g * 3.2 : g * 2.8;
  const across = Math.ceil(n * span * 2);
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const half = trunk(k, u);
    for (let j = 0; j <= across; j++) {
      const v = -span + (2 * span * j) / across;
      const a = Math.abs(v);
      let fin = 0;
      let inside = a <= half;
      if (!inside && k.hammer) {
        // The hammer: a broad bar with a rounded front and swept-back ends.
        const reach = g * 3;
        const front = 0.012 + 0.02 * (a / reach) ** 2;
        inside = a <= reach && u >= front && u <= front + 0.055 - 0.02 * (a / reach);
        fin = inside ? 0.4 : 0;
      }
      if (!inside && (inTri(u, a, pec[0], pec[1], pec[2]) || inTri(u, a, pel[0], pel[1], pel[2]))) {
        inside = true;
        fin = 1;
      }
      if (!inside) continue;
      // Lit along the spine, falling off darker and bluer towards the edges and on the fins.
      const side = half > 0 ? Math.min(1, a / half) : 1;
      const shade = Math.max(Math.pow(side, 1.5), fin * 0.75);
      let tone = k.back + (k.edge - k.back) * shade;
      let blue = Math.max(Math.pow(side, 2.4), fin * 0.6);
      if (k.spots) tone -= k.spots * smooth(0.62, 0.78, noise(u * 26, v * 26, seed));
      if (k.tips && ((fin && a > g * 2.4) || u > 0.9)) (tone = 0.8), (blue = 0.2);
      // A little grain so neighbouring tiles differ.
      tone += (noise(u * 60, v * 60, seed + 9) - 0.5) * 0.24;
      out.push(u, v, Math.max(0, Math.min(0.999, tone)), blue);
    }
  }
  return new Float32Array(out);
}

/** Rows per hue in the atlas: the tiles, then each loose mark. */
const BLOCK = 1 + LOOSE.length;

function atlas(dpr: number) {
  const c = document.createElement("canvas");
  c.width = RAMP.length * CELL * dpr;
  c.height = HUES.length * BLOCK * CELL * dpr;
  const g = c.getContext("2d")!;
  g.scale(dpr, dpr);
  g.font = FONT;
  g.textAlign = "center";
  g.textBaseline = "middle";
  HUES.forEach((ramp, hue) => {
    const top = hue * BLOCK * CELL;
    ramp.forEach((color, i) => {
      const x = i * CELL;
      // First row: an outlined tile per tone, its glyph in a contrasting tone.
      g.fillStyle = color;
      g.fillRect(x + 1, top + 1, CELL - 2, CELL - 2);
      g.strokeStyle = ramp[Math.min(ramp.length - 1, i + 2)];
      g.globalAlpha = 0.55;
      g.lineWidth = 1;
      g.strokeRect(x + 1.5, top + 1.5, CELL - 3, CELL - 3);
      g.globalAlpha = 1;
      g.fillStyle = i < 7 ? ramp[Math.min(ramp.length - 1, i + 5)] : ramp[1];
      g.fillText(TILE[i], x + CELL / 2, top + CELL / 2 + 0.5);
      // Next rows: each loose mark in this tone.
      g.fillStyle = color;
      for (let k = 0; k < LOOSE.length; k++) g.fillText(LOOSE[k], x + CELL / 2, top + (k + 1) * CELL + CELL / 2 + 0.5);
    });
  });
  return c;
}

// ---- The nebula underneath: emil.art's, dimmed and turned to deep water. ----

/** Characters from empty to dense; '■' is drawn as a tiny square, pixel-sharp at any font. */
const NEB_RAMP = " ..::-~=+■o%#";
/** Deep green → teal → sea blue, and a grey-blue for the densest cores. */
const NEB_HUES: [number, number, number][] = [[24, 112, 78], [32, 150, 128], [38, 128, 176], [30, 178, 138], [96, 122, 140]];
/** How much of the nebula shows: it sits well behind the sharks. */
const NEB_LIGHT = 0.5;
const NEB_FPS = 14;

const PERM = new Uint8Array(512);
{
  const p = Array.from({ length: 256 }, (_, i) => i);
  let s = 1337;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}
function pnoise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const X = xi & 255;
  const Y = yi & 255;
  const at = (i: number, j: number) => PERM[PERM[X + i] + Y + j] / 255;
  const u = smooth(0, 1, x - xi);
  const v = smooth(0, 1, y - yi);
  return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
}
function fbm(x: number, y: number, oct = 4) {
  let a = 0.5;
  let f = 1;
  let s = 0;
  for (let i = 0; i < oct; i++) {
    s += a * pnoise(x * f, y * f);
    f *= 2.03;
    a *= 0.5;
  }
  return s / (1 - 0.5 ** oct);
}

/**
 * Domain-warped noise folded into ridges (filaments and dark lanes, not
 * blobs), plotted as characters on the same grid as the sharks, kept off the
 * middle where the content sits.
 */
function nebula(g: CanvasRenderingContext2D, cols: number, rows: number, t: number) {
  const sc = 0.036;
  const drift = t * 0.045;
  const cx = cols / 2;
  const cy = rows / 2;
  const buckets: number[][] = NEB_HUES.map(() => []);
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      const x = q * sc;
      const y = r * sc;
      // Where the clouds are at all: two or three big masses.
      const mass = smooth(0.3, 0.6, fbm(x * 0.35 + 11.3, y * 0.35 - drift * 0.4, 3));
      const dx = (q - cx) / cols;
      const dy = (r - cy) / rows;
      const m = mass * (0.25 + 0.75 * smooth(0.08, 0.42, Math.sqrt(dx * dx * 1.2 + dy * dy * 2.2)));
      if (m < 0.03) continue;
      // Domain warp → ridges: long filaments with dark lanes between them.
      const wx = fbm(x + drift, y - drift * 0.6, 3);
      const wy = fbm(x + 5.2 - drift * 0.5, y + 1.3, 3);
      const n = fbm(x + 2.4 * wx, y + 2.4 * wy, 4);
      const ridge = Math.pow(1 - Math.abs(2 * n - 1), 3.2);
      const v = smooth(0.12, 0.8, m * (ridge * 0.9 + smooth(0.5, 0.9, n) * 0.4));
      if (v < 0.1) continue;
      const k = Math.min(NEB_RAMP.length - 1, 1 + Math.floor(v * (NEB_RAMP.length - 1)));
      // The warp field picks the hue; the densest cells go grey-blue.
      const hue = v > 0.78 ? 4 : Math.min(3, Math.floor(smooth(0.3, 0.7, wx) * 3.99));
      buckets[hue].push(q, r, k, v);
    }
  }
  buckets.forEach((cells, hue) => {
    const [R, G, B] = NEB_HUES[hue];
    for (let i = 0; i < cells.length; i += 4) {
      const x = cells[i] * CELL;
      const y = cells[i + 1] * CELL;
      const ch = NEB_RAMP[cells[i + 2]];
      g.fillStyle = `rgba(${R},${G},${B},${((0.1 + cells[i + 3] * 0.6) * NEB_LIGHT).toFixed(3)})`;
      if (ch === "■") g.fillRect(Math.round(x + CELL / 2 - 1.5), Math.round(y + CELL / 2 - 1.5), 3, 3);
      else g.fillText(ch, x + CELL / 2, y + CELL / 2);
    }
  });
}

type Shark = {
  kind: Kind;
  x: number;
  y: number;
  heading: number;
  /** Where the head has been, newest first: x, y pairs. */
  trail: number[];
  /** Where it's swimming to next, and how many places it has been since coming in. */
  tx: number;
  ty: number;
  legs: number;
  /** On its way off the screen. */
  leaving: boolean;
  seed: number;
  samples: Float32Array;
  /** In a group, the shark it follows, and its spot beside it: how far behind and to which side (in units). */
  lead?: Shark;
  along: number;
  side: number;
};

/**
 * The drawing, apart from React: `resize` after the canvas changes size,
 * then `draw(t)` with the time in seconds (it steps the swim up to `t`).
 * `water`, the same size, gets the nebula; `seed` picks where everyone starts.
 */
export function sharkScene(canvas: HTMLCanvasElement, water?: HTMLCanvasElement, seed = (Math.random() * 1e9) | 0) {
  const ctx = canvas.getContext("2d")!;
  const wctx = water?.getContext("2d");
  let wlast = -Infinity;
  let dpr = 1;
  let w = 0;
  let h = 0;
  let unit = 1;
  let cols = 0;
  let rows = 0;
  let glyphs = atlas(1);
  // Per cell, for the shark being drawn: samples landed, and their summed tone and blueness.
  let count = new Uint16Array(0);
  let tone = new Float32Array(0);
  let blue = new Float32Array(0);
  let sharks: Shark[] = [];
  let specks = new Float32Array(0);
  let sim = 0;
  let spawns = 1;

  // Lay the trail out straight behind the head, so a new shark arrives whole.
  const lay = (s: Shark) => {
    s.trail = [];
    const back = s.kind.len * unit * 1.3;
    for (let d = 0; d <= back; d += 2) s.trail.push(s.x - Math.cos(s.heading) * d, s.y - Math.sin(s.heading) * d);
  };

  /**
   * The content in the middle, as a rounded box around the elements marked
   * `data-avoid` (headline, drop field, buttons) plus a margin; measured each
   * frame. Without any (a test page), a box over the middle of the screen.
   */
  let zx = 0;
  let zy = 0;
  let zw = 1;
  let zh = 1;
  const zone = () => {
    const box = canvas.getBoundingClientRect();
    let l = Infinity;
    let tp = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    document.querySelectorAll("[data-avoid]").forEach((el) => {
      const e = el.getBoundingClientRect();
      if (!e.width || !e.height) return;
      l = Math.min(l, e.left - box.left);
      tp = Math.min(tp, e.top - box.top);
      r = Math.max(r, e.right - box.left);
      b = Math.max(b, e.bottom - box.top);
    });
    const m = unit * 0.06;
    if (l === Infinity) [l, tp, r, b] = [w * 0.25, h * 0.3, w * 0.75, h * 0.72];
    zx = (l + r) / 2;
    zy = (tp + b) / 2;
    zw = (r - l) / 2 + m;
    zh = (b - tp) / 2 + m;
  };
  /**
   * How far out (x, y) is from the content: 1 on the box's edge, less inside.
   * When the content spans nearly the whole width (phones), there's no way
   * round it, so sharks swim behind it instead: everywhere counts as clear.
   */
  const rim = (x: number, y: number) => (zw * 2 > w * 0.8 ? 9 : Math.pow(((x - zx) / zw) ** 4 + ((y - zy) / zh) ** 4, 0.25));

  // The next place to swim to, roughly the way it's already going, so sharks
  // cross the screen and leave rather than circle: every fourth leg off the
  // screen ahead, otherwise a spot ahead and outside the content.
  // Only one of the big sharks is on its way out at a time, and at most a
  // third of the deeper ones, so the screen never empties; the rest take
  // another lap first.
  const aim = (s: Shark) => {
    const r = (k: number) => hash(s.seed * 13 + s.legs * 5 + k);
    s.legs++;
    const tier = sharks.filter((o) => !o.lead && !o.kind.dim === !s.kind.dim);
    const out = tier.filter((o) => o !== s && o.leaving).length;
    s.leaving = s.legs % 4 === 0 && out < (s.kind.dim ? Math.ceil(tier.length / 3) : 1);
    if (s.leaving) {
      // Out through the nearest edge it's roughly facing, so it doesn't
      // wander half the screen on the way.
      const fx = Math.cos(s.heading);
      const fy = Math.sin(s.heading);
      const edges = [
        [fx > 0 ? (w - s.x) / fx : Infinity, 0],
        [fx < 0 ? -s.x / fx : Infinity, 1],
        [fy > 0 ? (h - s.y) / fy : Infinity, 2],
        [fy < 0 ? -s.y / fy : Infinity, 3],
      ].sort((p, q) => p[0] - q[0]);
      const m = unit * 0.5;
      const along = 0.15 + 0.7 * r(1);
      [s.tx, s.ty] = [
        [w + m, s.y + (along - 0.5) * h * 0.5],
        [-m, s.y + (along - 0.5) * h * 0.5],
        [s.x + (along - 0.5) * w * 0.5, h + m],
        [s.x + (along - 0.5) * w * 0.5, -m],
      ][edges[0][1]];
      return;
    }
    for (let k = 0; k < 16; k++) {
      s.tx = w * (0.1 + 0.8 * r(2 + 2 * k));
      s.ty = h * (0.1 + 0.8 * r(3 + 2 * k));
      const d = Math.hypot(s.tx - s.x, s.ty - s.y);
      const ahead = ((s.tx - s.x) * Math.cos(s.heading) + (s.ty - s.y) * Math.sin(s.heading)) / (d || 1);
      if (rim(s.tx, s.ty) > 1.15 && d > unit * 0.3 && ahead > 0.3) return;
    }
  };

  // Anywhere on screen but the content, swimming round it (one way or the
  // other) rather than at it. Of a few tries, the one whose body lies furthest
  // from the sharks already placed, relative to their sizes, so none start
  // on top of each other; sharks at other depths matter less.
  const place = (s: Shark, i: number) => {
    const L = s.kind.len * unit;
    let best = -Infinity;
    for (let k = 0; k < 16; k++) {
      const r = (j: number) => hash(s.seed * 31 + k * 4 + j);
      const x = w * (0.04 + 0.92 * r(0));
      const y = h * (0.04 + 0.92 * r(1));
      const heading = Math.atan2(y - h / 2, x - w / 2) + (r(2) < 0.5 ? 1 : -1) * (Math.PI / 2 + (r(3) - 0.5) * 0.8);
      const fx = Math.cos(heading);
      const fy = Math.sin(heading);
      const mine = [x, y, x - fx * L * 0.5, y - fy * L * 0.5, x - fx * L, y - fy * L];
      if ((rim(mine[0], mine[1]) < 1.15 || rim(mine[2], mine[3]) < 1.15) && k < 15) continue;
      let score = Infinity;
      for (let j = 0; j < i; j++) {
        const o = sharks[j];
        const theirs = [o.x, o.y, ...along(o, 0.5), ...along(o, 1)];
        const scale = (s.kind.len + o.kind.len) * unit * (!s.kind.dim === !o.kind.dim ? 0.5 : 0.2);
        for (let p = 0; p < 6; p += 2)
          for (let q = 0; q < 6; q += 2) score = Math.min(score, Math.hypot(mine[p] - theirs[q], mine[p + 1] - theirs[q + 1]) / scale);
      }
      if (score > best) {
        best = score;
        s.x = x;
        s.y = y;
        s.heading = heading;
      }
    }
    s.legs = Math.floor(hash(s.seed * 31 + 98) * 3);
    aim(s);
    lay(s);
  };

  // A follower's spot: behind and beside its leader, drifting a little.
  const slot = (s: Shark, t: number) => {
    const l = s.lead!;
    const fx = Math.cos(l.heading);
    const fy = Math.sin(l.heading);
    const side = (s.side + 0.025 * Math.sin(t * 0.21 + s.seed)) * unit;
    return [l.x - fx * s.along * unit - fy * side, l.y - fy * s.along * unit + fx * side];
  };

  // Straight to its spot, facing the way the leader does.
  const join = (s: Shark, t: number) => {
    [s.x, s.y] = slot(s, t);
    s.heading = s.lead!.heading;
    lay(s);
  };

  // Back in at once, just outside a different edge from the one it left by,
  // so it shows within a moment, aimed somewhere across the screen.
  const enter = (s: Shark) => {
    const gone = Math.abs(s.x - w / 2) / w > Math.abs(s.y - h / 2) / h ? (s.x < w / 2 ? 3 : 1) : s.y < h / 2 ? 0 : 2;
    s.seed = spawns++;
    const r = (k: number) => hash(s.seed * 7 + k);
    const m = unit * 0.02;
    const along = 0.1 + 0.8 * r(2);
    const edges = [
      [along * w, -m],
      [w + m, along * h],
      [along * w, h + m],
      [-m, along * h],
    ];
    [s.x, s.y] = edges[(gone + 1 + Math.floor(r(1) * 3)) % 4];
    // Face into the screen before choosing where to go, so "ahead" means inwards.
    s.heading = Math.atan2(h * (0.2 + 0.6 * r(3)) - s.y, w * (0.2 + 0.6 * r(4)) - s.x);
    s.legs = 0;
    aim(s);
    s.heading = Math.atan2(s.ty - s.y, s.tx - s.x);
    lay(s);
  };

  const resize = () => {
    const r = canvas.getBoundingClientRect();
    const d = Math.min(2, window.devicePixelRatio || 1);
    if (d !== dpr) glyphs = atlas(d);
    dpr = d;
    w = r.width;
    h = r.height;
    // Sizes follow the screen's shorter side, but on a tall phone screen
    // that would make sharks tiny, so there they can grow with the height.
    unit = Math.min(h, Math.max(w * 0.75, Math.min(w * 1.05, h * 0.5)));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    cols = Math.ceil(w / CELL);
    rows = Math.ceil(h / CELL);
    if (water) {
      water.width = canvas.width;
      water.height = canvas.height;
      wlast = -Infinity;
    }
    count = new Uint16Array(cols * rows);
    tone = new Float32Array(cols * rows);
    blue = new Float32Array(cols * rows);
    spawns = seed + KINDS.length + 1;
    sharks = KINDS.map((kind, i) => ({
      kind,
      x: 0,
      y: 0,
      heading: 0,
      trail: [],
      tx: 0,
      ty: 0,
      legs: 0,
      leaving: false,
      seed: seed + i + 1,
      samples: model(kind, Math.ceil((kind.len * unit * DENSE) / CELL), i * 101),
      along: 0,
      side: 0,
    }));
    // Groups: the first of each leads, the rest take spots behind it, alternating sides.
    sharks.forEach((s, i) => {
      const lead = sharks.find((l) => l.kind.group && l.kind.group === s.kind.group);
      if (!lead || lead === s) return;
      const j = sharks.slice(0, i).filter((o) => o.kind.group === s.kind.group).length;
      s.lead = lead;
      s.along = 0.03 + 0.05 * j + 0.03 * hash(s.seed * 5);
      s.side = (j % 2 ? 1 : -1) * (0.04 + 0.05 * hash(s.seed * 5 + 1));
    });
    zone();
    sharks.forEach((s, i) => (s.lead ? join(s, sim) : place(s, i)));
    const n = Math.round(cols * rows * SPECKS);
    specks = new Float32Array(n * 3);
    for (let i = 0; i < specks.length; i++) specks[i] = hash(i + 1);
  };

  /** Where along its trail a shark's body is, `f` of the way from snout to tail. */
  const along = (s: Shark, f: number) => {
    const want = s.kind.len * unit * f;
    let walked = 0;
    for (let i = 2; i < s.trail.length; i += 2) {
      walked += Math.hypot(s.trail[i] - s.trail[i - 2], s.trail[i + 1] - s.trail[i - 1]);
      if (walked >= want) return [s.trail[i], s.trail[i + 1]];
    }
    return [s.x, s.y];
  };

  /** Sharks from different groups, or one in a group and one not: they keep apart. */
  const apart = (a: Shark, b: Shark) => a !== b && (a.lead ?? a) !== (b.lead ?? b);

  const swim = (t: number) => {
    // Each shark's head, middle and tail, for the others to keep clear of.
    const bodies = sharks.map((s) => [s.x, s.y, ...along(s, 0.5), ...along(s, 1)]);
    for (const s of sharks) {
      const k = s.kind;
      // A follower makes for a point a little ahead of its spot, and speeds up
      // or eases off by how far ahead or behind the spot it is.
      let pace = 1;
      if (s.lead) {
        const [px, py] = slot(s, t);
        const fx = Math.cos(s.lead.heading);
        const fy = Math.sin(s.lead.heading);
        s.tx = px + fx * unit * 0.12;
        s.ty = py + fy * unit * 0.12;
        const ahead = (px - s.x) * fx + (py - s.y) * fy;
        pace = 1 + Math.max(-0.5, Math.min(0.8, ahead / (unit * 0.12)));
      } else if (Math.hypot(s.tx - s.x, s.ty - s.y) < unit * Math.max(0.15, k.len * 0.8)) aim(s);
      // Turn towards the next place, never sharply, with a little wander of its own.
      // Big sharks turn wider, so a body never folds tighter than about its own length.
      let off = Math.atan2(s.ty - s.y, s.tx - s.x) - s.heading;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      const most = ((s.lead ? 2.4 : 1.6) * k.speed) / k.len;
      let turn = Math.max(-most, Math.min(most, off * 0.9)) + 0.08 * Math.sin(t * 0.53 + s.seed * 1.7);
      // Look a little ahead and steer clear of three things: the content (turn
      // away from its middle, harder the deeper in), the edges when not
      // leaving, and the other sharks at its depth (away from any head,
      // middle or tail too close). This may turn tighter than the usual limit, so even big sharks
      // veer off in time.
      const look = unit * (0.18 + k.len * 0.8);
      const ax = s.x + Math.cos(s.heading) * look;
      const ay = s.y + Math.sin(s.heading) * look;
      const e = rim(ax, ay);
      let px = 0;
      let py = 0;
      if (e < 1.5) {
        // Straight out from the box: the gradient of its rounded edge.
        const gx = ((ax - zx) / zw) ** 3 / zw;
        const gy = ((ay - zy) / zh) ** 3 / zh;
        const g = Math.hypot(gx, gy) || 1;
        const push = smooth(1.5, 0.9, e) * 1.5;
        px += (gx / g) * push;
        py += (gy / g) * push;
      }
      // Unless it means to leave, the screen's edges push back too, so it
      // isn't shoved off by the others or the content.
      if (!(s.lead ?? s).leaving) {
        const m = unit * 0.16;
        px += 1.5 * (smooth(m, -m * 0.5, ax) - smooth(w - m, w + m * 0.5, ax));
        py += 1.5 * (smooth(m, -m * 0.5, ay) - smooth(h - m, h + m * 0.5, ay));
      }
      for (const [j, o] of sharks.entries()) {
        // Only sharks at the same depth: the deep ones pass under the big ones.
        if (!apart(s, o) || !s.kind.dim !== !o.kind.dim) continue;
        const near = k.dim ? 0.6 : 1.2;
        const reach = (k.len + o.kind.len) * (k.dim ? 0.5 : 0.65) * unit;
        const b = bodies[j];
        for (let q = 0; q < 6; q += 2) {
          for (const [x, y] of [
            [ax, ay],
            [s.x, s.y],
          ]) {
            const dx = x - b[q];
            const dy = y - b[q + 1];
            const d = Math.hypot(dx, dy) || 1;
            if (d >= reach) continue;
            const push = smooth(reach, reach * 0.3, d) * near;
            px += (dx / d) * push;
            py += (dy / d) * push;
          }
        }
      }
      const push = Math.min(1, Math.hypot(px, py));
      if (push > 0.01) {
        let away = Math.atan2(py, px) - s.heading;
        away = Math.atan2(Math.sin(away), Math.cos(away));
        const most2 = Math.max(most * 3, 0.6);
        turn = turn * (1 - push) + push * Math.max(-most2, Math.min(most2, away * 1.5));
      }
      s.heading += turn * STEP;
      // A small surge with each tailbeat.
      const v = (s.lead?.kind.speed ?? k.speed) * pace * unit * (1 + 0.15 * Math.sin(t * k.beat * Math.PI * 2));
      s.x += Math.cos(s.heading) * v * STEP;
      s.y += Math.sin(s.heading) * v * STEP;
      s.trail.unshift(s.x, s.y);
      // Keep just enough trail for the body.
      let len = 0;
      for (let i = 2; i < s.trail.length; i += 2) {
        len += Math.hypot(s.trail[i] - s.trail[i - 2], s.trail[i + 1] - s.trail[i - 1]);
        if (len > k.len * unit * 1.3) {
          s.trail.length = i + 2;
          break;
        }
      }
      if (s.lead) {
        // Lost its leader somehow (far behind): catch up at once.
        const [px, py] = slot(s, t);
        if (Math.hypot(px - s.x, py - s.y) > unit) join(s, t);
        continue;
      }
      // Gone off screen and still heading out: come back in elsewhere, with its
      // group. Gone means the whole body, and any followers trailing it, are out of view.
      const m = (k.len * 1.05 + (sharks.some((f) => f.lead === s) ? 0.3 : 0)) * unit + CELL;
      const out = s.x < -m || s.x > w + m || s.y < -m || s.y > h + m;
      const away = Math.cos(s.heading) * (s.x - w / 2) + Math.sin(s.heading) * (s.y - h / 2) > 0;
      if (out && away) {
        enter(s);
        for (const f of sharks) if (f.lead === s) join(f, t);
      }
    }
  };

  /** The spine: `n` points from snout to tail along the trail; x, y, then the unit normal. */
  const spine = (s: Shark, n: number) => {
    const L = s.kind.len * unit;
    const out = new Float32Array(n * 4);
    let i = 0;
    let walked = 0;
    for (let p = 0; p < n; p++) {
      const want = (p / (n - 1)) * L;
      while (i + 5 < s.trail.length) {
        const seg = Math.hypot(s.trail[i + 2] - s.trail[i], s.trail[i + 3] - s.trail[i + 1]);
        if (walked + seg >= want) break;
        walked += seg;
        i += 2;
      }
      const ax = s.trail[i];
      const ay = s.trail[i + 1];
      const bx = s.trail[i + 2];
      const by = s.trail[i + 3];
      const seg = Math.hypot(bx - ax, by - ay) || 1;
      const f = (want - walked) / seg;
      out[p * 4] = ax + (bx - ax) * f;
      out[p * 4 + 1] = ay + (by - ay) * f;
      out[p * 4 + 2] = -(by - ay) / seg;
      out[p * 4 + 3] = (bx - ax) / seg;
    }
    return out;
  };

  const draw = (t: number) => {
    zone();
    // Fixed steps, so a live frame and a contact sheet see the same swim.
    while (sim + STEP <= t) {
      sim += STEP;
      swim(sim);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const S = CELL * dpr;
    const levels = RAMP.length;

    // The nebula only needs a few frames a second.
    if (wctx && (t - wlast >= 1 / NEB_FPS || t < wlast)) {
      wlast = t;
      wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      wctx.clearRect(0, 0, w, h);
      wctx.font = '11px ui-monospace, "SF Mono", Menlo, monospace';
      wctx.textAlign = "center";
      wctx.textBaseline = "middle";
      nebula(wctx, cols, rows, t);
    }

    const cx = w / 2;
    const cy = h / 2;
    const hx = Math.min(460, w * 0.4);
    const hy = Math.min(360, h * 0.4);
    const box = canvas.getBoundingClientRect();
    const quiet: number[] = [];
    document.querySelectorAll("[data-quiet]").forEach((el) => {
      const r = el.getBoundingClientRect();
      const through = Number((el as HTMLElement).dataset.quiet) || 0.3;
      quiet.push(r.left - box.left, r.top - box.top, r.right - box.left, r.bottom - box.top, through);
    });
    const calm = (sx: number, sy: number) => {
      const mx = (sx - cx) / hx;
      const my = (sy - cy) / hy;
      // Calm in the middle, where the heading and the drop field are; full only out at the edges.
      let a = 0.15 + 0.85 * smooth(0.5, 1.2, Math.sqrt(mx * mx + my * my));
      for (let q = 0; q < quiet.length; q += 5) {
        const ex = Math.max(quiet[q] - sx, sx - quiet[q + 2], 0);
        const ey = Math.max(quiet[q + 1] - sy, sy - quiet[q + 3], 0);
        a *= quiet[q + 4] + (1 - quiet[q + 4]) * smooth(0, 28, Math.hypot(ex, ey));
      }
      return a;
    };

    // Specks: faint marks drifting slowly through the water.
    for (let i = 0; i < specks.length; i += 3) {
      const seed = specks[i + 2];
      const col = Math.floor(((specks[i] + t * 0.004 * (0.5 + seed)) % 1) * cols);
      const row = Math.floor(specks[i + 1] * rows);
      ctx.globalAlpha = (0.12 + 0.18 * seed) * (0.6 + 0.4 * Math.sin(t * (0.5 + seed) + seed * 40)) * calm(col * CELL, row * CELL);
      ctx.drawImage(glyphs, (2 + Math.floor(seed * 3)) * S, (GREEN * BLOCK + (seed < 0.5 ? 5 : 3)) * S, S, S, col * S, row * S, S, S);
    }

    // The deep ones first, then small to big, so the big ones pass over.
    const n = 64;
    const order = [...sharks].sort((a, b) => (a.kind.dim ?? 1) - (b.kind.dim ?? 1) || a.kind.len - b.kind.len);
    for (const s of order) {
      const k = s.kind;
      const light = (k.dim ?? 1) * SHARK_LIGHT;
      // Each shark's own slight colour: a little yellower or bluer, a little
      // lighter or darker. It changes each time the shark comes back in.
      const tint = (hash(s.seed * 17 + 1) - 0.5) * 1.8;
      const lift = (hash(s.seed * 17 + 2) - 0.5) * 0.14;
      // Its colour family (or plain green). Big sharks take the quieter
      // colours half as often, so the front of the scene stays green.
      let family = -1;
      for (let roll = hash(s.seed * 17 + 3), q = 0; q < FAMILIES.length; q++) {
        roll -= FAMILY_ODDS[q] * (q >= QUIET && !k.dim ? 0.5 : 1);
        if (roll < 0) {
          family = q;
          break;
        }
      }
      const L = k.len * unit;
      const sp = spine(s, n);
      const phase = t * k.beat * Math.PI * 2;
      const touched: number[] = [];
      const m = s.samples;
      for (let i = 0; i < m.length; i += 4) {
        const u = m[i];
        const f = u * (n - 1);
        const p = Math.min(n - 2, Math.floor(f));
        const r = f - p;
        const a = p * 4;
        const b = a + 4;
        // The tailbeat: a wave running down the body, growing towards the tail.
        const off = m[i + 1] * L + L * 0.07 * (Math.pow(u, 1.5) - 0.03) * Math.sin(phase - u * 5.5);
        const x = sp[a] + (sp[b] - sp[a]) * r + (sp[a + 2] + (sp[b + 2] - sp[a + 2]) * r) * off;
        const y = sp[a + 1] + (sp[b + 1] - sp[a + 1]) * r + (sp[a + 3] + (sp[b + 3] - sp[a + 3]) * r) * off;
        const col = Math.floor(x / CELL);
        const row = Math.floor(y / CELL);
        if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
        const c = row * cols + col;
        if (count[c] === 0) touched.push(c);
        count[c]++;
        tone[c] += m[i + 2];
        blue[c] += m[i + 3];
      }
      for (const c of touched) {
        const col = c % cols;
        const row = (c - col) / cols;
        // Samples sit DENSE to a cell side, so a full cell holds about DENSE² of them.
        const fill = count[c] / (DENSE * DENSE);
        const lvl = Math.max(0, Math.min(levels - 1, Math.floor((tone[c] / count[c] + lift) * levels)));
        const top = (family >= 0 ? GREENS.length + family : Math.max(0, Math.min(GREENS.length - 1, Math.round(GREEN + (blue[c] / count[c]) * BLUES + tint)))) * BLOCK;
        ctx.globalAlpha = light * calm((col + 0.5) * CELL, (row + 0.5) * CELL);
        if (fill >= SOLID) ctx.drawImage(glyphs, lvl * S, top * S, S, S, col * S, row * S, S, S);
        else ctx.drawImage(glyphs, Math.max(3, lvl) * S, (top + (fill > SOLID / 3 ? 1 : hash(c) < 0.5 ? 2 : 3)) * S, S, S, col * S, row * S, S, S);
        count[c] = 0;
        tone[c] = 0;
        blue[c] = 0;
      }
    }
    ctx.globalAlpha = 1;
  };

  return { resize, draw };
}

export function Sharks({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const waterRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const scene = sharkScene(ref.current!, waterRef.current!);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = -1;
    let t = 0;
    const loop = (ms: number) => {
      raf = requestAnimationFrame(loop);
      // Clamp the step so a backgrounded tab doesn't make up minutes of swimming at once.
      t += last < 0 ? 0 : Math.min(0.1, (ms - last) / 1000);
      last = ms;
      scene.draw(t);
    };

    const ro = new ResizeObserver(() => {
      scene.resize();
      if (still) scene.draw(0);
    });
    ro.observe(ref.current!);
    if (!still) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return (
    <div aria-hidden className={className}>
      <canvas ref={waterRef} className="absolute inset-0 size-full" />
      <div className="shark-grid absolute inset-0" />
      <canvas ref={ref} className="absolute inset-0 size-full" />
      <div className="shark-haze absolute inset-0" />
    </div>
  );
}
