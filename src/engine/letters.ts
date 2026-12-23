import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { A, TAU, colorDist, cycles, luma } from "./util";
import type { CompiledZone } from "./compile";
import { paste, scratch, scol, sdx, sdy, waveField } from "./wave";
import { plug, type Place } from "./sockets";

/**
 * Text wave: the letters of a title or a button label bob one after another.
 *
 * Letters are found on their own. The background is made of the colours on
 * the painted area's border that are common there or in the whole area
 * (transparency always counts), plus colours very close to those (its
 * shading): on a button, its face, highlight stripes and gradient.
 * Letters joined by an outline or drop shadow running under them all are
 * cut apart: the shapes without the darkest colour are the letters, and each
 * outline pixel goes with the nearest one. Everything else is a letter, with its outline and drop
 * shadow, one per connected shape. A small shape over a bigger one (the dot
 * of an i, an accent) goes with it. Letters are ordered left to right.
 *
 * A letter rises whole pixels and the background closes in behind it, so it
 * stays crisp: no letter is ever stretched or blurred.
 */
export interface Letters {
  count: number;
  /** Per letter: its pixels (image indices), in a flat list with ranges. */
  pixels: Int32Array;
  ranges: Int32Array;
  /** What shows where a letter has moved away, per pixel in `pixels`. */
  fill: Uint32Array;
}

export function compileLetters(img: PixelImage, mask: Int32Array, inZone: Uint8Array): Letters {
  const { w, h, data } = img;
  const n = w * h;
  // Background colours: anything making up a good share of the area's border.
  const border = new Map<number, number>();
  let borderN = 0;
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    const open = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
      !inZone[p - 1] || !inZone[p + 1] || !inZone[p - w] || !inZone[p + w];
    if (!open) continue;
    border.set(data[p], (border.get(data[p]) ?? 0) + 1);
    borderN++;
  }
  const area = new Map<number, number>();
  for (const p of mask) area.set(data[p], (area.get(data[p]) ?? 0) + 1);
  let common = 0, most = -1;
  for (const [c, k] of border) if (k > most) { most = k; common = c; }
  // A colour on the border that is common there, or common in the whole
  // area (a button's face, even when a highlight stripe lines the border).
  const bg = new Set<number>([common]);
  for (const [c, k] of border) if (k >= borderN * 0.15 || (area.get(c) ?? 0) >= mask.length * 0.15) bg.add(c);
  // Shading of the background (a lighter band, a gradient) is background
  // too: any colour very close to one already in, step by step. Letters
  // stand out from what they're on, so they stay letters.
  for (let grew = true; grew;) {
    grew = false;
    for (const c of area.keys()) {
      if (bg.has(c) || A(c) === 0) continue;
      for (const b of bg) if (A(b) > 0 && colorDist(c, b) < 24) { bg.add(c); grew = true; break; }
    }
  }
  const isBg = (c: number) => A(c) === 0 || bg.has(c);

  // Shapes: 8-connected runs of letter pixels.
  const components = (pixels: number[], keep: (p: number) => boolean) => {
    const at = new Map<number, number>();
    const out: number[][] = [];
    for (const start of pixels) {
      if (at.has(start) || !keep(start)) continue;
      const list = [start];
      at.set(start, out.length);
      for (let k = 0; k < list.length; k++) {
        const p = list[k];
        const x = p % w, y = (p - x) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const q = Y * w + X;
          if (inZone[q] && !at.has(q) && keep(q)) { at.set(q, out.length); list.push(q); }
        }
      }
      out.push(list);
    }
    return out;
  };
  const shapes: number[][] = [];
  for (const shape of components(Array.from(mask), (p) => !isBg(data[p]))) {
    // Letters joined by an outline or a drop shadow running under them all:
    // find the letters without the shape's darkest colour, then give every
    // outline pixel to the nearest one.
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    let dark = -1, darkL = Infinity;
    for (const p of shape) {
      const x = p % w, y = (p - x) / w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      const l = luma(data[p]);
      if (l < darkL) { darkL = l; dark = data[p]; }
    }
    const inShape = new Set(shape);
    const cores = x1 - x0 + 1 > 1.6 * (y1 - y0 + 1)
      ? components(shape, (p) => inShape.has(p) && data[p] !== dark).filter((c) => c.length >= 3)
      : [];
    if (cores.length < 2) { shapes.push(shape); continue; }
    const own = new Map<number, number>();
    let queue: number[] = [];
    cores.forEach((c, k) => { for (const p of c) { own.set(p, k); queue.push(p); } });
    while (queue.length) {
      const next: number[] = [];
      for (const p of queue) {
        const x = p % w, y = (p - x) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const q = (y + dy) * w + x + dx;
          if (x + dx < 0 || x + dx >= w || !inShape.has(q) || own.has(q)) continue;
          own.set(q, own.get(p)!);
          next.push(q);
        }
      }
      queue = next;
    }
    const split: number[][] = cores.map(() => []);
    for (const p of shape) split[own.get(p) ?? 0].push(p);
    shapes.push(...split);
  }
  const box = shapes.map((s) => {
    let x0 = w, x1 = -1;
    for (const p of s) { const x = p % w; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    return { x0, x1 };
  });
  // A small shape goes with the bigger one it sits over.
  const owner = shapes.map((_, i) => i);
  for (let i = 0; i < shapes.length; i++) {
    let best = -1;
    for (let j = 0; j < shapes.length; j++) {
      if (j === i || shapes[j].length < shapes[i].length * 3) continue;
      const overlap = Math.min(box[i].x1, box[j].x1) - Math.max(box[i].x0, box[j].x0) + 1;
      if (overlap * 2 >= box[i].x1 - box[i].x0 + 1 && (best < 0 || shapes[j].length > shapes[best].length)) best = j;
    }
    if (best >= 0) owner[i] = best;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < shapes.length; i++) {
    let o = i;
    while (owner[o] !== o) o = owner[o];
    if (!groups.has(o)) groups.set(o, []);
    groups.get(o)!.push(...shapes[i]);
  }
  const letters = [...groups.entries()].sort((a, b) => box[a[0]].x0 - box[b[0]].x0).map(([, px]) => px);

  // Fill: the colour of the nearest background pixel in the area.
  const near = new Uint32Array(n);
  const seen = new Uint8Array(n);
  let queue: number[] = [];
  for (const p of mask) if (isBg(data[p])) { near[p] = A(data[p]) === 0 ? 0 : data[p]; seen[p] = 1; queue.push(p); }
  while (queue.length) {
    const next: number[] = [];
    for (const p of queue) {
      const x = p % w, y = (p - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X;
        if (seen[q] || !inZone[q]) continue;
        seen[q] = 1;
        near[q] = near[p];
        next.push(q);
      }
    }
    queue = next;
  }

  const total = letters.reduce((a, l) => a + l.length, 0);
  const pixels = new Int32Array(total);
  const fill = new Uint32Array(total);
  const ranges = new Int32Array(letters.length + 1);
  let o = 0;
  letters.forEach((l, k) => {
    ranges[k] = o;
    for (const p of l) { pixels[o] = p; fill[o] = near[p]; o++; }
  });
  ranges[letters.length] = o;
  return { count: letters.length, pixels, ranges, fill };
}

/**
 * How far up (whole pixels) letter `k` of `n` is at phase `ph`. Wave: `lag`
 * (in cycles) is how much later the motion reaches a slice of the letter,
 * `env` how much of it the slice gets.
 */
export function letterRise(z: Zone, k: number, n: number, ph: number, lag = 0, env = 1, rise?: ((u: number) => number) | null) {
  const def = getBehaviour("letters");
  const P = (id: string) => param(z.params, def, id);
  const height = P("strength") * env;
  const i = P("order") === 1 ? n - 1 - k : k;
  const cyc = cycles(P("speed"));
  if (P("motion") === 0) {
    // Wave: every letter rises and falls, each a little after the one before.
    const u = cyc * ph + P("delay") - i * P("spread") - lag;
    return Math.round(height * (rise ? Math.max(0, rise(u)) : 0.5 - 0.5 * Math.cos(TAU * u)));
  }
  // Hop: a bump runs along the letters once per cycle, then rests.
  const pause = Math.min(0.95, Math.max(0, P("pause")));
  let t = cyc * ph + P("delay") - lag;
  t -= Math.floor(t);
  if (t >= 1 - pause) return 0;
  const width = 1 + P("spread") * 6;
  const at = (t / (1 - pause)) * (n + 2 * width) - width;
  if (rise) {
    // The drawn rise, played while the bump passes this letter.
    const u = (at - i + width) / (2 * width);
    return u <= 0 || u >= 1 ? 0 : Math.round(height * Math.max(0, rise(u)));
  }
  const bump = Math.max(0, 1 - Math.abs(at - i) / width);
  return Math.round(height * Math.sin((bump * Math.PI) / 2));
}

export function renderLetters(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  const L = c.letters!;
  const { w, h, data } = img;
  const wave = waveField(img, z, c, ph);
  // Rise socket (sockets.ts): how a letter rises and falls, drawn by hand.
  const drawn = plug(z, "@shape", img, c, 1 / cycles(param(z.params, getBehaviour("letters"), "speed")));
  const pl: Place = { x: 0, y: 0, r: 0, p: -1 };
  const riseOf = (k: number) => {
    if (!drawn) return null;
    pl.x = (c.bbox.x0 + c.bbox.x1) / 2; pl.y = (c.bbox.y0 + c.bbox.y1) / 2; pl.r = c.pieceRand[(k + 1) * 3] ?? 0.5;
    return (u: number) => drawn(u, pl);
  };
  if (wave) {
    // Wave: each letter is cut into slices that rise one after another, so
    // the hop rolls through the letter. The background closes in behind all
    // letters, then every letter is pasted back slice by slice; openings
    // between slices are closed with the letter's own colours.
    for (let i = 0; i < L.pixels.length; i++) out[L.pixels[i]] = L.fill[i];
    scratch(c.px.length);
    for (let i = 0; i < c.px.length; i++) {
      const k = c.piece[i] - 1;
      const cell = wave.cell[i];
      sdx[i] = 0;
      sdy[i] = k < 0 ? 0 : -letterRise(z, k, L.count, ph, wave.lag[cell], wave.env[cell], riseOf(k));
      scol[i] = k < 0 ? out[c.px[i]] : data[c.px[i]];
    }
    paste(img, c, out, null);
    return;
  }
  const rise = Array.from({ length: L.count }, (_, k) => letterRise(z, k, L.count, ph, 0, 1, riseOf(k)));
  // Close up behind the letters that move, then draw them in their place.
  for (let k = 0; k < L.count; k++) {
    if (!rise[k]) continue;
    for (let i = L.ranges[k]; i < L.ranges[k + 1]; i++) out[L.pixels[i]] = L.fill[i];
  }
  for (let k = 0; k < L.count; k++) {
    const dy = rise[k];
    if (!dy) continue;
    for (let i = L.ranges[k]; i < L.ranges[k + 1]; i++) {
      const p = L.pixels[i];
      const x = p % w, y = (p - x) / w - dy;
      if (y < 0 || y >= h) continue;
      const c = data[p];
      if (A(c) === 0) continue;
      out[y * w + x] = c;
    }
  }
}
