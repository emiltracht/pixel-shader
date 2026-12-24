import type { PixelImage } from "./types";
import { A, B, G, R } from "./util";

/**
 * Which way each pixel of the art faces, worked out from the art alone, so
 * the light behaviours can light it from any side.
 *
 * Ported from Sprite Normals by Hugo Duprez (MIT, see
 * licenses/spritefusion-sprite-normals.txt):
 * https://github.com/Hugo-Dz/spritefusion-sprite-normals
 *
 * Every separate island of the art (8-connected) gets a height field:
 * - Roundness: the distance to the island's edge, compressed so the middle
 *   doesn't tower, then softened. Every island bulges like a pillow.
 * - Detail: the art's painted shading (Oklab lightness), smoothed. Light
 *   pixels read as raised.
 * The slopes of both are kept apart (a Sobel filter is linear), so the
 * Roundness and Detail sliders mix them per frame without compiling again.
 */
export interface Normals {
  /** Per image pixel: the slope of the roundness and of the detail height, x and y (y down). 0 off the art. */
  sx: Float32Array;
  sy: Float32Array;
  dx: Float32Array;
  dy: Float32Array;
}

const SHAPE_RADIUS = 4;
const SHAPE_STRENGTH = 1.15;
const SHAPE_SOFTNESS = 1.15;
const DETAIL_STRENGTH = 6;
const DETAIL_SCALE = 0.6;
/** Upstream's normal strength, applied to both slopes. */
export const NORMAL_STRENGTH = 1.5;
const PAD = Math.ceil(3 * Math.max(SHAPE_SOFTNESS, DETAIL_SCALE * 2)) + 3;

export function computeNormals(img: PixelImage, px: Int32Array): Normals {
  const { w, h, data } = img;
  const n = w * h;
  const out: Normals = { sx: new Float32Array(n), sy: new Float32Array(n), dx: new Float32Array(n), dy: new Float32Array(n) };
  const inside = new Uint8Array(n);
  for (const p of px) if (A(data[p]) > 7) inside[p] = 1;
  const seen = new Uint8Array(n);
  for (const start of px) {
    if (!inside[start] || seen[start]) continue;
    // One island: diagonal strokes stay connected.
    const island = [start];
    seen[start] = 1;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (let k = 0; k < island.length; k++) {
      const p = island[k];
      const x = p % w, y = (p - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (inside[q] && !seen[q]) { seen[q] = 1; island.push(q); }
      }
    }
    relief(data, w, island, x0, y0, x1 - x0 + 1, y1 - y0 + 1, out);
  }
  return out;
}

function relief(data: Uint32Array, imgW: number, island: number[], ox: number, oy: number, iw: number, ih: number, out: Normals) {
  const W = iw + 2 * PAD, H = ih + 2 * PAD;
  const mask = new Uint8Array(W * H);
  const opacity = new Float32Array(W * H);
  const light = new Float32Array(W * H);
  const at = (p: number) => (Math.floor(p / imgW) - oy + PAD) * W + (p % imgW) - ox + PAD;
  let low = 1, high = 0;
  const lightnessOf = new Map<number, number>();
  for (const p of island) {
    const i = at(p);
    mask[i] = 1;
    opacity[i] = A(data[p]) / 255;
    const c = data[p];
    let v = lightnessOf.get(c);
    if (v === undefined) { v = lightness(c); lightnessOf.set(c, v); }
    light[i] = v;
    if (v < low) low = v;
    if (v > high) high = v;
  }
  // A constant height offset has no slope; centring avoids noise on flat art.
  for (let i = 0; i < light.length; i++) if (mask[i]) light[i] -= (low + high) / 2;
  const shape = edt(mask, W, H);
  for (let i = 0; i < shape.length; i++) {
    const inset = Math.max(0, shape[i] - 0.5);
    shape[i] = SHAPE_STRENGTH * SHAPE_RADIUS * Math.log1p(inset / SHAPE_RADIUS);
  }
  const round = gaussian(shape, W, H, SHAPE_SOFTNESS);
  const fine = maskedGaussian(light, opacity, W, H, DETAIL_SCALE);
  const broad = maskedGaussian(light, opacity, W, H, DETAIL_SCALE * 2);
  const detail = new Float32Array(W * H);
  for (let i = 0; i < detail.length; i++) detail[i] = DETAIL_STRENGTH * (0.7 * fine[i] + 0.3 * broad[i]);
  for (const p of island) {
    const i = at(p);
    // Padding keeps every pixel's 3×3 neighbourhood inside the field.
    [out.sx[p], out.sy[p]] = sobel(round, W, i);
    [out.dx[p], out.dy[p]] = sobel(detail, W, i);
  }
}

// ---- colour ----------------------------------------------------------------

const LINEAR = Float32Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Oklab lightness, 0..1. */
export function lightness(c: number) {
  return oklab(c)[0];
}

/** Oklab [L, a, b]. */
export function oklab(c: number): [number, number, number] {
  const r = LINEAR[R(c)], g = LINEAR[G(c)], b = LINEAR[B(c)];
  const l = Math.cbrt(0.41222146 * r + 0.53633255 * g + 0.051445995 * b);
  const m = Math.cbrt(0.2119035 * r + 0.6806995 * g + 0.10739696 * b);
  const s = Math.cbrt(0.08830246 * r + 0.28171885 * g + 0.6299787 * b);
  return [
    0.21045426 * l + 0.7936178 * m - 0.004072047 * s,
    1.9779985 * l - 2.4285922 * m + 0.4505937 * s,
    0.025904037 * l + 0.78277177 * m - 0.80867577 * s,
  ];
}

/** Oklab [L, a, b] back to an opaque packed colour, clamped to sRGB. */
export function fromOklab(L: number, a: number, b: number) {
  const l = (L + 0.39633778 * a + 0.21580376 * b) ** 3;
  const m = (L - 0.105561346 * a - 0.06385417 * b) ** 3;
  const s = (L - 0.08948418 * a - 1.2914855 * b) ** 3;
  const enc = (v: number) => {
    v = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(255 * v);
  };
  const r = enc(4.0767417 * l - 3.3077116 * m + 0.23096994 * s);
  const g = enc(-1.268438 * l + 2.6097574 * m - 0.34131938 * s);
  const bl = enc(-0.0041960863 * l - 0.7034186 * m + 1.7076147 * s);
  return ((255 << 24) | (bl << 16) | (g << 8) | r) >>> 0;
}

// ---- fields ----------------------------------------------------------------

/** Exact Euclidean distance from each mask pixel to the nearest pixel outside it (separable lower envelopes of parabolas). */
function edt(mask: Uint8Array, w: number, h: number) {
  const out = new Float32Array(w * h);
  const src = new Float64Array(Math.max(w, h));
  const dst = new Float64Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) src[x] = mask[y * w + x] ? Infinity : 0;
    squaredLine(src, dst, w);
    for (let x = 0; x < w; x++) out[y * w + x] = dst[x];
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) src[y] = out[y * w + x];
    squaredLine(src, dst, h);
    for (let y = 0; y < h; y++) out[y * w + x] = Math.sqrt(dst[y]);
  }
  return out;
}

function squaredLine(src: Float64Array, dst: Float64Array, len: number) {
  const sites: number[] = [];
  const starts: number[] = [];
  for (let q = 0; q < len; q++) {
    const height = src[q];
    if (!Number.isFinite(height)) continue;
    let cross = -Infinity;
    while (sites.length) {
      const p = sites[sites.length - 1];
      cross = (height + q * q - src[p] - p * p) / (2 * (q - p));
      if (cross > starts[starts.length - 1]) break;
      sites.pop();
      starts.pop();
    }
    if (!sites.length) cross = -Infinity;
    sites.push(q);
    starts.push(cross);
  }
  if (!sites.length) {
    dst.fill(Infinity, 0, len);
    return;
  }
  let k = 0;
  for (let q = 0; q < len; q++) {
    while (k + 1 < starts.length && starts[k + 1] < q) k++;
    const d = q - sites[k];
    dst[q] = d * d + src[sites[k]];
  }
}

const kernels = new Map<number, number[]>();
function gaussianKernel(sigma: number, r: number) {
  let kernel = kernels.get(sigma);
  if (kernel) return kernel;
  kernel = [];
  for (let i = -r; i <= r; i++) kernel.push(Math.exp(-0.5 * (i / sigma) ** 2));
  const total = kernel.reduce((a, b) => a + b, 0);
  for (let i = 0; i < kernel.length; i++) kernel[i] /= total;
  kernels.set(sigma, kernel);
  return kernel;
}

/** Separable Gaussian, zero outside the field. */
function gaussian(src: Float32Array, w: number, h: number, sigma: number) {
  if (sigma < 0.05) return Float32Array.from(src);
  const r = Math.ceil(sigma * 3);
  const kernel = gaussianKernel(sigma, r);
  // The taps that fall inside the picture, in the same order (so the sums are too).
  const across = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const at = row + x, k0 = Math.max(-r, -x), k1 = Math.min(r, w - 1 - x);
      let v = 0;
      for (let k = k0; k <= k1; k++) v += src[at + k] * kernel[k + r];
      across[at] = v;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const k0 = Math.max(-r, -y), k1 = Math.min(r, h - 1 - y);
    for (let x = 0; x < w; x++) {
      let v = 0, q = (y + k0) * w + x;
      for (let k = k0; k <= k1; k++) {
        v += across[q] * kernel[k + r];
        q += w;
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Opacity-weighted Gaussian: hidden pixels never contribute. */
function maskedGaussian(src: Float32Array, weight: Float32Array, w: number, h: number, sigma: number) {
  const weighted = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) weighted[i] = src[i] * weight[i];
  const num = gaussian(weighted, w, h, sigma);
  const den = gaussian(weight, w, h, sigma);
  for (let i = 0; i < num.length; i++) num[i] /= Math.max(den[i], 1e-8);
  return num;
}

/** Normalised Sobel at a pixel away from the border: x grows rightward, y downward. */
function sobel(f: Float32Array, w: number, i: number): [number, number] {
  const up = i - w, dn = i + w;
  const dx = (f[up + 1] + 2 * f[i + 1] + f[dn + 1] - f[up - 1] - 2 * f[i - 1] - f[dn - 1]) * 0.125;
  const dy = (f[dn - 1] + 2 * f[dn] + f[dn + 1] - f[up - 1] - 2 * f[up] - f[up + 1]) * 0.125;
  return [dx, dy];
}
