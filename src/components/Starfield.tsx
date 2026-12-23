import { useEffect, useRef } from "react";

/**
 * Landing-page backdrop: an ASCII starfield flying slowly towards the viewer,
 * seen through the gentle bulge of a CRT tube. Stars live in 3D and are
 * projected onto a character grid; far ones are dots, near ones grow into
 * sparkles and discs. The tube is bigger than the window, so its rim is never
 * in view. Stars dim behind elements marked `data-quiet` (its value, 0–1, is how
 * much light gets through; 0.3 if empty). Around the content there is a
 * wider, softer quiet hole, centred in the window, and one more around each
 * element marked `data-hole`. Glyphs come from a
 * pre-rendered atlas and the curved layout is computed once per resize, so each
 * frame is just drawImage calls. Two downsampled, blurred copies of each frame
 * sit on top as bloom.
 */

// Far to near.
const CHARS = ".·∙✧✦*✱⊙●";
const CELL_W = 11;
const CELL_H = 20;
const PAD = 4; // room in the atlas for each glyph's glow
const FONT = '13px ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace';
const BASE = "#878b89"; // --color-fg
/** The theme's accent, read when the field starts (mint by default). */
const crest = () => getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim() || "#0fe69e";
const FPS = 60;
/** Stars per grid cell, depth travelled per second, and focal length (bigger = narrower view). */
const DENSITY = 0.24;
const SPEED = 0.04;
const FOCAL = 0.15;
/**
 * Bulge strength. A point at distance r (in half-diagonals) from the centre
 * lands at r / (1 + K·r²); that peaks at 1 / (2·√K), so K < 0.25 keeps the
 * tube's rim outside the corners.
 */
const K = 0.09;
/** Bloom layers: resolution divisor of each blurred copy. */
const BLOOM = [3, 8];

function hash(n: number) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function atlas(dpr: number, CREST: string) {
  const aw = CELL_W + 2 * PAD;
  const ah = CELL_H + 2 * PAD;
  const c = document.createElement("canvas");
  c.width = CHARS.length * aw * dpr;
  c.height = 2 * ah * dpr;
  const g = c.getContext("2d")!;
  g.scale(dpr, dpr);
  g.font = FONT;
  g.textAlign = "center";
  g.textBaseline = "middle";
  [BASE, CREST].forEach((color, row) => {
    g.fillStyle = color;
    g.shadowColor = color;
    g.shadowBlur = 3;
    for (let i = 0; i < CHARS.length; i++) g.fillText(CHARS[i], i * aw + aw / 2, row * ah + ah / 2);
  });
  return c;
}

/**
 * The flat character grid (bigger than the window, so its bulged image covers
 * it) and where each of its cells lands on screen; `slot` is -1 for cells the
 * bulge pushes out of view. `rects` holds x, y, w, h per visible cell.
 */
function layout(w: number, h: number) {
  const cx = w / 2;
  const cy = h / 2;
  const d = Math.hypot(cx, cy);
  const map = (x: number, y: number) => {
    const f = 1 / (1 + (K * (x * x + y * y)) / (d * d));
    return [cx + x * f, cy + y * f];
  };
  const cols = Math.ceil((w * 1.4) / CELL_W);
  const rows = Math.ceil((h * 1.4) / CELL_H);
  const slot = new Int32Array(cols * rows).fill(-1);
  const out: number[] = [];
  for (let row = 0; row < rows; row++) {
    const y = (row - rows / 2 + 0.5) * CELL_H;
    for (let col = 0; col < cols; col++) {
      const x = (col - cols / 2 + 0.5) * CELL_W;
      const [l] = map(x - CELL_W / 2, y);
      const [r] = map(x + CELL_W / 2, y);
      const [, t] = map(x, y - CELL_H / 2);
      const [, b] = map(x, y + CELL_H / 2);
      if (r < 0 || l > w || b < 0 || t > h) continue;
      slot[row * cols + col] = out.length;
      out.push(l, t, r - l, b - t);
    }
  }
  return { cols, rows, slot, rects: new Float32Array(out) };
}

export function Starfield({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const nearRef = useRef<HTMLCanvasElement>(null);
  const farRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const blooms = [nearRef.current!.getContext("2d")!, farRef.current!.getContext("2d")!];
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let dpr = 1;
    let w = 0;
    let h = 0;
    const CREST = crest();
    let glyphs = atlas(1, CREST);
    let grid = layout(0, 0);
    let zbuf = new Float32Array(0);
    let star = new Int32Array(0);
    // Stars: x, y (in half-diagonals at depth 1), z in (0, 1], seed, birth time.
    let stars = new Float32Array(0);
    let now = 0;
    let raf = 0;
    let last = -Infinity;
    let rng = 1;
    const rand = () => hash(rng++);

    // New stars land anywhere in view at depth z, so the field stays evenly filled
    // at every depth instead of thinning out to far dots.
    const spawn = (i: number, z: number) => {
      const unit = Math.hypot(grid.cols * CELL_W, grid.rows * CELL_H) / 2;
      stars[i] = (((rand() - 0.5) * grid.cols * CELL_W) / (FOCAL * unit)) * z;
      stars[i + 1] = (((rand() - 0.5) * grid.rows * CELL_H) / (FOCAL * unit)) * z;
      stars[i + 2] = z;
      stars[i + 3] = rand();
      stars[i + 4] = now;
    };

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const d = Math.min(2, window.devicePixelRatio || 1);
      if (d !== dpr) glyphs = atlas(d, CREST);
      dpr = d;
      w = r.width;
      h = r.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      blooms.forEach((b, i) => {
        b.canvas.width = Math.max(1, Math.round(w / BLOOM[i]));
        b.canvas.height = Math.max(1, Math.round(h / BLOOM[i]));
      });
      grid = layout(w, h);
      zbuf = new Float32Array(grid.cols * grid.rows);
      star = new Int32Array(grid.cols * grid.rows);
      const n = Math.round(grid.cols * grid.rows * DENSITY);
      stars = new Float32Array(n * 5);
      for (let i = 0; i < stars.length; i += 5) {
        spawn(i, 0.05 + 0.95 * rand());
        stars[i + 4] = -9;
      }
      if (still) draw(8, 0);
    };

    const draw = (t: number, dt: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const { cols, rows, slot, rects } = grid;
      // Projected in pixels on the flat grid: the half-diagonal is one unit.
      const unit = Math.hypot(cols * CELL_W, rows * CELL_H) / 2;
      zbuf.fill(9);

      // Move every star and keep only the nearest one per cell.
      for (let i = 0; i < stars.length; i += 5) {
        let z = stars[i + 2] - SPEED * dt;
        if (z <= 0.05) {
          spawn(i, 1);
          z = 1;
        }
        stars[i + 2] = z;
        const col = Math.floor(cols / 2 + (stars[i] * FOCAL * unit) / z / CELL_W);
        const row = Math.floor(rows / 2 + (stars[i + 1] * FOCAL * unit) / z / CELL_H);
        if (col < 0 || col >= cols || row < 0 || row >= rows) {
          spawn(i, 0.05 + 0.95 * rand());
          continue;
        }
        const c = row * cols + col;
        if (z < zbuf[c]) {
          zbuf[c] = z;
          star[c] = i;
        }
      }

      // The quiet hole around the content (centre and half extents): stars dim as they pass behind it.
      const box = canvas.getBoundingClientRect();
      const holes: number[] = [];
      document.querySelectorAll("[data-hole]").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width) return; // hidden (the guide is open)
        holes.push(r.left - box.left + r.width / 2, r.top - box.top + r.height / 2, Math.max(120, r.width * 0.7), Math.max(120, r.height * 0.7));
      });
      // The centre's own hole stays either way, under the CRT's faint central glow.
      holes.push(w / 2, h / 2, Math.min(420, w * 0.42), Math.min(380, h * 0.42));
      const aw = (CELL_W + 2 * PAD) * dpr;
      const ah = (CELL_H + 2 * PAD) * dpr;
      // Panels marked data-quiet: left, top, right, bottom in canvas pixels, then how much shows through.
      const quiet: number[] = [];
      document.querySelectorAll("[data-quiet]").forEach((el) => {
        const r = el.getBoundingClientRect();
        const through = Number((el as HTMLElement).dataset.quiet) || 0.3;
        quiet.push(r.left - box.left, r.top - box.top, r.right - box.left, r.bottom - box.top, through);
      });

      for (let c = 0; c < zbuf.length; c++) {
        const z = zbuf[c];
        if (z > 1 || slot[c] < 0) continue;
        const s = slot[c];
        const sw = rects[s + 2];
        const sh = rects[s + 3];
        const sx = rects[s] + sw / 2;
        const sy = rects[s + 1] + sh / 2;
        const seed = stars[star[c] + 3];
        const age = t - stars[star[c] + 4];

        const near = 1 - z;
        // Fade in from the far plane, twinkle a little, dim behind the content.
        let alpha = smooth(1, 0.9, z) * smooth(0, 0.8, age) * (0.4 + 0.35 * near) * (0.85 + 0.15 * Math.sin(t * (2 + seed * 4) + seed * 40));
        // Nearest hole wins, so overlapping ones don't darken twice.
        let open = 1;
        for (let k = 0; k < holes.length; k += 4) {
          const mx = (sx - holes[k]) / holes[k + 2];
          const my = (sy - holes[k + 1]) / holes[k + 3];
          open = Math.min(open, smooth(0.55, 1.15, Math.sqrt(mx * mx + my * my)));
        }
        alpha *= 0.1 + 0.9 * open;
        // Dimmer still behind marked panels, with a soft edge.
        for (let q = 0; q < quiet.length; q += 5) {
          const ex = Math.max(quiet[q] - sx, sx - quiet[q + 2], 0);
          const ey = Math.max(quiet[q + 1] - sy, sy - quiet[q + 3], 0);
          alpha *= quiet[q + 4] + (1 - quiet[q + 4]) * smooth(0, 28, Math.hypot(ex, ey));
        }
        if (alpha < 0.02) continue;

        const ch = Math.min(CHARS.length - 1, Math.floor(Math.pow(near, 2.2) * CHARS.length));
        const kx = sw / CELL_W;
        const ky = sh / CELL_H;
        const ox = (rects[s] - PAD * kx) * dpr;
        const oy = (rects[s + 1] - PAD * ky) * dpr;
        const ow = (sw + 2 * PAD * kx) * dpr;
        const oh = (sh + 2 * PAD * ky) * dpr;

        // A few stars burn mint.
        ctx.globalAlpha = alpha;
        ctx.drawImage(glyphs, ch * aw, seed < 0.08 ? ah : 0, aw, ah, ox, oy, ow, oh);
      }
      ctx.globalAlpha = 1;

      // Bloom: shrink the frame into each small canvas; CSS blurs and screens them on top.
      // The wide layer is tinted mint, so bright stars glow like phosphor.
      blooms.forEach((b, i) => {
        b.globalCompositeOperation = "source-over";
        b.clearRect(0, 0, b.canvas.width, b.canvas.height);
        b.drawImage(canvas, 0, 0, b.canvas.width, b.canvas.height);
        if (i === 1) {
          b.globalCompositeOperation = "source-in";
          b.fillStyle = CREST;
          b.fillRect(0, 0, b.canvas.width, b.canvas.height);
        }
      });
    };

    const start = performance.now();
    const loop = (ms: number) => {
      raf = requestAnimationFrame(loop);
      if (ms - last < 1000 / FPS) return;
      // Clamp the step so a backgrounded tab doesn't jump the whole field at once.
      const dt = Math.min(0.1, last < 0 ? 0 : (ms - last) / 1000);
      last = ms;
      now = (ms - start) / 1000;
      draw(now, dt);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    if (!still) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return (
    <div aria-hidden className={className}>
      <canvas ref={ref} className="absolute inset-0 size-full" />
      <canvas ref={nearRef} className="crt-bloom-near absolute inset-0 size-full" />
      <canvas ref={farRef} className="crt-bloom-far absolute inset-0 size-full" />
      <div className="crt-scanlines absolute inset-0" />
      <div className="crt-glass absolute inset-0" />
    </div>
  );
}
