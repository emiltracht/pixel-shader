import { getBehaviour, param } from "./behaviours";
import type { CompiledZone } from "./compile";
import type { Particles } from "./particles";
import type { PixelImage, Zone } from "./types";
import { A, B, BAYER, G, R, TAU, blend, clamp, colorDist, cycles, hash, hexToPacked, luma, mixColour, pack, pickedShapes, slotColour } from "./util";
import { amountGate, builtInFade, plug, type Place } from "./sockets";

/**
 * Particles, Emitter style: a particle system in pixel art.
 *
 * Particles come out of a point, a line or anywhere in the painted area, fly
 * off in a cone around the direction (bent by gravity, slowed by drag,
 * weaving with wobble) and fade out on their way: first stepping down
 * through the art's own colours toward whatever is behind them, then
 * dropping out in an ordered dither. They come in the same way, so none
 * pops up at full colour. Everything is whole pixels. On a layer of its
 * own, "behind" is what the layers under it show.
 *
 * Their colour comes from the art where they come out (a torch gives off its
 * flame's colours), or is one you pick. From the art, fading only ever lands
 * on the art's colours, so nothing new is invented; a picked colour fades in
 * its own shades (the art rarely has the in-between colours of a new one).
 *
 * Each particle is reborn once (or, with Variation, twice) per cycle at its
 * own moment, and its randomness repeats every cycle, so the loop is
 * seamless at any length and a longer loop shows the same particles.
 */
export interface EmitterArt {
  /** The art as compiled: where particles take their colours (not what other zones drew this frame). */
  data: Uint32Array;
  /** The art's colours (opaque). */
  palette: Uint32Array;
  /** Auto source per main direction: the side of the area they fly away from. */
  edges: Map<string, Edge>;
  /** Colours a particle born at a pixel may take, brightest first (filled as needed). */
  near: Map<number, Uint32Array>;
  /** Fading colours: a colour on its way into what's behind it (filled as needed). */
  mixes: Map<string, number>;
}

interface Edge { ax: number; ay: number; bx: number; by: number; mx: number; my: number; row: Int32Array }

/**
 * Where particles come out: 0 a point (a), 1 the line a–b, 2 anywhere in the
 * area. `spots`: the painted pixels they come out of (Auto line), so none come
 * out of a gap between two painted islands.
 */
export interface Source { kind: 0 | 1 | 2; ax: number; ay: number; bx: number; by: number; spots?: Int32Array }

export function compileEmitter(img: PixelImage): EmitterArt {
  const seen = new Set<number>();
  for (const c of img.data) if (A(c) > 0) seen.add(c);
  return { data: img.data, palette: Uint32Array.from(seen), edges: new Map(), near: new Map(), mixes: new Map() };
}

/** The side of the area particles flying toward `deg` leave from: its ends and middle. */
function edgeOf(art: EmitterArt, w: number, mask: Int32Array, deg: number): Edge | null {
  if (!mask.length) return null;
  const rad = (deg * Math.PI) / 180;
  const ux = Math.cos(rad), uy = -Math.sin(rad);
  // Along the main axis, so a leaning direction still starts on the bottom edge.
  const [dx, dy] = Math.abs(uy) >= Math.abs(ux) ? [0, Math.sign(uy) || -1] : [Math.sign(ux), 0];
  const key = `${dx},${dy}`;
  const hit = art.edges.get(key);
  if (hit) return hit;
  let lo = Infinity;
  for (const p of mask) {
    const x = p % w, t = x * dx + ((p - x) / w) * dy;
    if (t < lo) lo = t;
  }
  // The row (or column) furthest back, and where it runs across.
  const row: number[] = [];
  for (const p of mask) {
    const x = p % w;
    if (x * dx + ((p - x) / w) * dy === lo) row.push(p);
  }
  const across = (p: number) => (dx === 0 ? p % w : Math.floor(p / w));
  row.sort((a, b) => across(a) - across(b));
  const a = row[0], b = row[row.length - 1];
  const mid = (across(a) + across(b)) / 2;
  let m = a;
  for (const p of row) if (Math.abs(across(p) - mid) < Math.abs(across(m) - mid)) m = p;
  const edge = { ax: a % w, ay: Math.floor(a / w), bx: b % w, by: Math.floor(b / w), mx: m % w, my: Math.floor(m / w), row: Int32Array.from(row) };
  art.edges.set(key, edge);
  return edge;
}

/** Where the particles come out, for the zone's settings `P`. Null: nowhere yet (Auto with nothing painted). */
export function emitterSource(P: (id: string) => number, img: PixelImage, mask: Int32Array, art: EmitterArt | null): Source | null {
  const kind = clamp(Math.round(P("source")), 0, 2) as 0 | 1 | 2;
  if (kind === 2) return mask.length ? { kind, ax: 0, ay: 0, bx: 0, by: 0 } : null;
  const { w, h } = img;
  if (P("place") === 1) {
    const at = (v: number, size: number) => Math.round(clamp(v, 0, 1) * (size - 1));
    const ax = at(P("srcX"), w), ay = at(P("srcY"), h);
    return kind === 1 ? { kind, ax, ay, bx: at(P("endX"), w), by: at(P("endY"), h) } : { kind, ax, ay, bx: ax, by: ay };
  }
  const e = art ? edgeOf(art, w, mask, P("direction")) : null;
  if (!e) return null;
  return kind === 1 ? { kind, ax: e.ax, ay: e.ay, bx: e.bx, by: e.by, spots: e.row } : { kind, ax: e.mx, ay: e.my, bx: e.mx, by: e.my };
}

/**
 * The colours a particle born at (x, y) may take: the art's colours around
 * there that clearly stand out from the spot itself (looking further out, up
 * to 6 px, until some do), brightest first; where nothing nearby stands out
 * (dust in the sky), the art's brighter colour closest to the spot's own.
 */
function nearColours(art: EmitterArt, img: PixelImage, x: number, y: number): Uint32Array {
  const { w, h } = img;
  const data = art.data;
  const inside = x >= 0 && y >= 0 && x < w && y < h;
  const key = inside ? y * w + x : -1;
  const hit = art.near.get(key);
  if (hit) return hit;
  // Over a visible colour, a particle must stand out from it; over nothing, any colour does.
  const base = inside && A(data[key]) > 0 ? luma(data[key]) : -1;
  const floor = base < 0 ? -1 : base + 40;
  const found = new Set<number>();
  if (inside) {
    for (let r = 2; r <= 6 && !found.size; r += 2) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const c = data[Y * w + X];
        if (A(c) > 0 && luma(c) > floor) found.add(c);
      }
    }
  }
  let list = [...found].sort((a, b) => luma(b) - luma(a));
  if (!list.length) {
    // Nothing brighter nearby: the art's brighter colours closest to the
    // spot's own (a red patch gives a lighter red), else the spot's own colour.
    const own = inside && A(data[key]) > 0 ? data[key] : 0;
    list = [...art.palette].filter((c) => luma(c) > floor);
    if (own) list.sort((a, b) => colorDist(a, own) - colorDist(b, own));
    else list.sort((a, b) => luma(b) - luma(a));
    // Only the closest: the next may be far off (the white of a red patch).
    list = list.length ? list.slice(0, 1) : own ? [own] : [];
  }
  const out = Uint32Array.from(list.slice(0, 2));
  art.near.set(key, out);
  return out;
}

/** Colour steps a particle fades through on its way into what's behind it. */
const STEPS = 4;

let below: Uint32Array | null = null;
/** What the layers under the one being drawn show this frame (null: it's the bottom one), for particles to fade into and effects to blend with. */
export function setBelow(b: Uint32Array | null) {
  below = b;
}
export const belowNow = () => below;
/** Whether a zone's drawing depends on what's below its layer: an emitter's particles fade into it, a blend mode works on it. */
export const readsBelow = (z: Zone) =>
  z.visible && ((z.behaviour === "particles" && param(z.params, getBehaviour("particles"), "style") === 1) || (z.blend ?? "normal") !== "normal");

/**
 * `c` part of the way (level 1 to STEPS) into `behind` at pixel `q`. A
 * picked colour fades in its own shades, down to `behind`'s brightness. The
 * art's colours fade through the nearest colour between the two (never
 * `behind` itself, nor off to another hue's brightness) that shows around `q`
 * (a spark over bushes dims through the bushes' colours, not the sky's): the
 * art, or where it's see-through what's `under` it. With none, `c` stays and
 * the dither finishes it.
 */
function fadeColour(art: EmitterArt, under: Uint32Array | null, w: number, q: number, c: number, behind: number, level: number, picked: boolean): number {
  // What's under changes every frame: only answers from the art alone are kept.
  const key = under ? "" : `${c}|${behind}|${q}|${level}|${picked}`;
  const hit = under ? undefined : art.mixes.get(key);
  if (hit !== undefined) return hit;
  const t = (0.8 * level) / STEPS;
  // Toward its own shade at what's behind's brightness (over nothing, its own
  // shadow): a glow dims in its own hue instead of greying through the straight
  // mix. The art's colours aim half into what's behind, to land on its colours.
  const lb = A(behind) > 0 ? luma(behind) : 0.35 * luma(c), lc = luma(c);
  // Darker: scaled down; lighter (a dark spark over a bright sky): tinted toward white.
  const k = lb < lc ? lb / Math.max(1, lc) : 1, up = lb > lc ? (lb - lc) / Math.max(1, 255 - lc) : 0;
  const own = pack(R(c) * k + (255 - R(c)) * up, G(c) * k + (255 - G(c)) * up, B(c) * k + (255 - B(c)) * up);
  const to = A(behind) > 0 && !picked ? pack((R(own) + R(behind)) / 2, (G(own) + G(behind)) / 2, (B(own) + B(behind)) / 2) : own;
  const mix = pack(R(c) + (R(to) - R(c)) * t, G(c) + (G(to) - G(c)) * t, B(c) + (B(to) - B(c)) * t);
  if (picked) return mix;
  const lo = Math.min(luma(c), luma(to)), hi = Math.max(luma(c), luma(to));
  let best = c, bd = Infinity;
  const consider = (p: number) => {
    if (A(p) < 255 || p === behind || luma(p) < lo || luma(p) > hi) return;
    const d = colorDist(p, mix);
    if (d < bd) { bd = d; best = p; }
  };
  const data = art.data, x = q % w, y = (q - x) / w, h = data.length / w, r = 8;
  for (let Y = Math.max(0, y - r); Y <= Math.min(h - 1, y + r); Y++) for (let X = Math.max(0, x - r); X <= Math.min(w - 1, x + r); X++) {
    const p = Y * w + X;
    consider(under && A(data[p]) < 255 ? under[p] : data[p]);
  }
  if (under) return best;
  if (art.mixes.size > 20000) art.mixes.clear();
  art.mixes.set(key, best);
  return best;
}

const PLUS = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]];
const SQUARE = [[0, 0], [1, 0], [0, 1], [1, 1]];
const DOT = [[0, 0]];

/** A shape picked from the art: its pixels around its middle, their colours, and the colour nearest its middle. */
export interface Cutout { cells: number[][]; colours: number[]; core: number }

export function cutouts(z: Zone): Cutout[] {
  return pickedShapes(z).map((s) => {
    const cells: number[][] = [], colours: number[] = [];
    const mx = Math.floor((s.w - 1) / 2), my = Math.floor((s.h - 1) / 2);
    let core = 0, near = Infinity;
    for (let i = 0; i < s.data.length; i++) {
      const col = s.data[i] >>> 0;
      if (A(col) === 0) continue;
      const dx = (i % s.w) - mx, dy = Math.floor(i / s.w) - my;
      const solid = (col | 0xff000000) >>> 0;
      cells.push([dx, dy]);
      colours.push(solid);
      if (dx * dx + dy * dy < near) { near = dx * dx + dy * dy; core = solid; }
    }
    return { cells, colours, core };
  }).filter((s) => s.cells.length > 0);
}

/** The pixels touching a shape's sides. */
export function ringAround(cells: number[][]): number[][] {
  const seen = new Set<string>(cells.map(([x, y]) => `${x},${y}`));
  const ring: number[][] = [];
  for (const [x, y] of cells) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const key = `${x + dx},${y + dy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ring.push([x + dx, y + dy]);
  }
  return ring;
}

export function renderEmitter(img: PixelImage, z: Zone, c: CompiledZone, pt: Particles, ph: number, out: Uint32Array, lag: Float32Array | null) {
  const { art } = pt;
  const def = getBehaviour("particles");
  const P = (id: string) => param(z.params, def, id);
  const src = emitterSource(P, img, c.mask, art);
  if (!src || (src.kind === 2 && !c.mask.length)) return;
  const { w, h } = img;
  const N = pt.count;
  const cyc = cycles(P("speed"));
  const vari = clamp(P("variation"), 0, 1);
  const reach = Math.max(0, P("travel"));
  const spread = clamp(P("spread"), 0, 360);
  const dir = P("direction");
  const grav = P("gravity");
  const wobble = Math.max(0, P("wobble"));
  const drag = clamp(P("drag"), 0, 1);
  const fade = clamp(P("fade"), 0, 1);
  const bursts = Math.max(0, Math.round(P("bursts")));
  const size = P("pxSize");
  const shrink = P("shrink") === 1;
  const look = P("look");
  const free = P("bounds") === 1;
  const own = size === 4 ? cutouts(z) : [];
  const picked = P("colours") === 1 && !own.length ? hexToPacked(z.color) : 0;
  // A picked colour may cool into another on the way: an ember from yellow to red.
  const end = picked ? slotColour(z, "end") : null;
  const trail = Math.round(P("trail"));
  const halo = P("halo");
  // Amount socket: how many come out when (and where); Brightness: one life, drawn by hand.
  const gate = amountGate(z, img, c);
  const bright = plug(z, "@shape", img, c, 1 / cyc);
  const pl: Place = { x: 0, y: 0, r: 0.5, p: -1 };
  // On a layer of its own, a particle fades into the picture under it.
  const under = below?.length === out.length ? below : null;

  for (let i = 0; i < N; i++) {
    const H = (salt: number) => hash(z.seed, i, salt);
    // Some live twice a cycle, each time a little differently (not in bursts: that would be an extra puff).
    const m = bursts === 0 && vari > 0 && H(1) < vari * 0.5 ? 2 : 1;
    const o = bursts > 0
      ? (Math.floor((i * bursts) / N) + 0.12 * H(2)) / bursts
      : (i + 0.5 + vari * 0.8 * (H(2) - 0.5)) / N;
    // Where it comes out.
    let sx: number, sy: number;
    if (src.kind === 2) {
      const p = c.mask[Math.floor(H(3) * c.mask.length)];
      sx = p % w;
      sy = (p - sx) / w;
    } else if (src.spots?.length) {
      const p = src.spots[Math.floor(H(3) * src.spots.length)];
      sx = p % w;
      sy = (p - sx) / w;
    } else {
      const f = src.kind === 1 ? H(3) : 0;
      sx = Math.round(src.ax + (src.bx - src.ax) * f);
      sy = Math.round(src.ay + (src.by - src.ay) * f);
    }
    const home = sx >= 0 && sy >= 0 && sx < w && sy < h ? sy * w + sx : -1;
    const l = lag && home >= 0 ? lag[home] : 0;
    // The wave's delay is in cycles: a particle living twice a cycle is two lives late.
    const s = m * (cyc * ph - l) + o;
    const g = Math.floor(s);
    const k = ((g % m) + m) % m;
    const L = (salt: number) => hash(z.seed, i * 2 + k, salt);
    // Some die a little sooner; in bursts, all before the next puff, so they read as puffs.
    const life = (1 - vari * 0.35 * L(20)) * (bursts > 0 ? Math.min(1, 0.85 / bursts) : 1);
    let u = s - g;
    if (u >= life) continue;
    u /= life;
    if (gate) {
      const per = m * cyc;
      const round = ((g % per) + per) % per;
      let born = (g - o + m * l) / per;
      born -= Math.floor(born);
      if (!gate(hash(z.seed, i, 97 + round), born, sx, sy)) continue;
    }

    const a = ((dir + spread * (L(22) - 0.5)) * Math.PI) / 180;
    const ux = Math.cos(a), uy = -Math.sin(a);
    const dist = reach * (1 - vari * 0.4 * L(23));
    const e = (1 - drag) * u + drag * (1 - (1 - u) * (1 - u));
    // Weaving grows from nothing at the source.
    const wv = wobble > 0 ? wobble * Math.min(1, u * 4) * Math.sin(TAU * (1.5 * u + L(24))) : 0;
    const X = Math.round(sx + ux * dist * e - uy * wv);
    const Y = Math.round(sy + uy * dist * e + ux * wv + grav * u * u);
    /** Where it was at `v` of its life. */
    const was = (v: number) => {
      const ev = (1 - drag) * v + drag * (1 - (1 - v) * (1 - v));
      const wvv = wobble > 0 ? wobble * Math.min(1, v * 4) * Math.sin(TAU * (1.5 * v + L(24))) : 0;
      return [Math.round(sx + ux * dist * ev - uy * wvv), Math.round(sy + uy * dist * ev + ux * wvv + grav * v * v)];
    };

    let f: number;
    if (bright) {
      pl.x = X;
      pl.y = Y;
      pl.r = L(27);
      f = clamp(bright(u, pl), 0, 1);
    } else f = builtInFade(u, fade);
    if (f <= 0) continue;

    const cut = own.length ? own[Math.floor(L(25) * own.length)] : null;
    const whole = !(shrink && f < 0.5);
    let shape = cut ? cut.cells : size === 3 ? PLUS : size === 1 || (size === 2 && L(25) < 0.5) ? SQUARE : DOT;
    if (!whole) shape = DOT;
    let c0 = cut ? cut.core : picked;
    if (end !== null) c0 = mixColour(picked, end, Math.min(3, Math.floor(u * 4)) / 3);
    if (!picked && !cut) {
      const near = nearColours(art, img, sx, sy);
      if (!near.length) continue;
      c0 = near[Math.min(near.length - 1, Math.floor(L(26) * near.length))];
    }
    // Colours: full, then STEPS steps into what's behind (Both: by 1/3, where the
    // dither takes over). Dither: the pixels drop out, in a pattern that travels
    // with the particle (a single pixel goes out once).
    const into = look === 1 ? 1 - f : Math.min(1, 1.5 * (1 - f));
    const level = look >= 2 ? 0 : Math.min(STEPS, Math.floor(into * (STEPS + 1)));
    const keep = look === 1 ? 1 : look === 2 ? f : f > 1 / 3 ? 1 : f * 3;
    const ox = Math.floor(L(28) * 4), oy = Math.floor(L(29) * 4);
    /** One pixel of it in `col`, faded `lv` steps and `kp` of its pixels kept. */
    const plot = (qx: number, qy: number, col: number, lv: number, kp: number) => {
      if (qx < 0 || qy < 0 || qx >= w || qy >= h) return;
      const q = qy * w + qx;
      if (!free && !c.inZone[q]) return;
      if (look === 3) { out[q] = blend(out[q], col, kp); return; }
      if (kp < 1 && kp <= BAYER[((qy - Y + oy) & 3) * 4 + ((qx - X + ox) & 3)]) return;
      const behind = under && A(out[q]) === 0 ? under[q] : out[q];
      out[q] = lv === 0 ? col : fadeColour(art, under, w, q, col, behind, lv, !!picked || !!cut);
    };
    if (halo > 0) {
      for (const [dx, dy] of ringAround(shape)) {
        const qx = X + dx, qy = Y + dy;
        if (qx < 0 || qy < 0 || qx >= w || qy >= h || (!free && !c.inZone[qy * w + qx])) continue;
        out[qy * w + qx] = blend(out[qy * w + qx], c0, (halo * Math.ceil(f * 3) * 0.6) / 3);
      }
    }
    if (trail > 0) {
      // Back along its path, each pixel fainter than the last.
      const path: number[][] = [];
      let px = X, py = Y;
      for (let v = u; v > 0 && path.length < trail; v -= 0.25 / Math.max(1, dist + Math.abs(grav) * 2 + wobble * 10)) {
        const [tx, ty] = was(v);
        if (tx === px && ty === py) continue;
        px = tx;
        py = ty;
        path.push([tx, ty]);
      }
      for (let k = path.length - 1; k >= 0; k--) {
        const g = f * (1 - (k + 1) / (trail + 1));
        plot(path[k][0], path[k][1], c0, look >= 2 ? 0 : Math.min(STEPS, 1 + Math.floor((1 - g) * STEPS)), look === 3 ? Math.ceil(g * 4) / 4 : look === 1 ? 1 : Math.min(1, look === 2 ? g : g * 2));
      }
    }
    for (let j = 0; j < shape.length; j++) {
      plot(X + shape[j][0], Y + shape[j][1], cut && whole ? cut.colours[j] : c0, level, look === 3 ? Math.ceil(f * 4) / 4 : keep);
    }
  }
}
