import { getBehaviour, param } from "./behaviours";
import { composite } from "./blend";
import { computeNormals, fromOklab, NORMAL_STRENGTH, oklab, type Normals } from "./normals";
import type { PixelImage, Zone } from "./types";
import { A, BAYER, NIGHT, TAU, clamp, cycles, hexToPacked, memoOf, mixColour, pack, slotColour } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Light and Relight: the art lit from a side it wasn't painted for, as an
 * overlay.
 *
 * Each pixel knows which way it faces (see normals.ts). Turned toward the
 * light it steps up the art's own palette, turned away it steps down, so no
 * new colours appear (unless you pick a light colour). Steps are whole: the
 * light falls in bands like hand shading, or dithered between two steps.
 * Smooth leaves the palette: each pixel's lightness slides continuously,
 * one Strength step being the art's typical gap between two shades.
 *
 * - Light: a far light (the sun, a spell) circles the art, swings across it
 *   or stays put. Only the relief changes; the art keeps its brightness.
 * - Relight: a lamp placed in the scene. Near it the art brightens, away
 *   from it the scene sinks into the dark by up to Darkness steps, the way a
 *   campfire lights a night scene. It can stay still, sway like a lantern or
 *   flicker like a torch.
 */
export interface Lit {
  normals: Normals;
  /** Each colour of the art and the next brighter / darker one in its own palette. */
  brighter: Map<number, number>;
  darker: Map<number, number>;
  /** The art's colours, for matching a colour from elsewhere to the nearest one. */
  colours: number[];
  lab: [number, number, number][];
  /** Smooth: the Oklab lightness of one palette step, from the art's gaps between a shade and the next. */
  step: number;
}

// Keep a few recent masks per image so changing
// a light parameter (or switching light modes) does not rebuild the relief.
// Compare contents, not just identity: callers can edit image/mask arrays in place.
const litCache = new WeakMap<Uint32Array, {
  w: number; h: number; data: Uint32Array;
  entries: { px: Int32Array; lit: Lit }[];
}>();
function equalWords(a: Uint32Array | Int32Array, b: Uint32Array | Int32Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The worker transfers compiled buffers; cached storage must stay private. */
function copyLit(lit: Lit): Lit {
  const { sx, sy, dx, dy } = lit.normals;
  return {
    normals: { sx: sx.slice(), sy: sy.slice(), dx: dx.slice(), dy: dy.slice() },
    brighter: new Map(lit.brighter), darker: new Map(lit.darker),
    colours: lit.colours.slice(), lab: lit.lab.map(([l, a, b]) => [l, a, b]), step: lit.step,
  };
}

export function compileLit(img: PixelImage, px: Int32Array): Lit {
  let cache = litCache.get(img.data);
  if (!cache || cache.w !== img.w || cache.h !== img.h || !equalWords(cache.data, img.data)) {
    cache = { w: img.w, h: img.h, data: img.data.slice(), entries: [] };
    litCache.set(img.data, cache);
  }
  for (const e of cache.entries) if (equalWords(e.px, px)) return copyLit(e.lit);
  const unique = new Set<number>();
  for (const p of px) unique.add(img.data[p]);
  const colours = [...unique];
  const lab = colours.map(oklab);
  const brighter = new Map<number, number>();
  const darker = new Map<number, number>();
  // The next step lighter and darker of the same hue: the closest in
  // lightness whose hue and saturation are near enough (a little more
  // leeway for a bigger step, since ramps often shift hue). A colour
  // with no such neighbour stays as it is, rather than turning a blue
  // sky brown.
  // Looked for outward from the colour in order of lightness: a step costs
  // at least its lightness, so past the best cost there is nothing closer.
  const order = colours.map((_, i) => i).sort((a, b) => lab[a][0] - lab[b][0] || a - b);
  const at = new Int32Array(order.length);
  for (let k = 0; k < order.length; k++) at[order[k]] = k;
  const closest = (i: number, way: number) => {
    let best = -1, bestCost = Infinity;
    for (let k = at[i] + way; k >= 0 && k < order.length; k += way) {
      const j = order[k];
      const dl = Math.abs(lab[j][0] - lab[i][0]);
      if (dl > bestCost) break;
      if (dl < 0.015) continue;
      const dab = Math.hypot(lab[j][1] - lab[i][1], lab[j][2] - lab[i][2]);
      if (dab > 0.035 + 0.5 * dl) continue;
      const cost = dl + 1.5 * dab;
      // Equally close: the one that comes first in the art.
      if (cost > bestCost || (cost === bestCost && j > best) || !sameHue(lab[i], lab[j])) continue;
      best = j;
      bestCost = cost;
    }
    return best;
  };
  const gaps: number[] = [];
  for (let i = 0; i < colours.length; i++) {
    const up = closest(i, 1), dn = closest(i, -1);
    if (up >= 0) {
      brighter.set(colours[i], colours[up]);
      gaps.push(lab[up][0] - lab[i][0]);
    }
    if (dn >= 0) darker.set(colours[i], colours[dn]);
  }
  gaps.sort((a, b) => a - b);
  // Ramps are spaced unevenly; a step from the upper end of the gaps matches how strong the bands look.
  const step = gaps.length ? clamp(gaps[Math.floor(gaps.length * 0.7)], 0.05, 0.15) : 0.08;
  const lit = { normals: computeNormals(img, px), brighter, darker, colours, lab, step };
  if (cache.entries.length === 4) cache.entries.shift();
  cache.entries.push({ px: px.slice(), lit });
  return copyLit(lit);
}

/** Hues within 45°, or both close to grey. */
function sameHue(p: [number, number, number], q: [number, number, number]) {
  const cp = Math.hypot(p[1], p[2]), cq = Math.hypot(q[1], q[2]);
  // A grey goes with greys only; a dull brown is not a dull teal.
  if (cp < 0.02 && cq < 0.02) return true;
  if (Math.min(cp, cq) < 0.01) return Math.max(cp, cq) < 0.03;
  let d = Math.abs(Math.atan2(p[2], p[1]) - Math.atan2(q[2], q[1]));
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d <= Math.PI / 4;
}


// Facing depends on the relief and sliders, never on frame time. Float64 keeps
// the exact values the scalar calculation used (Float32 would change pixels).
const facingCache = new WeakMap<Normals, {
  round: number; detail: number; values: Float64Array; ready: Uint8Array;
}>();

/**
 * The shared part: which way a pixel faces, and stepping its colour.
 * `match`: a colour that isn't in the art (a snow colour you picked) steps
 * from the art's nearest colour instead of staying as it is.
 */
export function shader(img: PixelImage, z: Zone, lit: Lit, out: Uint32Array, match = false) {
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);
  const { normals: nm, brighter, darker } = lit;
  const round = P("roundness") * NORMAL_STRENGTH;
  const detail = P("detail") * NORMAL_STRENGTH;
  let facing = facingCache.get(nm);
  if (facing && (facing.round !== round || facing.detail !== detail)) facing = undefined;
  const dither = P("blend") === 1;
  const smooth = P("blend") === 2;
  const tint = P("tint") > 0;
  let color = hexToPacked(z.color) & 0xffffff;
  const opacity = P("opacity");
  // What the light leaves dark leans toward a colour of its own: all the way
  // at the darkest the mode goes. Cast shadows take the zone's.
  const cast = z.behaviour === "shadows";
  const dusk = cast ? (tint ? opacity : 0) : P("shadowTint") * 0.65;
  const darkest = Math.max(1, P(cast ? "steps" : "darkness"));
  const duskColour = cast ? hexToPacked(z.color) : slotColour(z, "shadow") ?? hexToPacked(NIGHT);
  const dim = (v: number, n: number) => (dusk > 0 && n < 0 ? mixColour(v, duskColour, dusk * Math.min(1, -n / darkest)) : v);
  const { w } = img;
  let nx = 0, ny = 0, nz = 1;
  // A frame steps the same few colours over and over: each colour's step
  // and tint are worked out once.
  const steps = new Map<number, Float64Array>();
  const step = (c: number, n: number) => {
    let v = c;
    if (match && !brighter.has(v) && !darker.has(v)) v = nearest(lit, v);
    // A colour from somewhere else (another layer's moving art) isn't in
    // the palette: it stays as it is.
    if (n > 0) for (let s = 0; s < n; s++) v = brighter.get(v) ?? v;
    else for (let s = 0; s < -n; s++) v = darker.get(v) ?? v;
    return v;
  };
  // Per colour, its result for each step count (-1: not worked out yet).
  // Runs of one colour are common, so the last row is kept at hand.
  let rowC = NaN, row: Float64Array = new Float64Array(0);
  const stepOf = (c: number, n: number) => {
    if (n < -32 || n >= 32) return step(c, n);
    if (c !== rowC) {
      let r = steps.get(c);
      if (!r) steps.set(c, (r = new Float64Array(64).fill(-1)));
      row = r;
      rowC = c;
    }
    let v = row[n + 32];
    if (v < 0) v = row[n + 32] = step(c, n);
    return v;
  };
  let tints = new Map<number, Float64Array>();
  const tintsBy = new Map<number, Map<number, Float64Array>>();
  let tintC = NaN, tintRow: Float64Array = new Float64Array(0);
  /** `v` screened with the light colour at alpha `a` (0..255). */
  const tintOf = (v: number, a: number) => {
    const c = v & 0xffffff;
    if (c !== tintC) {
      let r = tints.get(c);
      if (!r) tints.set(c, (r = new Float64Array(256).fill(-1)));
      tintRow = r;
      tintC = c;
    }
    let t = tintRow[a];
    if (t < 0) t = tintRow[a] = composite((v | 0xff000000) >>> 0, ((a << 24) | color) >>> 0, "screen");
    return t;
  };
  return {
    /** What the facing depends on besides the relief. */
    key: `${round}|${detail}`,
    normals: nm as object,
    /** Sets nx, ny, nz to pixel p's facing. */
    face(p: number) {
      // Some modes only call apply(), so allocate this field on first use.
      if (!facing) {
        facing = { round, detail, values: new Float64Array(nm.sx.length * 3), ready: new Uint8Array(nm.sx.length) };
        facingCache.set(nm, facing);
      }
      const { values: faces, ready } = facing;
      const i = p * 3;
      if (!ready[p]) {
        const x = -(round * nm.sx[p] + detail * nm.dx[p]);
        const y = -(round * nm.sy[p] + detail * nm.dy[p]);
        const len = Math.sqrt(x * x + y * y + 1);
        faces[i] = x / len; faces[i + 1] = y / len; faces[i + 2] = 1 / len;
        ready[p] = 1;
      }
      nx = faces[i]; ny = faces[i + 1]; nz = faces[i + 2];
    },
    dot: (lx: number, ly: number, lz: number) => nx * lx + ny * ly + nz * lz,
    /** Lights with another colour than the zone's from here on. */
    colour(c: number) {
      if (c === color) return;
      tintsBy.set(color, tints);
      color = c;
      tints = tintsBy.get(c) ?? new Map<number, Float64Array>();
      tintC = NaN;
    },
    /** Light pixel p by `level` palette steps (negative darkens); `glow` 0..1 is how much light colour it takes. */
    apply(p: number, level: number, glow: number) {
      const c = out[p];
      const a = A(c);
      if (a === 0) return;
      if (smooth) {
        let v = level === 0 ? c : dim(shift(lit, c, level), level);
        if (tint && glow > 0) v = tintOf(v, Math.round(255 * opacity * Math.min(1, glow)));
        out[p] = ((a << 24) | (v & 0xffffff)) >>> 0;
        return;
      }
      const x = p % w;
      const n = dither ? Math.floor(level + BAYER[((p - x) / w % 4) * 4 + (x % 4)]) : Math.round(level);
      let v = n === 0 ? c : dim(stepOf(c, n), n);
      if (tint && glow > 0) {
        const g = dither ? Math.floor(glow * 3 + BAYER[((p - x) / w % 4) * 4 + (x % 4)]) / 3 : Math.round(glow * 3) / 3;
        if (g > 0) v = tintOf(v, Math.round(255 * opacity * Math.min(1, g)));
      }
      out[p] = ((a << 24) | (v & 0xffffff)) >>> 0;
    },
  };
}

const labCache = new Map<number, [number, number, number]>();
/** Smooth: `c` made `level` palette steps lighter (negative darker) in Oklab; shadows lose colour as they darken. */
function shift(lit: Lit, c: number, level: number) {
  const key = c & 0xffffff;
  let q = labCache.get(key);
  if (!q) {
    if (labCache.size > 4096) labCache.clear();
    labCache.set(key, (q = oklab(c)));
  }
  const L = clamp(q[0] + level * lit.step, 0, 1);
  const k = L < q[0] && q[0] > 0 ? L / q[0] : 1;
  return fromOklab(L, q[1] * k, q[2] * k);
}

const nearestCache = new WeakMap<Lit, Map<number, number>>();
/** The art's colour closest to `c` (opaque), in OKLab. */
function nearest(lit: Lit, c: number) {
  let cache = nearestCache.get(lit);
  if (!cache) nearestCache.set(lit, (cache = new Map()));
  let v = cache.get(c);
  if (v === undefined) {
    const q = oklab(c);
    let best = Infinity;
    v = c;
    for (let i = 0; i < lit.colours.length; i++) {
      const l = lit.lab[i];
      const d = (l[0] - q[0]) ** 2 + (l[1] - q[1]) ** 2 + (l[2] - q[2]) ** 2;
      if (d < best) { best = d; v = lit.colours[i]; }
    }
    cache.set(c, v);
  }
  return v;
}

/** How far a pixel's facing must turn toward the light to gain one full Strength. */
const CONTRAST = 0.3;

export function renderLight(
  img: PixelImage, z: Zone, lit: Lit, mask: Int32Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the light gets there. */
  lag: Float32Array | null = null,
) {
  const def = getBehaviour("light");
  const P = (id: string) => param(z.params, def, id);
  const motion = P("motion");
  const cyc = cycles(P("speed"));
  const dir = (P("direction") * Math.PI) / 180;
  const arc = (P("arc") * Math.PI) / 360;
  // Angles grow counter-clockwise.
  const turn = P("turn") === 1 ? 1 : -1;
  const elev = (clamp(P("height"), 5, 85) * Math.PI) / 180;
  const ce = Math.cos(elev), se = Math.sin(elev);
  const steps = P("steps");
  const shade = P("shadows") === 1;
  const sh = shader(img, z, lit, out);
  const angleAt = (l: number) => {
    const t = cyc * ph + P("delay") - l;
    return motion === 0 ? dir + turn * TAU * t : motion === 1 ? dir + arc * Math.sin(TAU * t) : dir;
  };
  // Directions are screen angles (90° = up); image y runs down.
  let lx = 0, ly = 0;
  const towardAt = memoOf((l: number) => {
    const a = angleAt(l);
    return [Math.cos(a) * ce, -Math.sin(a) * ce];
  });
  const toward = (l: number) => {
    const v = towardAt(l);
    lx = v[0];
    ly = v[1];
  };
  for (const p of mask) {
    if (A(out[p]) === 0) continue;
    toward(lag ? lag[p] : 0);
    sh.face(p);
    const r = sh.dot(lx, ly, se) - se;
    let level = clamp((steps * r) / CONTRAST, -steps, steps);
    if (!shade) level = Math.max(0, level);
    sh.apply(p, level, Math.max(0, level) / Math.max(1, steps));
  }
}

/** Where a Relight lamp is at loop phase `t` (in cycles), in image pixels, and how bright (0..1). */
export function lampAt(img: PixelImage, z: Zone, t: number) {
  const def = getBehaviour("relight");
  const P = (id: string) => param(z.params, def, id);
  let x = P("lightX") * (img.w - 1);
  let y = P("lightY") * (img.h - 1);
  let k = 1;
  const motion = P("motion");
  if (motion === 1) {
    // A lantern's figure eight.
    const d = P("drift");
    x += d * Math.sin(TAU * t);
    y += d * 0.5 * Math.sin(2 * TAU * t);
  } else if (motion === 2) {
    // Whole-number harmonics, so the flicker loops.
    const f = 0.5 * Math.sin(TAU * 3 * t + 1.3) + 0.3 * Math.sin(TAU * 7 * t + 0.4) + 0.2 * Math.sin(TAU * 13 * t + 2.1);
    k = 1 - P("flicker") * clamp(0.5 + 0.5 * f, 0, 1);
  }
  return { x, y, k };
}

/** Relight's lamp at loop phase `ph`: per pixel, how many palette steps it moves (negative darkens) and how much light colour it takes. */
function relightField(img: PixelImage, z: Zone, ph: number, lag: Float32Array | null) {
  const def = getBehaviour("relight");
  const P = (id: string) => param(z.params, def, id);
  const cyc = cycles(P("speed"));
  const height = Math.max(1, P("height"));
  const reach = Math.max(1, P("reach") * Math.max(img.w, img.h));
  const dark = P("darkness");
  const bright = P("brighten");
  const range = dark + bright;
  const { w } = img;
  const delay = P("delay");
  const lampOf = memoOf((l: number) => lampAt(img, z, cyc * ph + delay - l));
  const lamp0 = lampOf(0);
  let level = 0, glow = 0;
  // A lamp that doesn't move (still, or flickering in place) lights each
  // pixel from the same direction every frame: that part is kept.
  let geo: RelightGeo | null = null;
  const still = P("motion") !== 1;
  const hard = P("edge") === 1;
  return {
    // A picked colour lights the scene even with nothing stepping.
    on: range > 0 || (P("tint") === 1 && P("tintAlone") === 1),
    get level() { return level; },
    get glow() { return glow; },
    /** Sets level and glow for pixel p. `facing` turns the pixel's own facing toward a direction (`face` first); null = flat, facing the viewer. */
    at(p: number, facing: { face: (p: number) => void; dot: (x: number, y: number, z: number) => number; key: string; normals: object } | null) {
      const { x: lx, y: ly, k } = lag ? lampOf(lag[p]) : lamp0;
      let flat: number, f0: number;
      if (facing && still && !geo) geo = relightGeo(facing.normals, `${lx}|${ly}|${height}|${w}|${facing.key}`, img.w * img.h);
      const keep = geo?.warm && lx === lamp0.x && ly === lamp0.y ? geo : null;
      if (keep && keep.ready[p]) {
        flat = keep.flat[p];
        f0 = keep.f0[p];
      } else {
        const x = p % w, y = (p - x) / w;
        const vx = lx - x, vy = ly - y;
        flat = Math.sqrt(vx * vx + vy * vy);
        const len = Math.sqrt(flat * flat + height * height);
        if (facing) facing.face(p);
        f0 = facing ? Math.max(0, facing.dot(vx / len, vy / len, height / len)) : height / len;
        if (keep) { keep.flat[p] = flat; keep.f0[p] = f0; keep.ready[p] = 1; }
      }
      // A flickering flame also shrinks a little.
      let f = clamp(1 - flat / (reach * (0.8 + 0.2 * k)), 0, 1);
      f = f * f * (3 - 2 * f);
      // Hard: one even pool, the art's shape only touching it, and the dark right outside.
      const light = hard ? (f > 0 ? (0.7 + 0.3 * f0) * k : 0) : f0 * f * k;
      level = -dark + range * light;
      // The light colour only where the lamp actually brightens.
      glow = bright > 0 ? (range * light - dark) / bright : light * light;
    },
  };
}

export function renderRelight(
  img: PixelImage, z: Zone, lit: Lit, mask: Int32Array, ph: number, out: Uint32Array,
  lag: Float32Array | null = null,
) {
  const lamp = relightField(img, z, ph, lag);
  if (!lamp.on) return;
  const sh = shader(img, z, lit, out);
  for (const p of mask) {
    if (A(out[p]) === 0) continue;
    lamp.at(p, sh);
    sh.apply(p, lamp.level, lamp.glow);
  }
}

/** `warm`: the lamp and sliders held from one frame to the next, so what's worked out is kept. */
interface RelightGeo { key: string; warm: boolean; flat: Float64Array; f0: Float64Array; ready: Uint8Array }
const relightGeos = new WeakMap<object, RelightGeo>();
/** A still Relight lamp's distance and facing term per pixel, kept per relief while the lamp and sliders stay put. */
function relightGeo(normals: object, key: string, n: number) {
  let g = relightGeos.get(normals);
  if (!g || g.f0.length !== n) {
    g = { key, warm: false, flat: new Float64Array(n), f0: new Float64Array(n), ready: new Uint8Array(n) };
    relightGeos.set(normals, g);
  } else if (g.key !== key) {
    g.key = key;
    g.warm = false;
  } else if (!g.warm) {
    g.warm = true;
    g.ready.fill(0);
  }
  return g;
}

/** Reach and Pulse quantize effects to these fade steps. */
export const FADE_STEPS = 4;

/**
 * Relights clipped to the zone below: they light only `drawn`, the pixels
 * that zone drew this frame (falling snow, rain…). Those move, so they're
 * lit as if flat, facing the viewer. Where several lamps reach a pixel the
 * brightest wins, so each lantern lights its own pool and the dark between
 * them is darkened once, not once per lamp.
 */
export function renderRelightClipped(
  img: PixelImage,
  lamps: {
    z: Zone; lit: Lit; lag: Float32Array | null; ph: number; keep?: ((p: number) => number) | null;
    /** The zone's own Blend: what a pixel ends up as, from what it was and what the lamp made it. */
    mix?: ((was: number, now: number, p: number) => number) | null;
    /** Its Opacity, 0..1: how much of the lamp there is. */
    share?: number;
  }[],
  drawn: Int32Array, out: Uint32Array,
) {
  const on = lamps
    .map((l) => ({ field: relightField(img, l.z, l.ph, l.lag), sh: shader(img, l.z, l.lit, out, true), keep: l.keep, mix: l.mix, share: l.share ?? 1 }))
    .filter((l) => l.field.on && l.share > 0);
  if (on.length === 0) return;
  const steps = on.some((l) => l.keep) ? FADE_STEPS : 1;
  if (on.some((l) => l.share < 1)) return fadedLamps(on, steps, drawn, out);
  const winners: (typeof on[number] | undefined)[] = Array(steps);
  for (const p of drawn) {
    const original = out[p], alpha = A(original);
    if (alpha === 0) continue;
    winners.fill(undefined);
    for (const l of on) {
      const n = l.keep ? Math.round(l.keep(p) * steps) : steps;
      if (n <= 0) continue;
      l.field.at(p, null);
      for (let i = 0; i < n; i++) {
        const winner = winners[i];
        if (!winner || l.field.level > winner.field.level) winners[i] = l;
      }
    }
    // Compare full lamp levels before fading so a fading shadow can't outshine another lamp.
    const first = winners[0];
    if (!first) continue;
    if (steps === 1 || winners.every((l) => l === first)) {
      first.sh.apply(p, first.field.level, first.field.glow);
      if (first.mix) out[p] = first.mix(original, out[p], p);
      continue;
    }
    let r = 0, g = 0, b = 0, colour = original;
    let previous: typeof first | undefined;
    for (const l of winners) {
      if (l !== previous) {
        out[p] = original;
        if (l) l.sh.apply(p, l.field.level, l.field.glow);
        if (l?.mix) out[p] = l.mix(original, out[p], p);
        colour = out[p];
        previous = l;
      }
      r += colour & 255;
      g += (colour >>> 8) & 255;
      b += (colour >>> 16) & 255;
    }
    out[p] = pack(Math.round(r / steps), Math.round(g / steps), Math.round(b / steps), alpha);
  }
}

/**
 * The same with lamps that are only partly there (their Opacity): the
 * brightest takes its share of a pixel, the next brightest its share of what
 * that leaves, and so on.
 */
function fadedLamps(
  on: {
    field: ReturnType<typeof relightField>; sh: ReturnType<typeof shader>; share: number;
    keep?: ((p: number) => number) | null; mix?: ((was: number, now: number, p: number) => number) | null;
  }[],
  steps: number, drawn: Int32Array, out: Uint32Array,
) {
  for (const p of drawn) {
    const original = out[p], alpha = A(original);
    if (alpha === 0) continue;
    const here = on.map((l) => {
      const n = l.keep ? Math.round(l.keep(p) * steps) : steps;
      if (n > 0) l.field.at(p, null);
      return { l, n, level: l.field.level, glow: l.field.glow };
    }).filter((h) => h.n > 0).sort((a, b) => b.level - a.level);
    if (!here.length) continue;
    // What's left for the lamps after it, in each fade step.
    const left: number[] = Array(steps).fill(1);
    let rest = steps, r = 0, g = 0, b = 0;
    const add = (c: number, k: number) => {
      r += (c & 255) * k;
      g += ((c >>> 8) & 255) * k;
      b += ((c >>> 16) & 255) * k;
    };
    for (const { l, n, level, glow } of here) {
      let k = 0;
      for (let i = 0; i < n; i++) {
        k += left[i] * l.share;
        left[i] *= 1 - l.share;
      }
      if (k <= 0) continue;
      out[p] = original;
      l.sh.apply(p, level, glow);
      add(l.mix ? l.mix(original, out[p], p) : out[p], k);
      rest -= k;
    }
    add(original, Math.max(0, rest));
    out[p] = pack(Math.round(r / steps), Math.round(g / steps), Math.round(b / steps), alpha);
  }
}

export const lightMode: Mode<Lit> = {
  overlay: true,
  compile: (img, _zone, c) => compileLit(img, c.px),
  render: (img, z, c, s, t, out) => renderLight(img, z, s, c.mask, t, out, effectLag(img, z, c)),
};

export const relightMode: Mode<Lit> = {
  overlay: true,
  compile: (img, _zone, c) => compileLit(img, c.px),
  render: (img, z, c, s, t, out) => renderRelight(img, z, s, c.mask, t, out, effectLag(img, z, c)),
};
