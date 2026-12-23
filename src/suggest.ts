import type { BehaviourId, PixelImage } from "./engine/types";
import { A, B, G, R } from "./engine/util";

export interface Suggestion {
  id: BehaviourId;
  /** Why it fits, in a few words: "Foliage rustles in clumps". */
  why: string;
}

/** Hue (0–360), saturation and lightness (0–1) of a packed pixel. */
function hsl(c: number): [number, number, number] {
  const r = R(c) / 255;
  const g = G(c) / 255;
  const b = B(c) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

/**
 * A first guess at which modes suit a picture, from its colours and where
 * they sit: greens for leaves, green along the bottom for grass, blue along
 * the bottom for water, a sky at the top, warm lights in the dark, lone
 * bright pixels in a night sky, a sprite on transparency. Cheap and rough on
 * purpose: it only orders a few suggestions, the picker still has the rest.
 * Up to `max`, best first.
 */
export function suggestModes(img: PixelImage, max = 3): Suggestion[] {
  const { w, h, data } = img;
  // Big pictures are sampled on a grid; the shares stay about the same.
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 120_000)));
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step)
      if (A(data[y * w + x]) > 127) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return [];
  const bh = y1 - y0 + 1;
  const top = y0 + bh * 0.4;
  const bottom = y1 - bh * 0.35;

  let n = 0, nTop = 0, nBottom = 0;
  let green = 0, greenBottom = 0, blueBottom = 0, skyTop = 0, darkTop = 0;
  let pale = 0, dark = 0, warm = 0, flame = 0, warmInDark = 0, stars = 0;
  const lightness = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h || A(data[y * w + x]) < 128 ? -1 : hsl(data[y * w + x])[2]);
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const c = data[y * w + x];
      if (A(c) < 128) continue;
      const [hu, s, l] = hsl(c);
      const inTop = y < top;
      const inBottom = y > bottom;
      n++;
      if (inTop) nTop++;
      if (inBottom) nBottom++;
      const isGreen = hu >= 50 && hu <= 170 && s > 0.08 && l > 0.03 && l < 0.85;
      // Snow is pale and cold: near white, or a light blue-grey in shade.
      const isPale = l > 0.62 && (s < 0.2 || (hu >= 180 && hu <= 260 && s < 0.55));
      const isBlue = hu >= 180 && hu <= 255 && s > 0.15 && l > 0.15 && !isPale;
      if (l < 0.22) dark++;
      if (isGreen) {
        green++;
        if (inBottom) greenBottom++;
      }
      if (inBottom && isBlue) blueBottom++;
      if (inTop) {
        if (l < 0.22) darkTop++;
        else if (!isGreen && (isBlue || (s < 0.5 && l > 0.35))) skyTop++;
      }
      if (isPale && !inTop) pale++;
      const isWarm = (hu <= 60 || hu >= 340) && s > 0.45 && l > 0.5 && l < 0.9;
      if (isWarm) {
        warm++;
        if (hu <= 45 && s > 0.7 && l > 0.55) flame++;
      }
      // A warm light next to darkness: windows, lamps, candles.
      // A lone bright pixel among dark ones: a star.
      if (isWarm || l > 0.75) {
        let darkAround = 0, around = 0;
        for (let dy = -3; dy <= 3; dy++)
          for (let dx = -3; dx <= 3; dx++) {
            if (!dx && !dy) continue;
            const ln = lightness(x + dx * step, y + dy * step);
            if (ln < 0) continue;
            around++;
            if (ln < 0.3 && ln < l - 0.3) darkAround++;
          }
        if (isWarm && darkAround >= 10) warmInDark++;
        if (!isWarm && inTop && around >= 40 && darkAround >= 38) stars++;
      }
    }
  }
  if (!n) return [];

  const share = (k: number, of: number) => (of ? k / of : 0);
  const scored: [number, Suggestion][] = [];
  const add = (score: number, id: BehaviourId, why: string) => score > 0 && scored.push([score, { id, why }]);

  const sprite = share(n, ((x1 - x0 + 1) * bh) / (step * step)) < 0.75 || share(n * step * step, w * h) < 0.6;
  if (sprite) {
    // A character or object cut out on transparency.
    const small = Math.max(x1 - x0, bh) <= 48;
    add(small ? 0.5 : 0.9, "breathe", "The character breathes, chest first");
    add(small ? 0.8 : 0.4, "bob", "The sprite bobs in place");
    add(small ? 0.6 : 0.2, "shine", "A glint sweeps across the item");
  }
  const g = share(green, n);
  add(g > 0.06 ? Math.min(1.5, g * 6) : 0, "leaves", "Foliage rustles in clumps");
  const gb = share(greenBottom, nBottom);
  add(gb > 0.15 && !sprite ? gb * 2 : 0, "grass", "Grass along the ground bends");
  const wb = share(blueBottom, nBottom);
  const snowy = share(pale, n - nTop);
  // Blue below a snowy scene is snow in shade, not water.
  add(wb > 0.2 && !sprite && snowy <= 0.1 ? wb * 2 : 0, "water", "Water along the bottom ripples");
  const sky = share(skyTop, nTop);
  add(sky > 0.3 && !sprite ? sky * 1.4 : 0, "clouds", "Clouds drift across the sky");
  add(stars >= 5 && share(darkTop, nTop) > 0.25 ? 1.2 + Math.min(stars, 40) / 40 : 0, "stars", "Stars twinkle in the night sky");
  add(snowy > 0.1 && !sprite ? snowy * 3 : 0, "snow", "Snow drifts down over the scene");
  // A few lights in a dark scene. In daylight, or with warm colours all
  // over, a warm pixel by a dark one is just shading.
  if (warmInDark >= 4 && share(dark, n) > 0.3 && share(warm, n) < 0.02)
    add(1.1 + Math.min(warmInDark, 60) / 60, "flicker", "Warm lights flicker in the dark");
  else add(share(flame, n) > 0.01 && share(flame, n) < 0.2 && share(dark, n) > 0.2 ? 0.9 : 0, "fire", "Flames lick and flicker");

  scored.sort((a, b) => b[0] - a[0]);
  const out = scored.map(([, s]) => s);
  // Something to try for any scene: drifting motes don't need a painted area.
  if (out.length < max && !sprite) out.push({ id: "particles", why: "Fireflies or dust drift by" });
  if (out.length < max) out.push({ id: "breathe", why: "A gentle breath, for almost anything" });
  return out.filter((s, i) => out.findIndex((o) => o.id === s.id) === i).slice(0, max);
}
