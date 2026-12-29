import { getBehaviour, param } from "./behaviours";
import { compileLit, shader, type Lit } from "./light";
import type { BehaviourId, PixelImage, Zone } from "./types";
import {
  A, B, G, R, SPEED_REF, TAU, clamp, cycles, disc, hash, loopScale, luma, memoOf, pack, pictureOf, sameAsStamp, slotColour, stampOf, type PictureStamp,
} from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * The Light category's newer modes, all overlays that step the art up or
 * down its own palette (see `shader` in light.ts), so no colours appear
 * unless you pick a light colour or Smooth steps:
 *
 * - Glowing lights (emit): the painted pixels are lamps (windows, lanterns,
 *   eyes) and light the art around them, facing and falloff included.
 * - Lightning: hard flashes from one side, a dim storm between them.
 * - Cast shadows: raised parts of the art shade what lies behind them, away
 *   from the light, in whole pixels.
 * - Day & night (parked, see renderDaynight): the scene darkens into night
 *   and back, with a sun crossing the sky during the day.
 * - Caustics: the bright wobbling net that light through water casts.
 * - Light shafts: beams that fall through the air, swaying and shimmering.
 */
export const NEW_LIGHTS = new Set<BehaviourId>(["emit", "lightning", "shadows", "caustics", "rays"]);

/** Modes that light the whole layer from what is painted: their palette and shape come from all of it. */
export const LIGHTS_WHOLE_ART = new Set<BehaviourId>(["emit", "shadows"]);

/** How many lamps each pixel listens to: the nearest few, so neighbouring lamps flicker apart without a seam. */
const K = 3;
/** Farthest a Glowing light reaches (px). */
export const MAX_REACH = 64;

export interface Lamps {
  /** Every opaque pixel of the layer: the lamps light all of it. */
  area: Int32Array;
  /** Per area pixel, K lamps (island index, -1 = none) and the offset to that lamp's nearest pixel. */
  lamp: Int16Array;
  vx: Int8Array;
  vy: Int8Array;
  /** Per lamp, a stable random number (its own flicker timing). */
  rand: Float32Array;
  /** Per lamp, the colour of its light when each lights in its own: what it's painted in, at full brightness. */
  colour: Uint32Array;
}

/** The light a lamp painted in these pixels gives: their colour, the bright ones counting most, as bright as it gets. */
function lampColour(img: PixelImage, island: number[]) {
  let r = 0, g = 0, b = 0;
  for (const p of island) {
    const c = img.data[p], k = 1 + luma(c) ** 2;
    r += R(c) * k; g += G(c) * k; b += B(c) * k;
  }
  const top = Math.max(1, r, g, b);
  return pack(Math.round((255 * r) / top), Math.round((255 * g) / top), Math.round((255 * b) / top)) & 0xffffff;
}

export function opaquePixels(img: PixelImage) {
  const list: number[] = [];
  for (let p = 0; p < img.data.length; p++) if (A(img.data[p]) > 0) list.push(p);
  return Int32Array.from(list);
}

/** Math.hypot(x, y) for whole x, y in 0..MAX_REACH. */
const HYPOT = new Float64Array((MAX_REACH + 1) ** 2);
for (let x = 0; x <= MAX_REACH; x++) for (let y = 0; y <= MAX_REACH; y++) HYPOT[x * (MAX_REACH + 1) + y] = Math.hypot(x, y);

/**
 * Glowing lights: every separate island of painted pixels is a lamp. For
 * each pixel of the layer, finds the K nearest lamps within reach and the
 * offset to the nearest pixel of each (the light spreads over gaps too).
 */
export function compileLamps(img: PixelImage, sources: Int32Array, area: Int32Array, seed: number): Lamps {
  const { w, h } = img;
  const n = w * h;
  const isSource = new Uint8Array(n);
  for (const p of sources) isSource[p] = 1;
  const seen = new Uint8Array(n);
  const islands: number[][] = [];
  for (const s of sources) {
    if (seen[s] || islands.length >= 4000) continue;
    const island = [s];
    seen[s] = 1;
    for (let k = 0; k < island.length; k++) {
      const p = island[k];
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (isSource[q] && !seen[q]) { seen[q] = 1; island.push(q); }
      }
    }
    islands.push(island);
  }
  // Per image pixel, the K nearest lamps so far (sorted by distance) and
  // the lamp pixel each was nearest at. Spread outward from the lamps all at
  // once: a pixel passes its lamps on to its neighbours whenever they change.
  const best = new Int16Array(n * K).fill(-1);
  const bestD = new Float64Array(n * K).fill(Infinity);
  const bx = new Int32Array(n * K), by = new Int32Array(n * K);
  /** Offers lamp `li` (nearest pixel X, Y) to pixel q; true if q's list changed. */
  const offer = (q: number, li: number, X: number, Y: number, d: number) => {
    const o = q * K;
    let k = 0;
    while (k < K && best[o + k] !== li) k++;
    if (k < K) {
      if (d >= bestD[o + k] - 1e-6) return false;
    } else {
      k = K - 1;
      // Ties never swap places, or two lamps could take turns forever.
      if (d >= bestD[o + k] - 1e-6) return false;
    }
    // Shift the farther ones down and put it in place.
    while (k > 0 && bestD[o + k - 1] > d) {
      best[o + k] = best[o + k - 1]; bestD[o + k] = bestD[o + k - 1];
      bx[o + k] = bx[o + k - 1]; by[o + k] = by[o + k - 1];
      k--;
    }
    best[o + k] = li; bestD[o + k] = d; bx[o + k] = X; by[o + k] = Y;
    return true;
  };
  let queue: number[] = [];
  const queued = new Int32Array(n).fill(-1);
  islands.forEach((island, li) => {
    for (const p of island) {
      const x = p % w;
      if (offer(p, li, x, (p - x) / w, 0) && queued[p] !== 0) { queued[p] = 0; queue.push(p); }
    }
  });
  for (let round = 1; queue.length; round++) {
    const next: number[] = [];
    for (const p of queue) {
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if ((dx === 0 && dy === 0) || X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        let changed = false;
        for (let k = 0; k < K; k++) {
          const li = best[p * K + k];
          if (li < 0) break;
          // Whole-pixel offsets: Math.hypot's own answers, looked up. Past
          // MAX_REACH on either axis it's out of reach anyway.
          const ax = Math.abs(X - bx[p * K + k]), ay = Math.abs(Y - by[p * K + k]);
          if (ax > MAX_REACH || ay > MAX_REACH) continue;
          const d = HYPOT[ax * (MAX_REACH + 1) + ay];
          if (d <= MAX_REACH && offer(q, li, bx[p * K + k], by[p * K + k], d)) changed = true;
        }
        if (changed && queued[q] !== round) { queued[q] = round; next.push(q); }
      }
    }
    queue = next;
  }
  const lamp = new Int16Array(area.length * K);
  const vx = new Int8Array(area.length * K), vy = new Int8Array(area.length * K);
  for (let i = 0; i < area.length; i++) {
    const p = area[i];
    for (let k = 0; k < K; k++) {
      lamp[i * K + k] = best[p * K + k];
      if (best[p * K + k] < 0) continue;
      vx[i * K + k] = bx[p * K + k] - (p % w);
      vy[i * K + k] = by[p * K + k] - Math.floor(p / w);
    }
  }
  return { area, lamp, vx, vy, rand: Float32Array.from(islands, (_, i) => hash(seed, i, 71)), colour: Uint32Array.from(islands, (island) => lampColour(img, island)) };
}

/** What these modes work out, with the zone's area. */
export interface LightsCompiled {
  lit: Lit;
  lamps: Lamps | null;
  casters: Casters | null;
  mask: Int32Array;
  inZone: Uint8Array;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export function compileLights(img: PixelImage, zone: Zone, px: Int32Array) {
  const area = LIGHTS_WHOLE_ART.has(zone.behaviour) ? opaquePixels(img) : px;
  const lit = compileLit(img, area);
  const lamps = zone.behaviour === "emit" ? compileLamps(img, px, area, zone.seed) : null;
  const casters = zone.behaviour === "shadows" ? compileCasters(img, px) : null;
  return { lit, lamps, casters };
}

/** Cast shadows: the painted objects' pixels, and per pixel the row its object stands on (its lowest). */
export interface Casters {
  px: Int32Array;
  base: Int16Array;
}

function compileCasters(img: PixelImage, px: Int32Array): Casters {
  const { w, h } = img;
  const inside = new Uint8Array(w * h);
  for (const p of px) inside[p] = 1;
  const base = new Int16Array(px.length);
  const rowOf = new Int16Array(w * h);
  const seen = new Uint8Array(w * h);
  for (const s of px) {
    if (seen[s]) continue;
    const island = [s];
    seen[s] = 1;
    let foot = 0;
    for (let k = 0; k < island.length; k++) {
      const p = island[k];
      const x = p % w, y = (p - x) / w;
      if (y > foot) foot = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (inside[q] && !seen[q]) { seen[q] = 1; island.push(q); }
      }
    }
    for (const p of island) rowOf[p] = foot;
  }
  for (let i = 0; i < px.length; i++) base[i] = rowOf[px[i]];
  return { px, base };
}

/** A smooth 0..1 step. */
const ease = (f: number) => f * f * (3 - 2 * f);

/** Light, Rim light and Cast shadows: where the light stands at time `t` (screen angle, radians). */
function swingAngle(P: (id: string) => number, t: number) {
  const motion = P("motion");
  const dir = (P("direction") * Math.PI) / 180;
  if (motion === 0) return dir + (P("turn") === 1 ? 1 : -1) * TAU * t;
  if (motion === 1) return dir + ((P("arc") * Math.PI) / 360) * Math.sin(TAU * t);
  return dir;
}

export function renderLights(
  img: PixelImage, z: Zone, c: LightsCompiled, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the light gets there. */
  lag: Float32Array | null,
  /** Light shafts: the moment Feather draws the beams at (`ph` when not feathering). */
  soft = ph,
) {
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);
  const t0 = ph + P("delay");
  const tAt = (p: number) => (lag ? t0 - lag[p] : t0);
  const s0 = soft + P("delay");
  const softAt = (p: number) => (lag ? s0 - lag[p] : s0);
  switch (z.behaviour) {
    case "emit": if (c.lamps) emit(img, z, c.lit, c.lamps, P, tAt, out); break;
    case "lightning": lightning(img, z, c, P, tAt, out); break;
    case "shadows": shadows(img, z, c, P, tAt, out); break;
    case "caustics": caustics(img, z, c, P, tAt, out); break;
    case "rays": rays(img, z, c, P, softAt, tAt, out); break;
  }
}

type Param = (id: string) => number;
type Time = (p: number) => number;

function emit(img: PixelImage, z: Zone, lit: Lit, lamps: Lamps, P: Param, tAt: Time, out: Uint32Array) {
  const dark = P("darkness"), bright = P("brighten");
  const range = dark + bright;
  const tint = P("tint");
  if (range <= 0 && (tint === 0 || (tint === 1 && !P("tintAlone")))) return;
  const height = Math.max(1, P("height"));
  const reach = Math.max(1, P("reach"));
  const motion = P("motion");
  const amount = P("flicker");
  const own = P("together") === 0;
  const cyc = cycles(P("speed"));
  const sh = shader(img, z, lit, out);
  const { area, lamp, vx, vy, rand, colour } = lamps;
  /** A lamp's brightness at time t, 0..1. */
  const k = (li: number, t: number) => {
    if (motion === 0) return 1;
    const r = own ? rand[li] * TAU : 0;
    if (motion === 1) {
      // Whole-number harmonics, so the flicker loops.
      const f = 0.5 * Math.sin(TAU * 3 * cyc * t + 1.3 + r) + 0.3 * Math.sin(TAU * 7 * cyc * t + 0.4 + 2 * r) + 0.2 * Math.sin(TAU * 13 * cyc * t + 2.1 + 3 * r);
      return 1 - amount * clamp(0.5 + 0.5 * f, 0, 1);
    }
    return 1 - amount * (0.5 - 0.5 * Math.cos(TAU * cyc * t + r));
  };
  // Each lamp's brightness, worked out once per time (kAt: the time it's for).
  const kv = new Float64Array(rand.length), kAt = new Float64Array(rand.length).fill(NaN);
  // Each lamp's distance per pixel never changes; its facing term only with
  // Height or the relief, and only the ones in reach are worked out.
  const geo = emitGeo(lamps, `${height}|${sh.key}`, area.length * K);
  const { warm, flat: flats, f0: f0s, ready } = geo;
  for (let i = 0; i < area.length; i++) {
    const p = area[i];
    if (A(out[p]) === 0) continue;
    if (!warm) sh.face(p);
    const t = tAt(p);
    let light = 0, by = -1;
    let faced = !warm;
    for (let j = i * K; j < i * K + K; j++) {
      const li = lamp[j];
      if (li < 0) break;
      const flat = warm ? flats[j] : Math.sqrt(vx[j] * vx[j] + vy[j] * vy[j]);
      const kk = kAt[li] === t ? kv[li] : ((kAt[li] = t), (kv[li] = k(li, t)));
      // A flickering flame also shrinks a little.
      const f = ease(clamp(1 - flat / (reach * (0.75 + 0.25 * kk)), 0, 1));
      if (f <= 0) continue;
      let f0: number;
      if (warm && ready[j]) f0 = f0s[j];
      else {
        if (!faced) sh.face(p), (faced = true);
        const len = Math.sqrt(flat * flat + height * height);
        f0 = Math.max(0, sh.dot(vx[j] / len, vy[j] / len, height / len));
        if (warm) (f0s[j] = f0), (ready[j] = 1);
      }
      if (f0 * f * kk > light) light = f0 * f * kk, by = li;
    }
    if (tint === 2 && by >= 0) sh.colour(colour[by]);
    const level = -dark + range * light;
    sh.apply(p, level, bright > 0 ? (range * light - dark) / bright : light * light);
  }
}

/** `warm`: the settings it's for held from one frame to the next, so what's worked out is kept (not while they're keyframed). */
interface EmitGeo { key: string; warm: boolean; flat: Float64Array; f0: Float64Array; ready: Uint8Array }
const emitGeos = new WeakMap<Lamps, EmitGeo>();
const NO_VALUES = new Float64Array(0);
/** Lamp entries worth keeping per zone (about 18 MB); past it they're worked out each frame. */
const MAX_KEPT = 1 << 20;
function emitGeo(lamps: Lamps, key: string, n: number) {
  let g = emitGeos.get(lamps);
  if (!g) {
    g = { key, warm: false, flat: NO_VALUES, f0: NO_VALUES, ready: new Uint8Array(0) };
    emitGeos.set(lamps, g);
  } else if (g.key !== key) {
    g.key = key;
    g.warm = false;
  } else if (!g.warm && n <= MAX_KEPT) {
    g.warm = true;
    if (g.flat.length) g.ready.fill(0);
    else {
      g.flat = new Float64Array(n);
      g.f0 = new Float64Array(n);
      g.ready = new Uint8Array(n);
      const { vx, vy } = lamps;
      for (let j = 0; j < n; j++) g.flat[j] = Math.sqrt(vx[j] * vx[j] + vy[j] * vy[j]);
    }
  }
  return g;
}

/**
 * Lightning: how bright the flashes are at loop time `t` (0..1). Each
 * cycle of Speed has Flashes strikes at its own random moments, the same
 * ones again on the next loop.
 */
export function flashAt(P: Param, seed: number, t: number) {
  const count = P("count");
  const double = P("double") === 1;
  const long = Math.max(0.05, P("flash"));
  const cyc = cycles(P("speed"));
  const seconds = (loopScale() * SPEED_REF) / cyc;
  const tc = t * cyc;
  const now = Math.floor(tc);
  let e = 0;
  // This cycle's strikes, and earlier ones still fading.
  for (let c = now - Math.max(1, Math.ceil((0.82 * long) / seconds)); c <= now; c++) {
    const k = ((c % cyc) + cyc) % cyc;
    for (let i = 0; i < count; i++) {
      const start = c + (i + 0.5 + 0.8 * (hash(seed, i, 13 + 7 * k) - 0.5)) / count;
      const d = ((tc - start) * seconds) / long;
      if (d < 0) continue;
      let v: number;
      if (double) v = d < 0.1 ? 1 : d < 0.2 ? 0.3 : d < 0.32 ? 1 : d < 0.82 ? 0.6 * (1 - (d - 0.32) / 0.5) : 0;
      else v = d < 0.14 ? 1 : d < 0.6 ? 0.6 * (1 - (d - 0.14) / 0.46) : 0;
      e = Math.max(e, v);
    }
  }
  return e;
}

function lightning(img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, out: Uint32Array) {
  const dark = P("darkness"), bright = P("steps");
  const a = (P("direction") * Math.PI) / 180;
  const elev = (35 * Math.PI) / 180;
  const lx = Math.cos(a) * Math.cos(elev), ly = -Math.sin(a) * Math.cos(elev), lz = Math.sin(elev);
  const sh = shader(img, z, c.lit, out);
  const flash = memoOf((t) => flashAt(P, z.seed, t));
  // How much each pixel faces the flash never changes with time.
  const { warm, f: facing, ready } = facingTerm(c, `${a}|${sh.key}|${img.w}`, img.w * img.h);
  for (const p of c.mask) {
    if (A(out[p]) === 0) continue;
    const e = flash(tAt(p));
    if (e === 0 && dark === 0) continue;
    let f: number;
    if (warm && ready[p]) f = facing[p];
    else {
      sh.face(p);
      // Facing the flash, the full Strength; turned away, about half.
      f = clamp(0.55 + 0.45 * (sh.dot(lx, ly, lz) - lz) / 0.5, 0.3, 1);
      if (warm) (facing[p] = f), (ready[p] = 1);
    }
    sh.apply(p, -dark * (1 - e) + e * bright * f, e * f);
  }
}

const facingTerms = new WeakMap<LightsCompiled, { key: string; warm: boolean; f: Float64Array; ready: Uint8Array }>();
function facingTerm(c: LightsCompiled, key: string, n: number) {
  let g = facingTerms.get(c);
  if (!g) {
    g = { key, warm: false, f: NO_VALUES, ready: new Uint8Array(0) };
    facingTerms.set(c, g);
  } else if (g.key !== key) {
    g.key = key;
    g.warm = false;
  } else if (!g.warm) {
    g.warm = true;
    if (g.f.length === n) g.ready.fill(0);
    else {
      g.f = new Float64Array(n);
      g.ready = new Uint8Array(n);
    }
  }
  return g;
}

/** Cast shadows: what is in the shadow this frame (1 = shadow), and how far along it (0 at the object's foot, 1 at the far end). */
let shade = new Uint8Array(0);
let shadeAt = new Float32Array(0);

function shadows(img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, out: Uint32Array) {
  const cast = c.casters;
  if (!cast || cast.px.length === 0) return;
  const { w, h, data } = img;
  const n = w * h;
  if (shade.length < n) { shade = new Uint8Array(n); shadeAt = new Float32Array(n); }
  else shade.fill(0, 0, n);
  const steps = P("steps"), fade = P("fade");
  const cyc = cycles(P("speed"));
  // How far a shadow reaches per pixel of height: long when the light is low.
  const L = 1 / Math.tan((clamp(P("height"), 5, 85) * Math.PI) / 180);
  // The ground seen from the side: depth is foreshortened.
  const squash = P("ground");
  let longest = 1;
  for (let i = 0; i < cast.px.length; i++) {
    const p = cast.px[i];
    const x = p % w, y = (p - x) / w;
    const base = cast.base[i];
    const a = swingAngle(P, cyc * tAt(p));
    // Away from the light along the ground: sideways, and toward the
    // viewer (down the picture) when the light stands behind.
    const sx = -Math.cos(a) * L, sy = Math.sin(a) * L * squash;
    const top = base - y + 1;
    longest = Math.max(longest, top);
    // The ground under this pixel's height, from just below it to its own
    // height, so steep shadows have no gaps.
    const n0 = Math.max(1, Math.ceil(Math.max(Math.abs(sx), Math.abs(sy)) * 1.5));
    for (let k = 0; k <= n0; k++) {
      const hh = top - 1 + k / n0;
      const X = Math.round(x + sx * hh), Y = Math.round(base + sy * hh);
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const q = Y * w + X;
      if (!shade[q] || hh < shadeAt[q]) shadeAt[q] = hh;
      shade[q] = 1;
    }
  }
  const sh = shader(img, z, c.lit, out);
  for (let q = 0; q < n; q++) {
    // Objects don't shade themselves.
    if (!shade[q] || c.inZone[q] || A(data[q]) === 0 || A(out[q]) === 0) continue;
    sh.apply(q, -steps * (1 - fade * clamp(shadeAt[q] / longest, 0, 1)), 0);
  }
}

/** Day & night at loop time `t`: how dark (0 = day, 1 = night), how far the sun has crossed (0..1), and the dusk glow. */
export function dayAt(P: Param, t: number) {
  const night = P("night");
  const dusk = P("dusk");
  const day = Math.max(0.05, 1 - night - 2 * dusk);
  const total = day + 2 * dusk + night;
  let u = (t * cycles(P("speed"))) % 1;
  if (u < 0) u += 1;
  u *= total;
  // Day, dusk, night, dawn.
  let dk: number, glow = 0;
  if (u < day) dk = 0;
  else if (u < day + dusk) { const f = (u - day) / dusk; dk = ease(f); glow = Math.sin(Math.PI * f); }
  else if (u < day + dusk + night) dk = 1;
  else { const f = (u - day - dusk - night) / dusk; dk = 1 - ease(f); glow = Math.sin(Math.PI * f); }
  // The sun rises as dawn begins and sets as dusk ends.
  const sun = clamp(((u + dusk) % total) / (day + 2 * dusk), 0, 1);
  return { dk, sun, glow };
}

/**
 * Day & night is parked: it works but isn't offered. To bring it back, add
 * "daynight" to BehaviourId, put DAYNIGHT_PARKED (behaviours.ts) back in
 * BEHAVIOURS and LIGHT_MODES, add it to NEW_LIGHTS and to isWholeLayer's
 * whole-by-default list, and call this from renderLights.
 */
export function renderDaynight(img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, out: Uint32Array) {
  const darkness = P("darkness");
  const sunOn = P("sun") === 1;
  const elev = (25 * Math.PI) / 180;
  const ce = Math.cos(elev), se = Math.sin(elev);
  const sh = shader(img, z, c.lit, out);
  for (const p of c.mask) {
    if (A(out[p]) === 0) continue;
    const { dk, sun, glow } = dayAt(P, tAt(p));
    let level = -darkness * dk;
    if (sunOn && dk < 1) {
      // From the left at sunrise to the right at sunset.
      const a = Math.PI * (0.9 - 0.8 * sun);
      sh.face(p);
      const r = sh.dot(Math.cos(a) * ce, -Math.sin(a) * ce, se) - se;
      level += (1 - dk) * clamp(r / 0.3, -1, 1);
    }
    if (level === 0 && glow === 0) continue;
    sh.apply(p, level, glow);
  }
}

/** Caustics: how bright the light net is at pixel (x, y), loop time `t` (0..1). */
export function causticAt(P: Param, x: number, y: number, t: number) {
  return causticNet(P)(x, y, t);
}

/** causticAt with the settings read once, for every pixel of a frame. */
function causticNet(P: Param) {
  const a = (P("direction") * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const f = TAU / P("scale");
  const amount = P("amount");
  // Seen at a slant, the net is squashed flat.
  const flat = 1 - Math.min(0.95, P("flatten"));
  return (x: number, across: number, t: number) => {
    const y = across / flat;
    const u = x * cos - y * sin, v = x * sin + y * cos;
    const T = TAU * t;
    // Three waves 120° apart, each warped by another; the net is where they cancel out.
    const A1 = f * u + 0.9 * Math.sin(0.7 * f * v + T) + T;
    const A2 = f * (-0.5 * u + 0.866 * v) + 0.9 * Math.sin(0.6 * f * u + 2 * T + 1) - T;
    const A3 = f * (-0.5 * u - 0.866 * v) + 0.9 * Math.sin(0.5 * f * (u + v) - T + 2) + 2 * T;
    const s = Math.abs(Math.sin(A1) + Math.sin(A2) + Math.sin(A3)) / 3;
    return clamp(1 - s / amount, 0, 1);
  };
}

function caustics(img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, out: Uint32Array) {
  const { w } = img;
  const steps = P("steps");
  const cyc = cycles(P("speed"));
  const sh = shader(img, z, c.lit, out);
  const net = causticNet(P);
  for (const p of c.mask) {
    if (A(out[p]) === 0) continue;
    const x = p % w, y = (p - x) / w;
    const v = net(x, y, cyc * tAt(p));
    if (v <= 0) continue;
    sh.apply(p, steps * v, v);
  }
}

/**
 * Light shafts. The beams breathe at `tAt` (Feather's moment); motes glide at
 * `moteAt`, the frame's own, so they stay crisp single pixels under Feather.
 */
function rays(img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, moteAt: Time, out: Uint32Array) {
  if (P("layout") === 1) { sourceRays(img, z, c, P, tAt, moteAt, out); return; }
  const { w } = img;
  const a = (P("direction") * Math.PI) / 180;
  // Along the shafts, and across them (image coordinates, y down).
  const dx = Math.cos(a), dy = -Math.sin(a);
  const ex = -dy, ey = dx;
  const { x0, y0, x1, y1 } = c.bbox;
  const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
  const along = corners.map(([x, y]) => x * dx + y * dy);
  const across = corners.map(([x, y]) => x * ex + y * ey);
  const u0 = Math.min(...along), u1 = Math.max(...along);
  const s0 = Math.min(...across), s1 = Math.max(...across);
  const count = P("count");
  const width = P("width");
  const steps = P("steps"), fade = P("fade"), shimmer = P("shimmer"), sway = P("sway");
  const cyc = cycles(P("speed"));
  const shafts = Array.from({ length: count }, (_, i) => ({
    s: s0 + ((i + 0.5 + 0.8 * (hash(z.seed, i, 1) - 0.5)) / count) * (s1 - s0),
    half: (width * (0.6 + 0.8 * hash(z.seed, i, 2))) / 2,
    r: hash(z.seed, i, 3),
    m: 1 + Math.floor(hash(z.seed, i, 4) * 2),
  }));
  const sh = shader(img, z, c.lit, out);
  // Where each shaft is and how bright, per time.
  const blank = () => ({ centres: new Float64Array(shafts.length), ks: new Float64Array(shafts.length) });
  let { centres, ks } = blank();
  const placeAt = memoOf<ReturnType<typeof blank>>((t, at = blank()) => {
    shafts.forEach((sf, i) => {
      at.centres[i] = sf.s + sway * Math.sin(TAU * (t + sf.r));
      at.ks[i] = 1 - shimmer * (0.5 - 0.5 * Math.cos(TAU * (sf.m * t + sf.r)));
    });
    return at;
  });
  const place = (t: number) => {
    const at = placeAt(t);
    centres = at.centres; ks = at.ks;
  };
  for (const p of c.mask) {
    if (A(out[p]) === 0) continue;
    const x = p % w, y = (p - x) / w;
    place(cyc * tAt(p));
    const s = x * ex + y * ey;
    const fu = u1 > u0 ? (x * dx + y * dy - u0) / (u1 - u0) : 0;
    let v = 0;
    for (let i = 0; i < shafts.length; i++) {
      const edge = clamp(shafts[i].half - Math.abs(s - centres[i]) + 0.5, 0, 1.5) / 1.5;
      if (edge <= 0) continue;
      v = Math.max(v, edge * ks[i]);
    }
    v *= 1 - fade * fu;
    if (v <= 0) continue;
    sh.apply(p, steps * v, v);
  }
  if (P("motes") > 0) {
    const len = u1 - u0;
    motes(img, z, c, P, moteAt, out, shafts.map((sf) => ({ half: sf.half, len, dx, dy })), (i, t, u) => {
      place(t);
      const s = centres[i];
      return [s * ex + (u0 + u) * dx, s * ey + (u0 + u) * dy, ks[i] * (1 - fade * u / Math.max(1, len))];
    });
  }
}

/**
 * A held staircase over one cycle (0..1 in, level out): a few seeded holds,
 * each at its own level between `lo` and 1, so light steps and rests the way
 * a hand-animated shaft does instead of gliding on a sine.
 */
function staircase(seed: number, k: number, lo: number) {
  // 3 to 5 holds of seeded length, each at a seeded level; neighbours (and
  // the last and first, across the loop) always differ, so every hold reads
  // and no two shafts breathe alike.
  const n = 3 + Math.floor(hash(seed, k, 49) * 3);
  const cuts = Array.from({ length: n }, (_, j) => (j + 0.2 + 0.6 * hash(seed, k, 40 + j)) / n);
  const pick = [1, 0.8, 0.6, 0.35, 0];
  const levels: number[] = [];
  for (let j = 0; j < n; j++) {
    let q = Math.floor(hash(seed, k, 60 + j) * pick.length);
    const bad = (v: number) => (j > 0 && v === levels[j - 1]) || (j === n - 1 && v === levels[0]);
    for (let tries = 0; tries < pick.length && bad(lo + (1 - lo) * pick[q]); tries++) q = (q + 1) % pick.length;
    levels.push(lo + (1 - lo) * pick[q]);
  }
  return (f: number) => {
    for (let j = 0; j < n; j++) if (f < cuts[j]) return levels[(j + n - 1) % n];
    return levels[n - 1];
  };
}

/**
 * A placed light opening. Geometry stays put; each shaft steps between held
 * brightnesses on its own timing, so its lit length and its brighter core
 * come and go in whole steps, segment by segment, never the whole beam at once.
 */
function sourceRays(img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, moteAt: Time, out: Uint32Array) {
  const { x0, y0, x1, y1 } = c.bbox;
  const ox = x0 + P("sourceX") * (x1 - x0), oy = y0 + P("sourceY") * (y1 - y0);
  const count = Math.max(1, Math.round(P("count")));
  const angle = P("direction") * Math.PI / 180;
  const spread = P("spread") * Math.PI / 180;
  const width = P("width"), sway = P("sway"), shimmer = P("shimmer"), fade = P("fade");
  const cyc = cycles(P("speed")), steps = P("steps");
  // The opening is a share of the area, so a preset fits a sprite and a scene alike.
  const opening = P("opening") * Math.max(x1 - x0, y1 - y0), variety = P("variety");
  const ex = Math.sin(angle), ey = Math.cos(angle);
  const shafts = Array.from({ length: count }, (_, i) => {
    // Stratified offsets keep the requested count, with room to art-direct an uneven opening.
    const slot = count === 1 ? 0 : i / (count - 1) - 0.5;
    const offset = slot + (count === 1 ? 0 : variety * 0.65 * (hash(z.seed, i, 9) - 0.5) / count);
    const sx = ox + ex * offset * opening, sy = oy + ey * offset * opening;
    // Turned the way its place in the opening sits, so the beams fan out and never cross.
    const a = angle - offset * spread;
    const dx = Math.cos(a), dy = -Math.sin(a);
    const reach = Math.max(1, ...[[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => (x - sx) * dx + (y - sy) * dy));
    const half = width * (0.85 + 0.3 * hash(z.seed, i, 2)) * (1 + variety * (hash(z.seed, i, 11) - 0.5)) / 2;
    // Along the shaft, a few stretches that brighten on their own.
    const seg = clamp(reach / 3, 10, 40);
    const segs = Math.ceil(reach / seg) + 1;
    return { dx, dy, reach, sx, sy, half, seg, gain: 1 - variety * 0.25 * hash(z.seed, i, 10),
      core: half >= 1.5 ? Math.max(0.5, half / 3) : -1,
      r: hash(z.seed, i, 3), m: 1 + Math.floor(hash(z.seed, i, 4) * 2),
      whole: staircase(z.seed, i, 0),
      parts: Array.from({ length: segs }, (_, k) => ({ r: hash(z.seed, i * 31 + k, 5), at: staircase(z.seed, i * 31 + k + 1000, 0) })) };
  });
  const frac = (v: number) => v - Math.floor(v);
  // Where each shaft is and how lit, per time: Wave's slices each have their own.
  const blank = () => ({
    drift: new Float64Array(count), light: new Float64Array(count),
    partLit: shafts.map((sf) => new Float64Array(sf.parts.length)),
    partLight: shafts.map((sf) => new Float64Array(sf.parts.length)),
  });
  let { drift, light, partLit, partLight } = blank();
  const placeAt = memoOf<ReturnType<typeof blank>>((t, st = blank()) => {
    shafts.forEach((sf, i) => {
      // Whole pixels, so the shaft holds still between moves.
      st.drift[i] = Math.round(sway * Math.sin(TAU * (t + sf.r)));
      // Never below half: the head stays lit; Shimmer shortens the lit length and dims the core.
      st.light[i] = 1 - 0.45 * shimmer * (1 - sf.whole(frac(sf.m * t + sf.r)));
      sf.parts.forEach((pt, k) => {
        st.partLit[i][k] = pt.at(frac(t + pt.r));
        // A change ripples down the shaft a stretch at a time instead of all at once.
        st.partLight[i][k] = 1 - 0.45 * shimmer * (1 - sf.whole(frac(sf.m * t + sf.r - k * 0.025)));
      });
    });
    return st;
  });
  const place = (t: number) => {
    const st = placeAt(t);
    drift = st.drift; light = st.light; partLit = st.partLit; partLight = st.partLight;
  };
  const sh = shader(img, z, c.lit, out);
  const edges = edgesOf(img, c);
  const banded = P("blend") === 0;
  const { mask } = c;
  const nShafts = shafts.length;
  for (let m = 0; m < mask.length; m++) {
    const p = mask[m];
    if (A(out[p]) === 0) continue;
    const x = p % img.w, y = Math.floor(p / img.w);
    place(cyc * tAt(p));
    let v = 0, lit = 0, core = false;
    for (let i = 0; i < nShafts; i++) {
      const sf = shafts[i];
      const rx = x - sf.sx, ry = y - sf.sy;
      const u = rx * sf.dx + ry * sf.dy;
      if (u < 0) continue;
      const f = Math.min(1, u / sf.reach);
      // Wider away from the opening, as light spreads.
      const half = sf.half * (1 + 1.5 * f);
      // Sway is pinned to the opening; the base never slides away from its source.
      const across = -rx * sf.dy + ry * sf.dx - drift[i] * f;
      const off = Math.abs(across);
      // Outside the beam: no light, and the core (narrower) is out too.
      if (off >= half + 0.5) continue;
      const edge = ease(clamp((half + 0.5 - off) / Math.max(1, half), 0, 1));
      const tail = 1 - fade * ease(f);
      const nParts = sf.parts.length;
      const pl = partLight[i], pz = partLit[i];
      const k = Math.min(nParts - 1, Math.floor(u / sf.seg));
      const b = edge * pl[k] * tail * sf.gain;
      if (b >= 0.5) lit++;
      v = Math.max(v, b);
      // The core: a step brighter while this stretch of the shaft is at its
      // brightest. It narrows into a dimmer stretch beside it instead of
      // stopping in a square cut across the beam.
      const sc = clamp(u / sf.seg - 0.5, 0, nParts - 1), k0 = Math.floor(sc), k1 = Math.min(nParts - 1, k0 + 1);
      const a0 = pl[k0] * pz[k0], a1 = pl[k1] * pz[k1];
      const glow = (a0 + (a1 - a0) * (sc - k0)) * tail;
      if (off < sf.core * (1 + 1.5 * f) * clamp((glow - 0.6) / 0.2, 0, 1)) core = true;
    }
    if (v <= 0) continue;
    // Bands: whole steps, clean edges (Dither breaks them up in the shader).
    const level = banded ? Math.round(steps * v) : steps * v;
    if (level <= 0) continue;
    // Crossing shafts build up; outlines and small details only take the plain lift.
    const extra = level >= 0.5 && (core || lit >= 2) && !edges[p] ? 1 : 0;
    // Never past the strongest Strength: further up, neighbouring colours'
    // ramps part ways (one turns orange, the next stays olive) and the core
    // would flash as a speckled stripe.
    sh.apply(p, Math.min(MAX_LIFT, level + extra), v);
  }
  if (P("motes") > 0) {
    motes(img, z, c, P, moteAt, out, shafts.map((sf) => ({ half: Math.max(0, sf.core), len: sf.reach, dx: sf.dx, dy: sf.dy })), (i, t, u) => {
      place(t);
      const sf = shafts[i], d = drift[i] * Math.min(1, u / sf.reach);
      return [sf.sx + u * sf.dx - d * sf.dy, sf.sy + u * sf.dy + d * sf.dx,
        light[i] * sf.gain * (1 - fade * ease(clamp(u / sf.reach, 0, 1)))];
    }, edges);
  }
}

/** The most palette steps a shaft lifts the art: Strength's top. */
const MAX_LIFT = 3;

const edgesOf_ = new WeakMap<LightsCompiled, { e: Uint8Array; from: PictureStamp }>();
/** Outline and small-detail pixels: a big brightness jump to a neighbour. Light keeps them readable. */
function edgesOf(img: PixelImage, c: LightsCompiled) {
  const picture = pictureOf(img);
  const hit = edgesOf_.get(c);
  if (hit && sameAsStamp(picture, hit.from)) return hit.e;
  const { w, h } = img;
  const { data } = picture;
  const e = new Uint8Array(w * h);
  const lum = (col: number) => 0.299 * (col & 255) + 0.587 * ((col >>> 8) & 255) + 0.114 * ((col >>> 16) & 255);
  for (const p of c.mask) {
    const x = p % w, y = (p - x) / w, l = lum(data[p]);
    for (const [X, Y] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const q = Y * w + X;
      if (A(data[q]) > 0 && Math.abs(lum(data[q]) - l) > 60) { e[p] = 1; break; }
    }
  }
  edgesOf_.set(c, { e, from: stampOf(picture) });
  return e;
}

/**
 * Motes: specks of dust drifting down the beams. Each appears somewhere along
 * its beam, glides a stretch away from the light in whole pixels and goes,
 * in the area's brightest colour, and only while the beam is lit. Each has
 * its own start, stretch and timing; all loop with the beams (Speed).
 */
function motes(
  img: PixelImage, z: Zone, c: LightsCompiled, P: Param, tAt: Time, out: Uint32Array,
  beams: { half: number; len: number; dx: number; dy: number }[],
  /** Beam i's centre line at time t (cycles) and distance u from its start: x, y and how lit it is (0..1). */
  centre: (i: number, t: number, u: number) => [number, number, number],
  /** Pixels a speck shouldn't land on (outlines), if any. */
  avoid?: Uint8Array,
) {
  const { w, h } = img;
  const amount = P("motes"), cyc = cycles(P("speed"));
  const own = slotColour(z, "motes");
  const speck = own === null ? brightest(img, c) : own & 0xffffff;
  const size = Math.round(P("moteSize"));
  const done = new Set<number>();
  const pixel = (x: number, y: number) => {
    const X = Math.round(x), Y = Math.round(y);
    return X < 0 || Y < 0 || X >= w || Y >= h ? -1 : Y * w + X;
  };
  beams.forEach((b, i) => {
    const n = Math.min(16, Math.round(amount * b.len / 15));
    for (let j = 0; j < n; j++) {
      const k = i * 101 + j;
      const r = hash(z.seed, k, 21), life = 0.5 + 0.35 * hash(z.seed, k, 22);
      const travel = clamp(b.len * (0.2 + 0.25 * hash(z.seed, k, 23)), 6, 64);
      const start = hash(z.seed, k, 24) * Math.max(0, b.len - travel);
      const off = Math.round((2 * hash(z.seed, k, 25) - 1) * Math.max(0, b.half - 0.75));
      // Where the mote is when its own pixel's clock (Wave, Delay) reads t.
      const at = (t: number) => {
        const f = cyc * t + r, tl = f - Math.floor(f);
        if (tl >= life) return null;
        const [x, y, lit] = centre(i, cyc * t, start + travel * tl / life);
        return { p: pixel(x - b.dy * off, y + b.dx * off), lit, env: Math.sin(Math.PI * tl / life) };
      };
      let m = at(tAt(c.mask[0] ?? 0));
      for (let it = 0; it < 2 && m && m.p >= 0; it++) m = at(tAt(m.p));
      if (!m || m.p < 0 || !c.inZone[m.p] || done.has(m.p) || avoid?.[m.p]) continue;
      // Catches the light only where the beam is bright, and not at the very ends of its glide.
      if (m.lit * Math.min(1, 2 * m.env) < 0.5) continue;
      done.add(m.p);
      const x = m.p % w, y = (m.p - x) / w;
      for (const [ddx, ddy] of disc(size > 1 ? 1 + Math.floor(hash(z.seed, k, 26) * size) : 1)) {
        const X = x + ddx, Y = y + ddy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (c.inZone[q] && A(out[q]) > 0) out[q] = ((out[q] & 0xff000000) | speck) >>> 0;
      }
    }
  });
}

const speckOf = new WeakMap<LightsCompiled, { v: number; from: PictureStamp }>();
/**
 * What a speck of dust in the light looks like (RGB): the brightest colour
 * the area's own palette climbs to, picked by how much of the area climbs
 * there, so a forest's motes come out sunlit yellow rather than the palest
 * stray highlight.
 */
function brightest(img: PixelImage, c: LightsCompiled) {
  const picture = pictureOf(img);
  const hit = speckOf.get(c);
  if (hit && sameAsStamp(picture, hit.from)) return hit.v;
  const { brighter } = c.lit;
  const { data } = picture;
  const lum = (col: number) => 0.299 * (col & 255) + 0.587 * ((col >>> 8) & 255) + 0.114 * ((col >>> 16) & 255);
  const tops = new Map<number, number>(), topOf = new Map<number, number>();
  for (const p of c.mask) {
    const col = data[p];
    if (A(col) === 0) continue;
    let t = topOf.get(col);
    if (t === undefined) {
      t = col;
      for (let k = 0; k < 64 && brighter.has(t); k++) t = brighter.get(t)!;
      topOf.set(col, t);
    }
    tops.set(t, (tops.get(t) ?? 0) + 1);
  }
  const most = Math.max(0, ...[...tops.keys()].map(lum));
  let best = -1;
  let v = 0xffffff;
  for (const [t, n] of tops) if (lum(t) >= 0.75 * most && n > best) { best = n; v = t & 0xffffff; }
  speckOf.set(c, { v, from: stampOf(picture) });
  return v;
}

export const lightsMode: Mode<LightsCompiled> = {
  overlay: true,
  // The area rides along so drawing can key its caches on this one object.
  compile: (img, zone, c) => ({ ...compileLights(img, zone, c.px), mask: c.mask, inZone: c.inZone, bbox: c.bbox }),
  render: (img, z, c, s, t, out, soft) => renderLights(img, z, s, t, out, effectLag(img, z, c), soft),
};
