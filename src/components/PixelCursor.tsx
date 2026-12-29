import { useEffect } from "react";

type Kind = "default" | "pointer" | "text" | "grab" | "grabbing" | "help";

/** Hotspot of each sprite (px from its top-left), also the point it tilts around. Keep in sync with styles.css. */
const HOT: Record<Kind, [number, number]> = {
  default: [1, 1],
  pointer: [7, 1],
  text: [7, 10],
  grab: [13, 13],
  grabbing: [13, 13],
  help: [1, 1],
};
/**
 * Drawn size per sprite: a bit under the art's own size, since this is a tool
 * to work in rather than a page to look at. The hand stays a step bigger, as
 * its flipped colours (white fill) make it read smaller than the others.
 * Sixths keep the art's 3px pixels a whole number of screen pixels on 2x
 * displays. Keep in sync with styles.css.
 */
const SIZE: Record<Kind, number> = { default: 5 / 6, pointer: 1, text: 5 / 6, grab: 1, grabbing: 1, help: 5 / 6 };
/** The same files as in styles.css. */
const FILES = import.meta.glob<string>("../assets/cursor/*.png", { eager: true, query: "?no-inline", import: "default" });
const KINDS = Object.keys(HOT) as Kind[];
const STEP = 2; // tilt is snapped to whole steps of this many degrees, so only a few dozen sprites ever get drawn

/**
 * Makes the pixel-art cursor (see styles.css) swing like it hangs from its
 * tip: it trails behind horizontal motion and settles with a little overshoot
 * when the mouse stops, and clicking squashes it.
 * The cursor stays the browser's own, drawn by the OS, so it never lags or
 * freezes with the app. This only swaps in pre-rotated sprites through the
 * --pc-* variables; if the app is busy the tilt pauses, the cursor doesn't.
 * Only for real mice (hover + fine pointer) and not with reduced motion;
 * otherwise the static sprites stay.
 */
export function PixelCursor() {
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const root = document.documentElement;
    const sprites = {} as Record<Kind, HTMLImageElement>;
    let alive = true;
    Promise.all(
      KINDS.map((k) => {
        const img = new Image();
        img.src = FILES[`../assets/cursor/${k}.png`];
        sprites[k] = img;
        return img.decode();
      }),
    ).then(() => alive && start(), () => {});

    const res = Math.max(2, Math.round(devicePixelRatio)); // sprite pixels per CSS px, so the rotated edges stay crisp
    const cache = new Map<string, string>();
    const sprite = (k: Kind, deg: number, s: number) => {
      const key = `${k}${deg}:${s}`;
      let css = cache.get(key);
      if (css) return css;
      const img = sprites[k];
      const [hx, hy] = HOT[k];
      const a = (deg * Math.PI) / 180;
      const cos = Math.cos(a) * s * SIZE[k];
      const sin = Math.sin(a) * s * SIZE[k];
      // bounds of the rotated + scaled sprite around its hotspot
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [px, py] of [[-hx, -hy], [img.width - hx, -hy], [-hx, img.height - hy], [img.width - hx, img.height - hy]]) {
        xs.push(px * cos - py * sin);
        ys.push(px * sin + py * cos);
      }
      const ox = Math.ceil(-Math.min(...xs));
      const oy = Math.ceil(-Math.min(...ys));
      const w = ox + Math.ceil(Math.max(...xs));
      const h = oy + Math.ceil(Math.max(...ys));
      const c = document.createElement("canvas");
      c.width = w * res;
      c.height = h * res;
      const g = c.getContext("2d")!;
      g.imageSmoothingEnabled = false;
      g.setTransform(cos * res, sin * res, -sin * res, cos * res, ox * res, oy * res);
      g.drawImage(img, -hx, -hy);
      css = `image-set(url(${c.toDataURL()}) ${res}x) ${ox} ${oy}`;
      cache.set(key, css);
      return css;
    };

    let lastX: number | null = null;
    let dx = 0; // px moved since last frame
    let vel = 0; // smoothed horizontal speed (px/s)
    let ang = 0; // tilt (deg)
    let angV = 0;
    let scale = 1;
    let scaleV = 0;
    let pressed = false;
    let raf = 0;
    let last = 0;
    let shown = "";

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      if (dt > 0) {
        vel += (dx / dt - vel) * Math.min(1, dt * 18);
        dx = 0;
        // damped springs: tilt towards the trailing angle, scale towards pressed/released
        const target = Math.max(-26, Math.min(26, vel * 0.014));
        angV += ((target - ang) * 170 - angV * 11) * dt;
        ang += angV * dt;
        scaleV += (((pressed ? 0.82 : 1) - scale) * 900 - scaleV * 28) * dt;
        scale += scaleV * dt;
      }
      const deg = Math.round(ang / STEP) * STEP || 0;
      const s = Math.round(scale * 10) / 10;
      const key = `${deg}:${s}`;
      if (key !== shown) {
        shown = key;
        for (const k of KINDS) root.style.setProperty(`--pc-${k}`, sprite(k, deg, s));
      }
      const settled =
        Math.abs(vel) < 1 && Math.abs(ang) < 0.5 && Math.abs(angV) < 0.5 && Math.abs(scaleV) < 0.05 && Math.abs(scale - (pressed ? 0.82 : 1)) < 0.01;
      raf = settled ? 0 : requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (lastX !== null) dx += e.clientX - lastX;
      lastX = e.clientX;
      wake();
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      pressed = true;
      wake();
    };
    const onUp = () => {
      pressed = false;
      wake();
    };
    const onLeave = () => {
      lastX = null;
    };

    const start = () => {
      addEventListener("pointermove", onMove, { passive: true });
      addEventListener("pointerdown", onDown, { passive: true });
      addEventListener("pointerup", onUp, { passive: true });
      root.addEventListener("pointerleave", onLeave);
    };
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerdown", onDown);
      removeEventListener("pointerup", onUp);
      root.removeEventListener("pointerleave", onLeave);
      for (const k of KINDS) root.style.removeProperty(`--pc-${k}`);
    };
  }, []);
  return null;
}
