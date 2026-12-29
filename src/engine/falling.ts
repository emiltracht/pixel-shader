import type { CompiledZone } from "./compile";
import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { A, B, G as Gc, R, TAU, blend, pack, clamp, colorDist, cycles, darkerShade, hash, hexToPacked, loopScale, luma, pickedShapes, slotColour, SPEED_REF, snap } from "./util";
import { amountGate } from "./sockets";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Falling leaves: leaves let go of a tree and tumble down through the
 * painted area, as an overlay.
 *
 * Paint over the tree's crown and the air below it. Leaves start on the
 * tree's own pixels (anything in the area that isn't its background: the
 * colour that makes up most of the area's border, and its shading) in that
 * pixel's colour, so a leaf comes off the crown without popping in. Its
 * underside is the next darker colour of the art. "Blown in" brings them in
 * from outside the area instead, from the side the wind comes from, for a
 * crown out of frame. "Painted tree" lets go only from the pixels painted
 * as the tree inside the area, for a crown the colours don't pick out.
 *
 * Leaves are blobs drawn at one of ANGLES turns. They sweep down a slope
 * from the tree in up to three depth layers: in front bigger and faster,
 * behind smaller, slower and paler. On the way they swing side to side
 * (lifting a little at the end of each swing), spin, flip edge-on, rush and
 * lift in gusts, and some loop once. A leaf is only drawn inside the painted
 * area, so it vanishes where it reaches the area's edge (the ground, say).
 *
 * Every leaf repeats once per base cycle (about 4 s), several at once on the
 * same track when a fall takes longer than that, so the loop is seamless and
 * a longer loop shows the same leaves at the same moments. Slow leaves would
 * then line up, a few tracks full of copies, so each one is only in sight for
 * a STRETCH of its way, coming near and going off again in the air, and more
 * tracks fill the area.
 */
/** The 8 directions, by math angle: 0° right, 45° up-right, … */
const DIRS = [[1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1]] as const;

export interface Falling {
  /** Image pixels a leaf can let go from. */
  spots: Int32Array;
  /** Per spot: the leaf's colour and its underside (the next darker art colour). */
  main: Uint32Array;
  shade: Uint32Array;
  /** Any art colour in the area → its next darker one (for a picked colour). */
  darker: Map<number, number>;
  /** Per spot: the directions (bits, see DIRS) with open air close by. */
  dirs: Uint8Array;
  /** Spots open toward each of the 8 directions, and their average row (filled as needed). */
  byDir: Map<number, { list: Int32Array; meanY: number }>;
  /** The tree's darkest colour, and its next darker one (Colours: Dark). */
  dark: number;
  darkShade: number;
}

export function compileFalling(
  img: PixelImage, mask: Int32Array, inZone: Uint8Array, px: Int32Array,
  pal: Uint16Array, palette: Uint32Array, palDown: Uint16Array, palUp: Uint16Array, lumRank: Float32Array,
  /** Painted tree: 1 on the pixels painted as the tree (instead of finding it by colour). */
  tree: Uint8Array | null = null,
): Falling {
  const { w, h, data } = img;
  const darker = new Map<number, number>();
  for (let k = 0; k < palette.length; k++) {
    const dn = palDown[k] !== k ? palDown[k] : palUp[k];
    darker.set(palette[k], palette[dn]);
  }
  // Background: the colours a good share of the area's border is made of
  // (the sky, the ground), plus their shading (colours close to them, step by
  // step: a sky gradient).
  const border = new Map<number, number>();
  let borderN = 0;
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    const open = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
      !inZone[p - 1] || !inZone[p + 1] || !inZone[p - w] || !inZone[p + w];
    if (open && A(data[p])) { border.set(data[p], (border.get(data[p]) ?? 0) + 1); borderN++; }
  }
  const bg = new Set<number>();
  let most = 0, common = 0;
  for (const [c, k] of border) if (k > most) { most = k; common = c; }
  if (most) bg.add(common);
  for (const [c, k] of border) if (k >= borderN * 0.15) bg.add(c);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of palette) {
      if (bg.has(c)) continue;
      for (const b of bg) if (colorDist(c, b) < 24) { bg.add(c); grew = true; break; }
    }
  }
  // The foliage: of what's left, the biggest family of related colours (and
  // any other nearly as big: an autumn crown in green and orange). A trunk
  // or a lantern in the tree is a smaller family and stays put.
  const count = new Map<number, number>();
  for (let i = 0; i < px.length; i++) {
    const c = data[px[i]];
    if (!bg.has(c)) count.set(c, (count.get(c) ?? 0) + 1);
  }
  const cols = [...count.keys()];
  const root = cols.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  // (Noisy art with thousands of colours: every colour is one family.)
  if (cols.length > 400) root.fill(0);
  else for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) {
    if (colorDist(cols[i], cols[j]) < 40) root[find(i)] = find(j);
  }
  const size = new Map<number, number>();
  cols.forEach((c, i) => size.set(find(i), (size.get(find(i)) ?? 0) + count.get(c)!));
  const biggest = Math.max(0, ...size.values());
  const leafy = new Set(cols.filter((_, i) => size.get(find(i))! >= biggest * 0.3));
  // The tree: its leafy colours, without the darkest outline, at the edge of
  // the crown: for each of the 8 directions, whether there's open air a
  // little that way. Leaves let go on the side they travel toward; one from
  // deep inside would drift hidden in front of the crown, looking like nothing.
  const leafAt = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inZone[y * w + x] === 1 &&
    (tree ? tree[y * w + x] === 1 : leafy.has(data[y * w + x]));
  const open = (p: number) => {
    const x = p % w, y = (p - x) / w;
    let dirs = 0;
    for (let k = 0; k < 8; k++) {
      const [dx, dy] = DIRS[k];
      for (let d = 1; d <= 4; d++) {
        const X = x + dx * d, Y = y + dy * d;
        if (X >= 0 && Y >= 0 && X < w && Y < h && inZone[Y * w + X] && !leafAt(X, Y)) { dirs |= 1 << k; break; }
      }
    }
    return dirs;
  };
  // Nothing lets go near the bottom of the area: that's where leaves land
  // (and grass is green too).
  let top = h, bottom = -1;
  for (const p of mask) { const y = Math.floor(p / w); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  const lowest = top + (bottom - top) * 0.7;
  const pick = (all: boolean) => {
    const out: number[] = [];
    for (let i = 0; i < px.length; i++) {
      if (lumRank[i] >= 0.12 && (all || (leafy.has(data[px[i]]) && px[i] / w < lowest && open(px[i])))) out.push(i);
    }
    return out;
  };
  let chosen: number[] = [];
  if (tree) {
    // Painted tree: the art painted as the tree, without its darkest outline
    // (unless that's all there is).
    for (let i = 0; i < px.length; i++) if (tree[px[i]] && lumRank[i] >= 0.12) chosen.push(i);
    if (!chosen.length) for (let i = 0; i < px.length; i++) if (tree[px[i]]) chosen.push(i);
  } else {
    chosen = pick(false);
    // Painted over the crown alone: its own colours line the border and may
    // all count as background, so then the whole crown counts.
    if (chosen.length < 8) chosen = pick(true);
  }
  const spots = new Int32Array(chosen.length);
  const dirs = new Uint8Array(chosen.length);
  const main = new Uint32Array(chosen.length);
  const shade = new Uint32Array(chosen.length);
  chosen.forEach((i, k) => {
    spots[k] = px[i];
    dirs[k] = open(px[i]) || 0xff;
    main[k] = palette[pal[i]];
    shade[k] = darker.get(main[k]) ?? main[k];
  });
  // Dark: the deepest colour of the foliage (its outline, the shadows).
  let dark = 0;
  for (const c of leafy.size ? leafy : count.keys()) if (!dark || luma(c) < luma(dark)) dark = c;
  if (!dark && main.length) dark = main[0];
  return { spots, dirs, byDir: new Map(), main, shade, darker, dark, darkShade: darker.get(dark) ?? dark };
}

/** A colour moved toward its own grey by `k` (0..1): back leaves look paler. */
function paler(c: number, k: number) {
  if (k <= 0) return c;
  const l = luma(c);
  const mix = (v: number) => Math.round(v + (l - v) * k);
  return pack(mix(R(c)), mix(Gc(c)), mix(B(c)), A(c));
}

/** How much of its pace along the way a leaf loses while it loops, on average (twice that at the top). */
const LOOP_SLOW = 0.45;

/** The longest a leaf is in sight, in cycles, when its whole way takes longer. */
const STRETCH = 2;

/** Rotations a leaf is drawn at, like hand-drawn turns of one sprite. */
const ANGLES = 16;

export function renderFalling(
  img: PixelImage, z: Zone, f: Falling, inZone: Uint8Array,
  bbox: { x0: number; y0: number; x1: number; y1: number }, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later leaves let go there. */
  lag: Float32Array | null = null,
  /** The zone, for an Amount that reads where things are (Gradient, Brightness…). */
  c: CompiledZone | null = null,
) {
  const def = getBehaviour("falling");
  const P = (id: string) => param(z.params, def, id);
  const { w, h } = img;
  const { x0, y0, x1, y1 } = bbox;
  const above = P("source") === 1 || f.spots.length === 0;
  const colours = f.spots.length === 0 ? 1 : P("colours");
  // Picked: one colour, or each leaf one of a few.
  const pickedMain = [hexToPacked(z.color)];
  for (const slot of ["c2", "c3", "c4"]) {
    const c = slotColour(z, slot);
    if (c !== null) pickedMain.push(c);
  }
  const shaded = P("shaded") === 1;
  const pickedShade = pickedMain.map((c) => (shaded ? darkerShade(c) : f.darker.get(c) ?? c));
  const stamps = P("shape") === 3 ? pickedShapes(z) : [];
  const kind = P("shape");
  const v = Math.max(0.5, P("fall"));
  const vari = P("variation");
  const flutter = P("flutter");
  const tumble = P("tumble");
  const loopShare = P("loops");
  const loopSize = P("loopSize");
  const depth = P("depth");
  const seeThrough = P("seeThrough");
  const leafSize = Math.max(1, P("leafSize"));
  const width = P("width");
  const gust = P("gusts");
  const waveAmt = lag ? Math.min(1, P("wave")) : 0;

  // The direction leaves travel in: down a slope, or up and away in a
  // strong wind.
  const rad = (P("direction") * Math.PI) / 180;
  const ux = Math.cos(rad), uy = -Math.sin(rad);
  // How far from (x, y) along it (or back against it) until past the area's
  // box with `m` to spare.
  const exit = (x: number, y: number, m: number, sign = 1) => {
    const dx = ux * sign, dy = uy * sign;
    const tx = dx > 1e-6 ? (x1 + m - x) / dx : dx < -1e-6 ? (x - x0 + m) / -dx : Infinity;
    const ty = dy > 1e-6 ? (y1 + m - y) / dy : dy < -1e-6 ? (y - y0 + m) / -dy : Infinity;
    return Math.max(0, Math.min(tx, ty));
  };
  // Gusts speed them up and slow them down (never to a stop), and lift
  // them a little as they rush along.
  const ga = 0.7 * gust;
  const lift = 0.4 * Math.abs(ux);

  // Time in seconds. Each leaf repeats every T (whole cycles per loop), and
  // gusts come once per T, the same as Leaves' gusts.
  const loop = loopScale() * SPEED_REF;
  const k = cycles(1);
  const T = loop / k;
  const t = ph * loop;
  // Wind travelled from time 0, gusts included, and the gusts' share of it.
  const gustPart = (s: number) => -(ga * T / TAU) * Math.cos((TAU * s) / T);
  const G = (s: number) => s + gustPart(s);

  // Spots on the side of the crown the leaves travel toward (all, if none).
  const dir = ((Math.round(P("direction") / 45) % 8) + 8) % 8;
  let side = f.byDir.get(dir);
  if (!side) {
    const near = (1 << dir) | (1 << ((dir + 1) % 8)) | (1 << ((dir + 7) % 8));
    let list: number[] = [];
    for (let k = 0; k < f.spots.length; k++) if (f.dirs[k] & (1 << dir)) list.push(k);
    if (list.length < 8) list = [];
    if (!list.length) for (let k = 0; k < f.spots.length; k++) if (f.dirs[k] & near) list.push(k);
    if (list.length < 8) list = Array.from(f.spots, (_, k) => k);
    let meanY = 0;
    for (const k of list) meanY += Math.floor(f.spots[k] / w) / list.length;
    side = { list: Int32Array.from(list), meanY };
    f.byDir.set(dir, side);
  }

  // How long a typical leaf is in sight: from where leaves let go (or come
  // in) until they leave the area.
  // (Measured from the tree's own spots: a tree at one side of a wide area
  // keeps its leaves in sight longer than one in the middle.)
  let reachMean = 0;
  if (above) reachMean = 0.6 * Math.min(Math.abs((x1 - x0 + 1) / ux), Math.abs((y1 - y0 + 1) / uy));
  else {
    const n = Math.min(64, side.list.length);
    for (let j = 0; j < n; j++) {
      const p = f.spots[side.list[Math.floor((j * side.list.length) / n)]];
      reachMean += exit(p % w, Math.floor(p / w), 4) / n;
    }
  }
  // Leaves further back are slower, so they stay in sight longer.
  const meanSpeed = depth > 0 ? 0.3 * (1 + 0.3 * depth) + 0.35 * (1 - 0.1 * depth) + 0.35 * (1 - 0.5 * depth) : 1;
  const typical = Math.max(0.5, reachMean / (v * meanSpeed));
  // Slow leaves get a stretch of their way each, half of it at least on the
  // way (so a little shorter on average), and as many more tracks as keeps the
  // same number in sight.
  let way = reachMean;
  if (above) {
    way = 0;
    for (let j = 0; j < 32; j++) {
      const x = x0 + hash(j, 1) * (x1 - x0), y = y0 + hash(j, 2) * (y1 - y0);
      way += (exit(x, y, leafSize + flutter, -1) + exit(x, y, leafSize + flutter)) / 32;
    }
  }
  const life = STRETCH * T, whole = way / (v * meanSpeed), cut = whole > life;
  const more = cut ? whole / (life * (1 - life / (4 * whole))) : 1;
  const tracks = clamp(Math.round(((Math.max(1, Math.round(P("count"))) * T) / typical) * more), 1, 4000);
  // How many are in front and in the middle: further back they'd be in sight for longer.
  const share = [0.3, 0.35, 0.35].map((s, l) => (cut ? s / ((1 + 0.3 * depth) * (1 - l / 2) + ((1 - 0.5 * depth) * l) / 2) : s));
  const all = share[0] + share[1] + share[2];
  const front = share[0] / all, middle = front + share[1] / all;

  const plot = (px: number, py: number, col: number, alpha: number) => {
    if (px < 0 || py < 0 || px >= w || py >= h) return;
    const p = py * w + px;
    if (!inZone[p]) return;
    out[p] = alpha >= 1 ? col : blend(out[p], col, alpha);
  };

  // Amount socket (sockets.ts): how many let go at each moment of the loop.
  const gate = amountGate(z, img, c);
  // Back to front: the far layer first, so the near leaves pass in front.
  for (let layer = 2; layer >= 0; layer--) for (let i = 0; i < tracks; i++) {
    const r = (j: number) => hash(i, z.seed, j);
    const mine = depth <= 0 ? 0 : r(3) < front ? 0 : r(3) < middle ? 1 : 2;
    if (mine !== layer) continue;
    // 0 = front, 1 = the back-most layer: bigger and faster in front,
    // smaller, slower and paler behind.
    const back = layer / 2;
    const sizeK = (1 + 0.25 * depth) * (1 - back) + (1 - 0.5 * depth) * back;
    const speedK = (1 + 0.3 * depth) * (1 - back) + (1 - 0.5 * depth) * back;
    const pale = back * depth * 0.75;
    const speed = v * (1 + vari * (r(2) - 0.5) * 0.8) * speedK;
    // Length and thickness: some leaves smaller.
    const stamp = stamps.length ? stamps[Math.floor(r(18) * stamps.length)] : null;
    const len = stamp ? Math.max(stamp.w, stamp.h) : Math.max(1, leafSize * (1 - vari * 0.45 * r(4)) * sizeK);
    const thick = kind === 2 ? len : Math.max(1, len * (kind === 1 ? Math.min(1, width * 1.7) : width));
    const amp = flutter * (1 - vari * 0.5 + vari * r(5)) * sizeK;
    const swing = 0.45 + 0.35 * r(6);
    // Tumbling: turning in the picture, and flipping over edge-on.
    const spin = tumble * (1 + 2 * r(12)) * (r(13) < 0.5 ? -1 : 1);
    const flip = tumble * (1.5 + 3 * r(14));
    const angle0 = r(15) * Math.PI;
    const loops = r(7) < loopShare;
    const R = loopSize * (0.7 + 0.6 * r(8)) * sizeK;
    const ds = loops ? 1.1 + 0.1 * R : 0;
    // Where it lets go: a spot on the tree, or (blown in) a point in the
    // area moved back against the direction until it's outside.
    let sx: number, sy: number, spot = -1;
    if (above) {
      const rx = x0 + r(1) * (x1 - x0), ry = y0 + r(16) * (y1 - y0);
      const upwind = exit(rx, ry, len + amp + 2, -1);
      sx = Math.round(rx - ux * upwind);
      sy = Math.round(ry - uy * upwind);
      if (f.spots.length) spot = Math.floor(r(11) * f.spots.length);
    } else {
      spot = side.list[Math.floor(r(1) * side.list.length)];
      sx = f.spots[spot] % w;
      sy = Math.floor(f.spots[spot] / w);
    }
    // How long until it's surely out of the area.
    const need = exit(sx, sy, 4 + amp + len + (loops ? 2 * R : 0) + lift * speed * ga * T / TAU * 2);
    const D = need / (speed * (1 - ga)) + LOOP_SLOW * ds;
    const aS = loops ? (0.15 + 0.5 * r(9)) * Math.max(0, D - ds) : 0;
    const one = Math.floor(r(19) * pickedMain.length);
    const main = paler(colours === 1 ? pickedMain[one] : colours === 2 ? f.dark : f.main[spot], pale);
    const shade = paler(colours === 1 ? pickedShade[one] : colours === 2 ? f.darkShade : f.shade[spot], pale);
    const alpha = 1 - back * seeThrough * 0.8;
    // The part of its way it's in sight for: from the start, to the end, or in between.
    const trip = need / speed + LOOP_SLOW * ds;
    const from = cut ? r(20) * trip - life / 2 : 0, to = cut && from + life < trip ? from + life : D;
    // With the wave, leaves let go in a sweep instead of at random moments.
    const lagAt = lag ? lag[clamp(sy, 0, h - 1) * w + clamp(sx, 0, w - 1)] : 0;
    const off = (r(10) * (1 - waveAmt) - lagAt) * T;

    for (let c = Math.ceil((t - D - off) / T); c <= Math.floor((t - off) / T); c++) {
      const s0 = c * T + off;
      const a = t - s0;
      if (a < 0 || a >= D || a < from || a >= to) continue;
      if (gate && !gate(hash(i, ((c % k) + k) % k, z.seed + 91), s0 / loop, sx, sy)) continue;
      // Eases off the branch, then swings: lifting a little at each end.
      const ease = Math.min(1, a / 0.6);
      const phi = TAU * swing * a;
      let x = sx + amp * Math.sin(phi) * ease;
      let y = sy - amp * 0.4 * (0.5 - 0.5 * Math.cos(2 * phi)) * ease;
      // Along the slope, slowing while it loops; gusts push it on and up.
      const inLoop = clamp(a - aS, 0, ds);
      const lp = inLoop / Math.max(1e-6, ds);
      // (The slowdown swells in and out, most at the top of the loop.)
      const along = speed * (G(t) - G(s0) - LOOP_SLOW * ds * (lp - Math.sin(TAU * lp) / TAU));
      x += ux * along;
      y += uy * along - lift * speed * (gustPart(t) - gustPart(s0));
      // Turned with its swing, plus its own spin; flipped edge-on now and then.
      let angle = angle0 + spin * a + 0.5 * Math.cos(phi) * Math.min(1, amp / 2);
      let face = Math.cos(flip * a);
      if (loops && inLoop > 0 && inLoop < ds) {
        // Caught by a gust: it swoops up and forward, hangs for a moment at
        // the top, and drops back over, still drifting on, so the path curls
        // instead of drawing a circle in place. The loop lies along its
        // direction of travel, rising on the sky side.
        // Eases in, slows to hang at the top, eases out.
        const th = TAU * lp - 0.85 * Math.sin(2 * TAU * lp) / 2;
        let nx = uy, ny = -ux;
        if (ny > 0 || (ny === 0 && r(17) < 0.5)) { nx = -nx; ny = -ny; }
        const fwd = 1.3 * R * Math.sin(th), rise = R * (1 - Math.cos(th));
        x += ux * fwd + nx * rise;
        y += uy * fwd + ny * rise;
        // It turns with the path, once round.
        angle += (ux * ny - uy * nx > 0 ? -1 : 1) * th;
        face = Math.cos(flip * a + th);
      }
      const X = snap(x), Y = snap(y);
      // Grows to full size as it comes off the branch.
      let grow = above ? 1 : Math.min(1, Math.hypot(X - sx, Y - sy) / Math.max(2, len));
      // In the air it comes near and goes off again, over a second.
      if (from > 0) grow = Math.min(grow, a - from);
      if (to < D) grow = Math.min(grow, to - a);
      const L = Math.max(1, len * grow);
      const half = Math.max(0.5, (thick * grow / 2) * Math.max(0.35, Math.abs(face)));
      const col = face < 0 ? shade : main;
      if (stamp) {
        // Picked shapes turn in quarter turns and flip over, so their pixels stay as drawn.
        const q = ((Math.round(angle / (Math.PI / 2)) % 4) + 4) % 4;
        const W = q % 2 ? stamp.h : stamp.w, H = q % 2 ? stamp.w : stamp.h;
        // (Coming near or going off in the air: from its middle out.)
        const near = Math.min(from > 0 ? a - from : 1, to < D ? to - a : 1);
        for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
          if (near < 1 && Math.hypot(u - (W - 1) / 2, v - (H - 1) / 2) > Math.max(0.75, near * Math.hypot(W, H) / 2)) continue;
          let sx = q === 0 ? u : q === 1 ? v : q === 2 ? stamp.w - 1 - u : stamp.w - 1 - v;
          const sy = q === 0 ? v : q === 1 ? stamp.h - 1 - u : q === 2 ? stamp.h - 1 - v : u;
          if (face < 0) sx = stamp.w - 1 - sx;
          const c = stamp.data[sy * stamp.w + sx] >>> 0;
          if (A(c)) plot(X + u - Math.floor((W - 1) / 2), Y + v - Math.floor((H - 1) / 2), paler((c | 0xff000000) >>> 0, pale), alpha * (A(c) / 255));
        }
        continue;
      }
      if (L < 1.5) { plot(X, Y, col, alpha); continue; }
      // A pointed blade at one of ANGLES turns, sampled at pixel centres.
      const q = Math.round((angle / Math.PI) * ANGLES) / ANGLES * Math.PI;
      const ca = Math.cos(q), sa = Math.sin(q);
      const hl = L / 2;
      const reach = Math.ceil(hl + 1);
      for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
        const u = dx * ca + dy * sa;
        const vv = -dx * sa + dy * ca;
        if (Math.abs(u) > hl) continue;
        // Wider toward the stem end, pointed at the tip.
        const e = u / hl;
        // (Petal: from a point at the stem to a round end. Round: a disc.)
        const g = (e + 1) / 2;
        const prof = kind === 1 ? 1.2 * Math.pow(g, 0.7) * Math.sqrt(Math.max(0, 1 - Math.pow(g, 8)))
          : Math.sqrt(Math.max(0, 1 - e * e)) * (kind === 2 ? 1 : 1 - 0.25 * e);
        if (Math.abs(vv) <= Math.max(0.5, half * prof)) plot(X + dx, Y + dy, col, alpha);
      }
    }
  }
}

export const fallingMode: Mode<Falling> = {
  overlay: true,
  compile: (img, _zone, c, tree) => compileFalling(img, c.mask, c.inZone, c.px, c.pal, c.palette, c.palDown, c.palUp, c.lumRank, tree),
  render: (img, z, c, s, t, out) => renderFalling(img, z, s, c.inZone, c.bbox, t, out, effectLag(img, z, c), c),
};
