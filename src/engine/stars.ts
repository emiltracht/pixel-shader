import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Stamp, Zone } from "./types";
import { A, B, G, R, TAU, blend, colorDist, cycles, hash, hexToPacked, loopScale, luma, mixColour, pack, pickedShapes, rng, slotColour, snap } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Stars: twinkling points of light, as an overlay.
 *
 * Three sources:
 * - "From the art": stars already drawn in the painted area are found
 *   automatically (small bright specks on a darker surround) and animated in
 *   place. Nothing is scattered; dimming a star fades it into the sky colour
 *   right next to it.
 * - "Scatter": stars are placed at random in the painted area, as dots,
 *   plus-shapes, a mix, or shapes picked from the art (stamps).
 * - "Whole layer": for a layer that holds nothing but stars. Every separate
 *   shape on it is a star, no painting needed. Dimming shows the layers
 *   below. Big drawn stars twinkle by shrinking toward their centre and
 *   growing back, redrawn smaller from their own pixels, so the core keeps
 *   its colour and the tips keep theirs.
 *
 * Twinkling is done in crisp steps like hand animation: full, small (the
 * outer ring of the shape drops away) and faint. Some stars also flash a
 * little cross at their brightest ("sparkle"), and shooting stars can cross
 * the area once per loop. Every star's rhythm is a whole number of cycles per
 * loop, so the loop stays seamless.
 */
export interface StarShape {
  w: number;
  h: number;
  /** Colours, 0 = empty. */
  data: Uint32Array;
  /** Distance of each pixel from the centre, in rings. */
  ring: Uint8Array;
  maxRing: number;
  cx: number;
  cy: number;
  /** Colour of the centre pixel (for the sparkle arms). */
  core: number;
  /** The shape's darkest colour if it has several, else 0 (whole layer: the faint step). */
  dim: number;
}

/** Whole layer: from this radius on, a star twinkles by changing size. */
const BIG_RING = 3;
/** Twinkle below this never dims a star as far as the next step. */
const FAINT = 0.29;
/** Whole layer: shapes with more pixels than this aren't stars (a painted backdrop) and stay as they are. */
const WHOLE_MAX = 2500;

export interface Stars {
  count: number;
  /** Top-left corner of each star's shape. */
  x: Int32Array;
  y: Int32Array;
  shape: Uint16Array;
  shapes: StarShape[];
  phase: Float32Array;
  /** Whole twinkles per base cycle (1..3). */
  rate: Uint8Array;
  /** 0..1 random per star: brightness (depth) and who sparkles. */
  rnd: Float32Array;
  /** From the art: the sky colour next to each star (0 for scattered ones). */
  bg: Uint32Array;
  fromArt: boolean;
  /** Every shape on the layer is a star; the painted area doesn't matter. */
  whole: boolean;
  /** Scattered in the built-in shapes, which take the zone's colours as they're drawn. */
  builtIn: boolean;
}

function makeShape(w: number, h: number, data: Uint32Array, glowCentre = false): StarShape {
  // Centre = the brightest pixel nearest the middle. For a drawn star with
  // uneven arms the middle is where its brightest pixels sit, not the middle
  // of its outline.
  let mx = (w - 1) / 2, my = (h - 1) / 2;
  const bright = (c: number) => luma(c) * (A(c) / 255);
  let dim = 0, colours = 0, first = 0;
  if (glowCentre) {
    let top = 0;
    for (let i = 0; i < data.length; i++) if (A(data[i])) top = Math.max(top, bright(data[i]));
    let sx = 0, sy = 0, n = 0;
    for (let i = 0; i < data.length; i++) {
      if (!A(data[i]) || bright(data[i]) < top - 8) continue;
      sx += i % w; sy += Math.floor(i / w); n++;
    }
    if (n) { mx = sx / n; my = sy / n; }
  }
  let best = -1, bestScore = -Infinity;
  for (let i = 0; i < data.length; i++) {
    if (!A(data[i])) continue;
    const x = i % w, y = (i - x) / w;
    const score = bright(data[i]) - 6 * Math.hypot(x - mx, y - my);
    if (score > bestScore) { bestScore = score; best = i; }
    if (!colours) { first = data[i]; colours = 1; } else if (data[i] !== first) colours = 2;
    if (!dim || bright(data[i]) < bright(dim)) dim = data[i];
  }
  const cx = best < 0 ? 0 : best % w;
  const cy = best < 0 ? 0 : (best - cx) / w;
  const ring = new Uint8Array(data.length);
  let maxRing = 0;
  for (let i = 0; i < data.length; i++) {
    if (!A(data[i])) continue;
    const x = i % w, y = (i - x) / w;
    ring[i] = Math.max(Math.abs(x - cx), Math.abs(y - cy));
    if (ring[i] > maxRing) maxRing = ring[i];
  }
  return { w, h, data, ring, maxRing, cx, cy, core: best < 0 ? 0 : data[best], dim: colours > 1 ? dim : 0 };
}

const inColour = new Map<number, StarShape[]>();
/** Built-in shapes in one colour: dot, plus, sparkle. */
function builtIn(colour: number): StarShape[] {
  const have = inColour.get(colour);
  if (have) return have;
  const c = (a: number) => pack(R(colour), G(colour), B(colour), a);
  const dot = makeShape(1, 1, Uint32Array.of(c(255)));
  const plus = makeShape(3, 3, Uint32Array.of(0, c(150), 0, c(150), c(255), c(150), 0, c(150), 0));
  const s = new Uint32Array(25);
  s[12] = c(255);
  for (const [i, a] of [[7, 190], [11, 190], [13, 190], [17, 190], [2, 90], [10, 90], [14, 90], [22, 90]]) s[i] = c(a);
  const made = [dot, plus, makeShape(5, 5, s)];
  if (inColour.size >= 64) inColour.clear();
  inColour.set(colour, made);
  return made;
}

/** Warm and cool starlight, and how far a star leans toward it. */
const WARM = pack(255, 176, 96), COOL = pack(120, 176, 255), LEAN = 0.45;

/** The colours scattered stars come in. */
function starColours(z: Zone, colours: number): number[] {
  const own = hexToPacked(z.color);
  if (colours === 1) return [own, own, mixColour(own, WARM, LEAN), mixColour(own, COOL, LEAN)];
  if (colours !== 2) return [own];
  return [own, ...["c2", "c3", "c4"].map((s) => slotColour(z, s)).filter((c): c is number => c !== null)];
}

/**
 * The star (or any small shape) under a click: the pixels that differ from
 * the surrounding colour and touch the clicked one. Null if the click is on
 * the surround itself or the shape is too big to be a star.
 */
export function pickStamp(img: PixelImage, x: number, y: number): Stamp | null {
  const { w, h, data } = img;
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const R0 = 7;
  const counts = new Map<number, number>();
  for (let yy = Math.max(0, y - R0); yy <= Math.min(h - 1, y + R0); yy++) {
    for (let xx = Math.max(0, x - R0); xx <= Math.min(w - 1, x + R0); xx++) {
      const c = data[yy * w + xx];
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  let bg = 0, top = 0;
  for (const [c, n] of counts) if (n > top) { top = n; bg = c; }
  const isStar = (i: number) => A(data[i]) > 0 && (A(bg) === 0 || colorDist(data[i], bg) > 14);
  if (!isStar(y * w + x)) return null;
  const seen = new Set<number>([y * w + x]);
  const stack = [y * w + x];
  let x0 = x, x1 = x, y0 = y, y1 = y;
  while (stack.length) {
    const p = stack.pop()!;
    const px = p % w, py = (p - px) / w;
    x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = px + dx, Y = py + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h || Math.abs(X - x) > R0 || Math.abs(Y - y) > R0) continue;
      const q = Y * w + X;
      if (!seen.has(q) && isStar(q)) { seen.add(q); stack.push(q); }
    }
    if (seen.size > 90) return null;
  }
  const sw = x1 - x0 + 1, sh = y1 - y0 + 1;
  const out = new Array<number>(sw * sh).fill(0);
  for (const p of seen) {
    const px = p % w, py = (p - px) / w;
    out[(py - y0) * sw + (px - x0)] = data[p];
  }
  return { w: sw, h: sh, data: out };
}

/** Find the stars drawn in the painted area. */
export function detect(img: PixelImage, mask: Int32Array, inZone: Uint8Array, sensitivity: number, maxSize: number) {
  const { w, h, data } = img;
  const thr = 12 + (1 - sensitivity) * 70;
  const starry = new Uint8Array(w * h);
  for (let m = 0; m < mask.length; m++) {
    const p = mask[m];
    if (!A(data[p])) continue;
    const x = p % w, y = (p - x) / w;
    const l = luma(data[p]);
    // Whether it's brighter by `thr` than the median of the 5×5 around it, the
    // local sky: than more than half of them. (Counted: no need to sort.)
    let n = 0, below = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h || !A(data[Y * w + X])) continue;
      n++;
      if (l >= Math.fround(luma(data[Y * w + X])) + thr) below++;
    }
    if (below > n >> 1) starry[p] = 1;
  }
  const found: { pixels: number[]; bg: number }[] = [];
  const seen = new Uint8Array(w * h);
  for (let m = 0; m < mask.length; m++) {
    const p0 = mask[m];
    if (!starry[p0] || seen[p0]) continue;
    const pixels: number[] = [];
    const stack = [p0];
    seen[p0] = 1;
    let tooBig = false;
    while (stack.length) {
      const p = stack.pop()!;
      pixels.push(p);
      if (pixels.length > maxSize) tooBig = true; // keep flooding so the rest is marked seen
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (starry[q] && !seen[q] && inZone[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (tooBig) continue; // the moon, a cloud edge, a lit window
    // Sky colour: the most common colour right around the star.
    const mine = new Set(pixels);
    const around = new Map<number, number>();
    for (const p of pixels) {
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (!mine.has(q) && A(data[q])) around.set(data[q], (around.get(data[q]) ?? 0) + 1);
      }
    }
    let bg = 0, top = 0;
    for (const [c, n] of around) if (n > top) { top = n; bg = c; }
    // A star stands alone: everything touching it is clearly darker. A bright
    // speck touching more brightness is the rim of something bigger.
    let dimmest = Infinity;
    for (const p of pixels) dimmest = Math.min(dimmest, luma(data[p]));
    let alone = true;
    for (const c of around.keys()) if (luma(c) > dimmest - thr * 0.5) alone = false;
    if (bg && alone) found.push({ pixels, bg });
  }
  return found;
}

/** Every separate shape on the layer (pixels that touch, diagonals included). */
export function shapesOnLayer(img: PixelImage) {
  const { w, h, data } = img;
  const found: number[][] = [];
  const seen = new Uint8Array(w * h);
  for (let p0 = 0; p0 < data.length; p0++) {
    if (!A(data[p0]) || seen[p0]) continue;
    const pixels: number[] = [];
    const stack = [p0];
    seen[p0] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      pixels.push(p);
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (A(data[q]) && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (pixels.length <= WHOLE_MAX) found.push(pixels);
  }
  return found;
}

export function compileStars(img: PixelImage, mask: Int32Array, inZone: Uint8Array, zone: Zone): Stars | null {
  const def = getBehaviour("stars");
  const P = (id: string) => param(zone.params, def, id);
  const whole = P("source") === 2;
  if (mask.length === 0 && !whole) return null;
  const { w, data } = img;
  const rand = rng(zone.seed * 613 + 11);
  const vari = P("variation");
  const fromArt = P("source") === 0;
  const shapes: StarShape[] = [];
  const xs: number[] = [], ys: number[] = [], shapeOf: number[] = [], bgs: number[] = [];

  if (fromArt || whole) {
    const drawn = whole
      ? shapesOnLayer(img).map((pixels) => ({ pixels, bg: 0 }))
      : detect(img, mask, inZone, P("sensitivity"), Math.round(P("maxSize")));
    for (const s of drawn) {
      let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      for (const p of s.pixels) {
        const x = p % w, y = (p - x) / w;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      const sw = x1 - x0 + 1, sh = y1 - y0 + 1;
      const d = new Uint32Array(sw * sh);
      for (const p of s.pixels) d[(Math.floor(p / w) - y0) * sw + (p % w) - x0] = data[p];
      shapeOf.push(shapes.length);
      shapes.push(makeShape(sw, sh, d, whole));
      xs.push(x0); ys.push(y0); bgs.push(s.bg);
    }
  } else {
    const picked = pickedShapes(zone).map((s) => makeShape(s.w, s.h, Uint32Array.from(s.data, (v) => v >>> 0)));
    const kind = P("shape");
    const usePicked = kind === 3 && picked.length > 0;
    shapes.push(...(usePicked ? picked : builtIn(hexToPacked(zone.color))));
    const choose = () => {
      if (usePicked) return Math.floor(rand() * picked.length);
      if (kind === 0) return 0;
      if (kind === 1) return 1;
      const r = rand(); // mixed: mostly dots, some plus, a few sparkles
      return r < 0.68 ? 0 : r < 0.93 ? 1 : 2;
    };
    // Scatter with a minimum spacing so stars don't clump or touch.
    const want = Math.round(P("count"));
    const spacing = Math.round(P("spacing"));
    const taken: number[] = [];
    for (let tries = 0; taken.length < want && tries < want * 30; tries++) {
      const p = mask[Math.floor(rand() * mask.length)];
      const x = p % w, y = (p - x) / w;
      let ok = true;
      for (let k = 0; k < taken.length && ok; k++) {
        const q = taken[k];
        if (Math.max(Math.abs((q % w) - x), Math.abs(Math.floor(q / w) - y)) <= spacing) ok = false;
      }
      if (!ok) continue;
      taken.push(p);
      const si = choose();
      shapeOf.push(si);
      xs.push(x - shapes[si].cx);
      ys.push(y - shapes[si].cy);
      bgs.push(0);
    }
  }

  const n = xs.length;
  const phase = new Float32Array(n);
  const rate = new Uint8Array(n);
  const rnd = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    phase[i] = rand();
    const r = rand();
    rate[i] = r < vari * 0.25 ? 3 : r < vari * 0.7 ? 2 : 1;
    rnd[i] = rand();
  }
  return {
    count: n, x: Int32Array.from(xs), y: Int32Array.from(ys), shape: Uint16Array.from(shapeOf), shapes,
    phase, rate, rnd, bg: Uint32Array.from(bgs), fromArt, whole,
    builtIn: !fromArt && !whole && !(P("shape") === 3 && pickedShapes(zone).length > 0),
  };
}

/**
 * Redraw a star at another size around its centre: `radius` is how far it
 * reaches from the centre afterwards. Every pixel is taken from the star
 * itself (nearest pixel, no in-between colours), so the tips keep the tip
 * colour and the core its own.
 */
function resize(img: PixelImage, sh: StarShape, x0: number, y0: number, radius: number, show: boolean, out: Uint32Array) {
  const { w, h, data } = img;
  // Take the drawn star away, unless something else was drawn over it this frame.
  for (let k = 0; k < sh.data.length; k++) {
    if (!A(sh.data[k])) continue;
    const X = x0 + (k % sh.w), Y = y0 + Math.floor(k / sh.w);
    if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
    const p = Y * w + X;
    if (out[p] === data[p]) out[p] = 0;
  }
  if (!show) return;
  const f = radius > 0 ? sh.maxRing / radius : 0;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const sx = sh.cx + snap(dx * f), sy = sh.cy + snap(dy * f);
      if (sx < 0 || sy < 0 || sx >= sh.w || sy >= sh.h) continue;
      const col = sh.data[sy * sh.w + sx];
      if (!A(col)) continue;
      const X = x0 + sh.cx + dx, Y = y0 + sh.cy + dy;
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      out[Y * w + X] = A(col) === 255 ? col : blend(out[Y * w + X], col, A(col) / 255);
    }
  }
}

export function renderStars(
  img: PixelImage, z: Zone, st: Stars, mask: Int32Array, inZone: Uint8Array,
  bbox: { x0: number; y0: number; x1: number; y1: number }, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later a star there twinkles. */
  lag: Float32Array | null = null,
) {
  const def = getBehaviour("stars");
  const P = (id: string) => param(z.params, def, id);
  const { w, h, data } = img;
  const twinkle = P("twinkle");
  const faint = P("faintTwinkle") === 1;
  const cyc = cycles(P("speed"));
  const sparkle = P("sparkle");
  const depth = st.fromArt || st.whole ? 0 : P("depth");
  const tints = st.builtIn ? starColours(z, P("colours")).map(builtIn) : null;

  for (let i = 0; i < st.count; i++) {
    const sh = tints ? tints[tints.length < 2 ? 0 : Math.floor(hash(i + 1, z.seed, 95) * tints.length)][st.shape[i]] : st.shapes[st.shape[i]];
    const at = lag ? lag[Math.min(h - 1, Math.max(0, st.y[i] + sh.cy)) * w + Math.min(w - 1, Math.max(0, st.x[i] + sh.cx))] : 0;
    const s = Math.sin(TAU * (st.rate[i] * (cyc * ph - at) + st.phase[i]));
    // Mostly bright with brief dips, like real twinkling.
    const dip = Math.pow(0.5 - 0.5 * s, 2);
    // Too little to reach the first step down: only a share of the stars dims.
    const big = st.whole && sh.maxRing >= BIG_RING;
    const far = twinkle >= FAINT || big || !faint ? twinkle : twinkle > 0 && hash(i, z.seed, 93) < twinkle / FAINT ? 0.35 : 0;
    const v = 1 - far * dip;
    const level = v > 0.72 ? 2 : v > 0.4 ? 1 : 0;
    const base = 1 - depth * 0.65 * st.rnd[i];
    const bg = st.bg[i];
    const flash = sparkle > 0 && s > 0.9 && hash(i, z.seed, 91) < sparkle;
    if (big) {
      // A big drawn star changes size: redrawn smaller from its own pixels,
      // and a sparkling one swells a pixel or two at its brightest.
      const r = flash ? sh.maxRing + (s > 0.96 ? 2 : 1) : Math.round(sh.maxRing * v);
      if (r !== sh.maxRing) resize(img, sh, st.x[i], st.y[i], r, r > 0 || v > 0.15, out);
      continue;
    }
    for (let k = 0; k < sh.data.length; k++) {
      const col = sh.data[k];
      if (!A(col)) continue;
      const X = st.x[i] + (k % sh.w), Y = st.y[i] + Math.floor(k / sh.w);
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const p = Y * w + X;
      // Step the shape down: full, without its outer ring, only a faint core.
      let a: number;
      if (level === 2) a = 1;
      else if (level === 1) a = sh.maxRing === 0 ? 0.55 : sh.ring[k] < sh.maxRing ? 1 : 0;
      else a = sh.ring[k] === 0 ? 0.3 : 0;
      if (bg) {
        // A star from the art: fade it into the sky beside it. Leave it
        // alone if something else was drawn over it this frame.
        if (a >= 1 || out[p] !== data[p]) continue;
        out[p] = a <= 0 ? bg : blend(bg, col, a);
      } else if (st.whole) {
        // A star on its own layer: fade it out so the layers below show.
        // The faint step of a star with several colours is its darkest one.
        if (a >= 1 || out[p] !== data[p]) continue;
        out[p] = a <= 0 ? 0 : level === 0 && sh.dim ? sh.dim : pack(R(col), G(col), B(col), Math.round(A(col) * a));
      } else {
        a *= base * (A(col) / 255);
        if (a > 0.02) out[p] = blend(out[p], col, a);
      }
    }
    // Sparkle: at its brightest, a chosen star throws out a little cross.
    if (flash) {
      const cx = st.x[i] + sh.cx, cy = st.y[i] + sh.cy;
      const strength = (s - 0.9) / 0.1;
      for (let r = 1; r <= 2; r++) {
        const a = (r === 1 ? 0.75 : 0.35) * strength * base;
        const d = sh.maxRing + r;
        for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
          const X = cx + dx, Y = cy + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h || a <= 0.05) continue;
          out[Y * w + X] = blend(out[Y * w + X], sh.core, a);
        }
      }
    }
  }

  // Shooting stars: each crosses part of the area once per loop. A longer
  // loop gets more of them, and each still takes the same time to cross.
  const shooting = P("shooting") >= 0.5 ? cycles(P("shooting")) : 0;
  if (shooting > 0) {
    let colour = st.fromArt && st.count ? st.shapes[0].core : hexToPacked(z.color);
    // Whole layer: they cross the whole canvas, in the brightest star's colour.
    if (st.whole) {
      colour = 0;
      for (const sh of st.shapes) if (!colour || luma(sh.core) > luma(colour)) colour = sh.core;
      if (!colour) colour = hexToPacked(z.color);
    }
    const span = st.whole ? Math.min(w, h) : Math.min(bbox.x1 - bbox.x0, bbox.y1 - bbox.y0);
    const len = Math.max(10, Math.min(70, span * 0.6));
    const way = P("meteorWay");
    const TAIL = Math.max(1, Math.round(P("meteorTail")));
    const DUR = Math.min(0.5, 0.11 / loopScale());
    for (let j = 0; j < shooting; j++) {
      const t0 = hash(j, z.seed, 5) * (1 - DUR);
      const tau = (ph - t0) / DUR;
      if (tau < 0 || tau >= 1) continue;
      const start = st.whole ? Math.floor(hash(j, z.seed, 6) * w * h) : mask[Math.floor(hash(j, z.seed, 6) * mask.length)];
      const left = way === 2 || (way === 0 && hash(j, z.seed, 7) < 0.5);
      const ang = ((way === 3 ? 270 : left ? 205 : 335) + (hash(j, z.seed, 8) - 0.5) * 30) * (Math.PI / 180);
      const dx = Math.cos(ang), dy = -Math.sin(ang);
      const hx = (start % w) + dx * len * tau, hy = Math.floor(start / w) + dy * len * tau;
      const fade = Math.sin(Math.PI * tau);

      for (let k = TAIL; k >= 0; k--) {
        const X = Math.round(hx - dx * k), Y = Math.round(hy - dy * k);
        if (X < 0 || Y < 0 || X >= w || Y >= h || (!st.whole && !inZone[Y * w + X])) continue;
        const a = fade * (k === 0 ? 1 : 0.6 * (1 - k / (TAIL + 1)));
        if (a > 0.05) out[Y * w + X] = blend(out[Y * w + X], colour, a);
      }
    }
  }
}

export const starsMode: Mode<Stars> = {
  overlay: true,
  compile: (img, zone, c) => compileStars(img, c.mask, c.inZone, zone),
  render: (img, z, c, s, t, out) => renderStars(img, z, s, c.mask, c.inZone, c.bbox, t, out, effectLag(img, z, c)),
};
