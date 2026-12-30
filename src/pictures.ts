import type { BehaviourDef, ParamDef } from "./engine/behaviours";

/**
 * The picture at the top of a zone's settings: what the mode does, drawn in
 * the art's own pixels, with one handle that sets its two main settings.
 * Only the geometry, no DOM (components/Picture.tsx draws it and takes the
 * pointer), so test-unit.ts can drag every one of them.
 *
 * How far it's zoomed depends on the values alone, never on how they were
 * reached: dragging out and back goes through the same pictures. `hold` is
 * where the pointer holds the values, and `move` is its exact inverse. The
 * handle is drawn (`mark`) in that same place, or on the art pixel nearest to
 * it, so it stays under the pointer.
 */

export type Values = Record<string, number>;
export type Spot = [x: number, y: number];
/** How far something has drifted, and the length of its way there. */
export type Gone = [x: number, y: number, far: number];

export interface Pen {
  /** Art pixels: `w`×`h` of them from (x, y), counted from the picture's origin. */
  cell(x: number, y: number, color: string, w?: number, h?: number): void;
  /** Screen pixels. */
  rect(x: number, y: number, w: number, h: number, color: string): void;
}

export interface Picture {
  /** The settings its handle sets, in the order they're listed below it. */
  params: string[];
  /** Shift keeps the angle on clean pixel lines, seen from this point. */
  rays?: Spot;
  /** Shift keeps it to one of the two settings. */
  axes?: boolean;
  /** Drawn at the size of the art's pixels, so the zoom means something. */
  true?: boolean;
  /** The zoom these values need: screen pixels to an art pixel. */
  zoom(v: Values): number;
  origin(c: number): Spot;
  hold(v: Values): Spot;
  /** Where the handle is drawn at zoom `c`. */
  mark(v: Values, c: number): Spot;
  move(v: Values, x: number, y: number, snap: boolean): Values;
  /** An arrow key: one step right (or left), up (or down). */
  key(v: Values, right: number, up: number, snap: boolean): Values;
  /** What drifts through it, in screen pixels a second: for a mode whose settings are a direction and a speed. */
  flow?(v: Values): Spot;
  /** `gone`: how far that has drifted so far, so a new direction or speed carries on from where things are. */
  draw(v: Values, c: number, pen: Pen, gone?: Gone): void;
}

export const PICTURE_HEIGHT = 150;
const H = PICTURE_HEIGHT;
const MINT = "#0fe69e", DEEP = "#0a7552", DIM = "#26322f", LINE = "#56665f", WHITE = "#e6e9e8";
const FAR = ["#4a5953", "#33403b", "#232e2b"];

// ---- angles ------------------------------------------------------------------

/** Angles whose pixel lines are even: straight, diagonal, and two to one. */
export const CLEAN = [0, 27, 45, 63, 90, 117, 135, 153, 180, 207, 225, 243, 270, 297, 315, 333];
export const wrap = (a: number) => ((a % 360) + 360) % 360;
export const snapAngle = (a: number) => {
  const off = (c: number) => Math.abs(wrap(a - c + 180) - 180);
  return CLEAN.reduce((b, c) => (off(c) < off(b) ? c : b));
};
/** 27° reads well, but the even two-to-one line is at 26.57°. */
export const exact = (angle: number) => {
  const a = wrap(angle);
  if (!CLEAN.includes(a) || a % 45 === 0) return a;
  const q = Math.round(a / 90) * 90;
  return q + Math.sign(a - q) * 26.565;
};
const rad = (a: number) => (a * Math.PI) / 180;
/** Halves round away from the middle, so a line leaning left mirrors one leaning right. */
const near = (v: number) => Math.sign(v) * Math.round(Math.abs(v) + 1e-3) || 0;
/** Which way an angle points on screen, and the same with its longer side 1: a step along a pixel line. */
function way(angle: number) {
  const a = rad(exact(angle)), u = Math.cos(a), v = -Math.sin(a), m = Math.max(Math.abs(u), Math.abs(v));
  return { u, v, x: u / m, y: v / m, m };
}
/** The angle towards (dx, dy); too close to say, it stays. */
function aimed(old: number, dx: number, dy: number, snap: boolean) {
  if (Math.hypot(dx, dy) < 5) return old;
  const a = wrap((Math.atan2(-dy, dx) * 180) / Math.PI);
  return snap ? snapAngle(a) : Math.round(a) % 360;
}
/** An arrow key: a degree on, or to the next clean angle. */
export function turned(angle: number, d: number, snap: boolean) {
  const a = wrap(angle);
  if (!snap) return wrap(Math.round(a) + d);
  return d > 0 ? CLEAN.find((c) => c > a) ?? 0 : [...CLEAN].reverse().find((c) => c < a) ?? CLEAN[CLEAN.length - 1];
}

// ---- values ------------------------------------------------------------------

/** The nearest value the setting can have. */
export function fit(p: ParamDef, v: number) {
  const decimals = (String(p.step).split(".")[1] ?? "").length;
  return Number(Math.min(p.max, Math.max(p.min, Math.round((v - p.min) / p.step) * p.step + p.min)).toFixed(decimals));
}
/** Where a rising `f` reaches `t`, between lo and hi. */
function solve(f: (v: number) => number, lo: number, hi: number, t: number) {
  if (t <= f(lo)) return lo;
  if (t >= f(hi)) return hi;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (f(m) < t) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** The zoom that takes a length of `lo` at `most` screen pixels to an art pixel, and has one of `hi` end at `room`. */
function zoomFor(lo: number, hi: number, room: number, most = 12) {
  if (hi * most <= room) return () => most;
  const k = (room * hi - hi * most * lo) / (hi * most - room);
  return (v: number) => (most * (lo + k)) / (v + k);
}
/** The same scattered numbers every time. */
const chance = (i: number, k: number) => {
  const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

// ---- the drawings --------------------------------------------------------------

interface Ctx {
  /** The picture's width. */
  W: number;
  /** A setting of the zone, as it is now. */
  get: (id: string) => number;
  /** A setting's definition. */
  def: (id: string) => ParamDef;
}

/**
 * A wave as a line of pixels: its crest sets the height and the length. Upright, it runs down the picture.
 * The zoom fits the length; the height has a scale of its own, or a long wave would leave no room to drag it.
 */
function wave({ W, def }: Ctx, upright: boolean, pin: number): Picture {
  const A = def("strength"), L = def("waveLength");
  const run = upright ? H : W, start = upright ? 20 : 42, mid = upright ? W / 2 : H / 2;
  const zL = zoomFor(L.min, L.max, run - start - 23), zA = zoomFor(Math.max(0.5, A.min), A.max, upright ? W / 2 - 40 : 58, upright ? 20 : 12);
  const fL = (v: number) => v * zL(v), fA = (v: number) => v * zA(v);
  // (Along the wave, off its middle) to a place on screen.
  const at = (s: number, a: number): Spot => (upright ? [mid + a, s] : [s, mid - a]);
  // Held at an end, it's at its full height by the first crest the handle can be on, and up to the last.
  const rise = Math.min(run * 0.4, start + fL(L.min));
  const held = (px: number) => Math.max(0, Math.min(1, pin ? px / rise : 1, pin === 2 ? (run - px) / 20 : 1));
  const off = (v: Values, i: number, c: number) => near((fA(v.strength) / c) * held(start + i * c) * Math.cos((2 * Math.PI * i) / v.waveLength));
  const hold = (v: Values) => at(start + fL(v.waveLength), fA(v.strength));
  return {
    params: ["strength", "waveLength"], axes: true,
    zoom: (v) => zL(v.waveLength),
    // The middle of a pixel, so the crest's own is right on the handle.
    origin: (c) => [at(start, 0)[0] - c / 2, at(start, 0)[1] - c / 2],
    hold,
    mark: (v, c) => at(start + v.waveLength * c, fA(v.strength)),
    move: (_, x, y) => {
      const s = (upright ? y : x) - start, a = upright ? x - mid : mid - y;
      return { strength: fit(A, solve(fA, A.min, A.max, a)), waveLength: fit(L, solve(fL, L.min, L.max, s)) };
    },
    key: (v, right, up) => {
      const [l, a] = upright ? [-up, right] : [right, up];
      return { strength: fit(A, v.strength + a * A.step), waveLength: fit(L, v.waveLength + l * L.step) };
    },
    draw: (v, c, pen) => {
      for (let i = 0; i < run; i += 8) upright ? pen.rect(mid, i, 1, 3, "#36433f") : pen.rect(i, mid, 3, 1, "#36433f");
      const thick = Math.max(1, Math.round(3 / c)), half = (thick - 1) / 2;
      for (let i = -Math.ceil(start / c); start + (i - 0.5) * c < run; i++) {
        const a = off(v, i, c);
        let lo = a, hi = a;
        // A steep step fills the gap between two columns, half from each side.
        for (const n of [off(v, i - 1, c), off(v, i + 1, c)]) {
          const m = (a + n) / 2;
          if (n < a) lo = Math.min(lo, Math.ceil(m));
          if (n > a) hi = Math.max(hi, Math.floor(m));
        }
        if (upright) pen.cell(lo - half, i, MINT, hi - lo + thick, 1);
        else pen.cell(i, -hi - half, MINT, 1, hi - lo + thick);
      }
      const post = (s: number) => (upright ? pen.rect(mid - 21, s, 42, 5, WHITE) : pen.rect(s, mid - 20, 5, 42, WHITE));
      if (pin) post(0);
      if (pin === 2) post(run - 5);
    },
  };
}

/**
 * A row of letters, each rising a little after the one before; hopping, only the height is set here.
 * As with a wave, the zoom fits the length, and how far they rise has the room that's left.
 */
function letters({ W, get, def }: Ctx, hop: boolean): Picture {
  const A = def("strength"), S = def("spread");
  // A letter is 3 pixels wide and 5 high, with one between.
  const TALL = 5, STEP = 4, start = 30, floor = 118;
  const zL = zoomFor(STEP / S.max, STEP / S.min, W - start - 36);
  /** From the first letter's middle to the next crest's. */
  const fL = (v: number) => (v + 1.5) * zL(v);
  const long = (v: Values) => STEP / (hop ? get("spread") : v.spread);
  const zoom = (v: Values) => (hop ? 6 : zL(long(v)));
  const fA = (v: number, c: number) => 6 + ((92 - TALL * c - 6) * (v - A.min)) / (A.max - A.min);
  const top = Math.floor((W - 60) / 2 / 6 / STEP);
  /** Letters from one crest to the next; they stand a bit further apart where that puts one right on it. */
  const count = (v: Values) => Math.max(1, Math.floor(long(v) / STEP + 1e-6));
  const left = (v: Values, k: number) => (hop ? k * STEP : near((k * long(v)) / count(v)));
  const rise = (v: Values, k: number, c: number) => near((fA(v.strength, c) / c) * (hop ? Math.max(0, 1 - Math.abs(k - top) / (1 + get("spread") * 6)) : 0.5 + 0.5 * Math.cos((2 * Math.PI * k) / count(v))));
  const mark = (v: Values, c: number): Spot => [start + ((hop ? top * STEP : long(v)) + 1.5) * c, floor - TALL * c - fA(v.strength, c)];
  return {
    params: hop ? ["strength"] : ["strength", "spread"], axes: !hop,
    zoom,
    origin: () => [start, floor],
    hold: (v) => mark(v, zoom(v)),
    mark,
    move: (v, x, y): Values => {
      const to: Values = hop ? {} : { spread: fit(S, STEP / solve(fL, STEP / S.max, STEP / S.min, x - start)) };
      const c = zoom({ ...v, ...to });
      return { strength: fit(A, solve((n) => fA(n, c), A.min, A.max, floor - TALL * c - y)), ...to };
    },
    key: (v, right, up): Values => {
      if (hop) return { strength: fit(A, v.strength + (up || right) * A.step) };
      return { strength: fit(A, v.strength + up * A.step), spread: fit(S, v.spread - right * S.step) };
    },
    draw: (v, c, pen) => {
      pen.rect(0, floor, W, 1, "#36433f");
      const n = hop ? top : count(v);
      for (let k = -Math.ceil(start / c / STEP); start + left(v, k) * c < W; k++) pen.cell(left(v, k), -TALL - rise(v, k, c), k === n || (!hop && k === 0) ? MINT : DEEP, 3, TALL);
    },
  };
}

/** A line of `n` pixels from (x, y). */
function dash(pen: Pen, x: number, y: number, angle: number, n: number, color: string) {
  const q = way(angle);
  for (let k = 0; k < n; k++) pen.cell(Math.round(x) + near(k * q.x), Math.round(y) + near(k * q.y), color);
}

/** One drop among the others: its end sets which way they fall and how long they are. */
function streak({ W, get, def }: Ctx): Picture {
  const L = def("length"), o: Spot = [W / 2, H / 2];
  const z = zoomFor(L.min, L.max, 62.6), f = (v: number) => (v - 1) * z(v);
  return {
    params: ["length", "direction"], rays: o, true: true,
    zoom: (v) => z(v.length),
    origin: (c) => [o[0] - c / 2, o[1] - c / 2],
    hold: (v) => {
      const q = way(v.direction), n = f(v.length);
      return [o[0] + n * q.x, o[1] + n * q.y];
    },
    mark: (v, c) => {
      const q = way(v.direction), n = v.length - 1;
      return [o[0] + near(n * q.x) * c, o[1] + near(n * q.y) * c];
    },
    move: (v, x, y, snap) => {
      const dx = x - o[0], dy = y - o[1], direction = aimed(v.direction, dx, dy, snap), q = way(direction);
      // The length runs along the aimed line, so Shift doesn't stretch it.
      return { direction, length: fit(L, solve(f, L.min, L.max, Math.max(0, dx * q.u + dy * q.v) * q.m)) };
    },
    key: (v, right, up, snap) => ({ direction: right ? turned(v.direction, -right, snap) : v.direction, length: fit(L, v.length + up * L.step) }),
    draw: (v, c, pen) => {
      const depth = get("depth"), vary = get("variation");
      for (let i = 0; i < get("count"); i++) {
        const far = Math.floor(chance(i, 3) * 3) * depth, x = (chance(i, 1) - 0.5) * 124, y = (chance(i, 2) - 0.5) * 64;
        if (Math.hypot(x, y) * c < 26) continue;
        dash(pen, x, y, v.direction, Math.max(1, Math.round(v.length * (1 - far * 0.3) * (1 - chance(i, 4) * vary * 0.5))), FAR[Math.min(2, Math.round(far))]);
      }
      dash(pen, 0, 0, v.direction, v.length, MINT);
    },
  };
}

/** How far the handle stands from the middle when all it says is which way. */
const REACH = 62;
/** A direction, with a second setting `far` as the distance when there is one: drawn by `paint`. */
function aim({ W, def }: Ctx, far: { id: string; from: number; bend?: number } | null, c: number, paint: (v: Values, pen: Pen, o: Spot, gone: Gone) => void): Picture {
  const o: Spot = [W / 2, H / 2];
  const P = far && def(far.id);
  const f = (v: number) => far!.from + (REACH - far!.from) * ((v - P!.min) / (P!.max - P!.min)) ** (far!.bend ?? 1);
  const hold = (v: Values): Spot => {
    const q = way(v.direction), n = far ? f(v[far.id]) : REACH;
    return [o[0] + n * q.u, o[1] + n * q.v];
  };
  return {
    params: far ? ["direction", far.id] : ["direction"], rays: o,
    zoom: () => c,
    origin: () => o,
    hold, mark: hold,
    move: (v, x, y, snap) => {
      const dx = x - o[0], dy = y - o[1], direction = aimed(v.direction, dx, dy, snap), q = way(direction);
      return far ? { direction, [far.id]: fit(P!, solve(f, P!.min, P!.max, dx * q.u + dy * q.v)) } : { direction };
    },
    key: (v, right, up, snap) => {
      if (!far) return { direction: turned(v.direction, right ? -right : up, snap) };
      return { direction: right ? turned(v.direction, -right, snap) : v.direction, [far.id]: fit(P!, v[far.id] + up * P!.step) };
    },
    draw: (v, _, pen, gone = [0, 0, 0]) => paint(v, pen, o, gone),
  };
}
/** Dots from the middle to the handle: the way it goes, and how far. */
function trail(v: Values, pen: Pen, o: Spot, to: Spot) {
  const n = Math.hypot(to[0] - o[0], to[1] - o[1]), q = way(v.direction);
  for (let r = 9; r < n - 6; r += 6) pen.rect(Math.round(o[0] + q.u * r) - 1, Math.round(o[1] + q.v * r) - 1, 2, 2, MINT);
}
const DISCS = [["#"], [".##.", "####", "####", ".##."], [".####.", "######", "######", "######", "######", ".####."], ["..####..", ".######.", "########", "########", "########", "########", ".######.", "..####.."]];
/** A '#'/'.' drawing with its middle at (x, y). */
function stamp(pen: Pen, grid: string[], x: number, y: number, color: string) {
  const left = x - Math.floor(grid[0].length / 2), top = y - Math.floor(grid.length / 2);
  grid.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) if (row[i] === "#") pen.cell(left + i, top + j, color);
  });
}

/** Something pushed off its place: how far and which way. */
function shift({ W, def }: Ctx, grid: string[]): Picture {
  const S = def("strength"), o: Spot = [W / 2, H / 2], c = Math.min(10, Math.floor(56 / S.max));
  // The middle of its middle pixel.
  const m: Spot = [o[0] + c / 2, o[1] + c / 2];
  const by = (v: Values): Spot => {
    const q = way(v.direction);
    return [v.strength * q.u, v.strength * q.v];
  };
  return {
    params: ["strength", "direction"], rays: m, true: true,
    zoom: () => c,
    origin: () => o,
    hold: (v) => [m[0] + by(v)[0] * c, m[1] + by(v)[1] * c],
    mark: (v, z) => [o[0] + (near(by(v)[0]) + 0.5) * z, o[1] + (near(by(v)[1]) + 0.5) * z],
    move: (v, x, y, snap) => {
      const dx = x - m[0], dy = y - m[1], direction = aimed(v.direction, dx, dy, snap), q = way(direction);
      return { direction, strength: fit(S, (dx * q.u + dy * q.v) / c) };
    },
    key: (v, right, up, snap) => ({ direction: right ? turned(v.direction, -right, snap) : v.direction, strength: fit(S, v.strength + up * S.step) }),
    draw: (v, _, pen) => {
      stamp(pen, grid, 0, 0, DIM);
      stamp(pen, grid, near(by(v)[0]), near(by(v)[1]), MINT);
    },
  };
}

/** Which side strands hold on to. */
type Side = "top" | "bottom" | "left" | "right" | "ends";
/** Three strands held at one side: the middle one's tip sets how hard and which way it blows. */
function strands({ W, def }: Ctx, side: Side, bend: number): Picture {
  const S = def("strength"), c = Math.min(9, Math.floor(54 / S.max)), N = 7;
  const ends = side === "ends", across = side === "left" || side === "right";
  // Which way they grow, and the steps from one strand to the next.
  const [gx, gy] = { top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0], ends: [1, 0] }[side];
  const count = ends ? 2 * N + 1 : N, tip = ends ? N : N - 1, gap = across || ends ? 5 : 7;
  const root: Spot = ends ? [W / 2 - (N + 0.5) * c, H / 2] : [W / 2 - gx * (N - 0.5) * c, across ? H / 2 : H / 2 - gy * 51];
  // The first pixel's corner: a strand growing up or left starts one pixel short of the root line.
  const origin: Spot = [gx < 0 ? root[0] - c : gx ? root[0] : root[0] - c / 2, gy < 0 ? root[1] - c : gy ? root[1] : root[1] - c / 2];
  const mid = (x: number, y: number): Spot => [origin[0] + (x + 0.5) * c, origin[1] + (y + 0.5) * c];
  const rest = mid(gx * tip, gy * tip);
  const shape = (v: Values) => {
    const q = way(v.direction);
    return Array.from({ length: count }, (_, k): Spot => {
      const t = (ends ? Math.sin((Math.PI * k) / (count - 1)) : (k / (N - 1)) ** bend) * v.strength;
      return [gx * k + near(q.u * t), gy * k + near(q.v * t)];
    });
  };
  return {
    params: ["strength", "direction"], rays: rest, true: true,
    zoom: () => c,
    origin: () => origin,
    hold: (v) => {
      const q = way(v.direction);
      return [rest[0] + v.strength * q.u * c, rest[1] + v.strength * q.v * c];
    },
    mark: (v) => mid(...shape(v)[tip]),
    move: (v, x, y, snap) => {
      const dx = x - rest[0], dy = y - rest[1], direction = aimed(v.direction, dx, dy, snap), q = way(direction);
      return { direction, strength: fit(S, (dx * q.u + dy * q.v) / c) };
    },
    key: (v, right, up, snap) => ({ direction: right ? turned(v.direction, -right, snap) : v.direction, strength: fit(S, v.strength + up * S.step) }),
    draw: (v, _, pen) => {
      const [sx, sy] = across || ends ? [0, gap] : [gap, 0], p = shape(v);
      for (const q of [-1, 0, 1]) for (let k = 0; k < count; k++) pen.cell(q * sx + gx * k, q * sy + gy * k, DIM);
      for (const q of [-1, 1, 0]) p.forEach(([a, b], k) => {
        // Joined up where the bend is steep.
        const [e, f] = p[Math.max(0, k - 1)], n = Math.max(1, Math.abs(a - e), Math.abs(b - f));
        for (let j = 1; j <= n; j++) pen.cell(q * sx + e + near(((a - e) * j) / n), q * sy + f + near(((b - f) * j) / n), q ? DEEP : MINT);
      });
      if (side === "top") pen.rect(0, root[1] - 4, W, 4, LINE);
      if (side === "bottom") pen.rect(0, root[1], W, 4, LINE);
      if (side === "left" || ends) pen.rect(root[0] - 4, 0, 4, H, LINE);
      if (side === "right") pen.rect(root[0], 0, 4, H, LINE);
      if (ends) pen.rect(root[0] + count * c, 0, 4, H, LINE);
    },
  };
}

/** One setting read off a line from `from`, in steps of `c`: what the shapes below have in common. */
function single(id: string, P: ParamDef, c: number, origin: Spot, spot: (n: number) => Spot, along: (x: number, y: number) => number, draw: Picture["draw"], snapped = false): Picture {
  return {
    params: [id], true: true,
    zoom: () => c,
    origin: () => origin,
    hold: (v) => spot(v[id]),
    mark: (v) => spot(snapped ? near(v[id]) : v[id]),
    move: (_, x, y) => ({ [id]: fit(P, along(x, y)) }),
    key: (v, right, up) => ({ [id]: fit(P, v[id] + (up || right) * P.step) }),
    draw,
  };
}

/** Lean: a block pushed over sideways, held at one end. */
function lean({ W, get, def }: Ctx): Picture {
  const S = def("strength"), c = 9, wide = 8, tall = 9;
  const top = get("anchor") === 1, left = get("toward") === 2, sign = left ? -1 : 1, stiff = get("stiffness");
  const y0 = Math.round((H - tall * c) / 2), o: Spot = [W / 2 - (wide / 2) * c, y0];
  const free = top ? y0 + tall * c - c / 2 : y0 + c / 2;
  return single("strength", S, c, o, (n) => [W / 2 + sign * n * c, free], (x) => ((x - W / 2) * sign) / c, (v, _, pen) => {
    pen.cell(0, 0, DIM, wide, tall);
    for (let k = 0; k < tall; k++) pen.cell(sign * near(v.strength * (k / (tall - 1)) ** stiff), top ? k : tall - 1 - k, MINT, wide, 1);
    pen.rect(0, top ? y0 - 4 : y0 + tall * c, W, 4, LINE);
  }, true);
}

/** Breathe: the chest's top corner sets how far it rises and widens. */
function chest({ W, def }: Ctx): Picture {
  const D = def("depth"), S = def("widen"), c = 12, o: Spot = [W / 2, 126];
  const spot = (v: Values): Spot => [o[0] + (5 + v.widen) * c, o[1] - (6 + v.depth) * c];
  return {
    params: ["depth", "widen"], axes: true, true: true,
    zoom: () => c, origin: () => o, hold: spot, mark: spot,
    move: (_, x, y) => ({ depth: fit(D, (o[1] - y) / c - 6), widen: fit(S, (x - o[0]) / c - 5) }),
    key: (v, right, up) => ({ depth: fit(D, v.depth + up * D.step), widen: fit(S, v.widen + right * S.step) }),
    draw: (v, _, pen) => {
      const [x, y] = spot(v), half = x - o[0];
      pen.rect(o[0] - half, y, half * 2, o[1] - y, MINT);
      pen.rect(o[0] - 5 * c, o[1] - 6 * c, 10 * c, 6 * c, DIM);
      pen.rect(0, o[1], W, 2, LINE);
    },
  };
}

/** Stretch: a block growing one way, or both from its centre. */
function stretch({ W, get, def }: Ctx): Picture {
  const S = def("strength"), centre = get("anchor") === 1, c = centre ? 7 : 8;
  const [dx, dy] = [[0, -1], [0, 1], [-1, 0], [1, 0]][get("direction")] ?? [0, -1];
  // Room for the whole stretch on the side it grows to.
  const wide = 7, tall = 6, x = W / 2 - (centre ? 0 : dx * 3 * c), y = H / 2 - (centre ? 0 : dy * 3 * c);
  const hx = (wide / 2) * c, hy = (tall / 2) * c;
  return single("strength", S, c, [x, y], (n) => [x + dx * (hx + n * c), y + dy * (hy + n * c)], (px, py) => ((px - x) * dx + (py - y) * dy - (dx ? hx : hy)) / c, (v, _, pen) => {
    const n = v.strength * c, back = centre ? n : 0;
    const x0 = x - hx - (dx < 0 ? n : dx ? back : 0), x1 = x + hx + (dx > 0 ? n : dx ? back : 0);
    const y0 = y - hy - (dy < 0 ? n : dy ? back : 0), y1 = y + hy + (dy > 0 ? n : dy ? back : 0);
    pen.rect(x0, y0, x1 - x0, y1 - y0, MINT);
    pen.rect(x - hx, y - hy, hx * 2, hy * 2, DIM);
    if (!centre && dy) pen.rect(0, dy < 0 ? y + hy : y - hy - 4, W, 4, LINE);
    if (!centre && dx) pen.rect(dx < 0 ? x + hx : x - hx - 4, 0, 4, H, LINE);
  });
}

/** Pulse: a block growing on every side. */
function pulse({ W, def }: Ctx): Picture {
  const S = def("strength"), c = 9, o: Spot = [W / 2, H / 2], hx = 4 * c, hy = 3 * c;
  return single("strength", S, c, o, (n) => [o[0] + hx + n * c, o[1] - hy - n * c], (x, y) => (x - o[0] - hx + (o[1] - y - hy)) / 2 / c, (v, _, pen) => {
    const n = v.strength * c;
    pen.rect(o[0] - hx - n, o[1] - hy - n, (hx + n) * 2, (hy + n) * 2, MINT);
    pen.rect(o[0] - hx, o[1] - hy, hx * 2, hy * 2, DIM);
  });
}

/** Bounce: how high it hops, over the shape it lands in. */
function bounce({ W, get, def }: Ctx): Picture {
  const S = def("strength"), c = 7, floor = 126, x = W / 2, half = 4 * c, tall = 4 * c, squash = get("squash");
  return single("strength", S, c, [x, floor], (n) => [x, floor - tall - n * c], (_, y) => (floor - tall - y) / c, (v, _, pen) => {
    const low = Math.max(c, tall - squash * c * 0.5), out = half + squash * c;
    pen.rect(x - out, floor - low, out * 2, low, DIM);
    pen.rect(x - half, floor - tall - v.strength * c, half * 2, tall, MINT);
    pen.rect(0, floor, W, 4, LINE);
  });
}

/** Rotate: a block swung round its pivot, by its far end. */
function swing({ W, get, def }: Ctx): Picture {
  const A = def("angle"), c = 6, pivot = get("pivot");
  // Which way the block points from its pivot; placed by hand, it hangs.
  const side = pivot === 0 ? "up" : pivot === 2 ? "up" : pivot === 3 ? "right" : pivot === 4 ? "left" : "down";
  const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[side];
  const centre = pivot === 0, arm = centre ? 9 : dx ? 13 : 16, half = 3;
  const o: Spot = centre ? [W / 2, H / 2] : [W / 2 - dx * arm * 0.5 * c, dy ? H / 2 - dy * arm * 0.5 * c : H / 2];
  // Turned clockwise by `a`, on screen.
  const spin = (x: number, y: number, a: number): Spot => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const spot = (n: number): Spot => {
    const [x, y] = spin(dx * arm * c, dy * arm * c, rad(n));
    return [o[0] + x, o[1] + y];
  };
  const inside = (x: number, y: number) => {
    const along = x * dx + y * dy, across = Math.abs(x * dy - y * dx);
    return across < half && along < arm && along > (centre ? -arm : 0);
  };
  return single("angle", A, c, o, spot, (x, y) => {
    const a = Math.atan2(y - o[1], x - o[0]) - Math.atan2(dy, dx);
    return (Math.atan2(Math.sin(a), Math.cos(a)) * 180) / Math.PI;
  }, (v, _, pen) => {
    const r = arm + 4;
    for (let y = -r; y < r; y++) for (let x = -r; x < r; x++) {
      const [a, b] = spin(x + 0.5, y + 0.5, -rad(v.angle));
      if (inside(a, b)) pen.cell(x, y, MINT);
      else if (inside(x + 0.5, y + 0.5)) pen.cell(x, y, DIM);
    }
    pen.rect(o[0] - 3, o[1] - 3, 6, 6, WHITE);
  });
}

/** A ball lit from the lamp: where the lamp is, and how high. `shadow`: with the shadow it casts. */
function lamp({ W, def }: Ctx, high: boolean, shadow: boolean): Picture {
  const P = high ? def("height") : null, o: Spot = [W / 2, H / 2], n = shadow ? 5 : 8, c = 6;
  const tilt = (v: Values) => (high ? v.height : 35);
  const hold = (v: Values): Spot => {
    const q = way(v.direction), r = high ? REACH * Math.cos(rad(v.height)) : REACH;
    return [o[0] + r * q.u, o[1] + r * q.v];
  };
  return {
    params: high ? ["direction", "height"] : ["direction"], rays: o,
    zoom: () => c, origin: () => o, hold, mark: hold,
    move: (v, x, y, snap): Values => {
      const dx = x - o[0], dy = y - o[1], direction = aimed(v.direction, dx, dy, snap), q = way(direction);
      return high ? { direction, height: fit(P!, (Math.acos(Math.min(1, Math.max(0, dx * q.u + dy * q.v) / REACH)) * 180) / Math.PI) } : { direction };
    },
    key: (v, right, up, snap): Values => {
      if (!high) return { direction: turned(v.direction, right ? -right : up, snap) };
      return { direction: right ? turned(v.direction, -right, snap) : v.direction, height: fit(P!, v.height + up * P!.step) };
    },
    draw: (v, _, pen) => {
      const h = rad(tilt(v)), a = rad(v.direction), X = Math.cos(a) * Math.cos(h), Y = -Math.sin(a) * Math.cos(h), Z = Math.sin(h);
      if (shadow) {
        // The lower the lamp, the longer the shadow.
        const far = Math.min(3 * n, n / Math.tan(h));
        for (let k = 0; k <= far; k++) for (let j = -n; j < n; j++) for (let i = -n; i < n; i++) {
          if (((i + 0.5) / n) ** 2 + ((j + 0.5) / n) ** 2 <= 1) pen.cell(i - near(Math.cos(a) * k), j + near(Math.sin(a) * k), DIM);
        }
      }
      for (let i = -n; i < n; i++) for (let j = -n; j < n; j++) {
        const x = (i + 0.5) / n, y = (j + 0.5) / n, q = x * x + y * y;
        if (q > 1) continue;
        const lit = x * X + y * Y + Math.sqrt(1 - q) * Z;
        pen.cell(i, j, lit > 0.85 ? "#c9ffe9" : lit > 0.55 ? MINT : lit > 0.2 ? DEEP : "#1b2f29");
      }
      const [x, y] = hold(v);
      pen.rect(x - 3, y - 3, 6, 6, "#fff3a8");
        },
  };
}

// ---- which mode has which --------------------------------------------------------

const CLUMP = ["..##....", ".####.#.", "#######.", ".#######", "########", ".######.", "..##.##."];
const CLOUD = ["...###....", "..#####...", ".#######..", "##########", "##########"];
/** A small leaf, tipping over. */
const TIPS = [["##.", ".##"], ["...", "###"], [".##", "##."], [".#.", ".#."]];
const BLOCK = ["######", "######", "######", "######", "######"];

/**
 * The picture for a mode as it's set, or null when it has none. `shown`:
 * whether a setting is there to be set by hand (it shows, and no node plays it).
 */
export function pictureOf(mode: BehaviourDef, get: (id: string) => number, shown: (id: string) => boolean, W: number): Picture | null {
  const def = (id: string) => mode.params.find((p) => p.id === id)!;
  const ctx: Ctx = { W, get, def };
  const all = (...ids: string[]) => ids.every((id) => mode.params.some((p) => p.id === id) && shown(id));
  switch (mode.id) {
    case "wave": {
      const a = wrap(get("direction"));
      return all("strength", "waveLength") ? wave(ctx, Math.abs(Math.sin(rad(a))) > 0.71, get("pin")) : null;
    }
    case "water":
      return all("strength", "waveLength") ? wave(ctx, true, 0) : null;
    case "letters":
      return get("motion") === 1 ? (all("strength") ? letters(ctx, true) : null) : all("strength", "spread") ? letters(ctx, false) : null;
    case "rain":
      if (all("length", "direction")) return streak(ctx);
      return all("direction") ? aim(ctx, null, 6, (v, pen) => {
        for (let i = 0; i < get("count"); i++) dash(pen, (chance(i, 1) * W - W / 2) / 6, (chance(i, 2) * H - H / 2) / 6, v.direction, 2, FAR[i % 3]);
        dash(pen, 0, 0, v.direction, 4, MINT);
      }) : null;
    case "snow": case "falling": {
      if (!all("direction", "fall")) return null;
      const flow = (v: Values): Spot => {
        const q = way(v.direction);
        return [q.u * v.fall * 3, q.v * v.fall * 3];
      };
      const pic: Picture = aim(ctx, { id: "fall", from: 14, bend: 0.6 }, 6, (v, pen, o, gone) => {
        const [fx, fy] = flow(v), pace = Math.hypot(fx, fy), M = 30, leaf = mode.id === "falling";
        const round = (n: number, size: number) => ((((n + M) % (size + 2 * M)) + size + 2 * M) % (size + 2 * M)) - M;
        // Bigger, brighter and faster in front, as in the art. The furthest first.
        for (const layer of [0, 1, 2]) for (let i = 2 - layer; i < Math.min(90, 12 + get("count")); i += 3) {
          const k = [0.5, 0.75, 1][layer], u = leaf ? [2, 2, 3][layer] : 1, size = leaf ? u * 3 : 3 + layer, color = [FAR[1], FAR[0], DEEP][layer];
          // Across the way it goes, it swings a little.
          const swing = Math.sin(gone[2] * 0.05 * k + i * 2.4) * (leaf ? 6 : 3);
          const x = Math.round(round(chance(i, 1) * W + gone[0] * k - (fy / (pace || 1)) * swing, W)), y = Math.round(round(chance(i, 2) * H + gone[1] * k + (fx / (pace || 1)) * swing, H));
          // Behind it, a tail as long as it's fast.
          const tail = pace * k * 0.16;
          for (let r = size; r < size / 2 + tail; r += 4) pen.rect(Math.round(x + size / 2 - (fx / pace) * r) - 1, Math.round(y + size / 2 - (fy / pace) * r) - 1, 2, 2, FAR[layer ? 1 : 2]);
          if (!leaf) pen.rect(x, y, size, size, color);
          // A leaf tips over as it goes.
          else TIPS[Math.floor(gone[2] * k * 0.045 + i) % 4].forEach((row, b) => [...row].forEach((s, a) => s === "#" && pen.rect(x + a * u, y + b * u, u, u, color)));
        }
        pen.rect(o[0] - 3, o[1] - 3, 6, 6, MINT);
        trail(v, pen, o, pic.hold(v));
      });
      return { ...pic, flow };
    }
    case "particles": {
      if (!all("direction", "travel")) return null;
      const pic: Picture = aim(ctx, { id: "travel", from: 22, bend: 0.6 }, 6, (v, pen, o) => {
        const spread = Math.min(360, get("spread")), to = pic.hold(v), n = Math.hypot(to[0] - o[0], to[1] - o[1]);
        for (let i = 0; i < Math.max(8, get("count")); i++) {
          const a = rad(v.direction + (chance(i, 5) - 0.5) * spread), r = 6 + chance(i, 6) * (n - 6);
          pen.rect(Math.round(o[0] + Math.cos(a) * r) - 1, Math.round(o[1] - Math.sin(a) * r) - 1, 3, 3, r > n * 0.6 ? DEEP : MINT);
        }
        // The edges of the cone they fly in.
        if (spread < 360) for (const s of [-0.5, 0.5]) {
          const a = rad(v.direction + s * spread);
          for (let r = 9; r < n; r += 6) pen.rect(Math.round(o[0] + Math.cos(a) * r), Math.round(o[1] - Math.sin(a) * r), 1, 1, LINE);
        }
        pen.rect(o[0] - 2, o[1] - 2, 5, 5, WHITE);
      });
      return pic;
    }
    case "smoke":
      return all("direction") ? aim(ctx, null, 5, (v, pen) => {
        const q = way(v.direction);
        for (let k = 3; k >= 0; k--) stamp(pen, DISCS[k], near(q.u * (k * 6 - 9)), near(q.v * (k * 6 - 9)), [MINT, DEEP, "#14483a", DIM][k]);
      }) : null;
    case "rays":
      return all("direction") ? aim(ctx, null, 6, (v, pen) => {
        const q = way(v.direction);
        for (let y = -13; y < 13; y++) for (let x = -Math.ceil(W / 12); x < W / 12; x++) {
          const along = (x + 0.5) * q.u + (y + 0.5) * q.v, side = (x + 0.5) * q.v - (y + 0.5) * q.u;
          if (Math.abs(side) < 2) pen.cell(x, y, along > REACH / 6 ? "#0b3a2c" : DEEP);
          else if (Math.abs(Math.abs(side) - 7) < 1.5) pen.cell(x, y, "#12241f");
        }
      }) : null;
    case "shine": {
      // Only the band's own width is drawn true: it's lit across a block standing in for the art.
      if (!all("direction", "width")) return null;
      return aim(ctx, { id: "width", from: 26 }, 4, (v, pen) => {
        const a = way(v.direction - get("slant"));
        for (let y = -11; y < 11; y++) for (let x = -11; x < 11; x++) {
          const d = (x + 0.5) * a.u + (y + 0.5) * a.v;
          pen.cell(x, y, Math.abs(d) < v.width / 2 ? MINT : DIM);
        }
      });
    }
    case "clouds":
      return all("strength", "direction") ? shift(ctx, CLOUD) : null;
    case "leaves":
      return all("strength", "direction") ? shift(ctx, CLUMP) : null;
    case "bob":
      return all("strength", "direction") ? shift(ctx, BLOCK) : null;
    case "wind":
      return all("strength", "direction") ? strands(ctx, (["top", "bottom", "left", "right", "ends"] as const)[get("roots")] ?? "top", get("stiffness")) : null;
    case "hanging":
      return all("strength", "direction") ? strands(ctx, "top", get("stiffness")) : null;
    case "grass":
      return all("strength", "direction") ? strands(ctx, "bottom", get("stiffness")) : null;
    case "lean":
      return all("strength") ? lean(ctx) : null;
    case "breathe":
      return all("depth", "widen") ? chest(ctx) : null;
    case "stretch":
      return all("strength") ? stretch(ctx) : null;
    case "pulse":
      return all("strength") ? pulse(ctx) : null;
    case "bounce":
      return all("strength") ? bounce(ctx) : null;
    case "rotate":
      return all("angle") ? swing(ctx) : null;
    case "light": case "shadows":
      return all("direction", "height") ? lamp(ctx, true, mode.id === "shadows") : null;
    case "lightning":
      return all("direction") ? lamp(ctx, false, false) : null;
    default:
      return null;
  }
}
