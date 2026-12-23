import { defaultParams } from "./engine/behaviours";
import type { BehaviourId, PixelImage, Zone } from "./engine/types";
import { hexToPacked, rng } from "./engine/util";
import { singleLayer, type Doc } from "./store";

/**
 * A small procedurally drawn dusk scene with zones already painted, so the
 * tool can be tried without bringing art. Drawn with hard pixels and a
 * limited palette like real pixel art: clustered leaf clumps with dark gaps,
 * single-pixel grass blades, banded sky and water.
 */
export function makeSampleDoc(): Doc {
  const W = 192;
  const H = 120;
  const data = new Uint32Array(W * H);
  const labels = new Uint8Array(W * H);
  const fx = new Uint8Array(W * H);
  const rand = rng(42);
  const C = (hex: string) => hexToPacked(hex);

  const set = (x: number, y: number, c: number, label = -1) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    data[y * W + x] = c;
    if (label >= 0) labels[y * W + x] = label;
  };

  const ZONE = { clouds: 1, water: 2, grass: 3, leaves: 4, fox: 5, lantern: 6, flies: 7 };

  // ---- sky: banded with a dithered seam between bands ----
  const sky = ["#141c30", "#1b2640", "#243354", "#2f4266", "#3e5478", "#566b8c", "#76869f"].map(C);
  const bandH = 11;
  for (let y = 0; y < 84; y++) {
    const b = Math.min(sky.length - 1, Math.floor(y / bandH));
    for (let x = 0; x < W; x++) {
      const inSeam = y % bandH === bandH - 1 && (x + y) % 2 === 0 && b + 1 < sky.length;
      set(x, y, inSeam ? sky[b + 1] : sky[b]);
    }
  }
  // stars
  for (let i = 0; i < 26; i++) set(rand() * W, rand() * 36, C(rand() < 0.3 ? "#d8e0f0" : "#8d9ab8"));

  // ---- clouds: overlapping puffs, shaded from above ----
  const cloudCols = ["#3c4c6e", "#5a6a8c", "#7d8cab", "#a7b3c9"].map(C);
  const cloud = (cx: number, cy: number, width: number) => {
    const puffs = Math.max(3, Math.round(width / 7));
    for (let p = 0; p < puffs; p++) {
      const px = cx - width / 2 + (p + 0.5) * (width / puffs) + (rand() - 0.5) * 3;
      const r = 3 + rand() * 3 + (p > 0 && p < puffs - 1 ? 2 : 0);
      const py = cy - r * 0.35;
      for (let y = -r; y <= r; y++) {
        for (let x = -r - 1; x <= r + 1; x++) {
          const d = (x * x) / ((r + 1) * (r + 1)) + (y * y) / (r * r);
          if (d > 1 || py + y > cy + 2) continue;
          const shade = y < -r * 0.45 ? 3 : y < 0 ? 2 : y < r * 0.5 ? 1 : 0;
          set(px + x, py + y, cloudCols[shade], ZONE.clouds);
        }
      }
    }
  };
  cloud(132, 20, 44);
  cloud(58, 31, 30);
  cloud(176, 44, 22);
  cloud(16, 14, 18);

  // ---- far hills ----
  const hillTop = (x: number) => Math.round(70 + 5 * Math.sin(x * 0.045) + 3 * Math.sin(x * 0.13 + 1.3));
  for (let x = 0; x < W; x++) {
    const t = hillTop(x);
    for (let y = t; y < 86; y++) set(x, y, C(y === t ? "#2c4450" : y < t + 3 ? "#22363f" : "#1a2b31"));
  }

  // ---- ground ----
  for (let y = 86; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = y < 88 ? "#2a4d31" : (x * 7 + y * 13) % 23 === 0 ? "#2a4d31" : y < 100 ? "#1f3d27" : "#1a3322";
      set(x, y, C(c));
    }
  }

  // ---- pond ----
  const water = ["#18324d", "#21466a", "#2d5d87", "#4a85b0", "#9fd0ee"].map(C);
  const pcx = 144, pcy = 103, prx = 42, pry = 12;
  for (let y = pcy - pry - 1; y <= pcy + pry + 1; y++) {
    for (let x = pcx - prx - 2; x <= pcx + prx + 2; x++) {
      const d = ((x - pcx) / prx) ** 2 + ((y - pcy) / pry) ** 2;
      if (d > 1.08) continue;
      if (d > 1) { set(x, y, C("#12261a")); continue; }
      const depth = (y - (pcy - pry)) / (2 * pry);
      const band = depth < 0.2 ? 3 : depth < 0.5 ? 2 : depth < 0.8 ? 1 : 0;
      set(x, y, water[band], ZONE.water);
    }
  }
  // reflections and highlights: short streaks
  for (let i = 0; i < 22; i++) {
    const y = pcy - pry + 2 + Math.floor(rand() * (pry * 2 - 3));
    const x = pcx - prx + 6 + Math.floor(rand() * (prx * 2 - 12));
    const len = 2 + Math.floor(rand() * 6);
    const c = rand() < 0.35 ? water[4] : water[3];
    for (let k = 0; k < len; k++) {
      const d = ((x + k - pcx) / prx) ** 2 + ((y - pcy) / pry) ** 2;
      if (d < 0.9) set(x + k, y, c, ZONE.water);
    }
  }

  // ---- grass: single-pixel blades rooted in the ground ----
  const grass = ["#24462c", "#2f5e34", "#3f7a3c", "#5b9a46", "#86c060"].map(C);
  for (let x = 0; x < 100; x++) {
    if (x >= 26 && x <= 42) continue; // trunk base
    const tufts = rand() < 0.75 ? 1 : 2;
    for (let t = 0; t < tufts; t++) {
      const base = 92 + Math.floor(rand() * 3);
      const height = 4 + Math.floor(rand() * 8);
      const lean = (rand() - 0.5) * 0.5;
      for (let k = 0; k <= height; k++) {
        const f = k / height;
        const c = grass[Math.min(4, Math.floor(f * 4.2 + rand() * 0.6))];
        set(x + lean * k, base - k, c, ZONE.grass);
      }
      // anchor rows under the blade belong to the zone too
      set(x, base + 1, C("#1f3d27"), ZONE.grass);
    }
  }

  // ---- tree trunk + branch ----
  const bark = ["#2b1f1a", "#4a3324", "#6b4a31", "#8a6440"].map(C);
  for (let y = 34; y < 94; y++) {
    const flare = y > 84 ? Math.round((y - 84) * 0.6) : 0;
    const x0 = 31 - flare;
    const x1 = 38 + flare;
    for (let x = x0; x <= x1; x++) {
      const edge = x === x0 || x === x1;
      const c = edge ? bark[0] : x < x0 + 2 ? bark[3] : (x + y * 3) % 11 === 0 ? bark[1] : bark[2];
      set(x, y, c);
    }
  }
  for (let x = 38; x < 66; x++) {
    const y = Math.round(46 - (x - 38) * 0.18);
    set(x, y - 1, bark[0]);
    set(x, y, bark[2]);
    set(x, y + 1, bark[1]);
    set(x, y + 2, bark[0]);
  }

  // ---- lantern on the branch ----
  const lx = 60;
  for (let y = 43; y < 52; y++) set(lx, y, C("#1c1612"));
  for (let y = 52; y < 60; y++) {
    for (let x = lx - 2; x <= lx + 2; x++) {
      const frame = x === lx - 2 || x === lx + 2 || y === 52 || y === 59;
      if (frame) set(x, y, C("#2a201a"));
      else set(x, y, C(y < 55 ? "#fff1b8" : y < 57 ? "#ffd36e" : "#e09a3c"), ZONE.lantern);
    }
  }

  // ---- foliage: shaded clumps with dark gaps ----
  const leaf = ["#0f2618", "#1b4128", "#285c33", "#3d7e3c", "#62a64a", "#94d06a"].map(C);
  const clumps: [number, number, number][] = [];
  for (let i = 0; i < 34; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand());
    clumps.push([35 + Math.cos(a) * r * 27, 27 + Math.sin(a) * r * 18, 4 + rand() * 3.5]);
  }
  clumps.sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  for (const [cx, cy, r] of clumps) {
    for (let y = -r - 1; y <= r + 1; y++) {
      for (let x = -r - 1; x <= r + 1; x++) {
        const d = Math.sqrt(x * x + y * y);
        if (d > r + 1) continue;
        if (d > r) { set(cx + x, cy + y, leaf[0], ZONE.leaves); continue; }
        const nx = x / r, ny = y / r;
        const light = -0.55 * nx - 0.8 * ny;
        const c = light > 0.55 ? 5 : light > 0.15 ? 4 : light > -0.3 ? 3 : light > -0.65 ? 2 : 1;
        set(cx + x, cy + y, leaf[c], ZONE.leaves);
      }
    }
  }

  // ---- sleeping fox ----
  const fox = { out: C("#24140f"), dark: C("#8a4524"), body: C("#c46a34"), light: C("#e8924c"), belly: C("#f2d8b0"), nose: C("#1a0f0b") };
  const ellipse = (cx: number, cy: number, rx: number, ry: number, fill: (x: number, y: number) => number) => {
    for (let y = -ry - 1; y <= ry + 1; y++) {
      for (let x = -rx - 1; x <= rx + 1; x++) {
        const d = (x * x) / (rx * rx) + (y * y) / (ry * ry);
        const dOut = (x * x) / ((rx + 1) * (rx + 1)) + (y * y) / ((ry + 1) * (ry + 1));
        if (d <= 1) set(cx + x, cy + y, fill(x, y), ZONE.fox);
        else if (dOut <= 1) set(cx + x, cy + y, fox.out, ZONE.fox);
      }
    }
  };
  // tail first (behind), then body, then head
  ellipse(97, 104, 6, 3, (x, y) => (x > 3 ? fox.belly : y < 0 ? fox.light : fox.body));
  ellipse(84, 102, 11, 5, (x, y) => (y > 2 ? fox.belly : y < -2 && x < 4 ? fox.light : y > 1 ? fox.dark : fox.body));
  ellipse(72, 101, 4, 4, (x, y) => (y > 1 && x < 0 ? fox.belly : y < -1 ? fox.light : fox.body));
  // ears
  for (const ex of [70, 74]) {
    set(ex, 96, fox.out, ZONE.fox);
    set(ex, 95, fox.out, ZONE.fox);
    set(ex - 1, 96, fox.out, ZONE.fox);
    set(ex + 1, 96, fox.out, ZONE.fox);
    set(ex, 97, fox.dark, ZONE.fox);
  }
  set(68, 102, fox.nose, ZONE.fox);
  set(71, 100, fox.out, ZONE.fox);
  set(72, 100, fox.out, ZONE.fox);

  // ---- fireflies live over the meadow (overlay map) ----
  for (let y = 48; y < 98; y++) for (let x = 0; x < 120; x++) fx[y * W + x] = ZONE.flies;

  const img: PixelImage = { w: W, h: H, data };
  const zone = (id: number, name: string, behaviour: BehaviourId, params: Record<string, number> = {}, color = "#fff3a8"): Zone => ({
    id, name, behaviour, visible: true, seed: id * 101, color,
    params: { ...defaultParams(behaviour), ...params },
  });

  return {
    image: img,
    imageName: "Dusk pond (demo)",
    nativeScale: 1,
    labels,
    fx: { [ZONE.flies]: fx },
    pieces: new Uint8Array(W * H),
    ...singleLayer("Scene"),
    settings: { loopSeconds: 4, fps: 12 },
    zones: [
      zone(ZONE.clouds, "Clouds", "clouds", { strength: 2 }),
      zone(ZONE.water, "Pond", "water"),
      zone(ZONE.grass, "Meadow", "grass"),
      zone(ZONE.leaves, "Tree", "leaves", { pieceSize: 8 }),
      zone(ZONE.fox, "Sleeping fox", "breathe", { pivot: 0.35 }),
      zone(ZONE.lantern, "Lantern", "flicker", { jitter: 0 }),
      zone(ZONE.flies, "Fireflies", "particles", { style: 0, count: 12, speed: 1, distance: 6 }, "#d9ff8c"),
    ],
  };
}
