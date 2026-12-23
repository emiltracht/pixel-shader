import type { PixelImage } from "./types";
import { A, luma } from "./util";

/**
 * Grass and hanging, "Each blade": every blade (or strand) found in the art
 * as one piece from its root to its tip, so a long blade bends as a whole
 * instead of falling apart into short bits that move on their own.
 */
export interface Blades {
  /** Per zone pixel (in `pixels` order): its blade, or -1 for the still ground between blades. */
  blade: Int32Array;
  count: number;
  /** Per zone pixel: how far along its blade it is from the root (px), 0 on the ground. */
  arc: Float32Array;
  /** Per blade: length from root to tip (px). */
  length: Float32Array;
  /** Per blade: pixels in it. */
  size: Int32Array;
  /**
   * Per zone pixel: -1 when it isn't part of a blade; for a blade's, the image
   * pixel whose colour shows there when the blade bends away (the ground
   * beside it), AIR when it stands against open air (the layer below shows)
   * or NONE when there's nothing nearby (it keeps its own colour).
   */
  under: Int32Array;
  /** Typical length of the long blades (px). */
  typical: number;
}

/** Widest cross-section of one blade: a highlight and its body side by side. */
const CORE = 3;
/** A run of one colour wider than this is flat ground, not a stroke. */
const FLAT = 6;
/** Rows a blade may pass behind another one and still carry on above it. */
const HIDDEN = 10;
/** Shortest blade, in rows. */
const MIN_ROWS = 5;
/** Loose bits beside a blade go with it up to this size (bigger ones only at its tip). */
const LOOSE = 8;
const NX = [1, -1, 0, 0, 1, -1, 1, -1], NY = [0, 0, 1, -1, 1, 1, -1, -1];
/** How far to each side the ground nearby is looked for (px). */
const NEAR = 5;

/**
 * Find the blades. Pixel art draws a blade as a thin stroke, one to three
 * pixels wide (often a highlight beside a darker body), standing out from
 * the darker gaps around it. So each row is cut at its dark gaps into
 * cross-sections, and the cross-sections are traced from row to row, from
 * the roots (the bottom, or the top when `fromTop`) to the tips: a blade
 * keeps its lean, so its next row is where it's heading, a pixel to the
 * side at most per row (the stair steps of a pixel-art line), whatever its
 * shading does along the way. Where it passes behind another blade it
 * disappears for a few rows and is picked up again above.
 *
 * Whatever isn't a blade stays put: the dark ground between them, and bits
 * too short to be blades of their own, unless they're stuck to a blade
 * (its darker edge, a flower on its tip), when they go with it.
 */
/** See Blades.under. */
export const NONE = -2, AIR = -3;

export function detectBlades(img: PixelImage, pixels: Int32Array, fromTop: boolean): Blades {
  const n = pixels.length;
  const { w, data } = img;
  const blade = new Int32Array(n).fill(-1);
  const arc = new Float32Array(n);
  const under = new Int32Array(n).fill(-1);
  if (n === 0) return { blade, count: 0, arc, length: new Float32Array(0), size: new Int32Array(0), under, typical: 0 };

  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let i = 0; i < n; i++) {
    const x = pixels[i] % w, y = (pixels[i] - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  // Local grid, rows numbered from the roots: row 0 is the bottom (grass) or the top (hanging).
  const at = new Int32Array(bw * bh).fill(-1);
  const rowOf = new Int32Array(n);
  const colOf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const x = pixels[i] % w, y = (pixels[i] - x) / w;
    const r = fromTop ? y - y0 : y1 - y;
    rowOf[i] = r;
    colOf[i] = x - x0;
    at[r * bw + x - x0] = i;
  }
  const lum = new Float32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    lum[i] = luma(data[pixels[i]]);
    if (lum[i] < lo) lo = lum[i];
    if (lum[i] > hi) hi = lum[i];
  }
  // A stroke stands out from the gaps beside it by at least this much:
  // dithered or speckled ground is no blade.
  const contrast = Math.max(16, 0.12 * (hi - lo));

  // ---- cross-sections ------------------------------------------------------
  // 0 = ground (a dark gap or flat), 1 = the core of a cross-section, 2 = loose (the rest of a bump).
  const role = new Uint8Array(n);
  // Pixels of wide flat runs: open ground no blade hides behind.
  const flat = new Uint8Array(n);
  const secR: number[] = [], secXa: number[] = [], secXb: number[] = [], secCol: number[] = [], secL: number[] = [];
  // The whole bump each core lies in, and whether it's much wider than a
  // blade (where blades cross or lie side by side).
  const secBa: number[] = [], secBb: number[] = [];
  const secWide: boolean[] = [];
  const rowSecs: number[] = new Array(bh + 1).fill(0); // first section of each row (prefix)
  const rxA: number[] = [], rxB: number[] = [], rL: number[] = [];
  for (let r = 0; r < bh; r++) {
    rowSecs[r] = secR.length;
    // Runs of one colour along the row.
    rxA.length = rxB.length = rL.length = 0;
    for (let x = 0; x < bw; x++) {
      const i = at[r * bw + x];
      if (i < 0) continue;
      const c = data[pixels[i]];
      let e = x;
      while (e + 1 < bw && at[r * bw + e + 1] >= 0 && data[pixels[at[r * bw + e + 1]]] === c) e++;
      rxA.push(x);
      rxB.push(e);
      rL.push(lum[i]);
      x = e;
    }
    const m = rxA.length;
    // A run darker than the runs on both sides is a gap between blades;
    // a wide run of one colour is flat ground. A gap that isn't dark itself
    // (no darker than the ground nearby by much) is where two blades meet,
    // the body of one beside the other's highlight: it goes with them.
    const ground = new Uint8Array(m);
    const soft = new Uint8Array(m);
    for (let k = 0; k < m; k++) {
      const hasL = k > 0 && rxB[k - 1] + 1 === rxA[k];
      const hasR = k + 1 < m && rxB[k] + 1 === rxA[k + 1];
      const valley = (hasL || hasR) && (!hasL || rL[k - 1] > rL[k]) && (!hasR || rL[k + 1] > rL[k]);
      if (rxB[k] - rxA[k] + 1 > FLAT) {
        ground[k] = 1;
        for (let x = rxA[k]; x <= rxB[k]; x++) flat[at[r * bw + x]] = 1;
      }
      else if (valley) {
        ground[k] = 1;
        let near = rL[k];
        for (let j = k - 1; j >= 0 && rxB[j] >= rxA[k] - NEAR; j--) near = Math.min(near, rL[j]);
        for (let j = k + 1; j < m && rxA[j] <= rxB[k] + NEAR; j++) near = Math.min(near, rL[j]);
        if (rL[k] - near >= contrast) soft[k] = 1;
      }
    }
    // Bumps: what lies between the gaps. Each has a core around its
    // brightest run, at most CORE wide, taking the brighter neighbour first
    // while it stands out from the gaps (a blade's darker side); the rest of
    // the bump is loose, or ground where it doesn't stand out.
    for (let k = 0; k < m; k++) if (soft[k]) for (let x = rxA[k]; x <= rxB[k]; x++) role[at[r * bw + x]] = 2;
    for (let k = 0; k < m;) {
      if (ground[k]) { k++; continue; }
      let e = k;
      while (e + 1 < m && !ground[e + 1] && rxB[e] + 1 === rxA[e + 1]) e++;
      let peak = k;
      for (let j = k + 1; j <= e; j++) if (rL[j] > rL[peak] || (rL[j] === rL[peak] && rxB[j] - rxA[j] > rxB[peak] - rxA[peak])) peak = j;
      const sideL = Math.max(k > 0 && rxB[k - 1] + 1 === rxA[k] ? rL[k - 1] : -Infinity, e + 1 < m && rxB[e] + 1 === rxA[e + 1] ? rL[e + 1] : -Infinity);
      if (rL[peak] - sideL < contrast) { k = e + 1; continue; }
      let lo = peak, hi = peak;
      for (;;) {
        const left = lo > k ? lo - 1 : -1, right = hi < e ? hi + 1 : -1;
        const pick = left < 0 ? right : right < 0 ? left : rL[left] >= rL[right] ? left : right;
        if (pick < 0) break;
        const width = rxB[pick === left ? hi : pick] - rxA[pick === left ? pick : lo] + 1;
        if (width > CORE || rL[pick] - sideL < contrast) break;
        if (pick === left) lo = left;
        else hi = right;
      }

      secR.push(r);
      secXa.push(rxA[lo]);
      secXb.push(rxB[hi]);
      secCol.push(data[pixels[at[r * bw + rxA[peak]]]]);
      secL.push(rL[peak]);
      secBa.push(rxA[k]);
      secBb.push(rxB[e]);
      secWide.push(rxB[e] - rxA[k] + 1 > CORE + 1);
      for (let j = k; j <= e; j++) {
        for (let x = rxA[j]; x <= rxB[j]; x++) {
          const i = at[r * bw + x];
          if (j >= lo && j <= hi) role[i] = 1;
          // Not standing out: the ground it's in front of.
          else role[i] = rL[j] - sideL < contrast ? 0 : 2;
        }
      }
      k = e + 1;
    }
  }
  rowSecs[bh] = secR.length;

  // The first cross-section of row r whose bump reaches x or further right
  // (they're in order along each row).
  const firstFrom = (r: number, x: number) => {
    let lo = rowSecs[r], hi = rowSecs[r + 1];
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (secBb[m] < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };

  // ---- where each cross-section leads ----------------------------------------
  // The slope of the path above it (following the nearest touching core for
  // a few rows): where blades meet, the one whose lean carries on is the one
  // that goes on, the other ends or passes behind.
  const S = secR.length;
  const ahead = new Float32Array(S).fill(NaN);
  for (let s0 = 0; s0 < S; s0++) {
    let cur = s0, k0 = 1, sr = secR[s0], sc = (secXa[s0] + secXb[s0]) / 2, srr = sr * sr, src = sr * sc;
    for (let k = 0; k < 8; k++) {
      const r = secR[cur] + 1;
      if (r >= bh) break;
      const c0 = (secXa[cur] + secXb[cur]) / 2;
      let best = -1, bestD = Infinity;
      for (let s = firstFrom(r, secXa[cur] - 1 - FLAT); s < rowSecs[r + 1] && secBa[s] <= secXb[cur] + 1; s++) {
        if (secXa[s] > secXb[cur] + 1 || secXb[s] < secXa[cur] - 1) continue;
        const d = Math.abs((secXa[s] + secXb[s]) / 2 - c0);
        if (d < bestD) { bestD = d; best = s; }
      }
      if (best < 0) break;
      cur = best;
      const c = (secXa[cur] + secXb[cur]) / 2;
      k0++; sr += r; sc += c; srr += r * r; src += r * c;
    }
    const den = k0 * srr - sr * sr;
    if (k0 >= 4 && den > 0) ahead[s0] = (k0 * src - sr * sc) / den;
  }

  // ---- tracing -------------------------------------------------------------
  // A chain follows one blade up from its root, with an entry for each row
  // it shows in: the core of that row's cross-section, or its share of the
  // bump when two blades lie side by side with no gap between them.
  const entR: number[] = [], entXa: number[] = [], entXb: number[] = [], entL: number[] = [], entCol: number[] = [], entClean: boolean[] = [];
  const chHist: number[][] = [], chStep: number[] = [], chW: number[] = [], chWn: number[] = [];
  const mid = (e: number) => (entXa[e] + entXb[e]) / 2;
  const lastOf = (ch: number) => chHist[ch][chHist[ch].length - 1];
  const widthOf = (ch: number) => (chWn[ch] ? Math.round(chW[ch] / chWn[ch]) : 1);
  // Where a chain is heading: a line through its last rows, leaving out the
  // ones where it was merged with another blade.
  const predict = (ch: number, r: number) => {
    const hist = chHist[ch];
    let k0 = 0, sr = 0, sc = 0, srr = 0, src = 0;
    for (let k = hist.length - 1; k >= 0 && k0 < 10; k--) {
      const e = hist[k];
      if (!entClean[e] && k !== hist.length - 1) continue;
      k0++; sr += entR[e]; sc += mid(e); srr += entR[e] * entR[e]; src += entR[e] * mid(e);
    }
    const den = k0 * srr - sr * sr;
    if (k0 < 3 || den <= 0) return { at: mid(lastOf(ch)), slope: NaN };
    const slope = Math.max(-1.5, Math.min(1.5, (k0 * src - sr * sc) / den));
    return { at: (sc - slope * sr) / k0 + slope * r, slope };
  };
  const addEntry = (ch: number, r: number, xa: number, xb: number, s: number, clean: boolean) => {
    const e = entR.length;
    entR.push(r); entXa.push(xa); entXb.push(xb); entL.push(secL[s]); entCol.push(secCol[s]); entClean.push(clean);
    if (chHist[ch].length) {
      const last = lastOf(ch);
      const step = mid(e) - mid(last);
      chStep[ch] = r - entR[last] === 1 && Math.abs(step) >= 1 ? Math.sign(step) : 0;
    }
    chHist[ch].push(e);
    if (clean) { chW[ch] += xb - xa + 1; chWn[ch]++; }
  };
  let active: number[] = [];
  const pairs: { ch: number; s: number; cost: number; gap: number }[] = [];
  const pred = new Map<number, number>();
  for (let r = 0; r < bh; r++) {
    active = active.filter((ch) => r - entR[lastOf(ch)] - 1 <= HIDDEN);
    pairs.length = 0;
    pred.clear();
    for (const ch of active) {
      const last = lastOf(ch);
      const dr = r - entR[last];
      const gap = dr - 1;
      const { at: p, slope } = predict(ch, r);
      pred.set(ch, p);
      const reach = 1.5 * dr + 1;
      for (let s = firstFrom(r, Math.min(p, mid(last)) - reach); s < rowSecs[r + 1] && secBa[s] <= Math.max(p, mid(last)) + reach; s++) {
        const c = (secXa[s] + secXb[s]) / 2;
        const devCore = Math.abs(c - p);
        const devBump = p < secBa[s] ? secBa[s] - p : p > secBb[s] ? p - secBb[s] : 0;
        if (Math.min(devCore, devBump) > 1.5 * dr) continue;
        // A line's stair steps all go one way: a zig-zag is dither, not a blade.
        if (gap === 0 && chStep[ch] !== 0 && Math.sign(c - mid(last)) === -chStep[ch] && Math.abs(c - mid(last)) >= 1 && devBump > 0) continue;
        if (gap === 0) {
          // Straight on, or one stair step to the side.
          if (secBa[s] > entXb[last] + 1 || secBb[s] < entXa[last] - 1) continue;
          if (devCore > 1.6 && devBump > 1) continue;
        } else {
          if ((devCore > 1 + 0.25 * gap && devBump > 0.5) || Math.abs(secL[s] - entL[last]) > 40) continue;
          // Hidden behind something (or in shadow) in the rows between, not
          // ended where open ground or nothing shows.
          let covered = true;
          for (let rr = entR[last] + 1; rr < r && covered; rr++) {
            const x = Math.round(mid(last) + ((c - mid(last)) * (rr - entR[last])) / dr);
            covered = false;
            for (let dx = -1; dx <= 1 && !covered; dx++) {
              const i = x + dx >= 0 && x + dx < bw ? at[rr * bw + x + dx] : -1;
              if (i >= 0 && !flat[i]) covered = true;
            }
          }
          if (!covered) continue;
        }
        // Its shading may change along the blade, but the same colour is likelier.
        const colour = secCol[s] === entCol[last] ? 0 : Math.abs(secL[s] - entL[last]) < 50 ? 0.4 : 1;
        const width = Math.abs(secXb[s] - secXa[s] + 1 - widthOf(ch));
        // Leaning on the same way as the path ahead?
        const turn = Number.isNaN(slope) || Number.isNaN(ahead[s]) ? 0 : Math.abs(ahead[s] - slope);
        const cost = Math.min(devCore, devBump + 0.8) + 0.7 * gap + colour + 0.3 * width + 1.2 * turn - 0.01 * Math.min(20, chHist[ch].length);
        pairs.push({ ch, s, cost, gap });
      }
    }
    pairs.sort((a, b) => a.cost - b.cost);
    const hosts = new Map<number, number[]>();
    const taken = new Set<number>();
    for (const { ch, s, gap } of pairs) {
      if (taken.has(ch)) continue;
      const H = hosts.get(s);
      if (!H) {
        hosts.set(s, [ch]);
        taken.add(ch);
        continue;
      }
      // Already followed by another blade. Two blades side by side share the
      // bump when it's wide enough for both and they're apart; otherwise
      // this one is behind the other here and shows again further up.
      if (gap > 0 || H.length >= 3) continue;
      let need = widthOf(ch);
      for (const h of H) need += widthOf(h);
      const p = pred.get(ch)!;
      if (secBb[s] - secBa[s] + 1 < need) continue;
      if (H.some((h) => Math.abs(pred.get(h)! - p) < (widthOf(h) + widthOf(ch)) / 2 - 0.25)) continue;
      // A core no wider than the blade in it is all that blade's: this one
      // needs a pixel of its own beside it that stands out.
      if (H.length === 1 && secXb[s] - secXa[s] + 1 <= widthOf(H[0])) {
        const right = p > pred.get(H[0])!;
        let own = 0;
        for (let x = right ? secXb[s] + 1 : secBa[s]; x <= (right ? secBb[s] : secXa[s] - 1); x++) if (role[at[r * bw + x]] !== 0) own++;
        if (!own) continue;
      }
      H.push(ch);
      taken.add(ch);
    }
    for (let s = rowSecs[r]; s < rowSecs[r + 1]; s++) {
      const H = hosts.get(s);
      if (!H) {
        // A blade starts here (or comes out from behind the others).
        const ch = chHist.length;
        chHist.push([]); chStep.push(0); chW.push(0); chWn.push(0);
        addEntry(ch, r, secXa[s], secXb[s], s, !secWide[s]);
        active.push(ch);
      } else if (H.length === 1) addEntry(H[0], r, secXa[s], secXb[s], s, !secWide[s]);
      else {
        // Shared: split the bump between them, halfway between where the
        // edges of each are heading.
        H.sort((a, b) => pred.get(a)! - pred.get(b)!);
        let xa = secBa[s];
        for (let k = 0; k < H.length; k++) {
          const right = pred.get(H[k])! + (widthOf(H[k]) - 1) / 2;
          const left = k + 1 < H.length ? pred.get(H[k + 1])! - (widthOf(H[k + 1]) - 1) / 2 : 0;
          const xb = k === H.length - 1 ? secBb[s]
            : Math.max(xa, Math.min(secBb[s] - (H.length - 1 - k), Math.floor((right + left) / 2)));
          addEntry(H[k], r, xa, xb, s, true);
          xa = xb + 1;
        }
      }
    }
  }
  const chains = chHist.length;

  // ---- blades: the chains long enough --------------------------------------
  // Distance along each chain, through its smoothed centre line.
  const entArc = new Float32Array(entR.length);
  const chLen = new Float32Array(chains);
  for (let ch = 0; ch < chains; ch++) {
    const list = chHist[ch];
    const sm = list.map((_, k) => {
      let sum = 0, cnt = 0;
      for (let j = Math.max(0, k - 2); j <= Math.min(list.length - 1, k + 2); j++) { sum += mid(list[j]); cnt++; }
      return sum / cnt;
    });
    for (let k = 1; k < list.length; k++) {
      entArc[list[k]] = entArc[list[k - 1]] + Math.hypot(entR[list[k]] - entR[list[k - 1]], sm[k] - sm[k - 1]);
    }
    chLen[ch] = entArc[list[list.length - 1]];
  }
  // Typical length of the long blades, weighed by their rows.
  const lens: number[] = [];
  for (let ch = 0; ch < chains; ch++) if (chLen[ch] + 1 >= MIN_ROWS) for (const _ of chHist[ch]) lens.push(chLen[ch]);
  lens.sort((a, b) => a - b);
  const typical = lens.length ? lens[Math.floor(lens.length * 0.75)] : 0;
  // Bits much shorter than the blades around them aren't blades of their own
  // (rows from root to tip).
  const shortest = Math.max(MIN_ROWS, Math.min(8, typical * 0.2));
  const bladeOf = new Int32Array(chains).fill(-1);
  let count = 0;
  for (let ch = 0; ch < chains; ch++) {
    // (Mostly hidden behind others: no blade to go by.)
    const rows = entR[lastOf(ch)] - entR[chHist[ch][0]] + 1;
    if (chLen[ch] + 1 >= shortest && chHist[ch].length >= 0.6 * rows) bladeOf[ch] = count++;
  }
  // A short one running alongside a longer blade for much of its length is
  // a stroke on that blade (a highlight, a fold), not a blade of its own: it
  // goes with it.
  const joins = new Int32Array(chains).fill(-1);
  {
    const longOwner = new Int32Array(bw * bh).fill(-1);
    for (let ch = 0; ch < chains; ch++) {
      if (bladeOf[ch] < 0 || chLen[ch] < typical * 0.3) continue;
      for (const e of chHist[ch]) for (let x = entXa[e]; x <= entXb[e]; x++) longOwner[entR[e] * bw + x] = ch;
    }
    for (let ch = 0; ch < chains; ch++) {
      if (bladeOf[ch] < 0 || chLen[ch] >= typical * 0.3) continue;
      const beside = new Map<number, number>();
      for (const e of chHist[ch]) {
        const r = entR[e];
        const o = entXa[e] > 0 && longOwner[r * bw + entXa[e] - 1] >= 0 ? longOwner[r * bw + entXa[e] - 1]
          : entXb[e] + 1 < bw ? longOwner[r * bw + entXb[e] + 1] : -1;
        if (o >= 0) beside.set(o, (beside.get(o) ?? 0) + 1);
      }
      let best = -1, most = 0;
      for (const [o, k] of beside) if (k > most) { most = k; best = o; }
      if (most >= 0.4 * chHist[ch].length) {
        bladeOf[ch] = -1;
        joins[ch] = best;
      }
    }
    count = 0;
    for (let ch = 0; ch < chains; ch++) if (bladeOf[ch] >= 0) bladeOf[ch] = count++;
  }

  const length = new Float32Array(count);
  const firstR = new Int32Array(count), lastR = new Int32Array(count);
  // Distance along the blade at each of its rows (rows it's hidden in are interpolated).
  const arcRows: Float32Array[] = [];
  // Pixels claimed by a blade's own rows (not stuck on afterwards).
  const own = new Uint8Array(n);
  for (let ch = 0; ch < chains; ch++) {
    const b = bladeOf[ch];
    if (b < 0) continue;
    const list = chHist[ch];
    length[b] = chLen[ch];
    firstR[b] = entR[list[0]];
    lastR[b] = entR[list[list.length - 1]];
    const rows = new Float32Array(lastR[b] - firstR[b] + 1);
    for (let k = 0; k < list.length; k++) {
      const e = list[k];
      rows[entR[e] - firstR[b]] = entArc[e];
      if (k > 0) {
        const ra = entR[list[k - 1]], rb = entR[e];
        for (let rr = ra + 1; rr < rb; rr++) rows[rr - firstR[b]] = entArc[list[k - 1]] + ((entArc[e] - entArc[list[k - 1]]) * (rr - ra)) / (rb - ra);
      }
      for (let x = entXa[e]; x <= entXb[e]; x++) {
        const i = at[entR[e] * bw + x];
        if (i < 0 || role[i] === 0) continue;
        blade[i] = b;
        arc[i] = entArc[e];
        own[i] = 1;
      }
    }
    arcRows.push(rows);
  }
  /** Distance along blade b at row r: 0 below its root, carrying on past its tip. */
  const arcAt = (b: number, r: number) =>
    r <= firstR[b] ? 0 : r >= lastR[b] ? length[b] + (r - lastR[b]) : arcRows[b][r - firstR[b]];
  for (let ch = 0; ch < chains; ch++) {
    const b = joins[ch] >= 0 ? bladeOf[joins[ch]] : -1;
    if (b < 0) continue;
    for (const e of chHist[ch]) {
      for (let x = entXa[e]; x <= entXb[e]; x++) {
        const i = at[entR[e] * bw + x];
        if (i < 0 || role[i] === 0 || own[i]) continue;
        blade[i] = b;
        arc[i] = arcAt(b, entR[e]);
        own[i] = 1;
      }
    }
  }
  // The cores of bits too short to be blades are loose.
  for (let i = 0; i < n; i++) if (role[i] === 1 && !own[i]) role[i] = 2;

  // ---- what's stuck to the blades -------------------------------------------
  // The rest of a bump right beside a blade (its darker edge) goes with it.
  for (let i = 0; i < n; i++) {
    if (role[i] !== 2 || own[i]) continue;
    const r = rowOf[i], x = colOf[i];
    for (const dx of [-1, 1]) {
      const j = x + dx >= 0 && x + dx < bw ? at[r * bw + x + dx] : -1;
      if (j >= 0 && own[j] && blade[i] < 0) blade[i] = blade[j];
    }
    if (blade[i] >= 0) arc[i] = arcAt(blade[i], r);
  }
  // Other loose bits: with the blade they touch most, when they're small or
  // sit on its tip (a flower, a seed head). Anything else stays put.
  const seen = new Uint8Array(n);
  const comp: number[] = [];
  const touch = new Map<number, number>();
  for (let i0 = 0; i0 < n; i0++) {
    if (role[i0] !== 2 || blade[i0] >= 0 || seen[i0]) continue;
    comp.length = 0;
    touch.clear();
    comp.push(i0);
    seen[i0] = 1;
    for (let k = 0; k < comp.length; k++) {
      const i = comp[k], r = rowOf[i], x = colOf[i];
      for (const [dx, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const X = x + dx, R = r + dr;
        if (X < 0 || R < 0 || X >= bw || R >= bh) continue;
        const j = at[R * bw + X];
        if (j < 0) continue;
        if (blade[j] >= 0 && role[j] !== 0) touch.set(blade[j], (touch.get(blade[j]) ?? 0) + 1);
        else if (role[j] === 2 && blade[j] < 0 && !seen[j]) { seen[j] = 1; comp.push(j); }
      }
    }
    let best = -1, most = 0;
    for (const [b, t] of touch) if (t > most) { most = t; best = b; }
    if (best < 0) continue;
    let past = 0;
    for (const i of comp) if (rowOf[i] >= lastR[best] - 1) past++;
    if (comp.length > LOOSE && past < comp.length * 0.6) continue;
    for (const i of comp) {
      blade[i] = best;
      arc[i] = arcAt(best, rowOf[i]);
    }
  }

  const size = new Int32Array(count);
  for (let i = 0; i < n; i++) if (blade[i] >= 0) size[blade[i]]++;

  // What sits on a blade's tip, whatever its shade (a flower, a seed head):
  // everything beyond the tip it reaches without crossing another blade,
  // unless that runs on into the open field or along the top of it (wider
  // than a flower on a stem that long). Longer blades first.
  const byLength = Array.from({ length: count }, (_, b) => b).sort((a, b) => length[b] - length[a]);
  const mark = new Int32Array(n).fill(-1);
  const head: number[] = [];
  const tipsOf: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < n; i++) if (blade[i] >= 0 && rowOf[i] >= lastR[blade[i]] - 1) tipsOf[blade[i]].push(i);
  for (const b of byLength) {
    const cap = Math.max(LOOSE, 3 * size[b]);
    const wide = Math.max(8, length[b] / 2);
    let left = Infinity, right = -Infinity;
    head.length = 0;
    for (const i of tipsOf[b]) if (blade[i] === b) head.push(i);
    const tips = head.length;
    let open = false;
    for (let k = 0; k < head.length && !open; k++) {
      const i = head[k], r = rowOf[i], x = colOf[i];
      for (let d = 0; d < 8; d++) {
        const X = x + NX[d], R = r + NY[d];
        if (X < 0 || R < 0 || X >= bw || R >= bh || R < lastR[b] - 2) continue;
        const j = at[R * bw + X];
        if (j < 0 || blade[j] >= 0 || mark[j] === b) continue;
        mark[j] = b;
        head.push(j);
        left = Math.min(left, X);
        right = Math.max(right, X);
        if (head.length - tips > cap || right - left + 1 > wide) { open = true; break; }
      }
    }
    if (open) continue;
    for (let k = tips; k < head.length; k++) {
      const i = head[k];
      blade[i] = b;
      arc[i] = arcAt(b, rowOf[i]);
      size[b]++;
    }
  }

  // ---- the ground behind each blade --------------------------------------------
  // Beside it in the row (the nearer side, the darker on a tie), else above or
  // below. Nothing (the layer below shows) where it stands against open air.
  const yOf = (r: number) => (fromTop ? y0 + r : y1 - r);
  const open = (X: number, r: number) => {
    const x = X + x0, y = yOf(r);
    return x >= 0 && x < w && y >= 0 && y < img.h && A(data[y * w + x]) === 0;
  };
  for (let i = 0; i < n; i++) {
    if (blade[i] < 0) continue;
    const r = rowOf[i], x = colOf[i];
    let best = -1, air = false;
    for (let d = 1; d <= 8 && best < 0 && !air; d++) {
      for (const X of [x - d, x + d]) {
        const j = X >= 0 && X < bw ? at[r * bw + X] : -1;
        if (j < 0 && open(X, r)) air = true;
        if (j < 0 || blade[j] >= 0) continue;
        if (best < 0 || lum[j] < lum[best]) best = j;
      }
    }
    if (air) { under[i] = AIR; continue; }
    for (let d = 1; d <= 4 && best < 0; d++) {
      for (const R of [r - d, r + d]) {
        const j = R >= 0 && R < bh ? at[R * bw + x] : -1;
        if (j < 0 || blade[j] >= 0) continue;
        if (best < 0 || lum[j] < lum[best]) best = j;
      }
    }
    under[i] = best >= 0 ? pixels[best] : NONE;
  }

  return { blade, count, arc, length, size, under, typical };
}
