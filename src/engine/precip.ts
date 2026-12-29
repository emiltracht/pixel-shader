import type { CompiledZone } from "./compile";
import { getBehaviour, param } from "./behaviours";
import { detect, shapesOnLayer } from "./stars";
import type { PixelImage, Zone } from "./types";
import {
  A, B, G, R, SPEED_REF, TAU, blend, colorDist, cycles, darkerShade, disc, hash, hexToPacked, loopScale, luma, mixColour, pack, ringPixels, sameAsStamp,
  slotColour, snap, stampOf, type PictureStamp,
} from "./util";
import { amountGate } from "./sockets";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Rain and snow: drops and flakes falling through the painted area, as an
 * overlay. Both run on the same engine; rain draws streaks that can splash
 * and light up the sky, snow draws flakes that sway as they fall.
 *
 * Three sources, like Stars:
 * - "From the art": the drops or flakes already drawn in the painted area
 *   (small bright specks on a darker sky) are found and fall from where they
 *   are. Their old spot is filled with the sky colour beside them.
 * - "Scatter": new ones fall through the painted area, as built-in shapes or
 *   shapes picked from the art (stamps).
 * - "Whole layer": for a layer that holds nothing but rain or snow. Every
 *   separate shape on it falls, across the whole canvas.
 *
 * Each one travels a straight line in the fall direction, from outside the
 * area to past its far edge (or, with Painted ground, onto the ground painted
 * with K where its line meets it: rain splashes there, snow settles), and sets off again once per base cycle (about
 * 4 s), like Falling leaves: the loop is seamless and a longer loop shows the
 * same drops at the same moments. When a trip takes longer than a cycle, the
 * next one is already on its way along the same line. Drawn ones are where
 * they were drawn at the start of the loop.
 *
 * Colours come from the art: the area's lightest colour (one step darker for
 * the back layer), or each drop or flake lighter than what's behind it,
 * unless a colour is picked. Lit snow is brighter than what's behind it by
 * more where the art around it is bright, so flakes glow and take the tint
 * near a lamp and stay faint in the dark, as falling snow does at night.
 */
export interface PrecipShape {
  w: number;
  h: number;
  /** Colours (own), or for a built-in one how bright each pixel is (1 dim, 2, 3 full; coloured when drawn); 0 = empty. */
  data: Uint32Array;
  own: boolean;
  /** Filled pixels. */
  n: number;
}

export interface Precip {
  /** Shapes drawn in the art (from the art / whole layer), and picked stamps after them. */
  shapes: PrecipShape[];
  /** Drawn ones: top-left of the shape where it was drawn, and the sky colour beside it (0 on a whole layer). */
  count: number;
  x: Int32Array;
  y: Int32Array;
  bg: Uint32Array;
  /** Picked stamps: indices into `shapes`. */
  stamps: number[];
  /** Per image pixel: its colour's index in `palette`, -1 if not in the area. */
  idx: Int32Array;
  palette: Uint32Array;
  /**
   * Each colour's next lighter one of the same hue (itself if none): the sky
   * a streak passes over, lit. Stricter than the shared ramps, which may step
   * from a dark blue sky to a dark green hill.
   */
  lit: Uint16Array;
  /** Streaks over colours with no lighter shade of their own (rain over a dark forest): see glintOf. */
  glint: Map<number, number>;
  palDown: Uint16Array;
  /** Index of the area's lightest colour, -1 if it has none. */
  lightest: number;
  /** Painted ground: 1 on the area's pixels painted as the ground they land on. */
  ground: Uint8Array | null;
  /** Index of the area's lightest colour that isn't on the painted ground (the sky's), -1 if none. */
  skyLightest: number;
}

/** A built-in shape: "#" or "3" full, "2" a little dimmer, "1" dim, "." empty. */
const mask1 = (rows: string[]): PrecipShape => {
  const h = rows.length, w = rows[0].length;
  const data = new Uint32Array(w * h);
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = rows[y][x];
    if (c === ".") continue;
    data[y * w + x] = c === "#" ? 3 : Number(c);
    n++;
  }
  return { w, h, data, own: false, n };
};
/** Built-in shapes for Dots and Mixed. */
const DOT = mask1(["#"]);
/** Dots, by how many px across. */
const DOTS = [DOT, mask1(["##", "##"]), mask1([".#.", "###", ".#."])];
const SQUARE = mask1(["##", "##"]);
const PLUS = mask1([".#.", "###", ".#."]);
/** Flakes by size (px across): a dim speck, small diamonds and crosses, two small crystals, a big one. */
const FLAKE_SIZES: { px: number; shapes: PrecipShape[] }[] = [
  { px: 1, shapes: [mask1(["1"])] },
  { px: 3, shapes: [
  mask1([".2.", "2.2", ".2."]),
  mask1([".1.", "1.1", ".1."]),
  mask1(["2.2", ".3.", "2.2"]),
  mask1(["1.1", ".2.", "1.1"]),
  ] },
  { px: 4, shapes: [mask1(["1..1", ".21.", ".12.", "1..1"])] },
  { px: 5, shapes: [mask1(["1...1", ".212.", ".1.1.", ".212.", "1...1"])] },
  { px: 7, shapes: [mask1(["1.1.1.1", ".1...1.", "1.212.1", "..121..", "1.212.1", ".1...1.", "1.1.1.1"])] },
];

/** Where a Flake size (px) falls among FLAKE_SIZES, as an index with a fraction between two of them. */
function flakeStep(px: number) {
  for (let i = 1; i < FLAKE_SIZES.length; i++) {
    const a = FLAKE_SIZES[i - 1].px, b = FLAKE_SIZES[i].px;
    if (px <= b) return i - 1 + Math.max(0, (px - a) / (b - a));
  }
  return FLAKE_SIZES.length - 1;
}
/** How much a built-in shape's dimmer pixels stand out, by brightness (see mask1). */
const LEVEL = [0, 0.75, 0.9, 1];

interface Splash { t: number; px: [number, number][] }
/** A splash's stages (Specks, Crown, Ring), each until `t` seconds after the drop lands. */
const SPLASHES: Splash[][] = [
  [
    { t: 0.09, px: [[-1, -1], [1, -1]] },
    { t: 0.18, px: [[-2, -2], [2, -2]] },
    { t: 0.26, px: [[-3, -1], [3, -1]] },
  ],
  [
    { t: 0.08, px: [[0, -1], [-1, 0], [1, 0]] },
    { t: 0.17, px: [[0, -3], [-1, -2], [1, -2], [-2, -1], [2, -1]] },
    { t: 0.26, px: [[0, -2], [-2, -2], [2, -2], [-3, 0], [3, 0]] },
  ],
];
/** Splash shape and Splash size, at the size chosen (1 as drawn above). */
function splashStages(style: number, size: number): Splash[] {
  if (style === 2) {
    return [1, 2, 3, 4].map((k) => {
      const ring = ringPixels(1 + (k - 1) * size, Math.max(k > 1 ? 1 : 0, (k - 1) * size * 0.4));
      // It breaks up as it fades.
      return { t: 0.1 * k, px: k === 4 ? ring.filter((_, i) => i % 3 !== 0) : ring };
    });
  }
  return SPLASHES[style === 1 ? 1 : 0].map((s) => ({ t: s.t, px: s.px.map(([x, y]): [number, number] => [x * size, y * size]) }));
}

export function compilePrecip(
  img: PixelImage, mask: Int32Array, inZone: Uint8Array, zone: Zone,
  px: Int32Array, pal: Uint16Array, palette: Uint32Array, palDown: Uint16Array,
  /** Painted ground: 1 on the pixels painted as the ground. */
  tree: Uint8Array | null = null,
): Precip {
  const def = getBehaviour(zone.behaviour);
  const P = (id: string) => param(zone.params, def, id);
  const { w, data } = img;
  const source = P("source");
  const idx = new Int32Array(data.length).fill(-1);
  for (let i = 0; i < px.length; i++) idx[px[i]] = pal[i];
  let lightest = -1;
  for (let k = 0; k < palette.length; k++) {
    if (A(palette[k]) === 255 && (lightest < 0 || luma(palette[k]) > luma(palette[lightest]))) lightest = k;
  }

  const shapes: PrecipShape[] = [];
  const xs: number[] = [], ys: number[] = [], bgs: number[] = [];
  if (source === 0 || source === 2) {
    const drawn = source === 2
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
      shapes.push({ w: sw, h: sh, data: d, own: true, n: s.pixels.length });
      xs.push(x0); ys.push(y0); bgs.push(s.bg);
    }
  }
  const count = shapes.length;
  const stamps: number[] = [];
  for (const s of zone.stamps ?? []) {
    if (!s || s.w <= 0 || s.h <= 0 || s.data?.length !== s.w * s.h) continue;
    const d = Uint32Array.from(s.data, (v) => v >>> 0);
    stamps.push(shapes.length);
    shapes.push({ w: s.w, h: s.h, data: d, own: true, n: d.filter((v) => A(v) > 0).length });
  }
  let ground = tree && source !== 2 ? tree.map((g, p) => g & inZone[p]) : null;
  if (P("land") === 2 && source !== 2) {
    // Area's bottom: the lowest pixel of every column.
    ground = new Uint8Array(data.length);
    const lowest = new Map<number, number>();
    for (const p of mask) lowest.set(p % w, Math.max(lowest.get(p % w) ?? 0, p));
    for (const p of lowest.values()) ground[p] = 1;
  }
  let skyLightest = -1;
  const onGround = new Uint8Array(palette.length);
  if (ground) for (let i = 0; i < px.length; i++) if (ground[px[i]]) onGround[pal[i]] = 1;
  if (ground) for (let i = 0; i < px.length; i++) {
    const k = pal[i];
    if (!onGround[k] && A(palette[k]) === 255 && (skyLightest < 0 || luma(palette[k]) > luma(palette[skyLightest]))) skyLightest = k;
  }
  return {
    shapes, count, x: Int32Array.from(xs), y: Int32Array.from(ys), bg: Uint32Array.from(bgs), stamps,
    idx, palette, lit: litRamp(palette), glint: new Map(), palDown, lightest, ground, skyLightest,
  };
}

/**
 * What lit snow reads, from the picture as it's seen: every visible layer
 * flattened (see setLightScene), or the zone's own layer when there's
 * nothing else. Per pixel, how lit it is (0–1), the light's colour, the art
 * around it smoothed over a few pixels (r, g, b each) and its brightest
 * pixel nearby; and the picture's colours, the only ones a flake may take.
 */
export interface LightMap {
  amount: Float32Array;
  tint: Float32Array;
  bg: Float32Array;
  peak: Float32Array;
  palette: Uint32Array;
  /** Which way each of those colours leans (see lean). */
  leans: (number[] | null)[];
}

let scene: Uint32Array | null = null;
/** The flattened picture lit snow reads its light from while rendering it; null for the zone's own layer. */
export function setLightScene(s: Uint32Array | null) {
  scene = s;
}
const lightMaps = new WeakMap<Uint32Array, { m: LightMap; from: PictureStamp | null }>();
/** `picture`: the image `data` belongs to, when it's one that can be repainted. */
function lightFor(data: Uint32Array, w: number, h: number, picture: PixelImage | null) {
  let e = lightMaps.get(data);
  if (!e || (picture && e.from && !sameAsStamp(picture, e.from))) {
    lightMaps.set(data, (e = { m: lightMap(data, w, h), from: picture ? stampOf(picture) : null }));
  }
  return e.m;
}

/**
 * How lit each pixel is, and by what colour. Two kinds of light:
 * - painted: the art's own brightness, smoothed (a lamp's cone, a lit puddle),
 *   from the picture's dark (0) to its brightest tenth (1), in the art's colour there;
 * - lamps: its brightest pixels (by their strongest channel, so a red tail
 *   light counts as much as a white lamp) shine a little way around them,
 *   fading with distance, in their own colour, where nothing is painted lit.
 */
function lightMap(data: Uint32Array, w: number, h: number): LightMap {
  const n = w * h;
  const val = (c: number) => (A(c) ? Math.max(R(c), G(c), B(c)) : 0);
  // The art smoothed: a box of 5×5, done along rows then columns.
  const blur = (src: Float32Array, r: number) => {
    const rows = new Float32Array(n), out = new Float32Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x, d0 = Math.max(-r, -x), d1 = Math.min(r, w - 1 - x);
      let s = 0;
      for (let d = d0; d <= d1; d++) s += src[p + d];
      rows[p] = s / (d1 - d0 + 1);
    }
    for (let y = 0; y < h; y++) {
      const d0 = Math.max(-r, -y), d1 = Math.min(r, h - 1 - y), k = d1 - d0 + 1;
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        let s = 0;
        for (let d = d0; d <= d1; d++) s += rows[p + d * w];
        out[p] = s / k;
      }
    }
    return out;
  };
  const chans = [0, 8, 16].map((at) => {
    const src = new Float32Array(n);
    for (let p = 0; p < n; p++) src[p] = data[p] >>> 24 ? (data[p] >>> at) & 255 : 0;
    return blur(src, 2);
  });
  const bg = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) for (let ch = 0; ch < 3; ch++) bg[p * 3 + ch] = chans[ch][p];
  const amount = new Float32Array(n), tint = new Float32Array(n * 3);
  const lum = new Float32Array(n);
  for (let p = 0; p < n; p++) lum[p] = 0.3 * chans[0][p] + 0.59 * chans[1][p] + 0.11 * chans[2][p];
  const sl = lum.slice().sort();
  // (Up to the brightest tenth: a lamp's cone is lit even beside its blazing bulb.)
  const lo = sl[Math.floor(n * 0.2)], hi = sl[Math.floor(n * 0.9)];
  const painted = new Float32Array(n);
  if (hi - lo > 1) for (let p = 0; p < n; p++) painted[p] = Math.min(1, Math.max(0, (lum[p] - lo) / (hi - lo)));

  // Lamps: the brightest few percent, and well above the picture's middle.
  // (In doubles: every lamp adds to thousands of pixels, and rounding each sum
  // is most of the work where there's no hardware for it, as in the extension.)
  const lamp = new Float64Array(n), lampTint = new Float64Array(n * 3), weight = new Float64Array(n);
  const sorted = new Float32Array(n);
  for (let p = 0; p < n; p++) sorted[p] = val(data[p]);
  sorted.sort();
  const top = sorted[n - 1], mid = sorted[n >> 1];
  const thr = Math.max(sorted[Math.floor(n * 0.97)], mid + 0.5 * (top - mid));
  if (top - thr >= 1) {
    const reach = Math.max(8, Math.round(Math.max(w, h) / 12));
    const sources: number[] = [];
    for (let p = 0; p < n; p++) if (val(data[p]) > thr) sources.push(p);
    // (Huge bright areas: every few of them is plenty.)
    const stride = Math.max(1, Math.ceil(sources.length / 3000));
    // The fall-off around a lamp, the same for each: worked out once (-1
    // beyond its reach), with how far each row of it reaches either side.
    const side = 2 * reach + 1;
    const fall = new Float64Array(side * side);
    const span = new Int32Array(side);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const d = Math.hypot(dx, dy);
        const f = d >= reach ? -1 : (1 - d / reach) ** 1.5;
        fall[(dy + reach) * side + dx + reach] = f;
        if (f >= 0) span[dy + reach] = Math.max(span[dy + reach], Math.abs(dx));
      }
    }
    for (let k = 0; k < sources.length; k += stride) {
      const q = sources[k], c = data[q];
      const s = (val(c) - thr) / (top - thr);
      const r = R(c), g = G(c), b = B(c);
      const qx = q % w, qy = (q - qx) / w;
      for (let y = Math.max(0, qy - reach); y <= Math.min(h - 1, qy + reach); y++) {
        const row = (y - qy + reach) * side + reach - qx;
        const sp = span[y - qy + reach];
        const xe = Math.min(w - 1, qx + sp);
        for (let x = Math.max(0, qx - sp); x <= xe; x++) {
          const f = fall[row + x];
          if (f < 0) continue;
          const v = s * f;
          const p = y * w + x;
          if (v > lamp[p]) lamp[p] = v;
          weight[p] += v;
          lampTint[p * 3] += v * r; lampTint[p * 3 + 1] += v * g; lampTint[p * 3 + 2] += v * b;
        }
      }
    }
  }
  for (let p = 0; p < n; p++) {
    amount[p] = Math.max(painted[p], lamp[p]);
    // The light's colour: the lamps' as far as they reach, the art's own beyond them.
    const k = Math.min(1, 1.5 * lamp[p]);
    for (let ch = 0; ch < 3; ch++) {
      const lc = weight[p] > 0 ? lampTint[p * 3 + ch] / weight[p] : 0;
      tint[p * 3 + ch] = lc * k + bg[p * 3 + ch] * (1 - k);
    }
  }
  // The brightest pixel within 2 (at most a little above the smoothed art:
  // dithering, not the edge of a lamp): a flake brighter than that stays
  // brighter over all the dithering it passes.
  // (The highest along each row first, then down the columns.)
  const lit = new Float64Array(n), across = new Float64Array(n);
  for (let p = 0; p < n; p++) lit[p] = A(data[p]) ? luma(data[p]) : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
      const v = lit[y * w + xx];
      if (v > m) m = v;
    }
    across[y * w + x] = m;
  }
  const peak = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) {
      const v = across[yy * w + x];
      if (v > m) m = v;
    }
    peak[y * w + x] = Math.min(m, lum[y * w + x] + 20);
  }
  // Held over cells of 4×4 (averaged; the peak the highest), so a falling
  // flake keeps its colour for a few pixels instead of changing at every one.
  const C = 4;
  for (let cy = 0; cy < h; cy += C) for (let cx = 0; cx < w; cx += C) {
    const ye = Math.min(h, cy + C), xe = Math.min(w, cx + C);
    const len = (ye - cy) * (xe - cx);
    let am = 0, pm = 0, t0 = 0, t1 = 0, t2 = 0, b0 = 0, b1 = 0, b2 = 0;
    for (let y = cy; y < ye; y++) for (let x = cx; x < xe; x++) {
      const p = y * w + x;
      am += amount[p]; pm = Math.max(pm, peak[p]);
      t0 += tint[p * 3]; t1 += tint[p * 3 + 1]; t2 += tint[p * 3 + 2];
      b0 += bg[p * 3]; b1 += bg[p * 3 + 1]; b2 += bg[p * 3 + 2];
    }
    for (let y = cy; y < ye; y++) for (let x = cx; x < xe; x++) {
      const p = y * w + x;
      amount[p] = am / len; peak[p] = pm;
      tint[p * 3] = t0 / len; tint[p * 3 + 1] = t1 / len; tint[p * 3 + 2] = t2 / len;
      bg[p * 3] = b0 / len; bg[p * 3 + 1] = b1 / len; bg[p * 3 + 2] = b2 / len;
    }
  }
  // The picture's colours (very noisy art: its most used few thousand, so a
  // small tail light still counts). Counted a run of one colour at a time.
  const uses = new Map<number, number>();
  for (let p = 0; p < n;) {
    const c = data[p];
    let e = p + 1;
    while (e < n && data[e] === c) e++;
    if (A(c) === 255) uses.set(c, (uses.get(c) ?? 0) + e - p);
    p = e;
  }
  const palette = Uint32Array.from([...uses].sort((a, b) => b[1] - a[1]).slice(0, 4096).map(([c]) => c));
  return { amount, tint, bg, peak, palette, leans: Array.from(palette, lean) };
}

/** Which way a colour leans (bluer, greener…) as a unit vector; null for grey. */
function lean(c: number) {
  const l = luma(c);
  const v = [R(c) - l, G(c) - l, B(c) - l];
  const m = Math.hypot(v[0], v[1], v[2]);
  return m < 6 ? null : v.map((x) => x / m);
}

/** How alike two leans are: 1 the same way, 0.5 when one is grey. */
function leanCos(a: number[] | null, b: number[] | null) {
  return a && b ? a[0] * b[0] + a[1] * b[1] + a[2] * b[2] : a || b ? 0.5 : 1;
}

/** For each colour, the nearest lighter colour that leans the same way (bluer, greener…). */
function litRamp(palette: Uint32Array) {
  const n = palette.length;
  const lit = new Uint16Array(n);
  const leans = Array.from(palette, lean);
  // (Noisy art with thousands of colours: only the nearest few hundred by brightness.)
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => luma(palette[a]) - luma(palette[b]));
  const rank = new Int32Array(n);
  order.forEach((k, r) => (rank[k] = r));
  for (let i = 0; i < n; i++) {
    lit[i] = i;
    if (A(palette[i]) < 255) continue;
    let best = Infinity;
    for (let r = rank[i] + 1; r < Math.min(n, rank[i] + 300); r++) {
      const j = order[r];
      if (A(palette[j]) < 255 || luma(palette[j]) < luma(palette[i]) + 2) continue;
      const cos = leanCos(leans[i], leans[j]);
      if (cos < 0.6) continue;
      const d = colorDist(palette[i], palette[j]) + 40 * (1 - cos);
      if (d < best) { best = d; lit[i] = j; }
    }
  }
  return lit;
}

/**
 * A colour about `min` lighter than colour index `i`, leaning the same way
 * if one does (itself if nothing is lighter). Remembered.
 */
function glintOf(f: Precip, i: number, min: number) {
  const key = i * 256 + min;
  const hit = f.glint.get(key);
  if (hit !== undefined) return hit;
  const pal = f.palette, l = luma(pal[i]), li = lean(pal[i]);
  let best = Infinity, out = i;
  for (let j = 0; j < pal.length; j++) {
    const lj = luma(pal[j]);
    if (A(pal[j]) < 255 || lj < l + Math.max(2, min / 2)) continue;
    // Never another hue entirely (a green streak on pale snow): with no
    // lighter colour of its own kind, the streak keeps the sky's colour.
    if (leanCos(li, lean(pal[j])) < 0.75) continue;
    // A colour of the same hue that falls a little short beats a much lighter one of another (a yellow streak in a blue sky).
    const d = colorDist(pal[i], pal[j]) + 100 * (1 - leanCos(li, lean(pal[j]))) + 1.5 * Math.max(0, l + min - lj) + 0.3 * Math.max(0, lj - l - min);
    if (d < best) { best = d; out = j; }
  }
  f.glint.set(key, out);
  return out;
}

/** `k` steps lighter from colour index `i`; where that isn't at least `min` lighter, the nearest colour that is, if there is one. */
function up(f: Precip, i: number, k: number, min = 0) {
  const from = i;
  for (let s = 0; s < k; s++) i = f.lit[i];
  if (min <= 0 || luma(f.palette[i]) - luma(f.palette[from]) >= min) return i;
  // (Nothing lighter enough of its own kind: the lighter shade it has, not the sky itself.)
  const g = glintOf(f, from, min);
  return g === from ? i : g;
}

export function renderPrecip(
  img: PixelImage, z: Zone, f: Precip, mask: Int32Array, inZone: Uint8Array,
  bbox: { x0: number; y0: number; x1: number; y1: number }, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later things fall there. */
  lag: Float32Array | null = null,
  /** The zone, for an Amount that reads where things are (Gradient, Brightness…). */
  c: CompiledZone | null = null,
) {
  const rain = z.behaviour === "rain";
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);
  const { w, h, data } = img;
  const source = P("source");
  const whole = source === 2;
  const anchored = source !== 1;
  const box = whole ? { x0: 0, y0: 0, x1: w - 1, y1: h - 1 } : bbox;
  const vari = P("variation");
  const depth = P("depth");
  const waveAmt = lag ? Math.min(1, P("wave")) : 0;

  // Time in seconds; T is one base cycle (about 4 s), what the wave delays by.
  const loop = loopScale() * SPEED_REF;
  const t = ph * loop;
  const T = loop / cycles(1);

  // Colours from the art: the lightest, a step darker for the back layer.
  const colours = P("colours");
  const picked = colours === 2 || f.lightest < 0;
  const shades = colours === 2 && P("shaded") === 1;
  const front = picked ? hexToPacked(z.color) : f.palette[f.lightest];
  const far = colours === 2 ? slotColour(z, "far") : null;
  const backCol = far ?? (picked ? (shades ? darkerShade(front) : front) : f.palette[f.palDown[f.lightest]]);
  /** What each layer is drawn in, front to back. */
  const layerCol = [front, far === null ? front : mixColour(front, far, 0.5), P("depth") > 0 ? backCol : front];
  /** A built-in shape's dimmer pixels (see mask1): a shade or two darker in the art's colours; a picked colour stays as it is. */
  const dimmed = (col: number, level: number) => {
    if (level >= 3) return col;
    if (picked) return shades ? darkerShade(col, 3 - level) : col;
    let i = col === front ? f.lightest : f.palDown[f.lightest];
    for (let k = level; k < 3; k++) i = f.palDown[i];
    return f.palette[i];
  };
  const lighter = rain && colours === 0 && f.lightest >= 0;
  // Lit snow takes its colours from the picture as seen (when rendering the
  // whole of it; else this layer), so it works on a layer of its own too.
  const seen = scene && scene.length === data.length ? scene : data;
  const lm = colours === (rain ? 3 : 0) ? lightFor(seen, w, h, seen === data ? img : null) : null;
  const litUp = !!lm?.palette.length;
  const glare = litUp ? P("glare") : 0;

  /** How solid what's being drawn is: Far opacity on the layer it's in, and a tail going see-through. */
  let solid = 1;
  const plot = (x: number, y: number, col: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (!whole && !inZone[p]) return;
    const a = (A(col) / 255) * solid;
    out[p] = a >= 1 ? col : blend(out[p], col, a);
  };
  /** Rain, Lighter: the sky under the streak, `k` steps lighter. */
  const plotLighter = (x: number, y: number, k: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (!inZone[p]) return;
    const i = f.idx[p];
    let j = i < 0 ? f.lightest : up(f, i, k, Math.round(contrast * k / 2));
    // On painted ground with no lighter shade of its own (brown earth, a dark
    // hill), the splash would vanish: the sky's lightest colour instead.
    if (j === i && f.ground?.[p] && f.skyLightest >= 0) j = f.skyLightest;
    out[p] = solid >= 1 ? f.palette[j] : blend(out[p], f.palette[j], solid);
  };
  /**
   * Snow, Lit by the scene: the art's colour nearest to the smoothed art
   * around the flake, pulled toward the light's colour by how lit it is
   * (less further back) and brighter by more where it's lit: barely there
   * in the dark, plain in a lamp's cone, red beside a red tail light. Read
   * from the picture as it's seen, so a lamp's light painted on a layer of
   * its own lights the snow too. From the smoothed art and, where it's lit,
   * brighter than any pixel near it, so it doesn't flicker over dithering;
   * with no colour close enough it's lost against what's behind it.
   */
  const litCache = new Map<number, number>();
  const pickLit = (r: number, g: number, b: number, pk: number, L: number, tr: number, tg: number, tb: number, far: number) => {
    const key = (((((((r >> 3) * 32 + (g >> 3)) * 32 + (b >> 3)) * 32 + (tr >> 3)) * 32 + (tg >> 3)) * 32 + (tb >> 3)) * 32 + Math.round(L * far * 31)) * 64 + (pk >> 2);
    let j = litCache.get(key);
    if (j !== undefined) return j;
    const pull = Math.min(1, 2 * glare * Math.sqrt(L) * far);
    const target = pack(Math.round(r + (tr - r) * pull), Math.round(g + (tg - g) * pull), Math.round(b + (tb - b) * pull));
    // In the dark just above the smoothed art (faint, and lost over its
    // lighter specks); where it's lit, above the brightest of them.
    const smooth = 0.3 * r + 0.59 * g + 0.11 * b;
    const base = smooth + Math.max(0, pk - smooth) * Math.min(1, 2 * L);
    // (Dim light barely counts; a lamp's cone fully.)
    const want = base + (12 + 100 * glare * L * Math.sqrt(L)) * far;
    j = -1;
    // (Only lighter colours that don't lean another way: with none, like pale
    // snow with only a lamp's warm shades above it, the flake is lost against it.)
    let best = Infinity;
    const pal = lm!.palette, toward = lean(target);
    for (let k = 0; k < pal.length; k++) {
      const l = luma(pal[k]);
      const lk = lm!.leans[k];
      if (l < base + 2 || (lk && toward && leanCos(lk, toward) < 0.6)) continue;
      // (A shade that falls a little short beats one of another hue.)
      const d = colorDist(pal[k], target) + 2 * Math.max(0, want - l);
      if (d < best) { best = d; j = k; }
    }
    litCache.set(key, j);
    return j;
  };
  /** The lit colour for a flake at pixel p (-1: lost against what's behind it). */
  const litAt = (p: number, back: number, level = 1) => {
    const { amount, tint, bg, peak } = lm!;
    return pickLit(bg[p * 3], bg[p * 3 + 1], bg[p * 3 + 2], peak[p], amount[p], tint[p * 3], tint[p * 3 + 1], tint[p * 3 + 2], (1 - 0.5 * back * depth) * level);
  };
  const plotLit = (x: number, y: number, back: number, j?: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (!inZone[p]) return;
    if (j === undefined) j = litAt(p, back);
    // (Over something brighter still, like the bulb itself, it's lost in the glare.)
    if (j >= 0 && luma(lm!.palette[j]) > luma(seen[p])) out[p] = solid >= 1 ? lm!.palette[j] : blend(out[p], lm!.palette[j], solid);
  };

  // Lightning: the whole area flashes a step or two lighter, twice.
  if (rain && !whole && f.lightest >= 0) {
    const flashes = Math.round(P("lightning"));
    let steps = 0;
    for (let j = 0; j < flashes; j++) {
      const tau = (((t - hash(j, z.seed, 21) * T) % T) + T) % T;
      steps = Math.max(steps, tau < 0.09 ? 2 : tau < 0.17 ? 0 : tau < 0.3 ? 1 : 0);
    }
    if (steps) for (const p of mask) {
      const i = f.idx[p];
      if (i >= 0 && out[p] === data[p]) out[p] = f.palette[up(f, i, steps)];
    }
  }

  // Drawn ones leave their spot: the sky beside them shows (whole layer: the layers below).
  if (anchored) for (let i = 0; i < f.count; i++) {
    const sh = f.shapes[i];
    for (let k = 0; k < sh.data.length; k++) {
      if (!A(sh.data[k])) continue;
      const X = f.x[i] + (k % sh.w), Y = f.y[i] + Math.floor(k / sh.w);
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const p = Y * w + X;
      if (out[p] === data[p]) out[p] = whole ? 0 : f.bg[i];
    }
  }

  const rad = (P("direction") * Math.PI) / 180;
  const ux = Math.cos(rad), uy = -Math.sin(rad);
  // How far from (x, y) along the direction (or back against it) until past the box with `m` to spare.
  const steep = Math.abs(uy) >= Math.abs(ux);
  const slope = steep ? ux / Math.abs(uy) : uy / Math.abs(ux);
  const exit = (x: number, y: number, m: number, sign: number) => {
    const dx = ux * sign, dy = uy * sign;
    const tx = dx > 1e-6 ? (box.x1 + m - x) / dx : dx < -1e-6 ? (x - box.x0 + m) / -dx : Infinity;
    const ty = dy > 1e-6 ? (box.y1 + m - y) / dy : dy < -1e-6 ? (y - box.y0 + m) / -dy : Infinity;
    return Math.max(0, Math.min(tx, ty));
  };

  const v = Math.max(1, P("fall"));
  const sway = rain ? 0 : P("sway");
  const jitter = rain ? 0 : P("jitter");
  const shapeKind = P("shape");
  const drizzle = rain && shapeKind === 1, tear = rain && shapeKind === 2;
  const len = !rain ? 0 : drizzle ? 1 : Math.max(tear ? 3 : 1, P("length"));
  const thick = Math.max(1, Math.round(P("thickness")));
  const splashes = rain ? P("splashes") : 0;
  const stages = rain && f.ground ? splashStages(P("splashStyle"), Math.max(1, Math.round(P("splashSize")))) : [];
  // (Specks as they were first drawn stop with their drop's time.)
  const wholeSplash = P("splashStyle") > 0 || P("splashSize") > 1;
  const rest = rain ? 0 : P("rest") * T;
  const tail = rain ? P("tail") : 0;
  const farOpacity = P("farOpacity");
  const layers = depth > 0 ? Math.round(P("layers")) : 1;
  /** Which layer a scattered one is in, from its random number: with two, the front and the furthest back. */
  const layerOf = (v: number) => (layers <= 1 ? 0 : layers === 2 ? (v < 0.45 ? 0 : 2) : v < 0.3 ? 0 : v < 0.65 ? 1 : 2);
  // How much lighter a front streak is than what's behind it, at least (further back, less).
  // Brightness 0 (files from before it existed): plain steps lighter, as they played then.
  const contrast = rain && P("bright") > 0 ? Math.round(6 + 60 * P("bright")) : 0;
  // Sheets of heavier rain, a few across the area, drifting with the wind.
  const sheets = rain && !anchored ? P("sheets") : 0;
  const sheetLen = Math.max(12, Math.max(box.x1 - box.x0, box.y1 - box.y0) / 2.5);
  const sheetDir = ux >= 0 ? 1 : -1;
  const flakeSize = flakeStep(P("flakeSize"));
  const dotSize = Math.max(1, Math.round(P("dotSize")));
  const usePicked = !anchored && shapeKind === 3 && f.stamps.length > 0;
  let biggest = 1;
  for (let i = 0; i < f.count; i++) biggest = Math.max(biggest, f.shapes[i].n);
  // Scattered: enough of them that about Count are in sight at once, as
  // each is only in sight for part of the cycle (rain crosses in a blink).
  let n = f.count;
  if (!anchored) {
    const chord = Math.min(
      Math.abs(uy) > 1e-6 ? (box.y1 - box.y0 + 1) / Math.abs(uy) : Infinity,
      Math.abs(ux) > 1e-6 ? (box.x1 - box.x0 + 1) / Math.abs(ux) : Infinity,
    );
    const at = [1 + 0.3 * depth, 1 - 0.1 * depth, 1 - 0.5 * depth];
    const meanSpeed = v * (layers >= 3 ? 0.3 * at[0] + 0.35 * at[1] + 0.35 * at[2] : layers === 2 ? 0.45 * at[0] + 0.55 * at[2] : at[0]);
    const typical = Math.max(0.05, (chord + 2 * (len + sway + 4)) / meanSpeed);
    n = Math.min(4000, Math.round((Math.max(0, Math.round(P("count"))) * T) / typical));
  }

  /** Built-in snow shape for a layer (0 = front). */
  const snowShape = (layer: number, r: number, r2: number) => {
    if (shapeKind === 0) return DOTS[Math.max(0, Math.min(DOTS.length, dotSize) - 1 - layer)];
    // Flakes: the chosen size in front (between two sizes, some of each), a
    // size smaller each layer further back.
    if (shapeKind === 1) {
      const base = Math.floor(flakeSize), up = r2 < flakeSize - base ? 1 : 0;
      const set = FLAKE_SIZES[Math.min(FLAKE_SIZES.length - 1, Math.max(0, base + up - layer))].shapes;
      return set[Math.floor(r * set.length)];
    }
    return layer === 0 ? (r < 0.6 ? PLUS : SQUARE) : layer === 1 ? (r < 0.5 ? SQUARE : DOT) : DOT;
  };

  // Amount socket (sockets.ts): how much sets off at each moment of the loop.
  const gate = amountGate(z, img, c);
  // Back to front: the far layer first, so the near ones pass in front.
  for (let layer = 2; layer >= 0; layer--) for (let i = 0; i < n; i++) {
    const r = (j: number) => hash(i, z.seed, j + 40);
    let sh: PrecipShape | null = null;
    let cx: number, cy: number, back: number;
    if (anchored) {
      sh = f.shapes[i];
      // Smaller ones are further back: slower.
      back = depth > 0 ? 1 - Math.sqrt(sh.n / biggest) : 0;
      if ((back > 0.66 ? 2 : back > 0.33 ? 1 : 0) !== layer) continue;
      cx = f.x[i] + (sh.w - 1) / 2;
      cy = f.y[i] + (sh.h - 1) / 2;
    } else {
      if (layerOf(r(3)) !== layer || !mask.length) continue;
      back = layer / 2;
      const p = mask[Math.floor(r(1) * mask.length)];
      cx = p % w; cy = Math.floor(p / w);
      if (usePicked) sh = f.shapes[f.stamps[Math.floor(r(2) * f.stamps.length)]];
      else if (!rain) sh = snowShape(layer, r(2), r(12));
    }
    const speedK = (1 + 0.3 * depth) * (1 - back) + (1 - 0.5 * depth) * back;
    const speed = v * (1 + vari * (r(4) - 0.5) * 0.6) * speedK;
    const L = rain && !sh ? Math.max(1, Math.round(len * (1 - back * depth * 0.55) * (1 - vari * 0.3 * r(5)))) : 0;
    const amp = sway * (1 - 0.5 * back * depth) * (1 - vari * 0.5 + vari * r(6));
    const T0 = rain && !sh ? Math.max(1, thick - layer) : 1;
    const extent = sh ? Math.max(sh.w, sh.h) : L + T0 - 1 + (tear ? 1 : 0);
    const m = extent + amp + (jitter > 0 && !anchored ? 2 : 0) + 3;
    // The line it falls along, through its spot, clipped to the area, and
    // how long it takes from one end to the other.
    const sIn = -exit(cx, cy, m, -1);
    const sOut = exit(cx, cy, m, 1);
    const D = Math.max(1e-3, (sOut - sIn) / speed);
    // Painted ground: where its line first crosses the ground it lands, somewhere
    // across that stretch (further back, higher up it). Rain may splash there.
    let land = Infinity, splash = false;
    if (f.ground) {
      let a = NaN, b = NaN;
      for (let s = anchored ? 0 : Math.ceil(sIn); s <= sOut; s++) {
        const X = snap(cx + ux * s), Y = snap(cy + uy * s);
        if (X >= 0 && Y >= 0 && X < w && Y < h && f.ground[Y * w + X]) { if (Number.isNaN(a)) a = s; b = s; }
        else if (!Number.isNaN(a)) break;
      }
      if (!Number.isNaN(a)) {
        // (A flake settles with its bottom on the ground.)
        land = a + (b - a) * r(9) * (1 - back * depth) - (sh ? Math.ceil((Math.max(sh.w, sh.h) - 1) / 2) : 0);
        splash = rain && r(8) < splashes;
      }
    }
    const ends = Math.min(splash && wholeSplash ? Infinity : D, (land - sIn) / speed + (splash ? stages[stages.length - 1].t : 0)) + (land < sOut ? rest : 0);
    // It sets off once per base cycle, at its own moment (drawn ones: so they're
    // where they were drawn at the start), or in a sweep with the wave.
    const lagAt = lag ? lag[Math.min(h - 1, Math.max(0, Math.round(cy))) * w + Math.min(w - 1, Math.max(0, Math.round(cx)))] : 0;
    const off = (anchored ? sIn / speed : r(7) * (1 - waveAmt) * T) - lagAt * T;
    // Drawn ones fall again as soon as they're through (a whole number of
    // times per cycle), so the ones you drew are in sight most of the time.
    const every = anchored ? T / Math.max(1, Math.floor(T / ends)) : T;
    const swings = 1 + Math.floor(r(10) * (1 + 2 * vari));
    // (Drawn ones are mid-swing, on their drawn spot, at the start.)
    const swing0 = anchored ? -swings * (-sIn / speed) / T : r(11);
    const col = layerCol[layer];
    const veil = 1 - (1 - farOpacity) * (depth > 0 ? back : 0);

    const trips = Math.max(1, Math.round(loop / every));
    for (let c = Math.ceil((t - ends - off) / every); c <= Math.floor((t - off) / every); c++) {
      let a = t - c * every - off;
      if (a < 0 || a >= ends) continue;
      solid = veil;
      if (gate && !gate(hash(i, ((c % trips) + trips) % trips, z.seed + 91), (c * every + off) / loop, cx, cy)) continue;
      // Sheets: whether this trip falls, from where the curtains were when it set off.
      if (sheets > 0) {
        // (Once across per base cycle, so it's the same at any loop length.)
        const t0 = (c * every + off) / T;
        const across = (-uy * cx + ux * cy) / sheetLen;
        const d = 0.5 + 0.5 * Math.sin(TAU * (across - sheetDir * t0));
        if (hash(i, z.seed + 31) > 1 - sheets * (1 - d * d)) continue;
      }
      let s = sIn + speed * a;
      if (s >= land && rest > 0) {
        // Lying where it landed; half gone just before it melts.
        const lies = a - (land - sIn) / speed;
        if (lies >= rest) continue;
        if (lies > rest * 0.75) solid *= 0.5;
        s = land - 1e-6;
        a = Math.max(0, (s - sIn) / speed);
      } else if (s >= land) {
        if (!splash) continue;
        const stage = stages.find((st) => (s - land) / speed < st.t);
        if (!stage) continue;
        const X = snap(cx + ux * land), Y = snap(cy + uy * land);
        const sc = sh?.own ? sh.data.find((v) => A(v) === 255) ?? col : col;
        const lit = litUp && !sh ? litAt(Math.min(h - 1, Math.max(0, Y)) * w + Math.min(w - 1, Math.max(0, X)), back) : -1;
        for (const [dx, dy] of stage.px) {
          if (lighter && !sh) plotLighter(X + dx, Y + dy, layer === 0 ? 2 : 1);
          else if (litUp && !sh) plotLit(X + dx, Y + dy, back, lit);
          else plot(X + dx, Y + dy, sc);
        }
        continue;
      }
      // Snow sways across its path, a whole number of times per cycle.
      let swing = amp > 0 ? amp * Math.sin(TAU * (swings * a / T + swing0)) : 0;
      // Jitter (scattered ones): every few pixels of its way down it may step
      // a pixel aside, never more than two from its line. Tied to where it is
      // along the way, so each trip, and the loop, repeats exactly.
      if (jitter > 0 && !anchored) {
        let side = 0;
        for (let j = 1, J = Math.floor((s - sIn) / 3); j <= J; j++) {
          if (hash(i, j, z.seed + 77) >= jitter * 0.5) continue;
          const d = hash(i, j, z.seed + 78) < 0.5 ? -1 : 1;
          side = Math.abs(side + d) > 2 ? side - d : side + d;
        }
        swing += side;
      }
      const x = cx + ux * s - uy * swing;
      const y = cy + uy * s + ux * swing;
      if (sh) {
        const X0 = snap(x - (sh.w - 1) / 2), Y0 = snap(y - (sh.h - 1) / 2);
        // Lit: one colour per brightness for the whole flake, from its middle,
        // so it reads as one shape.
        const mid = Math.min(h - 1, Math.max(0, snap(y))) * w + Math.min(w - 1, Math.max(0, snap(x)));
        const lit = litUp && !sh.own ? [0, 1, 2, 3].map((v) => (v ? litAt(mid, back, LEVEL[v]) : -1)) : null;
        for (let k = 0; k < sh.data.length; k++) {
          const v = sh.data[k];
          if (!v) continue;
          if (lit) plotLit(X0 + (k % sh.w), Y0 + Math.floor(k / sh.w), back, lit[v]);
          else plot(X0 + (k % sh.w), Y0 + Math.floor(k / sh.w), sh.own ? v : dimmed(col, v));
        }
      } else {
        // A streak: its head, and its tail trailing back up the line, one
        // pixel per row (or column, when it's blown flatter than 45°), the
        // same staircase for every streak so they read as clean lines.
        // Fading: the head brightest, the back of the tail a step fainter.
        // See-through: every pixel further back shows more of what's behind it.
        const X = snap(x), Y = snap(y);
        const mid = Math.min(h - 1, Math.max(0, Y)) * w + Math.min(w - 1, Math.max(0, X));
        const bright = litUp ? litAt(mid, back) : -1, dim = litUp ? litAt(mid, back, LEVEL[1]) : -1;
        const drop = (px: number, py: number, faint: boolean) => {
          if (lighter) plotLighter(px, py, (layer === 0 ? 2 : 1) - (faint && layer === 0 ? 1 : 0));
          else if (litUp) plotLit(px, py, back, faint ? dim : bright);
          else plot(px, py, faint ? dimmed(col, 2) : col);
        };
        if (drizzle) {
          for (const [dx, dy] of disc(T0)) drop(X + dx, Y + dy, false);
          continue;
        }
        for (let k = L - 1; k >= 0; k--) {
          const sx = steep ? -snap(k * slope) : -k * Math.sign(ux);
          const sy = steep ? -k * Math.sign(uy) : -snap(k * slope);
          const faint = tear ? true : tail === 1 && L > 2 && k >= Math.ceil(L * 0.6);
          solid = veil * (tail === 2 && !tear ? 1 - k / L : 1);
          // Thicker: the same staircase again beside it, its last bit a pixel wide.
          const wide = tear || (k === L - 1 && L > 2) ? 1 : T0;
          for (let j = 0; j < wide; j++) {
            const o = j - Math.floor((wide - 1) / 2);
            drop(X + sx + (steep ? o : 0), Y + sy + (steep ? 0 : o), faint);
          }
        }
        solid = veil;
        if (tear) for (const [dx, dy] of disc(T0 + 1)) drop(X + dx, Y + dy, false);
      }
    }
  }
}

export const precipMode: Mode<Precip> = {
  overlay: true,
  compile: (img, zone, c, tree) => compilePrecip(img, c.mask, c.inZone, zone, c.px, c.pal, c.palette, c.palDown, tree),
  render: (img, z, c, s, t, out) => renderPrecip(img, z, s, c.mask, c.inZone, c.bbox, t, out, effectLag(img, z, c), c),
};
