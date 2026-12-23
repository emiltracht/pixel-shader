import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "./primitives";

/**
 * The editor is one sheet divided by hairlines that run from edge to edge.
 */

/**
 * A numbered part of a panel, like the guide's chapters: "01 Layers".
 * Head rows are all the same height so parts line up across the columns.
 */
export function Part({
  n,
  title,
  action,
  children,
  className,
  bodyClassName,
}: {
  n: number;
  title: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("border-edge not-first:border-t", className)}>
      <PartHead n={n} title={title} action={action} />
      {children !== undefined && <div className={cn("px-5 pb-5", bodyClassName)}>{children}</div>}
    </section>
  );
}

export function PartHead({ n, title, action }: { n: number; title: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-11 items-center gap-2.5 px-5">
      <span className="shrink-0 text-base font-semibold text-fg" data-part={n}>{title}</span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1">{action}</span>
    </div>
  );
}

// Far to near, as on the landing page.
const DUST = ".·.·∙✧";

/**
 * The landing page's starfield, held still and very faint: a backdrop for the
 * art that ties the editor to the landing page without moving or competing.
 */
export function StarDust({ className, ink = "light" }: { className?: string; /** Dark stars, for a light ground. */ ink?: "light" | "dark" }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth;
      const h = c.clientHeight;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      const g = c.getContext("2d")!;
      g.scale(dpr, dpr);
      g.font = '12px ui-monospace, "SF Mono", Menlo, monospace';
      g.textAlign = "center";
      g.textBaseline = "middle";
      // Seeded, so the sky doesn't reshuffle on every resize.
      let seed = 7;
      // A few stars in the theme's accent.
      const [r, gr, b] = [1, 3, 5].map((i) => parseInt((getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim() || "#0fe69e").slice(i, i + 2), 16));
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let y = 10; y < h; y += 20) {
        for (let x = 6; x < w; x += 11) {
          if (rnd() > 0.035) continue;
          const k = rnd();
          g.fillStyle = rnd() < 0.12 ? `rgb(${r} ${gr} ${b} / 0.3)` : ink === "dark" ? "rgb(40 48 46 / 0.3)" : "rgb(135 139 137 / 0.34)";
          g.fillText(DUST[Math.floor(k * k * DUST.length)], x, y);
        }
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [ink]);
  return <canvas ref={ref} aria-hidden className={cn("pointer-events-none absolute inset-0 size-full", className)} />;
}

/**
 * A dialog: a square box on the void with + marks on its corners, centred on
 * whole pixels. Its height is rounded up from the content, so all four borders
 * and the marks on them stay crisp instead of landing between pixels.
 */
export function Dialog({
  width,
  onClose,
  children,
  label,
  z = "z-50",
}: {
  width: number;
  onClose: () => void;
  children: ReactNode;
  label?: string;
  z?: string;
}) {
  const inner = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = inner.current!;
    let top: number | null = null;
    const place = () => {
      const w = Math.min(width, window.innerWidth - 32);
      // offsetHeight, not the bounding box: the pop-in starts scaled to 98%,
      // which would cut the bottom off.
      // Never taller than the window: a long dialog scrolls inside its frame,
      // so its corners and its last row stay on screen.
      const h = Math.min(el.offsetHeight + 2, window.innerHeight - 32); // + the 1px borders
      // Centred when it opens; after that its top stays put while its content
      // changes height, so what's under the mouse doesn't move. It only rises
      // as far as it must to keep its bottom on screen.
      top = Math.max(16, top === null ? Math.round((window.innerHeight - h) / 2) : Math.min(top, window.innerHeight - 16 - h));
      setBox({ left: Math.round((window.innerWidth - w) / 2), top, height: h });
    };
    const recentre = () => ((top = null), place());
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener("resize", recentre);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", recentre);
    };
  }, [width]);
  // Focus moves into the dialog, Tab stays inside it, and closing hands focus
  // back to whatever opened it.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const el = panel.current!;
    const focusable = () =>
      [...el.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
        (x) => !x.hasAttribute("disabled") && x.offsetParent !== null,
      );
    (focusable()[0] ?? el).focus({ preventScroll: true });
    // Everything beside the dialog is out of reach (pointer, Tab and screen
    // readers) until it closes.
    const overlay = el.parentElement!;
    const behind = [...(overlay.parentElement?.children ?? [])].filter((x): x is HTMLElement => x !== overlay && x instanceof HTMLElement && !x.inert && !x.matches("[aria-live], [role=status], [role=alert]"));
    for (const x of behind) x.inert = true;
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const all = focusable();
      if (!all.length) return e.preventDefault();
      const first = all[0];
      const last = all[all.length - 1];
      if (!el.contains(document.activeElement)) (e.preventDefault(), first.focus());
      else if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      for (const x of behind) x.inert = false;
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className={cn("fixed inset-0 overflow-auto bg-black/60 backdrop-blur-sm", z)} onPointerDown={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className="absolute border border-edge-strong bg-void shadow-float animate-pop outline-none"
        // The width cap in CSS, so the height measured above is already at the final width.
        style={{ width: `min(${width}px, calc(100vw - 32px))`, ...(box ? { left: box.left, top: box.top, height: box.height } : { visibility: "hidden" }) }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="size-full overflow-y-auto overscroll-contain">
          <div ref={inner}>{children}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * Items in a two-column table of hairline cells, the way the editor itself is
 * divided: lines between the cells, nothing framed inside them. The table
 * draws the top and left lines and each cell its own right and bottom, so with
 * an odd count the free slot after the last cell stays open, not boxed in.
 */
export function CellGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    // Each cell draws its own frame, overlapping its neighbours' by a pixel, so an empty last slot has no line over it.
    <div className={cn("grid pt-px pl-px sm:grid-cols-2 [&>*]:-mt-px [&>*]:-ml-px [&>*]:border [&>*]:border-edge", className)}>
      {children}
    </div>
  );
}
