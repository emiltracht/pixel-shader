import { getBehaviour, isWholeLayer, markedPaint, param } from "./behaviours";
import { growPieces, objectPieces, splitPieces, splitPiecesClassic, stemDistance, strokeLength, type SliceShape } from "./segment";
import { detectBlades, type Blades } from "./blades";
import type { PixelImage, Zone } from "./types";
import { A, colorDist, hash, luma, rng, clamp } from "./util";
import { upscaleZone, type Upscaled } from "./classic";
import { compileLetters, type Letters } from "./letters";
import { compileParallax, type Parallax } from "./parallax";
import { compileMode, type ModeState } from "./modes";
import { windAlong } from "./wind";

/**
 * Everything about a zone that only changes when its mask or structural
 * params change. Per-frame rendering reads these arrays and does very little
 * work itself.
 */
export interface CompiledZone {
  key: string;
  zoneId: number;
  /** Every pixel in the zone (image indices), used for gap filling. */
  mask: Int32Array;
  /** Shadow colour per mask pixel ("Shadow" gap mode). */
  shadow: Uint32Array;
  /** Nearest colour outside the zone per mask pixel ("Fill" gap mode). */
  fill: Uint32Array;
  /** Colours that touch the zone's edge in the original art. */
  edgeColours: Set<number>;
  /** Image pixels on or next to the zone's outer edge. */
  nearEdge: Uint8Array;
  /** The art's outline colour along the zone's edge, if it has one. */
  outline: number | null;
  /**
   * Classic behaviours split into pieces: per piece (in draw order) its
   * range in `px`, bounding box and RotSprite upscale; `pieceOf` maps image
   * pixels to piece ids. Null when the zone moves as one object.
   */
  pieceRanges: [number, number][] | null;
  pieceBoxes: { x0: number; y0: number; x1: number; y1: number }[] | null;
  pieceOf: Int32Array | null;
  pieceUps: Upscaled[] | null;
  /** Rotate only: RotSprite-style upscale of the zone (null = nearest). */
  up: Upscaled | null;
  /** Membership lookup over the whole image. */
  inZone: Uint8Array;
  /** Per draw pixel: 1 when it belongs to a zone stacked on this one. Null when none is. */
  carried: Uint8Array | null;
  /** Opaque zone pixels in draw order (back to front). */
  px: Int32Array;
  xs: Int32Array;
  ys: Int32Array;
  piece: Int32Array;
  /** Per-pixel weights. Bend weight for grass/hanging/breathe, position along the strand for wind, otherwise null. */
  wa: Float32Array | null;
  /** Secondary weight: breathe widening (-1..1 across the body). */
  wb: Float32Array | null;
  /**
   * Breathe: when each pixel's column steps on each rise seam (3 per pixel),
   * then when its row steps on each widen seam (3 more), 0..1 through the
   * breath. See `breatheTimes`.
   */
  breath: Float32Array | null;
  /** Palette index per draw pixel, and ramps to step colours brighter/darker. */
  pal: Uint16Array;
  palette: Uint32Array;
  palUp: Uint16Array;
  palDown: Uint16Array;
  /** Luminance percentile (0..1) of each draw pixel within the zone. */
  lumRank: Float32Array;
  pieceCount: number;
  pieceCx: Float32Array;
  pieceCy: Float32Array;
  /** Three stable random numbers per piece, for variation. */
  pieceRand: Float32Array;
  /**
   * 0..1 per piece: how "outer" it is. Mix of brightness (lit clumps face
   * the viewer) and how much of it touches the zone's silhouette.
   */
  pieceOuter: Float32Array;
  /**
   * Grass: how far along its shape each draw pixel is from
   * where the shape is rooted (px, see `stemDistance`), and how long that
   * shape is; per piece, its average. Null for other behaviours.
   */
  stem: Float32Array | null;
  stemSpan: Float32Array | null;
  pieceStem: Float32Array | null;
  pieceStemSpan: Float32Array | null;
  /**
   * Grass with Each blade: per draw pixel, the image pixel whose
   * colour shows there when its blade bends away (-1: the gap fill's), so
   * the ground between the blades shows instead of the blade twice. Null
   * otherwise.
   */
  under: Int32Array | null;
  /**
   * Grass with Each blade: per piece, how much further than Bend
   * its free end goes. Tips move by the blade's length: a field of long
   * blades bends further than short tufts, a blade much shorter than the
   * ones around it less. Null otherwise.
   */
  pieceReach: Float32Array | null;
  /** The most any piece's free end goes, times Bend (1 without `pieceReach`). */
  bendScale: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  /** What the behaviour works out for itself (modes.ts), null for the rest. */
  mode: ModeState | null;
  /**
   * Per image pixel, how far it is from the nearest transparent pixel of the
   * layer (capped at 255). Null when the layer has no transparency.
   */
  edgeDist: Uint8Array | null;
  /** Sky, Parallax: the bands and their tile widths. */
  parallax: Parallax | null;
  /** Text wave: the letters. */
  letters: Letters | null;
  /** Breathe only: the rise axis and the zone's extent along/across it. */
  axis: BreatheAxis | null;
}

export interface BreatheAxis {
  ax: number;
  ay: number;
  tMin: number;
  tMax: number;
  sMin: number;
  sMax: number;
}

/** The K paint is on: Falling leaves let go of the painted tree, rain and snow land on the painted ground. */
const paintedTree = (zone: Zone) => {
  const m = markedPaint(zone.behaviour);
  return !!m && !!zone.tree?.length && param(zone.params, getBehaviour(zone.behaviour), m.param) === m.value;
};

/** A short fingerprint of the painted tree's pixels. */
function treeKey(tree: number[]) {
  let a = 0;
  for (const p of tree) a = (Math.imul(a, 31) + p) | 0;
  return `tree:${tree.length}:${a}`;
}

/** Cache key: compile again only when one of these changes. `riders`: zones stacked on it (see `compileZone`). */
export function compileKey(zone: Zone, labelsVersion: number, riders: number[] = []) {
  const def = getBehaviour(zone.behaviour);
  const structural = def.params
    .filter((p) => p.structural)
    .map((p) => `${p.id}=${param(zone.params, def, p.id)}`)
    .join(",");
  // Breathe positions depend only on the rise axis (seams are applied per frame).
  const extra =
    zone.behaviour === "breathe"
      ? String(param(zone.params, def, "direction"))
      : zone.behaviour === "grass" || zone.behaviour === "hanging"
        ? String(param(zone.params, def, "stiffness"))
        : zone.behaviour === "stars" || zone.behaviour === "rain" || zone.behaviour === "snow"
          ? `${zone.color}|${JSON.stringify(zone.colors ?? {})}|${JSON.stringify(zone.stamps ?? [])}|${paintedTree(zone) ? treeKey(zone.tree!) : ""}` // built-in shapes use the colour
          : zone.behaviour === "falling" || zone.behaviour === "drip" || zone.behaviour === "wind"
            ? paintedTree(zone) ? treeKey(zone.tree!) : ""
          : zone.behaviour === "boil"
            ? String(param(zone.params, def, "wave") > 0) // drawings shown side by side keep their moves apart
            : "";
  return `${zone.behaviour}|${zone.seed}|${structural}|${extra}|${labelsVersion}${riders.length ? `|on:${riders.join(",")}` : ""}`;
}

/** The four directions a gap-fill ray looks in: sideways first. */
const RAYS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

export function compileZone(
  img: PixelImage,
  labels: Uint8Array,
  zone: Zone,
  labelsVersion: number,
  /** Manual piece marks (one id per image pixel), used when Split = Manual. */
  marks?: Uint8Array,
  /** Zones stacked on this one: their pixels are part of it too, so it carries them. */
  riders: number[] = [],
): CompiledZone {
  const { w, h, data } = img;
  const def = getBehaviour(zone.behaviour);
  const P = (id: string) => param(zone.params, def, id);
  const id = zone.id;

  // ---- membership --------------------------------------------------------
  const mine = new Uint8Array(256);
  mine[id] = 1;
  for (const r of riders) mine[r & 255] = 1;
  let total = 0;
  for (let i = 0; i < labels.length; i++) if (mine[labels[i]]) total++;
  if (isWholeLayer(zone) && zone.behaviour !== "stars") total = labels.length;
  const mask = new Int32Array(total);
  const inZone = new Uint8Array(w * h);
  let opaque = 0;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  // Light effects on a whole layer cover every pixel, painted or not.
  const whole = isWholeLayer(zone) && zone.behaviour !== "stars";
  for (let i = 0, k = 0; i < labels.length; i++) {
    if (!mine[labels[i]] && !whole) continue;
    mask[k++] = i;
    inZone[i] = 1;
    if (A(data[i]) > 0) opaque++;
    const x = i % w;
    const y = (i - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const pixels = new Int32Array(opaque);
  for (let i = 0, k = 0; i < mask.length; i++) if (A(data[mask[i]]) > 0) pixels[k++] = mask[i];

  // ---- pieces ------------------------------------------------------------
  // Manual split uses the artist's marks when the zone has any; otherwise
  // (and for Auto) the zone is cut along its outlines automatically.
  const split = () => {
    if (marks && P("split") === 1) {
      // Only its own marks: the zones stacked on it keep theirs.
      if (riders.length) marks = marks.map((m, i) => (labels[i] === id ? m : 0));
      for (let i = 0; i < pixels.length; i++) if (marks[pixels[i]]) return growPieces(img, pixels, marks);
    }
    // Whole-object behaviours: Auto means every separate object.
    if (OPT_IN_SPLIT.has(zone.behaviour)) return objectPieces(img, pixels);
    // Grass and Sky cut along the art's shapes; the others as before.
    const shape = sliceShape();
    return shape ? splitPieces(img, pixels, P("pieceSize"), zone.seed, shape) : splitPiecesClassic(img, pixels, P("pieceSize"), zone.seed);
  };
  // Grass and hanging, Each blade: every blade found whole, root to tip (Manual split
  // keeps the artist's pieces).
  const blades: Blades | null = (zone.behaviour === "grass" || zone.behaviour === "hanging") && P("blades") === 2 && P("split") === 0
    ? detectBlades(img, pixels, zone.behaviour === "hanging")
    : null;
  // Grass: as long as a blade, as wide as a tuft.
  const strand = zone.behaviour === "grass"
    ? Math.max(2, P("blades") === 1 ? P("bladeLength") : blades ? blades.typical : strokeLength(img, pixels))
    : 0;
  // Where each pixel lies along its blade.
  const stemOf = blades
    ? { dist: blades.arc, span: Float32Array.from(blades.blade, (b) => (b >= 0 ? Math.max(1, blades.length[b]) : 1)) }
    : strand ? stemDistance(img, pixels, false) : null;
  const sliceShape = (): SliceShape | undefined => {
    const s = P("pieceSize");
    // Pieces are consecutive segments along the stem.
    if (strand) return { w: s, h: Math.max(s, strand), along: 0.5, path: stemOf!.dist, pathReach: Math.max(s, strand) * 1.5 };
    if (stemOf) return { w: s, h: s, path: stemOf.dist, pathReach: s * 2.5 };
    // Sky: wide puffs, joined along their streaks and shading bands first.
    if (zone.behaviour === "clouds") return { w: s * 1.3, h: s * 0.8, along: 0.7, noWalls: true };
    return undefined;
  };
  let piece: Int32Array;
  let pieceCount: number;
  // Text wave: every letter is a piece (the background around them is piece 0).
  const letters = zone.behaviour === "letters" ? compileLetters(img, mask, inZone) : null;
  switch (zone.behaviour) {
    case "letters": {
      const of = new Map<number, number>();
      for (let k = 0; k < letters!.count; k++) for (let i = letters!.ranges[k]; i < letters!.ranges[k + 1]; i++) of.set(letters!.pixels[i], k + 1);
      piece = Int32Array.from(pixels, (p) => of.get(p) ?? 0);
      pieceCount = letters!.count + 1;
      break;
    }
    case "leaves":
    case "grass":
    case "hanging":
    case "flicker": {
      if (blades) {
        // The ground between the blades is piece 0 and stays put.
        piece = Int32Array.from(blades.blade, (b) => b + 1);
        pieceCount = blades.count + 1;
        break;
      }
      const r = split();
      piece = r.piece;
      pieceCount = r.count;
      break;
    }
    case "wind": {
      // Every separate strand moves on its own.
      const r = objectPieces(img, pixels);
      piece = r.piece;
      pieceCount = r.count;
      break;
    }
    case "clouds": {
      if (P("mode") === 0) {
        const r = split();
        piece = r.piece;
        pieceCount = r.count;
      } else {
        piece = new Int32Array(pixels.length);
        pieceCount = 1;
      }
      break;
    }
    case "water": {
      // Horizontal bands of rows; each band slides as one.
      const band = Math.max(1, Math.round(P("band")));
      piece = new Int32Array(pixels.length);
      for (let i = 0; i < pixels.length; i++) {
        const y = Math.floor(pixels[i] / w);
        piece[i] = Math.floor((y - y0) / band);
      }
      pieceCount = y1 < y0 ? 0 : Math.floor((y1 - y0) / band) + 1;
      break;
    }
    default:
      // Whole-object behaviours split only when asked to (Split: Auto or
      // Manual); then every piece moves as an object of its own.
      if (OPT_IN_SPLIT.has(zone.behaviour) && P("split") !== 0 && pixels.length > 0) {
        const r = split();
        piece = r.piece;
        pieceCount = r.count;
      } else {
        piece = new Int32Array(pixels.length);
        pieceCount = pixels.length > 0 ? 1 : 0;
      }
  }

  // ---- per-piece stats ---------------------------------------------------
  const pieceCx = new Float32Array(pieceCount);
  const pieceCy = new Float32Array(pieceCount);
  const pieceLum = new Float32Array(pieceCount);
  const pieceMaxY = new Float32Array(pieceCount);
  const pieceMinY = new Float32Array(pieceCount).fill(Infinity);
  const pieceN = new Int32Array(pieceCount);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    const k = piece[i];
    pieceCx[k] += x;
    pieceCy[k] += y;
    pieceLum[k] += luma(data[p]);
    if (y > pieceMaxY[k]) pieceMaxY[k] = y;
    if (y < pieceMinY[k]) pieceMinY[k] = y;
    pieceN[k]++;
  }
  for (let k = 0; k < pieceCount; k++) {
    const c = Math.max(1, pieceN[k]);
    pieceCx[k] /= c;
    pieceCy[k] /= c;
    pieceLum[k] /= c;
  }
  // Outer-ness: silhouette contact + relative brightness.
  const pieceEdge = new Float32Array(pieceCount);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    const open =
      (x === 0 || !inZone[p - 1]) || (x === w - 1 || !inZone[p + 1]) ||
      (y === 0 || !inZone[p - w]) || (y === h - 1 || !inZone[p + w]);
    if (open) pieceEdge[piece[i]]++;
  }
  let lumLo = Infinity, lumHi = -Infinity;
  for (let k = 0; k < pieceCount; k++) {
    lumLo = Math.min(lumLo, pieceLum[k]);
    lumHi = Math.max(lumHi, pieceLum[k]);
  }
  const pieceOuter = new Float32Array(pieceCount);
  for (let k = 0; k < pieceCount; k++) {
    const edge = Math.min(1, (pieceEdge[k] / Math.max(1, Math.sqrt(pieceN[k]))) * 0.6);
    const lit = lumHi > lumLo ? (pieceLum[k] - lumLo) / (lumHi - lumLo) : 1;
    pieceOuter[k] = 0.5 * edge + 0.5 * lit;
  }

  const rand = rng(zone.seed * 31337 + zone.id);
  const pieceRand = new Float32Array(pieceCount * 3);
  for (let k = 0; k < pieceRand.length; k++) pieceRand[k] = rand();

  // ---- draw order --------------------------------------------------------
  // Leaves: brighter (lit, nearer) clumps draw over darker ones. Grass and
  // hanging: lower on screen = nearer. Everything else: any stable order.
  const rank = new Float32Array(pieceCount);
  for (let k = 0; k < pieceCount; k++) {
    rank[k] =
      // Text wave: the background first, then the letters left to right.
      zone.behaviour === "letters" ? k
      // Each blade: the ground behind every blade.
      : blades && k === 0 ? -1e9
      : zone.behaviour === "grass" || zone.behaviour === "hanging" || zone.behaviour === "wind" || OPT_IN_SPLIT.has(zone.behaviour)
        ? pieceMaxY[k] + pieceRand[k * 3] * 0.5
        : pieceLum[k] + pieceRand[k * 3] * 0.01;
  }
  const pieceOrder = Array.from({ length: pieceCount }, (_, k) => k).sort((a, b) => rank[a] - rank[b]);
  const pieceSlot = new Int32Array(pieceCount);
  pieceOrder.forEach((k, slot) => (pieceSlot[k] = slot));
  // By draw slot, then by position: `pixels` is already in position order,
  // so a stable bucket pass per slot does it without a comparison sort.
  const slotStart = new Int32Array(pieceCount + 1);
  for (let i = 0; i < pixels.length; i++) slotStart[pieceSlot[piece[i]] + 1]++;
  for (let k = 0; k < pieceCount; k++) slotStart[k + 1] += slotStart[k];
  const order = new Int32Array(pixels.length);
  for (let i = 0; i < pixels.length; i++) order[slotStart[pieceSlot[piece[i]]]++] = i;
  const px = new Int32Array(pixels.length);
  const sortedPiece = new Int32Array(pixels.length);
  const stem = stemOf ? new Float32Array(pixels.length) : null;
  const stemSpan = stemOf ? new Float32Array(pixels.length) : null;
  const under = blades ? new Int32Array(pixels.length) : null;
  const xs = new Int32Array(pixels.length);
  const ys = new Int32Array(pixels.length);
  for (let i = 0; i < order.length; i++) {
    const p = pixels[order[i]];
    px[i] = p;
    sortedPiece[i] = piece[order[i]];
    if (stemOf) {
      stem![i] = stemOf.dist[order[i]];
      stemSpan![i] = stemOf.span[order[i]];
    }
    if (under) under[i] = blades!.under[order[i]];
    xs[i] = p % w;
    ys[i] = (p - xs[i]) / w;
  }

  let pieceStem: Float32Array | null = null;
  let pieceStemSpan: Float32Array | null = null;
  if (stem && stemSpan) {
    pieceStem = new Float32Array(pieceCount);
    pieceStemSpan = new Float32Array(pieceCount);
    for (let i = 0; i < px.length; i++) {
      pieceStem[sortedPiece[i]] += stem[i];
      pieceStemSpan[sortedPiece[i]] = Math.max(pieceStemSpan[sortedPiece[i]], stemSpan[i]);
    }
    for (let k = 0; k < pieceCount; k++) pieceStem[k] /= Math.max(1, pieceN[k]);
  }

  // Each blade: tips move by the blade's length. Bend is what a blade about
  // 24 px long does; a field of longer ones bends further (but not as much
  // further as they're longer), and each blade by its length against the
  // typical one: from a third, for stubs, to a quarter more.
  let pieceReach: Float32Array | null = null;
  if (blades) {
    pieceReach = new Float32Array(pieceCount);
    const field = Math.sqrt(clamp(blades.typical / 24, 1, 4));
    for (let b = 0; b < blades.count; b++) {
      pieceReach[b + 1] = field * (blades.typical > 0 ? clamp(blades.length[b] / blades.typical, 0.3, 1.25) : 1);
    }
  }

  // ---- weights -----------------------------------------------------------
  let wa: Float32Array | null = null;
  let wb: Float32Array | null = null;
  let breath: Float32Array | null = null;
  let axis: BreatheAxis | null = null;
  if (zone.behaviour === "grass" || zone.behaviour === "hanging") {
    wa = blades
      ? bladeWeights(sortedPiece, stem!, stemSpan!, P("stiffness"))
      : P("anchor") === 0
      ? tuftWeights(sortedPiece, ys, pieceMinY, pieceMaxY, zone.behaviour === "grass", P("stiffness"), strand)
      : bendWeights(px, ys, inZone, w, h, zone.behaviour === "grass", P("stiffness"));
  } else if (zone.behaviour === "wind") {
    let roots: Uint8Array | null = null;
    if (paintedTree(zone)) {
      roots = new Uint8Array(w * h);
      for (const p of zone.tree!) if (p >= 0 && p < roots.length) roots[p] = 1;
    }
    [wa, wb] = windAlong(img, px, xs, ys, sortedPiece, pieceCount, P("roots"), roots);
  } else if (zone.behaviour === "breathe") {
    if (pieceCount > 1) {
      // Several creatures in one zone: each breathes around its own body.
      wa = new Float32Array(px.length);
      wb = new Float32Array(px.length);
      for (const [s0, s1] of ranges(sortedPiece)) {
        const [pa, pb] = breatheWeights(xs.subarray(s0, s1), ys.subarray(s0, s1), P("direction"));
        wa.set(pa, s0);
        wb.set(pb, s0);
      }
    } else {
      [wa, wb, axis] = breatheWeights(xs, ys, P("direction"));
    }
    breath = new Float32Array(px.length * 6);
    for (const [s0, s1] of pieceCount > 1 ? ranges(sortedPiece) : [[0, px.length]]) {
      breath.set(breatheTimes(xs.subarray(s0, s1), ys.subarray(s0, s1), wb!.subarray(s0, s1), P("direction"), zone.seed), s0 * 6);
    }
  } else if (zone.behaviour === "fire") {
    // Height above the base of each column of flame: 0 at the base, 1 at the tip.
    wa = bendWeights(px, ys, inZone, w, h, true, 1);
  }

  // ---- palette & ramps ---------------------------------------------------
  // A zone carrying others steps only through its own colours, never into theirs.
  const { pal, palette, palUp, palDown } = buildRamps(data, px, riders.length ? (p) => labels[p] === id : null);
  const lumRank = luminanceRank(data, px, pal, palette);

  // ---- shadow colours for gaps --------------------------------------------
  const shadow = new Uint32Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    const p = mask[i];
    const x = p % w;
    const y = (p - x) / w;
    let best = data[p];
    let bestL = A(best) > 0 ? luma(best) : 1e9;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const c = data[ny * w + nx];
        if (A(c) === 0) continue;
        const l = luma(c);
        if (l < bestL) { bestL = l; best = c; }
      }
    }
    shadow[i] = best;
  }

  // ---- fill colours for gaps -----------------------------------------------
  // Every zone pixel looks for the nearest pixel outside the zone in the four
  // directions; the colours vote, nearer ones counting more. Backgrounds in
  // pixel art are mostly layered horizontally (sky bands, horizon, ground),
  // so the sideways rays win when there are any: rows of sky continue as
  // rows of sky.
  const fill = new Uint32Array(mask.length);
  if (mask.length === w * h) {
    // No ray can leave a zone covering the canvas.
    fill.set(data.subarray(0, mask.length));
  } else {
    // Where each ray leaves the zone, found with one scan per row and column
    // (walking every ray pixel by pixel is too slow on big zones). Stops
    // outside the image (-1, w or h) mean the ray found nothing.
    const stopL = new Int32Array(w * h), stopR = new Int32Array(w * h);
    const stopU = new Int32Array(w * h), stopD = new Int32Array(w * h);
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = 0, last = -1; x < w; x++) {
        stopL[row + x] = last;
        if (!inZone[row + x]) last = x;
      }
      for (let x = w - 1, next = w; x >= 0; x--) {
        stopR[row + x] = next;
        if (!inZone[row + x]) next = x;
      }
    }
    for (let x = x0; x <= x1; x++) {
      for (let y = 0, last = -1; y < h; y++) {
        stopU[y * w + x] = last;
        if (!inZone[y * w + x]) last = y;
      }
      for (let y = h - 1, next = h; y >= 0; y--) {
        stopD[y * w + x] = next;
        if (!inZone[y * w + x]) next = y;
      }
    }
    // The votes, in the order the colours came up (at most one per ray).
    const voteCol = [0, 0, 0, 0], voteV = [0, 0, 0, 0];
    const ok = (X: number, Y: number) => X >= 0 && Y >= 0 && X < w && Y < h && !inZone[Y * w + X];
    for (let i = 0; i < mask.length; i++) {
      const p = mask[i];
      const x = p % w;
      const y = (p - x) / w;
      let votes = 0;
      let sideways = 0;
      for (let r = 0; r < RAYS.length; r++) {
        const dx = RAYS[r][0], dy = RAYS[r][1];
        // Vertical rays only matter when there's nothing to either side.
        if (dy !== 0 && sideways === 2) break;
        const cx = dx > 0 ? stopR[p] : dx < 0 ? stopL[p] : x;
        const cy = dy > 0 ? stopD[p] : dy < 0 ? stopU[p] : y;
        const d = Math.abs(cx - x) + Math.abs(cy - y);
        if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
        if (dy === 0) sideways++;
        // The ray's colour is the most common of the first three pixels it
        // finds outside, so a lone detail (a star) doesn't get smeared.
        const a0 = data[cy * w + cx];
        let col = a0;
        const bx = cx + dx, by = cy + dy, ex = cx + 2 * dx, ey = cy + 2 * dy;
        if (ok(bx, by) && ok(ex, ey)) {
          const a1 = data[by * w + bx], a2 = data[ey * w + ex];
          if (a0 !== a1 && a0 !== a2 && a1 === a2) col = a1;
        }
        let j = 0;
        while (j < votes && voteCol[j] !== col) j++;
        if (j === votes) { voteCol[votes] = col; voteV[votes++] = 0; }
        voteV[j] += 1 / d;
      }
      let best = data[p], bestV = 0;
      for (let j = 0; j < votes; j++) if (voteV[j] > bestV) { bestV = voteV[j]; best = voteCol[j]; }
      // A zone covering the whole image has no surroundings: keep the art.
      fill[i] = best;
    }
  }

  // ---- outline -------------------------------------------------------------
  // Colours on the zone's edge (next to outside or transparency). If one
  // dark colour dominates the edge, that's the art's outline.
  const edgeCount = new Map<number, number>();
  let edgeTotal = 0;
  let lumSum = 0;
  const nearEdge = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    lumSum += luma(data[p]);
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
      !inZone[p - 1] || A(data[p - 1]) === 0 || !inZone[p + 1] || A(data[p + 1]) === 0 ||
      !inZone[p - w] || A(data[p - w]) === 0 || !inZone[p + w] || A(data[p + w]) === 0) {
      edgeCount.set(data[p], (edgeCount.get(data[p]) ?? 0) + 1);
      edgeTotal++;
      // The same edge pixels seed the 3×3 neighbourhood used by gap filling.
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h) nearEdge[Y * w + X] = 1;
      }
    }
  }
  let outline: number | null = null;
  let top = 0;
  for (const [col, k] of edgeCount) if (k > top) { top = k; outline = col; }
  if (outline !== null) {
    // A real outline is dark, covers much of the edge, and is thin: most
    // pixels of that colour sit on the edge. A zone painted over part of a
    // background (water, a wall) fails the last test and has no outline.
    let total = 0;
    for (let i = 0; i < pixels.length; i++) if (data[pixels[i]] === outline) total++;
    if (top < edgeTotal * 0.4 || top < total * 0.5 || luma(outline) > lumSum / Math.max(1, pixels.length)) outline = null;
  }
  const edgeColours = new Set(edgeCount.keys());
  // ---- pieces as objects (classic behaviours with Split on) -----------------
  // Each piece's pixel range in draw order, its bounding box, and a lookup
  // from image pixel to piece.
  let pieceRanges: [number, number][] | null = null;
  let pieceBoxes: { x0: number; y0: number; x1: number; y1: number }[] | null = null;
  let pieceOf: Int32Array | null = null;
  if (pieceCount > 1 && OPT_IN_SPLIT.has(zone.behaviour)) {
    pieceRanges = ranges(sortedPiece);
    pieceOf = new Int32Array(w * h).fill(-1);
    pieceBoxes = pieceRanges.map(([s0, s1]) => {
      let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
      for (let i = s0; i < s1; i++) {
        pieceOf![px[i]] = sortedPiece[i];
        bx0 = Math.min(bx0, xs[i]); bx1 = Math.max(bx1, xs[i]);
        by0 = Math.min(by0, ys[i]); by1 = Math.max(by1, ys[i]);
      }
      return { x0: bx0, y0: by0, x1: bx1, y1: by1 };
    });
  }

  // Smooth turning draws from a copy of the art made now, which would leave
  // out what the zones stacked on it do: those turn pixel by pixel.
  const smoothRotate = zone.behaviour === "rotate" && (P("quality") === 0 || P("quality") === 1) && pixels.length > 0 && !riders.length;
  const up = smoothRotate && !pieceRanges ? upscaleZone(img, (q) => inZone[q] === 1, { x0, y0, x1, y1 }) : null;
  const pieceUps = smoothRotate && pieceRanges
    ? pieceRanges.map(([s0], k) => {
        const id = sortedPiece[s0];
        return upscaleZone(img, (q) => pieceOf![q] === id, pieceBoxes![k]);
      })
    : null;

  let tree: Uint8Array | null = null;
  if (paintedTree(zone)) {
    tree = new Uint8Array(w * h);
    for (const p of zone.tree!) if (p >= 0 && p < tree.length) tree[p] = 1;
  }
  const parallax = zone.behaviour === "clouds" && P("mode") === 1 && mask.length ? compileParallax(img, inZone, { x0, y0, x1: Math.max(x0, x1), y1: Math.max(y0, y1) }, P("layers")) : null;
  const edge = edgeDistance(img);

  const cz: CompiledZone = {
    key: compileKey(zone, labelsVersion, riders),
    carried: riders.length ? Uint8Array.from(px, (p) => (labels[p] === id ? 0 : 1)) : null,
    mode: null,
    parallax,
    letters,
    edgeDist: edge.any ? edge.dist : null,
    zoneId: id,
    mask,
    shadow,
    fill,
    pieceRanges,
    pieceBoxes,
    pieceOf,
    pieceUps,
    edgeColours,
    nearEdge,
    outline,
    up,
    inZone,
    px,
    xs,
    ys,
    piece: sortedPiece,
    wa,
    wb,
    breath,
    pal,
    palette,
    palUp,
    palDown,
    lumRank,
    pieceCount,
    pieceCx,
    pieceCy,
    pieceRand,
    pieceOuter,
    stem,
    stemSpan,
    pieceStem,
    pieceStemSpan,
    under,
    pieceReach,
    bendScale: pieceReach ? Math.max(1, ...pieceReach) : 1,
    bbox: { x0, y0, x1: Math.max(x0, x1), y1: Math.max(y0, y1) },
    axis,
  };
  cz.mode = compileMode(img, zone, cz, tree);
  return cz;
}

/**
 * Grass / hanging, "Each tuft" anchoring: every piece bends from its own
 * base (lowest row for grass, highest for hanging). Works for big painted
 * fields, where blades grow at every depth, not just along the zone's edge.
 */
function tuftWeights(
  piece: Int32Array, ys: Int32Array, minY: Float32Array, maxY: Float32Array,
  anchorBottom: boolean, stiffness: number, strand: number,
) {
  const wa = new Float32Array(piece.length);
  for (let i = 0; i < piece.length; i++) {
    const k = piece[i];
    const len = Math.max(1, maxY[k] - minY[k]);
    const t = anchorBottom ? (maxY[k] - ys[i]) / len : (ys[i] - minY[k]) / len;
    // A piece much shorter than the blades around it (a stub, a tip peeking
    // out between them, far-off grass) swings less: tips move by their length.
    const reach = strand > 0 ? clamp((len + 1) / strand, 0.4, 1) : 1;
    wa[i] = Math.pow(clamp(t, 0, 1), stiffness) * reach;
  }
  return wa;
}

/**
 * Grass / hanging, Each blade: every blade bends from its root, more the
 * further along it (`arc` of `span`), the tip most. The ground (piece 0)
 * stays put.
 */
function bladeWeights(piece: Int32Array, arc: Float32Array, span: Float32Array, stiffness: number) {
  const wa = new Float32Array(piece.length);
  for (let i = 0; i < piece.length; i++) if (piece[i] !== 0) wa[i] = Math.pow(clamp(arc[i] / span[i], 0, 1), stiffness);
  return wa;
}

/**
 * Grass / hanging, "Zone edge" anchoring: for each column, find the vertical
 * runs of zone pixels.
 * The anchored end of a run (bottom for grass, top for hanging) gets weight 0
 * and the free end weight 1, shaped by `stiffness`. Offsets are multiplied by
 * this, so roots stay planted while tips swing.
 */
function bendWeights(
  px: Int32Array, ys: Int32Array, inZone: Uint8Array,
  w: number, h: number, anchorBottom: boolean, stiffness: number,
) {
  const wa = new Float32Array(px.length);
  const runTop = new Int32Array(w * h);
  const runBottom = new Int32Array(w * h);
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!inZone[y * w + x]) { y++; continue; }
      const top = y;
      while (y < h && inZone[y * w + x]) y++;
      const bottom = y - 1;
      for (let yy = top; yy <= bottom; yy++) {
        runTop[yy * w + x] = top;
        runBottom[yy * w + x] = bottom;
      }
    }
  }
  for (let i = 0; i < px.length; i++) {
    const p = px[i];
    const top = runTop[p];
    const bottom = runBottom[p];
    const len = Math.max(1, bottom - top);
    const t = anchorBottom ? (bottom - ys[i]) / len : (ys[i] - top) / len;
    wa[i] = Math.pow(clamp(t, 0, 1), stiffness);
  }
  return wa;
}

/**
 * Breathe: `wa` is each pixel's position along the rise axis (0 = planted
 * side, 1 = far side) and `wb` its signed position across the body (-1..1).
 * The renderer places fixed stretch/widen seams against these.
 */
function breatheWeights(
  xs: Int32Array, ys: Int32Array, dirDeg: number,
): [Float32Array, Float32Array, BreatheAxis | null] {
  const n = xs.length;
  const wa = new Float32Array(n);
  const wb = new Float32Array(n);
  if (n === 0) return [wa, wb, null];
  const a = (dirDeg * Math.PI) / 180;
  const ax = Math.cos(a);
  const ay = -Math.sin(a);
  const bx = -ay;
  const by = ax;
  let tMin = Infinity, tMax = -Infinity, sMin = Infinity, sMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const t = xs[i] * ax + ys[i] * ay;
    const s = xs[i] * bx + ys[i] * by;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const span = Math.max(1, tMax - tMin);
  const sMid = (sMin + sMax) / 2;
  const sHalf = Math.max(1, (sMax - sMin) / 2);
  for (let i = 0; i < n; i++) {
    wa[i] = (xs[i] * ax + ys[i] * ay - tMin) / span;
    wb[i] = clamp((xs[i] * bx + ys[i] * by - sMid) / sHalf, -1, 1);
  }
  return [wa, wb, { ax, ay, tMin, tMax, sMin, sMax }];
}

/**
 * Breathe: when each column steps up, as a fraction of the breath. The
 * middle of the body first, rolling outward to the sides, one column at a
 * time. Ranked, so the moments are spread evenly and a column or two steps
 * on every frame. Rows get the same for the widening (middle row first),
 * each side on its own.
 */
function breatheTimes(xs: Int32Array, ys: Int32Array, wb: Float32Array, dirDeg: number, seed: number) {
  const n = xs.length;
  const out = new Float32Array(n * 6);
  const a = (dirDeg * Math.PI) / 180;
  const ax = Math.cos(a), ay = -Math.sin(a);
  const across = new Int32Array(n), along = new Int32Array(n), side = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    across[i] = Math.round(xs[i] * -ay + ys[i] * ax);
    along[i] = Math.round(xs[i] * ax + ys[i] * ay);
    side[i] = wb[i] < 0 ? 0 : 1;
  }
  const times = (pos: Int32Array, slot: number, salt: number, keep: (i: number) => boolean) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) if (keep(i)) { lo = Math.min(lo, pos[i]); hi = Math.max(hi, pos[i]); }
    if (lo > hi) return;
    const span = hi - lo + 1;
    const mid = (span - 1) / 2;
    for (let e = 0; e < 3; e++) {
      // Distance from the middle; the two sides alternate at equal distance.
      const key = (v: number) => Math.abs(v - mid) + hash(v, seed, salt * 3 + e) * 0.5;
      const ranked = Array.from({ length: span }, (_, v) => v).sort((p, q) => key(p) - key(q));
      const when = new Float32Array(span);
      ranked.forEach((v, r) => (when[v] = (r + 0.5) / span));
      for (let i = 0; i < n; i++) if (keep(i)) out[i * 6 + slot * 3 + e] = when[pos[i] - lo];
    }
  };
  times(across, 0, 1, () => true);
  times(along, 1, 2, (i) => side[i] === 0);
  times(along, 1, 3, (i) => side[i] === 1);
  return out;
}

/**
 * Collect the zone's palette and, for each colour, its nearest brighter and
 * darker neighbour. Stepping along these ramps is how flicker, glints and
 * shimmer change colours without ever inventing a colour the artist didn't use.
 */
function buildRamps(data: Uint32Array, px: Int32Array, own: ((p: number) => boolean) | null = null) {
  const index = new Map<number, number>();
  const pal = new Uint16Array(px.length);
  const colors: number[] = [];
  // Colours the zone's own pixels have (the rest belong to zones stacked on it).
  const mine: boolean[] = [];
  for (let i = 0; i < px.length; i++) {
    const c = data[px[i]];
    let k = index.get(c);
    if (k === undefined) {
      if (colors.length >= 65535) k = 0;
      else {
        k = colors.length;
        index.set(c, k);
        colors.push(c);
      }
    }
    pal[i] = k;
    if (!own || own(px[i])) mine[k] = true;
  }
  const palette = Uint32Array.from(colors);
  const n = colors.length;
  const lum = colors.map(luma);
  const palUp = new Uint16Array(n);
  const palDown = new Uint16Array(n);
  // Search candidates in luminance order. Real pixel art has few colours,
  // so this is exhaustive; noisy inputs (thousands of colours, e.g. from a
  // video frame) only look at the nearest 160 by luminance on each side,
  // which keeps it fast without switching the effect off.
  const byLum = Array.from({ length: n }, (_, i) => i).sort((a, b) => lum[a] - lum[b]);
  const rankOf = new Int32Array(n);
  byLum.forEach((idx, r) => (rankOf[idx] = r));
  const WINDOW = n <= 400 ? n : 160;
  for (let i = 0; i < n; i++) {
    let up = i, upD = Infinity, dn = i, dnD = Infinity;
    const r = rankOf[i];
    for (let rr = Math.max(0, r - WINDOW); rr <= Math.min(n - 1, r + WINDOW) && mine[i]; rr++) {
      const j = byLum[rr];
      if (j === i || !mine[j]) continue;
      const dl = lum[j] - lum[i];
      if (Math.abs(dl) < 2) continue;
      // Prefer a similar hue; a big luminance jump costs a little extra.
      const d = colorDist(colors[i], colors[j]) + Math.abs(dl) * 0.25;
      if (dl > 0 && d < upD) { upD = d; up = j; }
      if (dl < 0 && d < dnD) { dnD = d; dn = j; }
    }
    palUp[i] = up;
    palDown[i] = dn;
  }
  return { pal, palette, palUp, palDown };
}

function luminanceRank(data: Uint32Array, px: Int32Array, pal: Uint16Array, palette: Uint32Array) {
  // buildRamps maps excess colours to index zero. Their actual luminances
  // still count here, so retain the full calculation for saturated palettes.
  if (palette.length >= 65535) return fullLuminanceRank(data, px);
  const n = pal.length;
  const rank = new Float32Array(n);
  if (n === 0) return rank;
  // Count palette indices with array lookups; only distinct colours need map
  // lookups. Float32 preserves the original per-pixel luminance rounding.
  const lum = new Float32Array(palette.length);
  const frequency = new Int32Array(palette.length);
  for (let i = 0; i < palette.length; i++) lum[i] = luma(palette[i]);
  for (let i = 0; i < n; i++) frequency[pal[i]]++;
  const count = new Map<number, number>();
  for (let i = 0; i < palette.length; i++) if (frequency[i]) count.set(lum[i], (count.get(lum[i]) ?? 0) + frequency[i]);
  const rankOf = new Map<number, number>();
  let below = 0;
  for (const l of [...count.keys()].sort((a, b) => a - b)) {
    below += count.get(l)!;
    rankOf.set(l, n === 1 ? 1 : (below - 1) / (n - 1));
  }
  const byPalette = new Float32Array(palette.length);
  for (let i = 0; i < palette.length; i++) byPalette[i] = rankOf.get(lum[i]) ?? 0;
  for (let i = 0; i < n; i++) rank[i] = byPalette[pal[i]];
  return rank;
}

function fullLuminanceRank(data: Uint32Array, px: Int32Array) {
  const n = px.length;
  const rank = new Float32Array(n);
  if (n === 0) return rank;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = luma(data[px[i]]);
  // Equal luminance shares a rank so flat colours behave as one: the rank is
  // how many pixels are this bright or darker. Art has few distinct values,
  // so count those instead of sorting every pixel.
  const count = new Map<number, number>();
  for (let i = 0; i < n; i++) count.set(lum[i], (count.get(lum[i]) ?? 0) + 1);
  const rankOf = new Map<number, number>();
  let below = 0;
  for (const l of [...count.keys()].sort((a, b) => a - b)) {
    below += count.get(l)!;
    rankOf.set(l, n === 1 ? 1 : (below - 1) / (n - 1));
  }
  for (let i = 0; i < n; i++) rank[i] = rankOf.get(lum[i])!;
  return rank;
}

/** Behaviours that move as one object unless the user opts into splitting. */
export const OPT_IN_SPLIT = new Set<string>(["wave", "stretch", "rotate", "lean", "pulse", "turn", "bounce", "dissolve", "bob", "breathe"]);

/** [start, end) ranges of equal consecutive values (pieces are contiguous in draw order). */
function ranges(piece: Int32Array): [number, number][] {
  const out: [number, number][] = [];
  let s0 = 0;
  for (let i = 1; i <= piece.length; i++) {
    if (i === piece.length || piece[i] !== piece[s0]) {
      if (i > s0) out.push([s0, i]);
      s0 = i;
    }
  }
  return out;
}

/**
 * Distance of every pixel to the layer's nearest transparent pixel (steps
 * through 4 neighbours, capped at 255), cached per image. The canvas border
 * doesn't count as transparent: art cut off by the canvas isn't an edge.
 */
const edgeCache = new WeakMap<PixelImage, { dist: Uint8Array; any: boolean; outside: Uint8Array }>();
/** A transparent region this small (and not touching the canvas border) is a hole in the art, not its outside. */
export const POCKET = 12;
/** Use edge distances worked out elsewhere (the compile worker) for this image. */
export function seedEdgeDistance(img: PixelImage, e: { dist: Uint8Array; any: boolean; outside: Uint8Array }) {
  if (!edgeCache.has(img)) edgeCache.set(img, e);
}
export function edgeDistance(img: PixelImage) {
  let e = edgeCache.get(img);
  if (e) return e;
  const { w, h, data } = img;
  const n = w * h;
  const dist = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) if (A(data[i]) === 0) { dist[i] = 0; queue[qt++] = i; }
  const any = qt > 0;
  while (qh < qt) {
    const p = queue[qh++];
    const d = dist[p];
    if (d >= 254) continue;
    const x = p % w;
    for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < n - w ? p + w : -1]) {
      if (q >= 0 && dist[q] === 255) { dist[q] = d + 1; queue[qt++] = q; }
    }
  }
  // Which transparent pixels belong to the art's outside (a big region or
  // one that reaches the canvas border), as opposed to a small hole in it.
  const outside = new Uint8Array(n);
  const seen = new Uint8Array(n);
  const comp: number[] = [];
  for (let i = 0; i < n; i++) {
    if (dist[i] !== 0 || seen[i]) continue;
    comp.length = 0;
    comp.push(i);
    seen[i] = 1;
    let border = false;
    for (let k = 0; k < comp.length; k++) {
      const p = comp[k];
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < n - w ? p + w : -1]) {
        if (q >= 0 && dist[q] === 0 && !seen[q]) { seen[q] = 1; comp.push(q); }
      }
    }
    if (border || comp.length >= POCKET) for (const p of comp) outside[p] = 1;
  }
  e = { dist, any, outside };
  edgeCache.set(img, e);
  return e;
}
