import { useEffect, useLayoutEffect, useRef } from "react";
import { param, type BehaviourDef } from "../engine/behaviours";
import type { Zone } from "../engine/types";
import { CLEAN, PICTURE_HEIGHT, exact, type Gone, type Pen, type Picture, type Spot, type Values } from "../pictures";
import { useStore } from "../store";

const H = PICTURE_HEIGHT;
const GRID = "#151c1b", GUIDE = "#56665f", HANDLE = "#e6e9e8";
/** How close to the handle a press takes hold of it as it is, instead of moving it there. */
const GRAB = 14;
let drags = 0;

/**
 * A zone's picture (pictures.ts): drag the handle, or anywhere, to set its
 * two settings at once. Shift keeps to clean angles, or to one of the two;
 * Escape puts back what was there before the drag.
 */
export function ZonePicture({ zone, now, def, picture, width }: { zone: Zone; now: Zone; def: BehaviourDef; picture: Picture; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = useRef<HTMLSpanElement>(null);
  const v: Values = {};
  for (const id of picture.params) v[id] = param(now.params, def, id);
  // What the handlers work from: as it was drawn last, and ahead of it within one move.
  const at = useRef({ zone, picture, v, width });
  at.current = { zone, picture, v, width };
  const live = useRef<{
    /** The zoom shown, on its way to the one the values need. */
    c: number;
    raf: number;
    shift: boolean;
    over: boolean;
    drag: { id: number; tag: string; off: Spot; start: Spot; last: Spot; was: Pick<Zone, "params" | "keys"> } | null;
    /** How far what drifts through it has come. */
    gone: Gone;
  }>({ c: 0, raf: 0, shift: false, over: false, drag: null, gone: [0, 0, 0] });

  const paint = () => {
    const el = canvas.current, x = el?.getContext("2d");
    if (!el || !x) return;
    const { picture: pic, v, width: W } = at.current, { c, shift } = live.current;
    const dpr = window.devicePixelRatio || 1;
    if (el.width !== Math.round(W * dpr) || el.height !== Math.round(H * dpr)) {
      el.width = Math.round(W * dpr);
      el.height = Math.round(H * dpr);
    }
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, W, H);
    // Whole screen pixels, so nothing blurs between two of them.
    const snap = (n: number) => Math.round(n * dpr) / dpr;
    const rect = (a: number, b: number, w: number, h: number, color: string) => {
      const l = snap(a), t = snap(b);
      x.fillStyle = color;
      x.fillRect(l, t, snap(a + w) - l, snap(b + h) - t);
    };
    const [ox, oy] = pic.origin(c), mark = pic.mark(v, c);
    // The art's pixel grid, fading out as they get small.
    x.globalAlpha = Math.max(0, Math.min(1, (c - 3.5) / 2.5));
    if (c > 3.5) {
      x.fillStyle = GRID;
      for (let a = ox - Math.floor(ox / c) * c; a < W; a += c) x.fillRect(snap(a), 0, 1 / dpr, H);
      for (let b = oy - Math.floor(oy / c) * c; b < H; b += c) x.fillRect(0, snap(b), W, 1 / dpr);
    }
    x.globalAlpha = 1;
    if (shift && pic.rays) {
      const [a, b] = pic.rays;
      for (const angle of CLEAN) {
        const t = (exact(angle) * Math.PI) / 180;
        for (let r = 12; r < W; r += 6) rect(a + Math.cos(t) * r - 0.5, b - Math.sin(t) * r - 0.5, 1.5, 1.5, GUIDE);
      }
    }
    if (shift && pic.axes) {
      for (let i = 0; i < W; i += 6) rect(i, mark[1], 2, 1, GUIDE);
      for (let i = 0; i < H; i += 6) rect(mark[0], i, 1, 2, GUIDE);
    }
    const pen: Pen = {
      rect,
      cell: (a, b, color, w = 1, h = 1) => {
        const l = snap(ox + a * c), t = snap(oy + b * c);
        x.fillStyle = color;
        x.fillRect(l, t, snap(ox + (a + w) * c) - l, snap(oy + (b + h) * c) - t);
      },
    };
    pic.draw(v, c, pen, live.current.gone);
    // The handle: a corner bracket on each side of it.
    const size = Math.round(pic.true && c < 14 ? Math.max(c, 6) + 8 : 14), left = Math.round(mark[0] - size / 2), top = Math.round(mark[1] - size / 2);
    for (const i of [0, 1]) for (const j of [0, 1]) {
      const a = left + i * size, b = top + j * size;
      rect(i ? a - 5 : a, j ? b - 2 : b, 5, 2, HANDLE);
      rect(i ? a - 2 : a, j ? b - 5 : b, 2, 5, HANDLE);
    }
    if (scale.current) scale.current.textContent = pic.true ? `${Math.round(c)}×` : "";
  };
  const step = () => {
    const l = live.current, to = at.current.picture.zoom(at.current.v);
    l.c += (to - l.c) * 0.3;
    if (Math.abs(to - l.c) < 0.02) {
      l.c = to;
      l.raf = 0;
    } else l.raf = requestAnimationFrame(step);
    paint();
  };
  const draw = () => {
    const l = live.current, to = at.current.picture.zoom(at.current.v);
    // Dragged, it's there at once: easing would leave the handle behind the pointer.
    if (!l.c || l.drag || Math.abs(to - l.c) < 0.02 || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      l.c = to;
      paint();
    } else {
      paint();
      l.raf ||= requestAnimationFrame(step);
    }
  };
  useLayoutEffect(draw);

  // What drifts, drifts while the preview plays: each frame adds to where it was, so it turns with the handle.
  const drifts = !!picture.flow, playing = useStore((s) => s.playing);
  useEffect(() => {
    if (!drifts || !playing || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0, last = performance.now();
    const tick = (t: number) => {
      const { picture: pic, v } = at.current, l = live.current, [x, y] = pic.flow?.(v) ?? [0, 0];
      const dt = Math.min(0.05, Math.max(0, t - last) / 1000);
      last = t;
      l.gone = [l.gone[0] + x * dt, l.gone[1] + y * dt, l.gone[2] + Math.hypot(x, y) * dt];
      paint();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drifts, playing]);

  const put = (next: Values, tag: string) => {
    const { zone, v } = at.current;
    const changed = Object.entries(next).filter(([id, n]) => n !== v[id]);
    if (!changed.length) return draw();
    at.current.v = { ...v, ...next };
    useStore.getState().setParams(zone.id, Object.fromEntries(changed), tag);
  };
  /** The values where the pointer is, less how far from the handle it took hold. */
  const follow = () => {
    const l = live.current, d = l.drag, { picture: pic, v } = at.current;
    if (!d) return;
    let x = d.last[0] + d.off[0], y = d.last[1] + d.off[1];
    if (l.shift && pic.axes) {
      if (Math.abs(x - d.start[0]) > Math.abs(y - d.start[1])) y = d.start[1];
      else x = d.start[0];
    }
    put(pic.move(v, x, y, l.shift), d.tag);
  };
  const place = (e: React.PointerEvent): Spot => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const release = (e: React.PointerEvent) => {
    const l = live.current;
    if (l.drag?.id !== e.pointerId) return;
    l.drag = null;
    l.shift = e.shiftKey && l.over;
    draw();
  };

  // Shift shows its guides while the pointer is over the picture, before anything is dragged.
  useEffect(() => {
    const l = live.current;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Shift" || (!l.drag && !l.over)) return;
      l.shift = e.type === "keydown";
      if (l.drag) follow();
      else draw();
    };
    const blur = () => {
      if (!l.shift) return;
      l.shift = false;
      draw();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", blur);
      cancelAnimationFrame(l.raf);
      l.raf = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const names = picture.params.map((id) => def.params.find((p) => p.id === id)!.label);
  return (
    <div
      role="application"
      tabIndex={0}
      aria-label={`${names.join(" and ")}: drag, or use the arrow keys`}
      className="relative cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
      style={{ height: H }}
      onPointerDown={(e) => {
        const l = live.current, { picture: pic, v, zone } = at.current;
        if (l.drag || e.button) return;
        const last = place(e), start = pic.hold(v), mark = pic.mark(v, l.c);
        const held = Math.hypot(mark[0] - last[0], mark[1] - last[1]) < GRAB;
        l.shift = e.shiftKey;
        l.drag = { id: e.pointerId, tag: `picture:${zone.id}:${++drags}`, off: held ? [start[0] - last[0], start[1] - last[1]] : [0, 0], start, last, was: { params: zone.params, keys: zone.keys } };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        if (held) draw();
        else follow();
      }}
      onPointerMove={(e) => {
        const l = live.current;
        if (l.drag) {
          if (l.drag.id !== e.pointerId) return;
          l.drag.last = place(e);
          l.shift = e.shiftKey;
          follow();
        } else if (l.shift !== e.shiftKey) {
          l.shift = e.shiftKey;
          draw();
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onPointerEnter={() => (live.current.over = true)}
      onPointerLeave={() => {
        const l = live.current;
        l.over = false;
        if (l.drag || !l.shift) return;
        l.shift = false;
        draw();
      }}
      onDoubleClick={() => put(Object.fromEntries(picture.params.map((id) => [id, def.params.find((p) => p.id === id)!.default])), `picture:${zone.id}:reset`)}
      onKeyDown={(e) => {
        const l = live.current;
        if (e.key === "Escape" && l.drag) {
          e.stopPropagation();
          const { tag, was } = l.drag;
          l.drag = null;
          useStore.getState().updateZone(zone.id, was, tag);
          return;
        }
        const d = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, Spot>)[e.key];
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        if (!l.drag) put(at.current.picture.key(at.current.v, d[0], d[1], e.shiftKey), `picture:${zone.id}:keys`);
      }}
    >
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0" style={{ width, height: H }} />
      <span ref={scale} aria-hidden className="pointer-events-none absolute right-5 bottom-1 font-mono text-micro text-edge-strong tabular-nums" />
    </div>
  );
}
