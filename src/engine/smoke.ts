import type { CompiledZone } from "./compile";
import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { A, B, BAYER, G, R, TAU, cycles, darkerShade, hash, hexToPacked, luma, pack, slotColour } from "./util";
import { amountGate } from "./sockets";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Smoke: a plume rises out of the bottom of the painted area (a chimney top,
 * the rim of a mug, a campfire) as an overlay, like hand-drawn pixel smoke.
 *
 * Paint the air the smoke rises through, starting right where it comes out.
 * Puffs leave the mouth one after another, each a little to the other side,
 * so the column twists like a rope. They rise, slow down, sway, shrink and
 * thin out. Their sum is one field (like metaballs), cut into a few hard
 * shades: a light core at the mouth, darker towards the rim. Higher up only
 * the faintest shade is left, and the puffs wear holes until the plume
 * breaks into loose wisps and is gone. Hard steps (or, with Edges on Dither,
 * solid pixels that thin out).
 *
 * The shades are the art's own colours nearest the sky mixed with the
 * smoke's colour (the art's lightest, its darkest for soot, or a picked one),
 * so the smoke matches the art's palette.
 *
 * Each puff is born at a whole fraction of the cycle and its randomness
 * repeats after the loop, so the loop is seamless.
 */
export interface Smoke {
  /** The art's colours. */
  palette: Uint32Array;
  /** The area's most common colour: the sky the smoke rises through. */
  sky: number;
  /** Index of the art's lightest / darkest greyish colour (smoke isn't moon-yellow), -1 if it has none. */
  lightest: number;
  darkest: number;
  /** The shades, faintest first, per colour setting (filled as needed). */
  ramps: Map<string, Uint32Array>;
  /** See-through shades over each colour behind, per ramp (filled as needed). */
  mixes: Map<string, Map<number, number>>;
  /** Where puffs are born and how far they can travel, per drift direction (filled as needed). */
  byDir: Map<number, { spots: Int32Array; span: number }>;
  /** How far smoke from a placed mouth can rise, per direction and mouth (filled as needed). */
  spans: Map<string, number>;
}

export function compileSmoke(img: PixelImage, mask: Int32Array): Smoke {
  // The whole art's colours: the area's own may have nothing lighter than its sky.
  const at = new Map<number, number>();
  const count = new Map<number, number>();
  for (const p of mask) {
    const c = img.data[p];
    if (A(c) > 0) count.set(c, (count.get(c) ?? 0) + 1);
  }
  for (const c of img.data) if (A(c) > 0 && !at.has(c)) at.set(c, at.size);
  const palette = Uint32Array.from(at.keys());
  let sky = 0, most = 0;
  for (const [c, k] of count) if (k > most) { most = k; sky = c; }
  let lightest = -1, darkest = -1;
  const chroma = (c: number) => Math.max(R(c), G(c), B(c)) - Math.min(R(c), G(c), B(c));
  const light = (c: number) => luma(c) - 1.5 * chroma(c), dark = (c: number) => luma(c) + 1.5 * chroma(c);
  for (let k = 0; k < palette.length; k++) {
    if (lightest < 0 || light(palette[k]) > light(palette[lightest])) lightest = k;
    if (darkest < 0 || dark(palette[k]) < dark(palette[darkest])) darkest = k;
  }
  return { palette, sky, lightest, darkest, ramps: new Map(), mixes: new Map(), byDir: new Map(), spans: new Map() };
}

/** Where puffs start: the area's edge the drift comes from (the chimney's mouth), and how far they can go. */
function sourceFor(s: Smoke, img: PixelImage, mask: Int32Array, deg: number) {
  const key = ((deg % 360) + 360) % 360;
  const hit = s.byDir.get(key);
  if (hit) return hit;
  const { w } = img;
  const rad = (key * Math.PI) / 180;
  const ux = Math.cos(rad), uy = -Math.sin(rad);
  // Born on the side the drift mostly comes from (the bottom, for anything
  // rising), so a leaning plume still starts at the chimney's mouth.
  const [dx, dy] = Math.abs(uy) >= Math.abs(ux) ? [0, Math.sign(uy)] : [Math.sign(ux), 0];
  let lo = Infinity, hi = -Infinity;
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    const t = x * dx + y * dy;
    if (t < lo) lo = t;
    const f = x * ux + y * uy;
    if (f > hi) hi = f;
  }
  let back = Infinity;
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    if (x * dx + y * dy === lo) back = Math.min(back, x * ux + y * uy);
  }
  const span = Math.max(1, hi - back + 1);
  let spots: number[] = [];
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    if (x * dx + y * dy === lo) spots.push(p);
  }
  // The mouth: where the edge sits on something unlike the rest of the edge
  // (the chimney under a strip of sky), if the area reaches past it.
  const { h, data } = img;
  const under = (p: number) => {
    const x = p % w - dx, y = (p - (p % w)) / w - dy;
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : data[y * w + x];
  };
  const counts = new Map<number, number>();
  for (const p of spots) counts.set(under(p), (counts.get(under(p)) ?? 0) + 1);
  let common = -1, most = 0;
  for (const [c, k] of counts) if (k > most) { most = k; common = c; }
  const odd = spots.filter((p) => under(p) !== common && under(p) !== -1);
  if (odd.length && odd.length <= spots.length / 2) spots = odd;
  const out = { spots: Int32Array.from(spots.length ? spots : mask), span };
  s.byDir.set(key, out);
  return out;
}

/**
 * Where the smoke comes out (the mouth) and how far it can rise: the middle
 * of the area's edge the drift comes from, or a placed point (fractions of
 * the image), from where it rises to the area's far edge.
 */
export function smokeMouth(s: Smoke, img: PixelImage, mask: Int32Array, deg: number, placed: [number, number] | null) {
  const { w } = img;
  const rad = (deg * Math.PI) / 180;
  const ux = Math.cos(rad), uy = -Math.sin(rad);
  if (placed) {
    const x = Math.round(placed[0] * (img.w - 1)), y = Math.round(placed[1] * (img.h - 1));
    const key = `${((deg % 360) + 360) % 360}|${x}|${y}`;
    let span = s.spans.get(key);
    if (span === undefined) {
      span = 1;
      for (const p of mask) {
        const px = p % w, py = (p - px) / w;
        span = Math.max(span, (px - x) * ux + (py - y) * uy + 1);
      }
      s.spans.set(key, span);
    }
    return { x, y, back: x * ux + y * uy, span };
  }
  const { spots, span } = sourceFor(s, img, mask, deg);
  let back = Infinity, x = 0, y = 0;
  for (const p of spots) {
    const px = p % w, py = (p - px) / w;
    back = Math.min(back, px * ux + py * uy);
    x += px;
    y += py;
  }
  x /= spots.length; y /= spots.length;
  let nearest = spots[0], distance = Infinity;
  for (const p of spots) {
    const d = (p % w - x) ** 2 + (Math.floor(p / w) - y) ** 2;
    if (d < distance) { nearest = p; distance = d; }
  }
  // Keep the continuous centre for a contiguous mouth; snap only if the
  // average falls outside the area (e.g. two separate chimney tops).
  const centre = Math.round(y) * w + Math.round(x);
  if (!mask.includes(centre)) { x = nearest % w; y = Math.floor(nearest / w); }
  return { x, y, back, span };
}

/**
 * The shades, faintest first: the sky mixed with `target` a bit more each
 * step, each the art colour nearest that mix in brightness that keeps the
 * sky's hue (more or less saturated is fine, a different hue isn't: blue
 * smoke under a yellow moon stays blue), each further from the sky than the
 * last. A picked colour is mixed as it is.
 */
export function rampFor(s: Smoke, target: number, n: number, picked: boolean, shadow: number | null = null, clear = true) {
  const key = `${target}|${n}|${picked}|${shadow ?? ""}|${clear}`;
  const hit = s.ramps.get(key);
  if (hit) return hit;
  if (shadow !== null) {
    // Two colours of your own: even steps from the faint rim to the core.
    const own = Uint32Array.from({ length: n }, (_, i) => {
      const t = n === 1 ? 1 : i / (n - 1);
      return pack(
        Math.round(R(shadow) + (R(target) - R(shadow)) * t),
        Math.round(G(shadow) + (G(target) - G(shadow)) * t),
        Math.round(B(shadow) + (B(target) - B(shadow)) * t),
      );
    });
    s.ramps.set(key, own);
    return own;
  }
  // Over nothing, a picked colour shades into itself rather than into black.
  const bg = clear && picked && A(s.sky) === 0 ? darkerShade(target, 2) : s.sky;
  const dir = luma(target) >= luma(bg) ? 1 : -1;
  // The sky's hue, as a direction on the red-green / yellow-blue plane.
  const sa = R(bg) - G(bg), sb = (R(bg) + G(bg)) / 2 - B(bg), sl = Math.hypot(sa, sb) || 1;
  const hx = sa / sl, hy = sb / sl;
  // Each shade clearly apart from the last.
  const minStep = Math.abs(luma(target) - luma(bg)) * (picked ? 0 : 0.07);
  const out: number[] = [];
  let prev = bg;
  for (let i = 0; i < n; i++) {
    // Never all the way: even the core lets the sky through a little.
    const t = picked ? (n === 1 ? 1 : 0.45 + (0.55 * i) / (n - 1)) : n === 1 ? 0.5 : 0.3 + (0.32 * i) / (n - 1);
    const mr = R(bg) + (R(target) - R(bg)) * t, mg = G(bg) + (G(target) - G(bg)) * t, mb = B(bg) + (B(target) - B(bg)) * t;
    if (picked) {
      out.push(pack(Math.round(mr), Math.round(mg), Math.round(mb)));
      continue;
    }
    const ml = 0.299 * mr + 0.587 * mg + 0.114 * mb;
    // Infinite for another hue: greys and the sky's hue only.
    const dist = (k: number) => {
      const a = R(k) - G(k), b = (R(k) + G(k)) / 2 - B(k);
      const along = a * hx + b * hy, off = b * hx - a * hy;
      const hue = off * off + (along < 0 ? along * along : 0);
      return hue > 18 * 18 ? Infinity : (luma(k) - ml) ** 2 + 6 * hue;
    };
    let best = -1, bd = Infinity;
    for (const k of s.palette) {
      if (dir * (luma(k) - luma(prev)) <= minStep || dir * (luma(k) - luma(target)) > 0.5) continue;
      const d = dist(k);
      if (d < bd) { bd = d; best = k; }
    }
    if (best < 0) continue;
    out.push(best);
    prev = best;
  }
  const ramp = Uint32Array.from(out);
  s.ramps.set(key, ramp);
  return ramp;
}

/**
 * Shade `c` at `alpha` over `bg`: the art colour nearest the mix (hue
 * counted three times), or `bg` itself when nothing shows it better, so a
 * faint wisp melts into the sky instead of sitting on it. A picked colour is
 * mixed as it is.
 */
function seeThrough(s: Smoke, cache: Map<number, number>, bg: number, c: number, key: number, alpha: number, picked: boolean, clear: boolean) {
  // Over nothing it is simply see-through.
  if (clear && A(bg) === 0 && picked) return pack(R(c), G(c), B(c), Math.round(alpha * 255));
  const k = bg + key * 4294967296;
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  const mr = R(bg) + (R(c) - R(bg)) * alpha, mg = G(bg) + (G(c) - G(bg)) * alpha, mb = B(bg) + (B(c) - B(bg)) * alpha;
  let best = bg;
  if (picked) best = pack(Math.round(mr), Math.round(mg), Math.round(mb));
  else {
    const ml = 0.299 * mr + 0.587 * mg + 0.114 * mb, mrg = mr - mg, myb = (mr + mg) / 2 - mb;
    const dist = (q: number) => (luma(q) - ml) ** 2 + 3 * ((R(q) - G(q) - mrg) ** 2 + ((R(q) + G(q)) / 2 - B(q) - myb) ** 2);
    const dir = Math.sign(luma(c) - luma(bg));
    let bd = dist(bg);
    for (const q of s.palette) {
      // Only towards the shade: lighter smoke never darkens what's behind.
      if (dir * (luma(q) - luma(bg)) <= 0) continue;
      const d = dist(q);
      if (d < bd) { bd = d; best = q; }
    }
  }
  cache.set(k, best);
  return best;
}

interface Puff {
  hc: number; c: number; lim: number; irx: number; iry: number;
  c3: number; s3: number; c5: number; s5: number; v: number;
  erode: number; icell: number; salt: number;
}

/** Smooth noise, 0..1, on a grid of 1-px cells, salted per puff. */
function noise(x: number, y: number, salt: number) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash(salt, ix, iy), b = hash(salt, ix + 1, iy), c = hash(salt, ix, iy + 1), d = hash(salt, ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Per image pixel: the ramp shade smoke shows there this frame (-1: none). */
let shadeBuf = new Int8Array(0);
const edgeCache = new WeakMap<Smoke, Int32Array>();

export function renderSmoke(
  img: PixelImage, z: Zone, s: Smoke, mask: Int32Array, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the smoke gets there. */
  lag: Float32Array | null = null,
  /** The zone, for an Amount that reads where things are (Gradient, Brightness…). */
  c: CompiledZone | null = null,
) {
  if (!mask.length) return;
  const def = getBehaviour("smoke");
  const P = (id: string) => param(z.params, def, id);
  const { w } = img;
  const cyc = cycles(P("speed"));
  const thick = P("density");
  const requestedSize = P("size");
  const sway = P("sway");
  const twist = P("variation");
  const breakup = P("breakup");
  const shades = Math.round(P("shades"));
  // The light: puffs are shaded as if each were nudged towards it, so their
  // lit side is lighter and the rim on the far side darker.
  const lit = P("lighting") * 0.35, litRad = (P("lit") * Math.PI) / 180;
  const lx = lit * Math.cos(litRad), ly = lit * Math.sin(litRad);
  const deg = P("direction");
  const colours = P("colours"), clear = P("clearSky") === 1;
  const rad = (deg * Math.PI) / 180;
  const ux = Math.cos(rad), uy = -Math.sin(rad);
  // Across the drift: perpendicular to it.
  const vx = -uy, vy = ux;
  const { x: sx, y: sy, back, span } = smokeMouth(s, img, mask, deg, P("source") === 1 ? [P("srcX"), P("srcY")] : null);
  // Limit oversized puffs only for short areas; a 9px puff cannot billow
  // naturally in a 2px-high selection. Keep tall plume sizing unchanged.
  const r0 = Math.min(requestedSize, Math.max(1, span * 0.6));
  if (!s.palette.length && colours !== 3) return;
  const picked = colours === 3 || (colours !== 1 && s.lightest < 0) || (colours === 1 && s.darkest < 0);
  const target = picked ? (hexToPacked(z.color) | 0xff000000) >>> 0 : s.palette[colours === 1 ? s.darkest : s.lightest];
  const ramp = rampFor(s, target, shades, picked, colours === 3 ? slotColour(z, "shadow") : null, clear);
  if (!ramp.length) return;

  // Puffs rise `reach` over two cycles (calm, even at the slowest speed),
  // slowing down a little: height = reach * (1 - (1 - age)^Q).
  // Near the mouth they're about half a radius apart, so the column is solid there.
  const Q = P("riseCurve");
  const reach = span + r0;
  // A multiple of four, so the twist (two puffs a side) repeats every cycle too.
  const LIFE = 2;
  const n = 4 * Math.max(2, Math.round(P("puffRate") * (reach * Q) / (LIFE * Math.max(1, 2.2 * r0))));
  // Their randomness repeats every cycle, so any loop length shows the same smoke.
  const m = n;
  // A puff fades in over the time the next one takes to follow it, so the
  // mouth is never empty.
  const fadeAge = Math.min(0.1, 1.5 / (n * LIFE));
  const H = (k: number, salt: number) => hash(z.seed, ((k % m) + m) % m, salt);
  /** The twist: which side puff k leans to, swapping every two puffs, by a random amount. */
  const side = (k: number) => {
    const j = Math.floor(k / 2), f = k / 2 - j, e = f * f * (3 - 2 * f);
    const g = (i: number) => (i & 1 ? 1 : -1) * (0.45 + 0.55 * H(2 * i, 2));
    return g(j) + (g(j + 1) - g(j)) * e;
  };
  // The sway travels up the column once a cycle, about 1.5 waves tall.
  const lambda = Math.max(8, span / 1.5);
  // Where the field is cut into shades: the faintest at `cut`, the strongest at `top`.
  const cut = 0.3 * Math.min(1, thick / 0.4), top = 1.05;
  // The lumpy edge never reaches further than this (squared, in radii).
  const edgeMax2 = (1 + twist * 0.32) ** 2;

  const tau0 = cyc * ph;
  const salt = z.seed * 977;
  /**
   * The puffs alive at time `tau`, everything about them that doesn't
   * depend on the pixel, worked out once (per wave slice) instead of once
   * per pixel: the pixel loop below only measures.
   */
  // Amount socket (sockets.ts): how many puffs leave the mouth at each moment.
  const gate = amountGate(z, img, c);
  const per = n * cyc;
  const puffsAt = (tau: number) => {
    const list: Puff[] = [];
    for (let k = Math.ceil(n * (tau - LIFE)); k <= Math.floor(n * tau); k++) {
      const age = (tau - k / n) / LIFE;
      if (age < 0 || age >= 1) continue;
      if (gate && !gate(hash(salt, ((k % per) + per) % per, 95), k / per, sx, sy)) continue;
      const hc = reach * (1 - Math.pow(1 - age, Q));
      // Born smaller and faint at the mouth, swelling and thickening as it
      // leaves, so a big puff flows out instead of popping up whole.
      const g = Math.min(1, age / 0.2), grow = 0.8 + 0.2 * g * g * (3 - 2 * g);
      const fadeIn = Math.min(1, age / fadeAge);
      const size = r0 * (0.85 + 0.3 * H(k, 1)) * (1 - 0.55 * age) * grow;
      const f = Math.min(1, hc / Math.max(1, span));
      // Sideways: the sway rolling up the column, each puff a little to the
      // other side of the last (the twist), and wandering off as it ages.
      const c = P("gusts") * r0 * f * f * Math.sin(TAU * (tau - hc / (lambda * 2)) + TAU * H(0, 17)) +
        P("spread") * r0 * (H(k, 19) - 0.5) * age * age * 3 +
        sway * Math.pow(f, 0.7) * Math.sin(TAU * (hc / lambda - tau)) +
        twist * r0 * 0.8 * side(k) * (0.4 + age) * grow +
        twist * r0 * 1.5 * (H(k, 3) - 0.5) * age * age;
      const rx = size * (1.2 + 0.3 * H(k, 4)), ry = size * (0.75 + 0.2 * H(k, 5));
      const p3 = TAU * (H(k, 6) + age * twist * 0.15), p5 = TAU * (H(k, 7) - age * twist * 0.1);
      const v = 0.95 * thick * (0.8 + 0.4 * H(k, 8)) * Math.pow(1 - age, 0.5) * fadeIn * (2 - fadeIn);
      list.push({
        hc, c, lim: ry * (1 + twist * 0.32), irx: 1 / rx, iry: 1 / ry,
        c3: Math.cos(p3), s3: Math.sin(p3), c5: Math.cos(p5), s5: Math.sin(p5), v,
        // Holes that grow as it ages, and move with the puff.
        erode: breakup * 3.5 * Math.max(0, (age - 0.2) / 0.8) ** 1.2,
        icell: 1 / Math.max(1.2, size * 0.45), salt: salt + (((k % m) + m) % m),
      });
    }
    return list;
  };
  // The puffs that can reach each whole height (a pixel only looks at
  // those), in their own order, so they add up exactly as before.
  const byTau = new Map<number, { puffs: Puff[]; start: Int32Array; idx: Int32Array } | Puff[]>();
  const rowsAt = (tau: number) => {
    const puffs = puffsAt(tau);
    let top = 0;
    for (const P of puffs) {
      if (!Number.isFinite(P.hc) || !Number.isFinite(P.lim)) return puffs;
      top = Math.max(top, Math.floor(P.hc + P.lim) + 1);
    }
    if (top > 1 << 16) return puffs;
    const start = new Int32Array(top + 1);
    const span = (P: Puff) => [Math.max(0, Math.floor(P.hc - P.lim)), Math.floor(P.hc + P.lim)];
    for (const P of puffs) {
      const [a, b] = span(P);
      for (let r = a; r <= b; r++) start[r + 1]++;
    }
    for (let r = 0; r < top; r++) start[r + 1] += start[r];
    const idx = new Int32Array(start[top]), fill = start.slice(0, top);
    puffs.forEach((P, j) => {
      const [a, b] = span(P);
      for (let r = a; r <= b; r++) idx[fill[r]++] = j;
    });
    return { puffs, start, idx };
  };
  // Edge distances are fixed geometry. Fade the field before a selection
  // boundary rather than drawing a puff and cutting its rim off square.
  let edges = edgeCache.get(s);
  if (!edges) {
    edges = new Int32Array(img.w * img.h);
    for (const p of mask) edges[p] = 0x3fffffff;
    for (const p of mask) {
      const x = p % w, y = Math.floor(p / w);
      edges[p] = Math.min(edges[p], x ? edges[p - 1] + 1 : 1, y ? edges[p - w] + 1 : 1);
    }
    for (let i = mask.length - 1; i >= 0; i--) {
      const p = mask[i], x = p % w, y = Math.floor(p / w);
      edges[p] = Math.min(edges[p], x < w - 1 ? edges[p + 1] + 1 : 1, y < img.h - 1 ? edges[p + w] + 1 : 1);
    }
    edgeCache.set(s, edges);
  }
  if (shadeBuf.length < img.w * img.h) shadeBuf = new Int8Array(img.w * img.h);
  const shade = shadeBuf.subarray(0, img.w * img.h).fill(-1);
  const h0 = sy * uy + sx * ux - back;
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    // Height above the mouth, and how far off its middle across the drift.
    const hgt = (x - sx) * ux + (y - sy) * uy + h0;
    if (hgt < 0) continue;
    const across = (x - sx) * vx + (y - sy) * vy;
    const tau = tau0 - (lag ? lag[p] : 0);
    let rows = byTau.get(tau);
    if (!rows) byTau.set(tau, (rows = rowsAt(tau)));
    let puffs: Puff[], j0 = 0, j1: number, idx: Int32Array | null = null;
    if (Array.isArray(rows)) {
      puffs = rows;
      j1 = rows.length;
    } else {
      puffs = rows.puffs;
      idx = rows.idx;
      const r = Math.floor(hgt);
      j0 = r < rows.start.length - 1 ? rows.start[r] : 0;
      j1 = r < rows.start.length - 1 ? rows.start[r + 1] : 0;
    }
    // The plume's outline comes from `d`, its shading from `e`.
    let d = 0, e = 0;
    for (let k = j0; k < j1; k++) {
      const P = puffs[idx ? idx[k] : k];
      const dy = hgt - P.hc;
      if (dy > P.lim || dy < -P.lim) continue;
      const dx = across - P.c;
      const ax = dx * P.irx, ay = dy * P.iry;
      const r2 = ax * ax + ay * ay;
      // Past the lumpiest edge can reach: nothing to add.
      if (r2 >= edgeMax2) continue;
      // A lumpy edge, not a perfect circle: sin(3θ + φ) and sin(5θ + φ)
      // from the direction's cosine and sine, without the trig.
      const rr = Math.hypot(dx, dy);
      const co = rr > 0 ? dx / rr : 1, si = rr > 0 ? dy / rr : 0;
      const co2 = co * co, si2 = si * si;
      const s3 = si * (3 - 4 * si2), c3 = co * (4 * co2 - 3);
      const s5 = si * (16 * si2 * si2 - 20 * si2 + 5), c5 = co * (16 * co2 * co2 - 20 * co2 + 5);
      const edge = 1 + twist * (0.22 * (s3 * P.c3 + c3 * P.s3) + 0.1 * (s5 * P.c5 + c5 * P.s5));
      const ie2 = 1 / (edge * edge);
      const q = r2 * ie2;
      if (q >= 1) continue;
      let v = P.v;
      if (P.erode > 0) v *= Math.max(0, 1 - P.erode * noise(dx * P.icell, dy * P.icell, P.salt));
      d += v * (1 - q) * (1 - q);
      const ql = ((ax - lx) ** 2 + (ay - ly) ** 2) * ie2;
      if (ql < 1) e += v * (1 - ql) * (1 - ql);
    }
    // Keep the mouth solid. At the far edge puffs finish fading before
    // leaving, including when a placed source is close to that edge.
    const height = Math.max(0, hgt) / Math.max(1, span);
    const finish = Math.min(1, Math.max(0, (1 - height) / 0.12));
    const rim = hgt < r0 * 0.5 || mask.length <= 8 ? 1 : Math.min(1, (edges[p] + 0.5) / Math.min(2.5, Math.max(1, r0 * 0.35)));
    d *= finish * rim; e *= finish * rim;
    if (d >= cut) shade[p] = Math.max(0, Math.min(ramp.length - 1, Math.floor(((e - cut) / (top - cut)) * ramp.length)));
  }
  // Like a pixel artist would: no lone pixel of one shade inside another.
  // It takes the shade its neighbours share, or the nearest of theirs. In
  // place, so fixing one can't leave its neighbour alone.
  const { h } = img;
  for (const p of mask) {
    const i = shade[p];
    if (i < 0) continue;
    const x = p % w, y = (p - x) / w;
    const l = x > 0 ? shade[p - 1] : -1, r = x < w - 1 ? shade[p + 1] : -1;
    const u = y > 0 ? shade[p - w] : -1, d = y < h - 1 ? shade[p + w] : -1;
    if (l === i || r === i || u === i || d === i || l < 0 || r < 0 || u < 0 || d < 0) continue;
    let s = l === r || l === u || l === d ? l : r === u || r === d ? r : u === d ? u : -1;
    // No two agree: the neighbour nearest its own shade.
    if (s < 0) for (const o of [l, r, u, d]) if (s < 0 || Math.abs(o - i) < Math.abs(s - i)) s = o;
    shade[p] = s;
  }
  // See-through: the faint outer shades most, and all of it more the
  // higher it gets, so the plume melts into the sky as it fades.
  const fade = P("fade");
  const dither = P("edges") === 1;
  const rampKey = ramp.join();
  let cache = s.mixes.get(rampKey);
  if (!cache) s.mixes.set(rampKey, (cache = new Map()));
  for (const p of mask) {
    const i = shade[p];
    if (i < 0) continue;
    if (fade <= 0) { out[p] = ramp[i]; continue; }
    const x = p % w, y = (p - x) / w;
    const f = Math.min(1, Math.max(0, ((x - sx) * ux + (y - sy) * uy + (sy * uy + sx * ux - back)) / span));
    const rim = ramp.length > 1 ? 1 - i / (ramp.length - 1) : 0.3;
    const alpha = Math.max(0, Math.min(1, 1 - fade * (0.65 * rim + 0.55 * f)));
    if (dither) {
      // (Nearly solid is solid: no lone holes in the core.)
      if (alpha > 0.85 * BAYER[(y & 3) * 4 + (x & 3)]) out[p] = ramp[i];
      continue;
    }
    // In 16 steps, so the mixes can be kept.
    const q = Math.round(alpha * 16);
    if (q >= 16) { out[p] = ramp[i]; continue; }
    out[p] = seeThrough(s, cache, out[p], ramp[i], i * 17 + q, q / 16, picked, clear);
  }
}

export const smokeMode: Mode<Smoke> = {
  overlay: true,
  compile: (img, _zone, c) => compileSmoke(img, c.mask),
  render: (img, z, c, s, t, out) => renderSmoke(img, z, s, c.mask, t, out, effectLag(img, z, c), c),
};
