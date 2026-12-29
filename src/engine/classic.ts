import { getBehaviour, param } from "./behaviours";
import type { CompiledZone } from "./compile";
import type { PixelImage, Zone } from "./types";
import { A, TAU, clamp, cycles, hash, luma, pack, sameAsStamp, snap, stampOf, stepped, type PictureStamp } from "./util";
import { bandAt, waveField } from "./wave";
import { plug, type Place } from "./sockets";

/**
 * Classic whole-object transforms: wave, squash & stretch, rotate, lean,
 * pulse, turn/spin, bounce and dissolve.
 *
 * They're all drawn by inverse mapping: for every destination pixel the
 * renderer asks "which source pixel lands here?". That never leaves holes
 * inside the object, and every colour comes from the art.
 *
 * Stretching uses fixed seams (see `stepped`): rows or columns are doubled or
 * dropped at a few fixed positions, like an animator would do by hand, so a
 * seam never slides through the art. Rotation samples a RotSprite-style
 * upscale (Scale2x three times) by default; three-shear rotation (keeps every
 * pixel exactly) and plain nearest sampling are options. Afterwards the
 * outline is tidied: strays removed, opened corners closed.
 */
/**
 * Zones that turn the picture they're given, not the art: ones carrying
 * zones painted over them (see passOrder in render.ts). RotSprite's copy of
 * the art would leave out what those did.
 */
let live: ReadonlySet<number> | null = null;
export const setLive = (ids: ReadonlySet<number> | null) => void (live = ids);

export function renderClassic(img: PixelImage, z: Zone, c: CompiledZone, ph: number, out: Uint32Array) {
  if (c.px.length === 0) return;
  // Motion socket (sockets.ts): one cycle of the motion, drawn by hand.
  motion = plug(z, "@shape", img, c, 1 / cycles(param(z.params, getBehaviour(z.behaviour), "speed")));
  const n = img.w * img.h;
  if (drawn.length < n) {
    drawn = new Uint8Array(n);
    under = new Uint32Array(n);
    from = new Int32Array(n);
  }
  box = [Infinity, Infinity, -Infinity, -Infinity];
  extents.clear();
  if (!c.pieceRanges) {
    drawClassic(img, z, { bbox: c.bbox, has: (q) => c.inZone[q] === 1, own: c.inZone, id: 1, s0: 0, s1: c.px.length, up: c.up }, c, ph, out, NO_VARY);
  } else {
    // Split: every piece is an object of its own, moving a little differently.
    const def = getBehaviour(z.behaviour);
    const vari = param(z.params, def, "variation");
    const stagger = param(z.params, def, "stagger");
    const span = Math.max(1, c.bbox.x1 - c.bbox.x0);
    const pieceOf = c.pieceOf!;
    c.pieceRanges.forEach(([s0, s1], k) => {
      const id = c.piece[s0];
      const r = (j: number) => c.pieceRand[id * 3 + j] - 0.5;
      const along = (c.pieceCx[id] - c.bbox.x0) / span;
      const vary: Vary = {
        dt: vari * r(0) * 0.9 - stagger * along,
        amp: 1 + vari * r(1) * 0.6,
        len: 1 + vari * r(2) * 0.5,
      };
      drawClassic(img, z, { bbox: c.pieceBoxes![k], has: (q) => pieceOf[q] === id, own: pieceOf, id, s0, s1, up: c.pieceUps?.[k] ?? null }, c, ph, out, vary);
    });
  }
  // Dissolve leaves single pixels on purpose; there's no outline to mend.
  if (z.behaviour === "dissolve") {
    const [X0, Y0, X1, Y1] = box;
    for (let y = Y0; y <= Y1; y++) drawn.fill(0, y * img.w + X0, y * img.w + X1 + 1);
    return;
  }
  repairOutline(img, c, out);
}

/** The zone's plugged Motion (one cycle, -1..1 or 0..1), or null for the built-in curve. */
let motion: ((t: number, pl: Place) => number) | null = null;

/** One object to transform: the whole zone, or one piece of it. */
interface Target {
  bbox: { x0: number; y0: number; x1: number; y1: number };
  /** Does this source pixel belong to the object? */
  has: (q: number) => boolean;
  /** The same, read directly where it's asked per pixel: own[q] === id. */
  own: Uint8Array | Int32Array;
  id: number;
  /** Its pixels: c.px[s0..s1). */
  s0: number;
  s1: number;
  up: Upscaled | null;
}

/** Per-piece differences: timing (cycles), size and wave length factors. */
interface Vary {
  dt: number;
  amp: number;
  len: number;
  /** The slice's plugged Reach (wave.ts), for motion that `amp` can't scale (a spin). */
  env?: number;
}
const NO_VARY: Vary = { dt: 0, amp: 1, len: 1 };

// Which pixels this zone drew this frame, and their bounding box.
let drawn = new Uint8Array(0);
/** What was under each drawn pixel, to take a stray pixel back out. */
let under = new Uint32Array(0);
/** The source pixel each drawn pixel came from. */
let from = new Int32Array(0);
let box = [0, 0, 0, 0];
function put(out: Uint32Array, w: number, x: number, y: number, col: number, src: number) {
  const i = y * w + x;
  if (!drawn[i]) under[i] = out[i];
  out[i] = col;
  from[i] = src;
  drawn[i] = 1;
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (x > box[2]) box[2] = x;
  if (y > box[3]) box[3] = y;
}

/**
 * Tidy up like an artist would after moving things around: stray pixels
 * poking out on their own are removed, and where a corner opened up, a
 * colour that never touched the object's edge in the original art (the wood
 * of a sign) becomes the outline colour.
 */
function repairOutline(img: PixelImage, c: CompiledZone, out: Uint32Array) {
  const { w, h } = img;
  const [X0, Y0, X1, Y1] = box;
  if (X1 < X0) return;
  // Art without an outline (a zone painted over part of a background) is
  // left exactly as the transform drew it.
  if (c.outline === null) {
    for (let y = Y0; y <= Y1; y++) drawn.fill(0, y * w + X0, y * w + X1 + 1);
    return;
  }
  const nb = (i: number) => {
    const x = i % w;
    return (x > 0 && drawn[i - 1] ? 1 : 0) + (x < w - 1 && drawn[i + 1] ? 1 : 0) +
      (i >= w && drawn[i - w] ? 1 : 0) + (i < w * (h - 1) && drawn[i + w] ? 1 : 0);
  };
  // 1. Stray pixels poking out on their own, where their source pixel didn't
  //    (a chain's tip may stick out; the middle of a board's edge doesn't).
  const solid = (q: number) => c.inZone[q] && A(img.data[q]) > 0;
  const wasSpur = (q: number) => {
    const x = q % w;
    return (x > 0 && solid(q - 1) ? 1 : 0) + (x < w - 1 && solid(q + 1) ? 1 : 0) +
      (q >= w && solid(q - w) ? 1 : 0) + (q < w * (h - 1) && solid(q + w) ? 1 : 0) <= 1;
  };
  for (let y = Y0; y <= Y1; y++) {
    for (let x = X0; x <= X1; x++) {
      const i = y * w + x;
      if (drawn[i] && c.nearEdge[from[i]] && nb(i) <= 1 && !wasSpur(from[i])) {
        out[i] = under[i];
        drawn[i] = 0;
      }
    }
  }
  // 2. Gaps in the edge: inner colours now on the edge become outline. Only
  //    where the pixel came from the object's rim, so borders between pieces
  //    that drift apart stay as they are.
  {
    const fix: number[] = [];
    for (let y = Y0; y <= Y1; y++) {
      for (let x = X0; x <= X1; x++) {
        const i = y * w + x;
        if (drawn[i] && c.nearEdge[from[i]] && !c.edgeColours.has(out[i]) && nb(i) < 4) fix.push(i);
      }
    }
    for (const i of fix) out[i] = c.outline;
  }
  for (let y = Y0; y <= Y1; y++) drawn.fill(0, y * w + X0, y * w + X1 + 1);
}

/**
 * What to draw: a box of destination pixels, and for each one the source
 * pixel that lands there (or -1) with its colour in `pcol`.
 */
interface Plan {
  box: [number, number, number, number];
  at: (x: number, y: number) => number;
}
let pcol = 0;

/** Dissolve, Fade: pixels half gone this frame, how much of each is left. They're mixed in once it's known what shows behind them. */
const fading: { p: number; col: number; left: number }[] = [];
/** Before a frame's pieces are drawn. */
export const startFades = () => void (fading.length = 0);
/** Once the gaps are decided: the half-gone pixels over what shows there. */
export function applyFades(out: Uint32Array) {
  for (const { p, col, left } of fading) {
    const was = out[p];
    const a = A(was) + (A(col) - A(was)) * left;
    const ch = (s: number) => (a > 0 ? Math.round((((was >> s) & 255) * A(was) * (1 - left) + ((col >> s) & 255) * A(col) * left) / a) : 0);
    out[p] = a > 0 ? pack(ch(0), ch(8), ch(16), Math.round(a)) : 0;
  }
  fading.length = 0;
}

function drawClassic(img: PixelImage, z: Zone, T: Target, c: CompiledZone, ph: number, out: Uint32Array, vary: Vary) {
  const { w, h } = img;
  const wave = waveField(img, z, c, ph);
  if (!wave) {
    const p = plan(img, z, T, ph, vary);
    const X0 = Math.max(0, p.box[0]), Y0 = Math.max(0, p.box[1]);
    const X1 = Math.min(w - 1, p.box[2]), Y1 = Math.min(h - 1, p.box[3]);
    for (let y = Y0; y <= Y1; y++) {
      for (let x = X0; x <= X1; x++) {
        const q = p.at(x, y);
        if (q >= 0) put(out, w, x, y, pcol, q);
      }
    }
    return;
  }
  // Wave: the object is cut into slices (see wave.ts) and each slice goes
  // through the transform a little later than the one before. A destination
  // pixel asks the slices around it where it would come from; an answer
  // counts when that source pixel really belongs to the slice asked. If
  // several slices land here (they moved together) the darkest pixel stays,
  // which keeps the outline. If none does but the pixel's own slice has an
  // answer (from another slice's pixels), slices moved apart here, and the
  // opening is closed the way a row is doubled at a seam.
  const g = wave.geom[c.piece[T.s0]];
  if (z.behaviour === "dissolve") {
    // Nothing moves: each pixel just follows its own slice's timing. (The
    // openings below are the point here, so they aren't closed.)
    const bands = Array.from({ length: g.bands }, (_, b) => plan(img, z, T, ph, { dt: vary.dt - g.lag[b], amp: vary.amp, len: vary.len }));
    const { x0, y0, x1, y1 } = T.bbox;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const q = bands[bandAt(g, x, y)].at(x, y);
        if (q >= 0) put(out, w, x, y, pcol, q);
      }
    }
    return;
  }
  const plans: Plan[] = [];
  let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (let b = 0; b < g.bands; b++) {
    const p = plan(img, z, T, ph, { dt: vary.dt - g.lag[b], amp: vary.amp * g.env[b], len: vary.len, env: g.env[b] });
    plans.push(p);
    X0 = Math.min(X0, p.box[0]); Y0 = Math.min(Y0, p.box[1]);
    X1 = Math.max(X1, p.box[2]); Y1 = Math.max(Y1, p.box[3]);
  }
  X0 = Math.max(0, X0); Y0 = Math.max(0, Y0);
  X1 = Math.min(w - 1, X1); Y1 = Math.min(h - 1, Y1);
  for (let y = Y0; y <= Y1; y++) {
    for (let x = X0; x <= X1; x++) {
      const b0 = bandAt(g, x, y);
      let best = -1, bestCol = 0, bestL = Infinity, far = -1;
      // Answers from the wrong slice: the one from the nearest slice, then
      // the lightest (an outline is never doubled), can close an opening.
      let spare = -1, spareCol = 0, spareD = Infinity, own = false;
      for (let o = 0; o < NEARBY.length; o++) {
        const off = NEARBY[o];
        const b = b0 + off;
        if (b < 0 || b >= g.bands) continue;
        const q = plans[b].at(x, y);
        if (q < 0) continue;
        const sb = bandAt(g, q % w, (q / w) | 0);
        if (sb === b) {
          const l = luma(pcol);
          if (l < bestL) { best = q; bestCol = pcol; bestL = l; }
          continue;
        }
        if (off === 0) {
          own = true;
          // It came from a slice further away: ask that one too.
          if (Math.abs(sb - b0) > 2) far = sb;
        }
        const d = Math.abs(sb - b);
        if (d < spareD || (d === spareD && luma(pcol) > luma(spareCol))) { spare = q; spareCol = pcol; spareD = d; }
      }
      if (best < 0 && far >= 0) {
        const q = plans[far].at(x, y);
        if (q >= 0 && bandAt(g, q % w, (q / w) | 0) === far) { best = q; bestCol = pcol; }
      }
      if (best >= 0) put(out, w, x, y, bestCol, best);
      else if (own) put(out, w, x, y, spareCol, spare);
    }
  }
  // What's still open inside the object: pinholes where slices meet at its
  // edge, and gaps where one slice shrank away from the next. Those take the
  // nearest slice's answer instead. An opening that reaches beyond where the
  // object was is a hole in the art itself (a ring, a window) and stays.
  const bw = X1 - X0 + 1, bh = Y1 - Y0 + 1;
  if (bw < 3 || bh < 3) return;
  if (seenBuf.length < bw * bh) seenBuf = new Uint8Array(bw * bh);
  const seen = seenBuf;
  seen.fill(0, 0, bw * bh);
  if (regionBuf.length < 2 * bw * bh) regionBuf = new Int32Array(2 * bw * bh);
  const region = regionBuf;
  for (let y = Y0 + 1; y < Y1; y++) {
    for (let x = X0 + 1; x < X1; x++) {
      if (drawn[y * w + x] || seen[(y - Y0) * bw + x - X0]) continue;
      // Collect the undrawn pixels connected to this one.
      let len = 0;
      region[len++] = x;
      region[len++] = y;
      seen[(y - Y0) * bw + x - X0] = 1;
      let enclosed = true, solid = true;
      for (let k = 0; k < len; k += 2) {
        const cx = region[k], cy = region[k + 1];
        if (cx === X0 || cy === Y0 || cx === X1 || cy === Y1) { enclosed = false; continue; }
        if (!T.has(cy * w + cx) || A(img.data[cy * w + cx]) === 0) solid = false;
        // Its four sides, in the order of SIDES.
        for (let k = 0; k < 4; k++) {
          const nx = k === 0 ? cx - 1 : k === 1 ? cx + 1 : cx, ny = k === 2 ? cy - 1 : k === 3 ? cy + 1 : cy;
          const si = (ny - Y0) * bw + nx - X0;
          if (drawn[ny * w + nx] || seen[si]) continue;
          seen[si] = 1;
          region[len++] = nx;
          region[len++] = ny;
        }
      }
      if (!enclosed || (!solid && len > 2 * PINHOLE)) continue;
      for (let k = 0; k < len; k += 2) {
        const cx = region[k], cy = region[k + 1];
        const q = cy * w + cx;
        const b = bandAt(g, cx, cy);
        for (let j = 0; j < g.bands && !drawn[q]; j++) {
          for (const bb of [b - j, b + j]) {
            const sq = bb >= 0 && bb < g.bands && !drawn[q] ? plans[bb].at(cx, cy) : -1;
            if (sq >= 0) put(out, w, cx, cy, pcol, sq);
          }
        }
        // Nothing lands here at any time: repeat a neighbour.
        for (const [ax, ay] of SIDES) {
          const nq = q + ay * w + ax;
          if (!drawn[q] && drawn[nq]) put(out, w, cx, cy, out[nq], from[nq]);
        }
      }
    }
  }
}

const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
/** Openings looked at in drawClassic, kept between calls. */
let seenBuf = new Uint8Array(0);
let regionBuf = new Int32Array(0);
/** Slices asked for each destination pixel, relative to the one it lies in. */
const NEARBY = [0, -1, 1, -2, 2];
/** The most pixels an opening may have to count as a pinhole. */
const PINHOLE = 6;

function plan(img: PixelImage, z: Zone, T: Target, ph: number, vary: Vary): Plan {
  const def = getBehaviour(z.behaviour);
  // Sizes scale per piece.
  const P = (id: string) => param(z.params, def, id) * (SCALED.has(id) ? vary.amp : 1);
  const cyc = cycles(P("speed"));
  const delay = P("delay") + vary.dt;
  const t = cyc * ph + delay; // whole cycles per loop: seamless
  const dwell = P("dwell") || 1;
  const { x0, y0, x1, y1 } = T.bbox;
  const at = motion;
  const pl: Place = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, r: hash(T.id, 7), p: -1 };
  const sh = at ? (u: number) => at(u, pl) : null;

  switch (z.behaviour) {
    case "wave": {
      const amp = P("strength");
      const lambda = Math.max(2, P("waveLength") * vary.len);
      const band = Math.max(1, Math.round(P("band")));
      const pin = P("pin");
      const a = (P("direction") * Math.PI) / 180;
      const dx = Math.cos(a), dy = -Math.sin(a); // travel
      const pxv = -dy, pyv = dx; // displacement, perpendicular to travel
      // Extent of the zone along the travel direction (for pinning).
      let aMin = Infinity, aMax = -Infinity;
      for (const [cx, cy] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
        const v = cx * dx + cy * dy;
        aMin = Math.min(aMin, v);
        aMax = Math.max(aMax, v);
      }
      const span = Math.max(1, aMax - aMin);
      const m = Math.ceil(amp) + 1;
      return inverse(img, T, x0 - m, y0 - m, x1 + m, y1 + m, (x, y) => {
        const along = x * dx + y * dy;
        const q = Math.floor(along / band) * band;
        const u = clamp((q - aMin) / span, 0, 1);
        const env = pin === 1 ? u : pin === 2 ? Math.sin(Math.PI * u) : 1;
        const d = amp * env * (sh ? sh(t - q / lambda) : Math.sin(TAU * (t - q / lambda)));
        cand[0] = x - snap(d * pxv);
        cand[1] = y - snap(d * pyv);
        return 2;
      });
    }

    case "stretch": {
      const amp = P("strength");
      const shape = P("shape");
      const dir = P("direction"); // 0 up, 1 down, 2 left, 3 right
      const centre = P("anchor") === 1;
      const vol = P("volume");
      const s = sh ? eased(sh(t), dwell) : shape === 1 ? eased(Math.sin(TAU * t), dwell) : eased(0.5 - 0.5 * Math.cos(TAU * t), dwell);
      const vertical = dir <= 1;
      const along = vertical ? [y0, y1] : [x0, x1];
      const across = vertical ? [x0, x1] : [y0, y1];
      const anchor = centre ? 0 : dir === 0 || dir === 2 ? 1 : -1;
      // Keep volume: taller → thinner, in proportion to the object's shape.
      const len = along[1] - along[0] + 1;
      const wid = across[1] - across[0] + 1;
      const k = clamp((vol * wid) / (2 * len) * (centre ? 2 : 1), 0, 1.5);
      const A1 = axisMap(along[0], along[1], anchor, amp * s, Math.round(amp));
      const A2 = axisMap(across[0], across[1], 0, -k * amp * s, Math.round(k * amp));
      return separable(img, T, vertical, A1, A2);
    }

    case "pulse": {
      const amp = P("strength");
      const beat = P("beat");
      const u = t - Math.floor(t);
      const s = sh ? eased(sh(u), dwell) : beat === 1 ? heartbeat(u) : eased(0.5 - 0.5 * Math.cos(TAU * u), dwell);
      const M = Math.round(amp);
      const Ay = axisMap(y0, y1, 0, amp * s, M);
      const Ax = axisMap(x0, x1, 0, amp * s, M);
      return separable(img, T, true, Ay, Ax);
    }

    case "lean": {
      const amp = P("strength");
      const top = P("anchor") === 1; // anchored at the top (hanging)
      const stiff = P("stiffness");
      const toward = P("toward"), gust = P("gusts");
      let s = sh ? sh(t) : Math.sin(TAU * t);
      // Pushed over to one side, it comes back to rest instead of swinging past it.
      if (toward) s = (toward === 1 ? 0.5 : -0.5) * (1 + s);
      const wind = gust > 0 ? 1 - gust * (0.5 + 0.5 * Math.cos(TAU * (cycles(1) * ph + delay))) : 1;
      const d = amp * wind * eased(s, dwell);
      const M = Math.max(1, Math.round(amp));
      const height = Math.max(1, y1 - y0);
      const m = M + 1;
      // The shift depends only on the row: worked out once per row.
      const shift = new Float64Array(y1 - y0 + 1).fill(NaN);
      return inverse(img, T, x0 - m, y0, x1 + m, y1, (x, y) => {
        let sh = y >= y0 && y <= y1 ? shift[y - y0] : NaN;
        if (Number.isNaN(sh)) {
          const u = top ? (y - y0) / height : (y1 - y) / height;
          sh = stepped(d, Math.pow(clamp(u, 0, 1), stiff), M);
          if (y >= y0 && y <= y1) shift[y - y0] = sh;
        }
        cand[0] = x - sh;
        cand[1] = y;
        return 2;
      });
    }

    case "rotate": {
      const spin = P("mode") === 1;
      const pivot = P("pivot");
      const cw = P("reverse") === 1 ? -1 : 1;
      // Spin with a drawn Motion: how far round it is (0..1) over each turn.
      const th = spin ? cw * TAU * (sh ? Math.floor(ph * cyc + delay) + sh(ph * cyc + delay) : ph * cyc + delay)
        : ((P("angle") * Math.PI) / 180) * eased(sh ? sh(t) : Math.sin(TAU * t), dwell);
      // (Placed: the middle of the pixel its marker is on.)
      const cx = pivot === 5 ? Math.round(P("pivotX") * (img.w - 1)) + 0.5 : pivot === 3 ? x0 : pivot === 4 ? x1 + 1 : (x0 + x1 + 1) / 2;
      const cy = pivot === 5 ? Math.round(P("pivotY") * (img.h - 1)) + 0.5 : pivot === 1 ? y0 : pivot === 2 ? y1 + 1 : (y0 + y1 + 1) / 2;
      // Below half a pixel of travel anywhere, the art is untouched.
      const R = Math.hypot(Math.max(cx - x0, x1 + 1 - cx), Math.max(cy - y0, y1 + 1 - cy));
      if (R * 2 * Math.abs(Math.sin(th / 2)) < 0.5) return copyZone(img, T);
      const cos = Math.cos(th), sin = Math.sin(th);
      // Destination box: the rotated corners.
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const [px, py] of [[x0, y0], [x1 + 1, y0], [x0, y1 + 1], [x1 + 1, y1 + 1]]) {
        const rx = cx + (px - cx) * cos - (py - cy) * sin;
        const ry = cy + (px - cx) * sin + (py - cy) * cos;
        bx0 = Math.min(bx0, rx); by0 = Math.min(by0, ry);
        bx1 = Math.max(bx1, rx); by1 = Math.max(by1, ry);
      }
      const m = 2;
      const BX0 = Math.floor(bx0) - m, BX1 = Math.ceil(bx1) + m, BY0 = Math.floor(by0) - m, BY1 = Math.ceil(by1) + m;
      const quality = P("quality") === 0 ? 1 : P("quality");
      if (quality === 3) {
        // Rotation by three shears (Paeth): every row, then every column,
        // then every row shifts by whole pixels. Each step is a one-to-one
        // shuffle, so every pixel is kept exactly once and lines stay
        // unbroken. Whole quarter turns are done exactly first, and the
        // shears only cover the remaining ±45°.
        const q = Math.round(th / (Math.PI / 2));
        const r = th - (q * Math.PI) / 2;
        const al = -Math.tan(r / 2), be = Math.sin(r);
        const qx = Math.round(cx), qy = Math.round(cy); // on the pixel grid
        const qm = ((q % 4) + 4) % 4;
        return inverse(img, T, BX0, BY0, BX1, BY1, (x, y) => {
          let vx = x + 0.5 - qx, vy = y + 0.5 - qy;
          vx -= Math.round(al * vy);
          vy -= Math.round(be * vx);
          vx -= Math.round(al * vy);
          // Undo the quarter turns (clockwise on screen).
          for (let k = 0; k < qm; k++) {
            const t = vx;
            vx = vy;
            vy = -t;
          }
          cand[0] = Math.floor(qx + vx);
          cand[1] = Math.floor(qy + vy);
          return 2;
        });
      }
      const up = quality === 1 && !live?.has(z.id) ? T.up : null;
      const { w, h, data } = img;
      const { own, id } = T;
      return {
        box: [BX0, BY0, BX1, BY1],
        at: (x, y) => {
          const vx = x + 0.5 - cx, vy = y + 0.5 - cy;
          const sx = cx + vx * cos + vy * sin;
          const sy = cy - vx * sin + vy * cos;
          let src = -1;
          if (up) {
            // RotSprite can put a pixel just beyond the outline. Keep the
            // exact rotated silhouette and take only the colours from it.
            let inside = false;
            for (const [ox, oy] of NEAR) {
              const ix = Math.floor(sx + ox), iy = Math.floor(sy + oy);
              if (ix >= 0 && iy >= 0 && ix < w && iy < h && own[iy * w + ix] === id && A(data[iy * w + ix]) > 0) { inside = true; src = iy * w + ix; break; }
            }
            if (!inside) return -1;
            const ux = Math.floor((sx - up.x0) * up.S);
            const uy = Math.floor((sy - up.y0) * up.S);
            if (ux < 0 || uy < 0 || ux >= up.w || uy >= up.h) return -1;
            pcol = up.data[uy * up.w + ux];
            return A(pcol) > 0 ? src : -1;
          }
          const ix = Math.floor(sx), iy = Math.floor(sy);
          if (ix < 0 || iy < 0 || ix >= w || iy >= h) return -1;
          const q = iy * w + ix;
          pcol = data[q];
          return own[q] === id && A(pcol) > 0 ? q : -1;
        },
      };
    }

    case "turn": {
      const spin = P("mode") === 1;
      const horizontalAxis = P("axis") === 1; // flips top-over-bottom
      if (!spin) {
        // A gentle 3D turn: the object narrows (fixed seams) and comes back.
        const maxA = (P("angle") * Math.PI) / 180;
        const a = maxA * eased(sh ? sh(t) : Math.sin(TAU * t), dwell);
        const [lo, hi] = horizontalAxis ? [y0, y1] : [x0, x1];
        const half = (hi - lo + 1) / 2;
        const d = -half * (1 - Math.cos(a));
        const M = Math.max(1, Math.round(half * (1 - Math.cos(maxA))));
        const Am = axisMap(lo, hi, 0, d, M);
        const id = axisMap(horizontalAxis ? x0 : y0, horizontalAxis ? x1 : y1, 0, 0, 1);
        return separable(img, T, horizontalAxis, Am, id);
      }
      // Full spin like a coin: scale by cos, the back shows mirrored or not.
      let sc = sh ? clamp(sh(cyc * ph + delay), -1, 1) : Math.cos(TAU * (cyc * ph + delay));
      if (P("back") === 1) sc = Math.abs(sc);
      // Reach: 0 stays face on, 1 spins all the way.
      if (vary.env !== undefined) sc = 1 - (1 - sc) * clamp(vary.env, 0, 1);
      const cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2;
      // Edge-on it stays a two-pixel sliver instead of vanishing.
      const minSc = Math.min(1, 2 / Math.max(1, horizontalAxis ? y1 - y0 + 1 : x1 - x0 + 1));
      if (Math.abs(sc) < minSc) sc = sc < 0 ? -minSc : minSc;
      // Each destination column covers several source columns; the darkest
      // opaque one wins, so the outline survives the squeeze.
      return inverse(img, T, x0, y0, x1, y1, (x, y) => {
        const v = horizontalAxis ? y : x;
        const cc = horizontalAxis ? cy : cx;
        const a = cc + (v - cc) / sc, b = cc + (v + 1 - cc) / sc;
        const lo = Math.floor(Math.min(a, b)), hi = Math.ceil(Math.max(a, b)) - 1;
        // Only columns inside the object can be its pixels: squeezed thin,
        // the far-off ones are many and never count.
        const k0 = Math.max(lo, horizontalAxis ? y0 : x0), k1 = Math.min(Math.max(lo, hi), horizontalAxis ? y1 : x1);
        let n = 0;
        for (let k = k0; k <= k1; k++) {
          cand[n++] = horizontalAxis ? x : k;
          cand[n++] = horizontalAxis ? k : y;
        }
        return n;
      });
    }

    case "bounce": {
      const height = P("strength");
      const squash = P("squash");
      const vol = P("volume");
      const contact = 0.28;
      // Pause: the hop takes the first part of the cycle, then it stands still.
      const pause = clamp(P("pause"), 0, 0.9);
      const u = pause > 0 ? Math.min(1, (t - Math.floor(t)) / (1 - pause)) : t - Math.floor(t);
      let lift = 0;
      let s = 0; // + stretch, - squash
      if (sh) {
        // A hop drawn by hand: height from the curve; stretched while it
        // moves fast, squashed where it leaves or meets the ground.
        const v = clamp(sh(u), 0, 1.5);
        const slope = Math.abs(sh(u + 0.01) - sh(u - 0.01)) / 0.02;
        lift = height * v;
        s = v < 0.05 ? -squash * clamp(slope / 4, 0, 1) : squash * 0.6 * clamp(slope / 6, 0, 1);
      } else if (u < contact) {
        s = -squash * Math.sin((Math.PI * u) / contact);
      } else {
        const v = (u - contact) / (1 - contact);
        lift = height * Math.sin(Math.PI * v);
        // Stretched while rising and falling, round at the top.
        s = squash * 0.6 * Math.abs(Math.sin(TAU * v));
      }
      const len = y1 - y0 + 1, wid = x1 - x0 + 1;
      const k = clamp((vol * wid) / (2 * len), 0, 1.5);
      const Ay = axisMap(y0, y1, 1, s, Math.max(1, Math.round(squash)));
      const Ax = axisMap(x0, x1, 0, -k * s, Math.max(1, Math.round(k * squash)));
      return separable(img, T, true, Ay, Ax, -snap(lift));
    }

    case "dissolve": {
      // Visible, dissolves away, stays gone, comes back.
      const fade = clamp(P("fade"), 0.05, 0.5);
      const gone = clamp(P("gone"), 0, 1 - 2 * fade);
      const u = t - Math.floor(t);
      const outAt = 1 - gone - 2 * fade;
      const level = sh ? clamp(sh(u), 0, 1)
        : u < outAt ? 0 : u < outAt + fade ? (u - outAt) / fade : u < outAt + fade + gone ? 1 : 1 - (u - outAt - fade - gone) / fade;
      if (level <= 0) return copyZone(img, T);
      if (P("pattern") === 4) {
        const { w, data } = img;
        return {
          box: [x0, y0, x1, y1],
          at: (x, y) => {
            const p = y * w + x;
            if (level < 1 && T.has(p) && A(data[p]) > 0) fading.push({ p, col: data[p], left: 1 - level });
            return -1;
          },
        };
      }
      // Burn: a wipe with a charred band and a glowing edge on the way out,
      // embers lifting off it; it comes back as a plain dither.
      const burning = P("pattern") === 3 && (sh ? sh(u + 0.01) >= sh(u) : u < outAt + fade);
      const pattern = P("pattern") === 3 ? (burning ? 2 : 0) : P("pattern"); // 0 dither, 1 noise, 2 wipe
      const a = (P("direction") * Math.PI) / 180;
      const dx = Math.cos(a), dy = -Math.sin(a);
      const { w, h, data } = img;
      // The object's own pixels: the art in the area, not its empty parts.
      const solid = (q: number) => T.has(q) && A(data[q]) > 0;
      const [lo, hi] = sweepExtent(img, T, dx, dy);
      if (lo > hi) return copyZone(img, T);
      const span = Math.max(1, hi - lo);
      // Burn: the front's bands, in turn units: glowing first, then charred.
      const px1 = 0.8 / span;
      const wide = Math.max(1, P("edge"));
      const GLOW = wide * px1, CHAR = (wide + 1.5) * px1;
      const front = burning ? level * (1 + CHAR) - CHAR : level;
      const glowMode = P("glow"); // 0 fire, 1 from the art, 2 pick
      const cols = burning ? burnColours(img, glowMode === 2 ? z.color : null, glowMode === 0) : null;
      const turnAt = (x: number, y: number) => {
        const order = (BAYER8[(y & 7) * 8 + (x & 7)] + 0.5) / 64;
        return pattern === 0 ? order
          : pattern === 1 ? hash(z.seed, x, y)
          : burning ? 0.8 * ((x * dx + y * dy - lo) / span) + 0.2 * hash(z.seed, x >> 1, y >> 1)
          : 0.75 * ((x * dx + y * dy - lo) / span) + 0.25 * order;
      };
      // Embers: sparks that leave the object's burning edge and drift up,
      // white-hot, then yellow, orange and red as they cool, flickering out.
      const embers = new Map<number, number>();
      let anyQ = -1;
      if (burning && cols && front > 0 && front < 1) {
        const edge: number[] = [];
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const q = y * w + x;
          if (!solid(q)) continue;
          if (anyQ < 0) anyQ = q;
          const d = turnAt(x, y) - front;
          if (d >= -GLOW && d < GLOW * 2) edge.push(q);
        }
        const count = edge.length ? Math.round(P("embers") * Math.max(2, (x1 - x0 + y1 - y0) / 3)) : 0;
        for (let e = 0; e < count; e++) {
          // Each ember lives a short while, then a new one leaves the edge.
          const k = (u / fade) * 4 + hash(z.seed, e, 21);
          const age = k - Math.floor(k);
          const from = edge[Math.floor(hash(z.seed, e, 22 + Math.floor(k)) * edge.length)];
          const bx = from % w, by = (from - bx) / w;
          const ex = Math.round(bx + Math.sin(TAU * (age * 1.5 + hash(z.seed, e, 23))) * 1.2);
          const ey = Math.round(by - age * 9);
          if (ex < 0 || ey < 0 || ex >= w || ey >= h) continue;
          if (hash(z.seed, e, Math.floor(u * 97)) < age * 0.7) continue; // flickers out
          embers.set(ey * w + ex, cols.sparks[Math.min(cols.sparks.length - 1, Math.floor(age * cols.sparks.length))]);
        }
      }
      const m = burning ? 8 : 0;
      return {
        box: [x0 - m, y0 - m, x1 + m, y1 + m],
        at: (x, y) => {
          if (x < 0 || y < 0 || x >= w || y >= h) return -1;
          const q = y * w + x;
          pcol = data[q];
          const inside = solid(q);
          if (inside && anyQ < 0) anyQ = q;
          // Each pixel's turn to go, 0..1: a pixel is gone once the level passes it.
          const d = inside ? turnAt(x, y) - front : -1;
          if (d < 0) {
            const ember = embers.get(q);
            if (ember === undefined) return -1;
            pcol = ember;
            return inside ? q : anyQ >= 0 ? anyQ : T.has(q) ? q : firstOf(T, w);
          }
          if (burning && cols && d < GLOW) pcol = cols.edge[hash(x, y, Math.floor(u * 40)) < 0.5 ? 0 : 1];
          else if (burning && cols && d < CHAR) pcol = cols.char;
          return q;
        },
      };
    }
  }
  return copyZone(img, T);
}

/**
 * How far the object's own pixels reach along a direction: [lo, hi]. The
 * same for every Wave slice, so it's worked out once per frame. (Not kept
 * longer: a stacked zone's picture changes every frame.)
 */
const extents = new Map<string, [number, number]>();
function sweepExtent(img: PixelImage, T: Target, dx: number, dy: number): [number, number] {
  const { w, data } = img;
  const { x0, y0, x1, y1 } = T.bbox;
  const key = `${T.id},${x0},${y0},${x1},${y1},${dx},${dy}`;
  let e = extents.get(key);
  if (!e) {
    let lo = Infinity, hi = -Infinity;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const q = y * w + x;
      if (!T.has(q) || A(data[q]) === 0) continue;
      lo = Math.min(lo, x * dx + y * dy);
      hi = Math.max(hi, x * dx + y * dy);
    }
    extents.set(key, (e = [lo, hi]));
  }
  return e;
}

/** Some pixel of the object, for drawn pixels that come from no pixel of it (embers). */
function firstOf(T: Target, w: number) {
  for (let y = T.bbox.y0; y <= T.bbox.y1; y++) for (let x = T.bbox.x0; x <= T.bbox.x1; x++) if (T.has(y * w + x)) return y * w + x;
  return 0;
}

/**
 * Burn colours. Fire (the default): a glowing edge of yellow and orange,
 * sparks that cool from white-hot through yellow and orange to red. From
 * the art: its warmest bright colour for the edge and the sparks, its
 * brightest warm one for the hottest. Pick: the picked colour for both. The
 * charred band is always the art's darkest colour.
 */
const FIRE = {
  edge: [pk(255, 210, 60), pk(255, 122, 26)],
  sparks: [pk(255, 248, 224), pk(255, 210, 60), pk(255, 122, 26), pk(200, 40, 30)],
};
function pk(r: number, g: number, b: number) {
  return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
}
const artBurn = new WeakMap<PixelImage, { glow: number; hot: number; char: number; from: PictureStamp }>();
function burnColours(img: PixelImage, pick: string | null, fire: boolean) {
  let c = artBurn.get(img);
  if (!c || !sameAsStamp(img, c.from)) {
    let glow = 0, hot = 0, char = 0, gS = -Infinity, hS = -Infinity, cS = Infinity;
    const seen = new Set<number>();
    for (const p of img.data) {
      if (A(p) !== 255 || seen.has(p)) continue;
      seen.add(p);
      const r = p & 255, b = (p >>> 16) & 255, l = luma(p);
      const warm = l * 0.6 + (r - b);
      if (warm > gS) { gS = warm; glow = p; }
      if (r - b > 40 && l > hS) { hS = l; hot = p; }
      if (l < cS) { cS = l; char = p; }
    }
    c = { glow, hot: hS > -Infinity ? hot : glow, char, from: stampOf(img) };
    artBurn.set(img, c);
  }
  if (fire) return { ...FIRE, char: c.char };
  if (pick) {
    const v = parseInt(pick.slice(1), 16) >>> 0;
    const col = pk((v >>> 16) & 255, (v >>> 8) & 255, v & 255);
    return { edge: [col, col], sparks: [col], char: c.char };
  }
  return { edge: [c.glow, c.glow], sparks: [c.hot, c.glow], char: c.char };
}

/** 8×8 ordered dither. */
const BAYER8 = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

/** Ease a -1..1 or 0..1 curve: below 1 lingers at the extremes, above at rest. */
function eased(s: number, dwell: number) {
  return dwell === 1 ? s : Math.sign(s) * Math.pow(Math.abs(s), dwell);
}

/** Two quick beats, then rest. u in [0, 1). */
export function heartbeat(u: number) {
  const bump = (c: number, wdt: number) => {
    const v = (u - c) / wdt;
    return v <= 0 || v >= 1 ? 0 : Math.sin(Math.PI * v);
  };
  return Math.max(bump(0, 0.16), 0.65 * bump(0.2, 0.16));
}

/**
 * Where a destination pixel comes from: [x, y], or several candidates
 * [x, y, x2, y2, ...] when a seam squeezed pixels together. Then the darkest
 * opaque one wins, which keeps outlines unbroken where a row was dropped.
 */
const NEAR = [[0, 0]];

/** Size settings that vary per piece. */
const SCALED = new Set(["strength", "angle", "squash"]);

/** Where a Source puts its candidates [x, y, x2, y2, ...]; it returns how many numbers it wrote. */
const cand: number[] = [];
type Source = (x: number, y: number) => number;

/** Draw the zone by asking, for every destination pixel, where it comes from. */
function inverse(
  img: PixelImage, T: Target,
  X0: number, Y0: number, X1: number, Y1: number, src: Source,
): Plan {
  const { w, h, data } = img;
  const { own, id } = T;
  return {
    box: [X0, Y0, X1, Y1],
    at: (x, y) => {
      const n = src(x, y);
      let best = -1;
      let bestL = Infinity;
      for (let k = 0; k < n; k += 2) {
        const sx = cand[k], sy = cand[k + 1];
        if (!(sx >= 0 && sy >= 0 && sx < w && sy < h)) continue;
        const q = sy * w + sx;
        if (own[q] !== id || A(data[q]) === 0) continue;
        if (best < 0 || (n > 2 && luma(data[q]) < bestL)) {
          best = q;
          bestL = n > 2 ? luma(data[q]) : 0;
        }
      }
      if (best >= 0) pcol = data[best];
      return best;
    },
  };
}

/** The object exactly where it is in the art. */
function copyZone(img: PixelImage, T: Target): Plan {
  const { w, data } = img;
  const { x0, y0, x1, y1 } = T.bbox;
  const { own, id } = T;
  return {
    box: [x0, y0, x1, y1],
    at: (x, y) => {
      const q = y * w + x;
      pcol = data[q];
      return own[q] === id && A(pcol) > 0 ? q : -1;
    },
  };
}

/** Separable fixed-seam stretch: `a` maps the main axis, `b` the other one. */
function separable(
  img: PixelImage, T: Target, vertical: boolean,
  a: AxisMap, b: AxisMap, shiftY = 0,
): Plan {
  const [ax0, ax1] = a.range;
  const [bx0, bx1] = b.range;
  const X0 = vertical ? bx0 : ax0, X1 = vertical ? bx1 : ax1;
  const Y0 = (vertical ? ax0 : bx0) + shiftY, Y1 = (vertical ? ax1 : bx1) + shiftY;
  const { w, h, data } = img;
  // The axis lookups, a table per row or column of the ranges instead of a
  // call per pixel.
  const [sa, aa] = axisTables(a), [sb, ab] = axisTables(b);
  const { own, id } = T;
  // As `inverse` does with candidates [x, y, ...]: the first one that is
  // the object's, or with seams the darkest.
  let best = -1, bestL = Infinity, many = false;
  const offer = (u: number, v: number) => {
    const sx = vertical ? v : u, sy = vertical ? u : v;
    if (!(sx >= 0 && sy >= 0 && sx < w && sy < h)) return;
    const q = sy * w + sx;
    if (own[q] !== id || A(data[q]) === 0) return;
    if (best < 0 || (many && luma(data[q]) < bestL)) {
      best = q;
      bestL = many ? luma(data[q]) : 0;
    }
  };
  return {
    box: [X0, Y0, X1, Y1],
    at: (x, y) => {
      const ya = y - shiftY;
      const m = vertical ? ya : x, n = vertical ? x : ya; // main-axis, cross-axis coordinate
      // Outside its range an axis map has no source (NaN), so nothing lands
      // there. (Only Wave slices ask that far out.)
      if (m < ax0 || m > ax1 || n < bx0 || n > bx1) return -1;
      const mu = sa[m - ax0], ma = aa[m - ax0];
      const nv = sb[n - bx0], na = ab[n - bx0];
      const hasMa = !Number.isNaN(ma), hasNa = !Number.isNaN(na);
      best = -1;
      bestL = Infinity;
      many = hasMa || hasNa;
      offer(mu, nv);
      if (hasNa) offer(mu, na);
      if (hasMa) {
        offer(ma, nv);
        if (hasNa) offer(ma, na);
      }
      if (best >= 0) pcol = data[best];
      return best;
    },
  };
}

/** An axis map's src and alt for every coordinate of its range, made once per map. */
function axisTables(m: AxisMap): [Float64Array, Float64Array] {
  if (!m.tables) {
    const [lo, hi] = m.range;
    const src = new Float64Array(Math.max(0, hi - lo + 1)), alt = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) {
      src[i] = m.src(lo + i);
      alt[i] = m.alt(lo + i);
    }
    m.tables = [src, alt];
  }
  return m.tables;
}

export interface AxisMap {
  /** Destination coordinates that can receive a pixel. */
  range: [number, number];
  /** Source coordinate for a destination coordinate, or NaN. */
  src: (dest: number) => number;
  /** Where a seam dropped a row: the other row that lands here, or NaN. */
  alt: (dest: number) => number;
  /** src and alt over the range, see axisTables. */
  tables?: [Float64Array, Float64Array];
}

/**
 * Fixed-seam stretch along one axis of the object [lo, hi].
 * anchor 1: `hi` stays put and `lo` moves out by d; -1: the opposite;
 * 0: the middle stays put and both ends move out by d. d < 0 shrinks.
 * M is the number of seams (fixed for given settings, so they never slide).
 */
export function axisMap(lo: number, hi: number, anchor: number, d: number, M: number): AxisMap {
  M = Math.max(1, M);
  // The map only depends on how many whole seams engage (see `stepped`), so
  // the few there are are kept: every Wave slice and frame asks again.
  const n = Math.min(M, Math.round(Math.abs(d)));
  const key = `${lo},${hi},${anchor},${n === 0 ? 0 : d < 0 ? -n : n},${M}`;
  let map = axisMaps.get(key);
  if (!map) {
    if (axisMaps.size >= 1024) axisMaps.clear();
    axisMaps.set(key, (map = makeAxisMap(lo, hi, anchor, d, M)));
  }
  return map;
}
const axisMaps = new Map<string, AxisMap>();

function makeAxisMap(lo: number, hi: number, anchor: number, d: number, M: number): AxisMap {
  const pick = (t: number | undefined) => (t === undefined || t < 0 ? NaN : t);
  if (anchor === 0) {
    const mid = Math.floor((lo + hi) / 2);
    const a = sideTable(mid - lo, d, M);
    const b = sideTable(hi - mid, d, M);
    const look = (x: number, which: "tab" | "alt") =>
      x <= mid ? mid - pick(a[which][mid - x]) : mid + pick(b[which][x - mid]);
    return {
      range: [mid - a.tab.length + 1, mid + b.tab.length - 1],
      src: (x) => look(x, "tab"),
      alt: (x) => look(x, "alt"),
    };
  }
  const base = anchor === 1 ? hi : lo;
  const s = anchor === 1 ? -1 : 1; // direction from the anchor to the free end
  const { tab, alt } = sideTable(hi - lo, d, M);
  const look = (x: number, arr: Int32Array) => {
    const tp = (x - base) * s;
    return tp < 0 ? NaN : base + s * pick(arr[tp]);
  };
  return {
    range: anchor === 1 ? [base - tab.length + 1, hi] : [lo, base + tab.length - 1],
    src: (x) => look(x, tab),
    alt: (x) => look(x, alt),
  };
}

/**
 * For one side of length T (anchor at 0), map destination offsets to source
 * offsets: rows at a seam are doubled when growing, dropped when shrinking.
 */
function sideTable(T: number, d: number, M: number) {
  const f = new Int32Array(T + 1);
  for (let t = 0; t <= T; t++) f[t] = t + stepped(d, T === 0 ? 0 : t / T, M);
  const end = f[T];
  const tab = new Int32Array(Math.max(1, end + 1)).fill(-1);
  const alt = new Int32Array(Math.max(1, end + 1)).fill(-1);
  // Source = the outermost row that lands at or before this offset. Where
  // two rows land on the same spot (shrinking), the inner one is the alt.
  let t = 0;
  for (let tp = 0; tp <= end; tp++) {
    while (t + 1 <= T && f[t + 1] <= tp) t++;
    tab[tp] = f[t] <= tp ? t : -1;
    if (t > 0 && f[t - 1] === f[t] && f[t] === tp) alt[tp] = t - 1;
  }
  return { tab, alt };
}

// ---- RotSprite-style upscale -------------------------------------------------

export interface Upscaled {
  S: number;
  x0: number;
  y0: number;
  w: number;
  h: number;
  data: Uint32Array;
}

/**
 * Scale2x the zone's bounding box (zone pixels only) up to 8×, or less for
 * big zones. Sampling this when rotating keeps edges and outlines tidy.
 */
export function upscaleZone(img: PixelImage, has: (q: number) => boolean, bbox: CompiledZone["bbox"]): Upscaled {
  const bw = bbox.x1 - bbox.x0 + 1;
  const bh = bbox.y1 - bbox.y0 + 1;
  const area = bw * bh;
  const passes = area <= 24000 ? 3 : area <= 150000 ? 2 : 1;
  let w = bw, h = bh;
  let data = new Uint32Array(w * h);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const p = (bbox.y0 + y) * img.w + bbox.x0 + x;
      data[y * w + x] = has(p) ? img.data[p] : 0;
    }
  }
  for (let k = 0; k < passes; k++) {
    data = scale2x(data, w, h);
    w *= 2;
    h *= 2;
  }
  return { S: 1 << passes, x0: bbox.x0, y0: bbox.y0, w, h, data };
}

function scale2x(src: Uint32Array, w: number, h: number) {
  const out = new Uint32Array(w * h * 4);
  const W = w * 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const E = src[y * w + x];
      const B = y > 0 ? src[(y - 1) * w + x] : E;
      const H = y < h - 1 ? src[(y + 1) * w + x] : E;
      const D = x > 0 ? src[y * w + x - 1] : E;
      const F = x < w - 1 ? src[y * w + x + 1] : E;
      let e0 = E, e1 = E, e2 = E, e3 = E;
      if (B !== H && D !== F) {
        if (D === B) e0 = D;
        if (B === F) e1 = F;
        if (D === H) e2 = D;
        if (H === F) e3 = F;
      }
      const o = 2 * y * W + 2 * x;
      out[o] = e0;
      out[o + 1] = e1;
      out[o + W] = e2;
      out[o + W + 1] = e3;
    }
  }
  return out;
}
