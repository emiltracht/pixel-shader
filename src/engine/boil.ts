import { getBehaviour, param } from "./behaviours";
import type { PixelImage, Zone } from "./types";
import { A, SPEED_REF, cycles, hash } from "./util";
import type { Mode } from "./modes";
import { effectLag } from "./wave";

/**
 * Line boil: the wobble of hand-drawn animation, where the same picture is
 * traced a few times and flipped through, so its edges shimmer while nothing
 * goes anywhere. The first drawing is the art itself; each of the others
 * nudges some of the stair-steps along colour borders one pixel left, right,
 * up or down (now and then two). Only steps move: a pixel in the middle of
 * a straight run would stick out as a nub. A pixel only ever takes the
 * colour of a neighbour across a border, so no colour is invented, and a
 * change that would break a line, open a hole or leave a stray pixel is
 * skipped. Pixels touching another
 * zone stay put: a breathing cat's outline belongs to the cat.
 */
export interface Boil {
  /**
   * Per extra drawing (the art is drawing 0): which pixels change, and the
   * neighbour each takes its colour from. The colour is read when drawing,
   * so a zone stacked on this one keeps what it did.
   */
  at: Int32Array[];
  from: Int32Array[];
  /**
   * Per change, the pixel whose timing it follows under Wave: changes close
   * together switch as one, so a slice border never splits a moved step.
   */
  anchor: Int32Array[];
}

/** Chance a moved step goes a second pixel. */
const FAR = 0.12;

export function compileBoil(img: PixelImage, zone: Zone, mask: Int32Array, inZone: Uint8Array): Boil {
  const def = getBehaviour("boil");
  const P = (id: string) => param(zone.params, def, id);
  const drawings = Math.round(P("drawings"));
  const amount = P("amount");
  const silhouette = P("edges") === 1;
  const waved = P("wave") > 0;
  const { w, h, data } = img;
  const n = w * h;
  // All transparent pixels are one colour, whatever their RGB.
  const key = (c: number) => (A(c) === 0 ? 0 : c);
  const orig = (p: number) => key(data[p]);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inZone[y * w + x] === 1;
  // Each extra drawing as it's being traced, and what it changed.
  const cur: Uint32Array[] = [];
  const changed: Map<number, number>[] = [];
  const source: Map<number, number>[] = [];
  for (let k = 1; k < drawings; k++) {
    const c = new Uint32Array(n);
    for (const p of mask) c[p] = orig(p);
    cur.push(c);
    changed.push(new Map());
    source.push(new Map());
  }
  // Which drawing moved each pixel. Under Wave two drawings show side by
  // side, so their moves keep two pixels apart and never meet.
  const owner = new Uint8Array(n);
  const apart = (p: number, k: number) => {
    if (!waved) return true;
    const x = p % w, y = (p - x) / w;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (Math.abs(dx) + Math.abs(dy) > 2) continue;
      const X = x + dx, Y = y + dy;
      if (X >= 0 && Y >= 0 && X < w && Y < h && owner[Y * w + X] && owner[Y * w + X] !== k) return false;
    }
    return true;
  };
  // Colour of any pixel in drawing `d` (outside the zone: the art).
  const now = (d: Uint32Array, q: number) => (inZone[q] ? d[q] : orig(q));
  const sides = (q: number) => {
    const x = q % w;
    return [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, q >= w ? q - w : -1, q + w < n ? q + w : -1].filter((s) => s >= 0);
  };
  const alike = (d: Uint32Array, q: number) => sides(q).reduce((m, s) => m + (now(d, s) === now(d, q) ? 1 : 0), 0);
  // Whether p can switch to colour c without breaking or closing anything:
  // its own colour must stay one connected run around it (so lines don't
  // split) and still touch it on two sides (so line ends don't shrink).
  const simple = (d: Uint32Array, p: number) => {
    const x = p % w, y = (p - x) / w;
    // Touching another zone (or the unpainted rest): that edge isn't ours to move.
    if ((x > 0 && !inZone[p - 1]) || (x < w - 1 && !inZone[p + 1]) || (y > 0 && !inZone[p - w]) || (y < h - 1 && !inZone[p + w])) return false;
    const me = d[p];
    const ring = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([dx, dy]) => {
      const X = x + dx, Y = y + dy;
      return X >= 0 && Y >= 0 && X < w && Y < h && now(d, Y * w + X) === me ? 1 : 0;
    });
    let runs = 0, m = 0;
    for (let i = 0; i < 8; i++) { m += ring[i]; if (ring[i] && !ring[(i + 7) % 8]) runs++; }
    return runs === 1 && m >= 2 && m <= 6;
  };
  // No strays: p, in its new colour, sits against at least two sides of it
  // (it fills the inside of a step), and no neighbour ends up more alone
  // than it was, short of two.
  const tidy = (d: Uint32Array, p: number, c: number) => {
    const was = d[p];
    const before = sides(p).map((s) => Math.min(2, alike(d, s)));
    d[p] = c;
    const ok = alike(d, p) >= 2 && sides(p).every((s, i) => alike(d, s) >= before[i]);
    d[p] = was;
    return ok;
  };
  const move = (k: number, p: number, c: number, src: number) => {
    const d = cur[k - 1];
    if (changed[k - 1].has(p) || !apart(p, k) || !simple(d, p) || !tidy(d, p, c)) return false;
    d[p] = c;
    changed[k - 1].set(p, c);
    source[k - 1].set(p, src);
    owner[p] = k;
    return true;
  };

  // Every step along a border between two zone pixels, once per drawing that
  // moves it. All drawings take turns in one shuffled but fixed order, so
  // each gets its share of the steps.
  const moves: [number, number, number, number][] = [];
  for (const p of mask) {
    const x = p % w, y = (p - x) / w;
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      if (!inside(x + dx, y + dy)) continue;
      const q = p + dx + dy * w;
      const a = orig(p), b = orig(q);
      if (a === b) continue;
      if (silhouette && a !== 0 && b !== 0) continue;
      // A step: a line next to this one (across the border) has no border
      // here, so the edge turns a corner at this spot.
      const sameBorder = (X: number, Y: number) => {
        if (!inside(X, Y) || !inside(X + dx, Y + dy)) return false;
        return orig(Y * w + X) === a && orig((Y + dy) * w + X + dx) === b;
      };
      if (sameBorder(x - dy, y - dx) && sameBorder(x + dy, y + dx)) continue;
      for (let k = 1; k < drawings; k++) {
        if (hash(zone.seed * 31 + k, p, dx) < amount) moves.push([k, p, q, hash(k, p, zone.seed + dx * 7)]);
      }
    }
  }
  moves.sort((u, v) => u[3] - v[3]);
  for (const [k, p, q, r] of moves) {
    // Which way the border slides: p takes q's colour, or q takes p's.
    const [from, to] = hash(p, k, zone.seed + 3) < 0.5 ? [p, q] : [q, p];
    const d = cur[k - 1];
    if (changed[k - 1].has(from)) continue;
    const c = d[from];
    if (!move(k, to, c, from)) continue;
    // Sometimes a second pixel further along.
    if (r < FAR * amount) {
      const beyond = to + (to - from);
      if (beyond >= 0 && beyond < n && Math.abs((beyond % w) - (to % w)) <= 1 && inZone[beyond] && d[beyond] === orig(to)) move(k, beyond, c, from);
    }
  }

  const at: Int32Array[] = [];
  const from: Int32Array[] = [];
  const anchor: Int32Array[] = [];
  changed.forEach((ch, k) => {
    const ps = [...ch.keys()].sort((u, v) => u - v);
    at.push(Int32Array.from(ps));
    from.push(Int32Array.from(ps, (p) => source[k].get(p)!));
    // Changes within two pixels of each other form a group led by its first pixel.
    const lead = new Map<number, number>(ps.map((p) => [p, p]));
    const find = (p: number): number => { while (lead.get(p) !== p) p = lead.get(p)!; return p; };
    for (const p of ps) {
      const x = p % w;
      for (let dy = 0; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const X = x + dx, q = p + dy * w + dx;
        if ((dy === 0 && dx <= 0) || X < 0 || X >= w || !lead.has(q)) continue;
        const a = find(p), b = find(q);
        if (a !== b) lead.set(Math.max(a, b), Math.min(a, b));
      }
    }
    anchor.push(Int32Array.from(ps, find));
  });
  return { at, from, anchor };
}

/** Which drawing shows at loop phase `ph`, `lag` cycles late. */
function drawingAt(z: Zone, n: number, ph: number, lag: number) {
  const def = getBehaviour("boil");
  // Whole passes through the drawings per loop, so it wraps seamlessly; the
  // same number per SPEED_REF seconds whatever the loop length, so it keeps its pace.
  const cyc = cycles(Math.max(1, Math.round((param(z.params, def, "rate") * SPEED_REF) / n)));
  const t = cyc * ph + param(z.params, def, "delay") - lag;
  return Math.floor((t - Math.floor(t)) * n) % n;
}

export function renderBoil(
  img: PixelImage, z: Zone, b: Boil, ph: number, out: Uint32Array,
  /** Wave: per image pixel, how many cycles later the next drawing gets there. */
  lag: Float32Array | null = null,
) {
  const n = b.at.length + 1;
  if (n < 2) return;
  const k0 = drawingAt(z, n, ph, 0);
  for (let k = 1; k < n; k++) {
    const at = b.at[k - 1], from = b.from[k - 1], anchor = b.anchor[k - 1];
    for (let i = 0; i < at.length; i++) {
      if ((lag ? drawingAt(z, n, ph, lag[anchor[i]]) : k0) !== k) continue;
      // Transparent pixels keep their own RGB.
      const c = img.data[from[i]];
      out[at[i]] = A(c) === 0 ? img.data[at[i]] & 0x00ffffff : c;
    }
  }
}

export const boilMode: Mode<Boil> = {
  overlay: false,
  compile: (img, zone, c) => compileBoil(img, zone, c.mask, c.inZone),
  render: (img, z, c, s, t, out) => renderBoil(img, z, s, t, out, effectLag(img, z, c)),
};
