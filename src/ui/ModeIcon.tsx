import { memo, useEffect, useState, type ReactNode } from "react";
import { getBehaviour } from "../engine/behaviours";
import type { BehaviourId } from "../engine/types";
import { PixelIcon, cn, iconUnit } from "./primitives";

// Your own mode icons: drop `<mode id>.png` into src/assets/mode-icons/ (any
// pixel size, e.g. 16×16). They replace the built-in 10×10 glyphs. An icon
// drawn in one colour is tinted like the built-ins; one with two or more
// colours is shown as drawn. See the README in that folder for the names.
const files = import.meta.glob("../assets/mode-icons/*.{png,PNG}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const CUSTOM = new Map(Object.entries(files).map(([path, url]) => [path.split("/").pop()!.replace(/\.png$/i, ""), url]));

interface Loaded {
  w: number;
  h: number;
  /** Set for single-colour icons: '#' = filled, drawn in currentColor. */
  grid?: string[];
}

// Loaded once per file, so icons don't flash at the wrong size.
const cache = new Map<string, Promise<Loaded>>();
const ready = new Map<string, Loaded>();

function load(url: string) {
  let p = cache.get(url);
  if (!p) {
    p = new Promise<Loaded>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const { naturalWidth: w, naturalHeight: h } = img;
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, w, h).data;
        let colour = -1;
        let single = true;
        for (let i = 0; i < px.length && single; i += 4) {
          if (!px[i + 3]) continue;
          const rgb = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
          if (colour < 0) colour = rgb;
          else if (rgb !== colour) single = false;
        }
        const grid = single
          ? Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (px[(y * w + x) * 4 + 3] ? "#" : ".")).join(""))
          : undefined;
        const done = { w, h, grid };
        ready.set(url, done);
        resolve(done);
      };
      img.onerror = reject;
      img.src = url;
    });
    cache.set(url, p);
  }
  return p;
}

/**
 * Scales a custom icon by a whole number of screen pixels so its pixels stay
 * square and crisp, landing as close to `size` as it can. Only an icon larger
 * than the slot is shrunk to fit (which can't stay crisp).
 */
function fit(w: number, size: number) {
  const dpr = window.devicePixelRatio || 1;
  // Round down, so the icon never spills out of the slot it was given.
  const k = Math.floor((size * dpr) / w);
  return k >= 1 ? (k * w) / dpr : size;
}

/**
 * The drawings sit in the middle 10×10 of their 16×16 canvas, so one-colour
 * icons are scaled to fit that, plus a little room, rather than the canvas.
 * Still whole device pixels, and the same for every icon in a slot.
 */
const AREA = 10.5;
function unitFor(size: number) {
  // The app's one icon pixel size, so mode glyphs match every other icon.
  return iconUnit(size, AREA);
}

/** The filled part of a one-colour grid: [x, y, w, h] in icon pixels. */
const bounds = new WeakMap<string[], [number, number, number, number]>();
function boundsOf(grid: string[]) {
  let b = bounds.get(grid);
  if (!b) {
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    grid.forEach((row, y) => [...row].forEach((c, x) => {
      if (c !== "#") return;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }));
    b = x1 < 0 ? [0, 0, grid[0]?.length ?? 0, grid.length] : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
    bounds.set(grid, b);
  }
  return b;
}

/** A one-colour grid's pixels as SVG rects, made once per icon (they never change). */
const rects = new WeakMap<string[], ReactNode[]>();
function rectsOf(grid: string[]) {
  let r = rects.get(grid);
  if (!r) {
    r = grid.flatMap((row, y) => [...row].map((c, x) => (c === "#" ? <rect key={`${x},${y}`} x={x} y={y} width={1.02} height={1.02} /> : null)));
    rects.set(grid, r);
  }
  return r;
}

/**
 * The icon for a mode: your PNG if there is one, otherwise the built-in glyph.
 * Memoized: lists re-render on every slider step, the icons never need to.
 */
export const ModeIcon = memo(function ModeIcon({ id, size = 16, className }: { id: BehaviourId; size?: number; className?: string }) {
  const url = CUSTOM.get(id);
  const [icon, setIcon] = useState(() => (url ? ready.get(url) : undefined));
  useEffect(() => {
    if (url && !icon) load(url).then(setIcon, () => {});
  }, [url, icon]);

  if (!url) return <PixelIcon grid={getBehaviour(id).icon} size={size} className={className} />;
  if (!icon) return <span className={cn("shrink-0", className)} style={{ width: size, height: size }} />;
  const width = fit(icon.w, size);
  const height = (width * icon.h) / icon.w;
  if (icon.grid) {
    // Icons are drawn anywhere on their canvas, so the drawing itself is
    // centred in the slot, on whole device pixels to stay crisp. Every icon
    // keeps the same pixel size, so they still match each other.
    const unit = unitFor(size);
    const [bx, by, bw, bh] = boundsOf(icon.grid);
    const slot = Math.max(size, bw * unit, bh * unit);
    const dpr = window.devicePixelRatio || 1;
    const left = Math.round(((slot - bw * unit) / 2) * dpr) / dpr;
    const top = Math.round(((slot - bh * unit) / 2) * dpr) / dpr;
    return (
      <span aria-hidden className={cn("relative inline-block shrink-0", className)} style={{ width: slot, height: slot }}>
        <svg
          viewBox={`${bx} ${by} ${bw} ${bh}`}
          width={bw * unit}
          height={bh * unit}
          className="absolute fill-current"
          style={{ left, top }}
          shapeRendering="crispEdges"
        >
          {rectsOf(icon.grid)}
        </svg>
      </span>
    );
  }
  return <img src={url} alt="" aria-hidden draggable={false} className={cn("pixelated shrink-0", className)} style={{ width, height }} />;
});
