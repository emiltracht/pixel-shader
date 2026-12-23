import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { useStore } from "../store";
import { CloseIcon, FitIcon } from "../ui/icons";
import { cn } from "../ui/primitives";

/**
 * Open or closed, where it was left (right edge and top, in stage pixels) and
 * its size; w and h are 0 until it's first resized, and then follow the art.
 */
type Placement = { open: boolean; right: number; top: number; w: number; h: number };
const KEY = "pixel-shader:preview-window";
const DEFAULT: Placement = { open: false, right: 8, top: 52, w: 0, h: 0 };
const MIN_W = 120;
const MIN_H = 100;
const TITLE = 24;

function load(): Placement {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    const num = (k: keyof Placement) => (Number.isFinite(v[k]) ? v[k] : DEFAULT[k]);
    return { open: typeof v.open === "boolean" ? v.open : DEFAULT.open, right: num("right"), top: num("top"), w: num("w"), h: num("h") };
  } catch {
    return DEFAULT;
  }
}

function save(p: Placement) {
  try {
    const { open, right, top, w, h } = p;
    localStorage.setItem(KEY, JSON.stringify({ open, right, top, w, h }));
  } catch {}
}

export const usePreviewWindow = create<Placement & { toggle: () => void; place: (p: Partial<Placement>) => void }>((set, get) => ({
  ...load(),
  toggle: () => {
    set({ open: !get().open });
    save(get());
  },
  place: (p) => {
    set(p);
    save(get());
  },
}));

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Zoom steps: whole pixels from 1×, simple fractions below it for big art. */
const ZOOMS = [1 / 8, 1 / 6, 1 / 4, 1 / 3, 1 / 2, ...Array.from({ length: 32 }, (_, i) => i + 1)];

type View = { z: number; x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Gesture =
  | { kind: "move"; sx: number; sy: number; start: Rect }
  | { kind: "resize"; l: boolean; r: boolean; b: boolean; sx: number; sy: number; start: Rect }
  | { kind: "pan"; sx: number; sy: number; start: View };

/** The largest whole zoom that fits (or the fraction that does, for art bigger than the window), centred. */
function fitView(iw: number, ih: number, vw: number, vh: number): View {
  const f = Math.min(vw / iw, vh / ih);
  const z = f >= 1 ? Math.floor(f) : f;
  return { z, x: Math.round((vw - iw * z) / 2), y: Math.round((vh - ih * z) / 2) };
}

/**
 * The whole picture as it plays, in a window over the stage that's zoomed in
 * for work (Aseprite's Preview). Dragged by its title bar, resized from its
 * edges, kept inside the stage; inside, the wheel zooms round the pointer in
 * whole pixels and a drag pans. A double-click fits the art again.
 */
export function PreviewWindow({ bounds }: { bounds: { w: number; h: number } }) {
  const p = usePreviewWindow();
  const image = useStore((s) => s.image)!;
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const port = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  // While moving or resizing: where it is now, saved on release.
  const [live, setLive] = useState<Rect | null>(null);
  const [vp, setVp] = useState({ w: 0, h: 0 });
  const [view, setViewState] = useState<View | null>(null);
  // The view in a ref too, so wheel events in quick succession build on the latest zoom.
  const viewRef = useRef<View | null>(null);
  const setView = (v: View | null) => {
    viewRef.current = v;
    setViewState(v);
  };
  // Fitted until zoomed or panned: then resizing fits it again.
  const fitted = useRef(true);
  const wheel = useRef(0);

  // First open: about the old inspector preview's size, 2× or 1× when that fits.
  const big = Math.max(image.w, image.h);
  const s0 = big * 2 <= 168 ? 2 : big <= 168 ? 1 : 168 / big;
  const w = clamp(p.w || Math.round(image.w * s0) + 2, MIN_W, Math.max(MIN_W, bounds.w));
  const h = clamp(p.h || Math.round(image.h * s0) + TITLE + 3, MIN_H, Math.max(MIN_H, bounds.h));
  const placed: Rect = { x: bounds.w - p.right - w, y: p.top, w, h };
  const r = live ?? placed;
  const x = clamp(r.x, 0, Math.max(0, bounds.w - r.w));
  const y = clamp(r.y, 0, Math.max(0, bounds.h - r.h));

  useEffect(() => {
    if (!p.open) return;
    let raf = 0;
    const tick = () => {
      const from = document.querySelector<HTMLCanvasElement>("canvas[data-frame]");
      const ctx = canvas.current?.getContext("2d");
      if (from && ctx && from.width) {
        ctx.clearRect(0, 0, image.w, image.h);
        ctx.drawImage(from, 0, 0);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [p.open, image]);

  useLayoutEffect(() => {
    const el = port.current;
    // Closed: forget the size, so opening again fits once the body is measured.
    if (!el) return setVp({ w: 0, h: 0 });
    const measure = () => setVp({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [p.open]);

  // Fit on open, for a new picture, and on resize until zoomed by hand.
  useLayoutEffect(() => {
    if (!vp.w || !vp.h) return;
    if (fitted.current || !viewRef.current) setView(fitView(image.w, image.h, vp.w, vp.h));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vp.w, vp.h, image, p.open]);
  useEffect(() => {
    if (!p.open) {
      fitted.current = true;
      setView(null);
    }
  }, [p.open]);
  useEffect(() => {
    fitted.current = true;
  }, [image]);

  const fit = () => {
    fitted.current = true;
    if (vp.w && vp.h) setView(fitView(image.w, image.h, vp.w, vp.h));
  };

  // The wheel zooms here and never reaches the stage behind (a native,
  // non-passive listener, so the page doesn't scroll or zoom either).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const pr = port.current?.getBoundingClientRect();
      if (!pr || e.clientX < pr.left || e.clientY < pr.top || e.clientX > pr.right || e.clientY > pr.bottom) return;
      // A mouse notch is one step; a trackpad's (or pinch's) small deltas
      // add up to one, the remainder carried to the next.
      let steps = 0;
      if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) {
        steps = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
        wheel.current = 0;
      } else {
        wheel.current += e.deltaY;
        const step = e.ctrlKey ? 10 : 40;
        while (Math.abs(wheel.current) >= step) {
          steps += wheel.current < 0 ? 1 : -1;
          wheel.current -= Math.sign(wheel.current) * step;
        }
      }
      const v = viewRef.current;
      if (!steps || !v) return;
      let z = v.z;
      for (let i = 0; i < Math.abs(steps); i++)
        z = steps > 0 ? ZOOMS.find((k) => k > z + 1e-6) ?? z : [...ZOOMS].reverse().find((k) => k < z - 1e-6) ?? z;
      if (z === v.z) return;
      fitted.current = false;
      const mx = e.clientX - pr.left;
      const my = e.clientY - pr.top;
      setView({ z, x: Math.round(mx - ((mx - v.x) * z) / v.z), y: Math.round(my - ((my - v.y) * z) / v.z) });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [p.open]);

  if (!p.open) return null;

  const begin = (e: React.PointerEvent, g: Gesture) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = g;
  };
  const onMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    if (g.kind === "pan") {
      fitted.current = false;
      const v = g.start;
      // Some of the art always stays in the window.
      setView({ z: v.z, x: clamp(v.x + dx, 16 - image.w * v.z, vp.w - 16), y: clamp(v.y + dy, 16 - image.h * v.z, vp.h - 16) });
    } else if (g.kind === "move") {
      const s = g.start;
      setLive({ ...s, x: clamp(s.x + dx, 0, Math.max(0, bounds.w - s.w)), y: clamp(s.y + dy, 0, Math.max(0, bounds.h - s.h)) });
    } else {
      const s = g.start;
      let nx = s.x;
      let nw = s.w;
      if (g.r) nw = clamp(s.w + dx, MIN_W, bounds.w - s.x);
      if (g.l) {
        nx = clamp(s.x + dx, 0, s.x + s.w - MIN_W);
        nw = s.x + s.w - nx;
      }
      const nh = g.b ? clamp(s.h + dy, MIN_H, bounds.h - s.y) : s.h;
      setLive({ x: nx, y: s.y, w: nw, h: nh });
    }
  };
  const onUp = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.kind === "pan" || !live) return;
    usePreviewWindow.getState().place({ right: bounds.w - live.x - live.w, top: live.y, ...(g.kind === "resize" && { w: live.w, h: live.h }) });
    setLive(null);
  };
  const handlers = { onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp };
  const resizer = (l: boolean, rr: boolean, b: boolean, className: string) => (
    <div
      aria-hidden
      className={cn("absolute z-10 touch-none", className)}
      onPointerDown={(e) => e.button === 0 && begin(e, { kind: "resize", l, r: rr, b, sx: e.clientX, sy: e.clientY, start: { x, y, w: r.w, h: r.h } })}
      {...handlers}
    />
  );
  const label = view ? (view.z >= 1 ? `${view.z}×` : `${Math.round(view.z * 100)}%`) : "";

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Preview"
      className="absolute z-30 flex flex-col border border-edge-strong bg-void shadow-float"
      style={{ left: x, top: y, width: r.w, height: r.h }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      // Middle-drag pans: keep the browser's autoscroll from starting.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
    >
      <div
        className={cn("flex h-6 shrink-0 touch-none items-center border-b border-edge pl-2 select-none", gesture.current?.kind === "move" ? "cursor-grabbing" : "cursor-grab")}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
          begin(e, { kind: "move", sx: e.clientX, sy: e.clientY, start: { x, y, w: r.w, h: r.h } });
        }}
        {...handlers}
      >
        <span className="text-mini text-soft">Preview</span>
        <span className="ml-1.5 flex-1 font-mono text-micro text-faint tabular-nums">{label}</span>
        <button
          type="button"
          aria-label="Fit preview"
          title="Fit"
          className="inline-flex size-6 items-center justify-center text-muted transition-colors hover:text-fg"
          onClick={fit}
        >
          <FitIcon size={11} />
        </button>
        <button
          type="button"
          aria-label="Close preview"
          className="inline-flex size-6 items-center justify-center text-muted transition-colors hover:text-fg"
          onClick={() => usePreviewWindow.getState().toggle()}
        >
          <CloseIcon size={11} />
        </button>
      </div>
      <div
        ref={port}
        className="checker relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        style={{ ["--checker-size" as string]: "6px" }}
        onPointerDown={(e) => {
          if ((e.button !== 0 && e.button !== 1) || !view) return;
          begin(e, { kind: "pan", sx: e.clientX, sy: e.clientY, start: view });
        }}
        onDoubleClick={fit}
        {...handlers}
      >
        <canvas
          ref={canvas}
          width={image.w}
          height={image.h}
          aria-label="The whole loop as it plays"
          className="pixelated absolute top-0 left-0 max-w-none"
          style={view ? { left: view.x, top: view.y, width: image.w * view.z, height: image.h * view.z } : { visibility: "hidden" }}
        />
      </div>
      {resizer(false, true, false, "top-0 -right-1 bottom-2 w-2 cursor-ew-resize")}
      {resizer(true, false, false, "top-0 -left-1 bottom-2 w-2 cursor-ew-resize")}
      {resizer(false, false, true, "-bottom-1 left-2 right-2 h-2 cursor-ns-resize")}
      {resizer(false, true, true, "-right-1 -bottom-1 size-3 cursor-nwse-resize")}
      {resizer(true, false, true, "-left-1 -bottom-1 size-3 cursor-nesw-resize")}
    </div>
  );
}
