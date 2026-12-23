import { useEffect } from "react";
import { kindColor } from "../ui/kind";
import { create } from "zustand";
import { useStore } from "../store";
import { DownloadIcon, PanelLeftIcon, PanelRightIcon, PanelsIcon } from "../ui/icons";
import { usePrefs } from "../shortcuts";
import { ModeIcon } from "../ui/ModeIcon";
import { IconButton, Tip, cn } from "../ui/primitives";

/**
 * The inspector, on the right or the left (Settings), folds to a 52px rail like a
 * collapsed dock, so a narrow window keeps its room for the art. Below a
 * width it starts folded; the toggle in its header folds and unfolds it.
 * Crossing the width puts it back to what suits it.
 */
const WIDE = "(min-width: 980px)";
const fits = (q: string) => typeof matchMedia === "undefined" || matchMedia(q).matches;

export const RAIL = 52;

export const usePanels = create<{ inspector: boolean }>(() => ({ inspector: fits(WIDE) }));

const refit = () => requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event("pixel-shader:fit"))));

export const toggleInspector = () => {
  usePanels.setState((p) => ({ inspector: !p.inspector }));
  refit();
};

/** Folds or unfolds the inspector when the window crosses its width. */
export function usePanelWidths() {
  useEffect(() => {
    const q = matchMedia(WIDE);
    const on = () => (usePanels.setState({ inspector: q.matches }), refit());
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
}

/** Tips on the inspector point toward the stage, away from the window's edge. */
export const useInward = () => usePrefs((p) => (p.panelSide === "left" ? "right" : "left"));

export function PanelToggle() {
  const open = usePanels((p) => p.inspector);
  const onLeft = usePrefs((p) => p.panelSide === "left");
  return (
    <IconButton label={`${open ? "Fold" : "Unfold"} the inspector`} active={false} onClick={toggleInspector}>
      {onLeft ? <PanelLeftIcon /> : <PanelRightIcon />}
    </IconButton>
  );
}

/** The folded inspector: the selected zone, which unfolds it to tune, and Export at its foot. */
export function InspectorRail() {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const inward = useInward();
  return (
    <aside aria-label="Inspector" className="col-[panel] row-span-3 row-start-3 flex min-h-0 flex-col items-center gap-1 pt-2">
      {/* Nothing selected: the scene's loop and frame rate, one tap away. */}
      {/* Each with its name under it, so a folded rail still says what it opens. */}
      {!zone && (
        <Tip label="Scene: loop length, frame rate, palette" side={inward}>
          <button type="button" aria-label="Scene: loop length, frame rate, palette" onClick={toggleInspector} className="group flex w-12 flex-col items-center gap-1 py-1 text-soft hover:text-fg">
            <span className="inline-flex size-9 items-center justify-center border border-edge-strong bg-elevated group-hover:border-faint">
              <PanelsIcon />
            </span>
            <span className="text-micro leading-none">Scene</span>
          </button>
        </Tip>
      )}
      {zone && (
        <Tip label={`Tune ${zone.name}`} side={inward}>
          <button type="button" aria-label={`Tune ${zone.name}`} onClick={toggleInspector} className="group flex w-12 flex-col items-center gap-1 py-1 text-soft hover:text-fg">
            <span className="inline-flex size-9 items-center justify-center border bg-elevated" style={{ color: kindColor(zone), borderColor: `${kindColor(zone)}aa` }}>
              <ModeIcon id={zone.behaviour} size={16} />
            </span>
            <span className="w-full truncate text-center text-micro leading-none">{zone.name}</span>
          </button>
        </Tip>
      )}
      <span className="flex-1" />
      <div className="flex h-[57px] w-full shrink-0 items-center justify-center border-t border-edge">
        <RailExport />
      </div>
    </aside>
  );
}

/** Export in the folded inspector's corner: the mint square, named under it like the rail's other buttons. */
export function RailExport() {
  return (
    <Tip label="Export GIF, sprite sheet or frames" action="export" side="top">
      <button
        type="button"
        aria-label="Export"
        onClick={() => useStore.getState().set({ exportOpen: true })}
        className="group flex w-12 flex-col items-center gap-1 text-soft hover:text-fg"
      >
        <span className="inline-flex size-8 items-center justify-center border border-accent bg-accent text-accent-ink group-hover:bg-[color-mix(in_srgb,var(--color-accent)_70%,white)]">
          <DownloadIcon />
        </span>
        <span className="text-micro leading-none">Export</span>
      </button>
    </Tip>
  );
}

/** The inspector's width and the timeline's height, as dragged (null: the defaults). */
const SIZES_KEY = "pixel-shader:layout";
export const TIMELINE_H = 248;
/**
 * The demo scene's tabs open with a shorter timeline (unless you've dragged
 * your own height), so sæg's art fits a size up on a laptop screen. Not
 * saved: the demo is a look around, not a workspace.
 */
// Whole rows: the ruler and the first layers down to sæg's Snow zone, never half a row.
export const DEMO_TIMELINE_H = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches ? 192 : 144;
export const useDemoTabs = create<{ ids: string[] }>(() => ({ ids: [] }));
export const useSizes = create<{ inspector: number | null; timeline: number | null }>(() => {
  try {
    return { inspector: null, timeline: null, ...JSON.parse(localStorage.getItem(SIZES_KEY) || "{}") };
  } catch {
    return { inspector: null, timeline: null };
  }
});
const saveSizes = () => {
  try {
    localStorage.setItem(SIZES_KEY, JSON.stringify(useSizes.getState()));
  } catch {}
};

/** The grid's column widths in px, without the line names the computed style lists between them. */
const tracks = (grid: HTMLElement) => getComputedStyle(grid).gridTemplateColumns.replace(/\[[^\]]*\]/g, " ").trim().split(/\s+/).map(parseFloat);

/**
 * A drag handle on one of the editor's hairlines, as in VS Code: it widens
 * the inspector or heightens the timeline. Double-click puts it back.
 */
export function ResizeHandle({ side, className }: { side: "inspector" | "timeline"; className?: string }) {
  const vertical = side === "inspector";
  // The inspector's track and which way widens it: it's the first column when it's on the left.
  const onLeft = usePrefs((p) => p.panelSide === "left");
  const col = onLeft ? 0 : 2;
  const widen = onLeft ? 1 : -1;
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const grid = el.closest(".editor-grid") as HTMLElement;
    const cols = tracks(grid);
    const rows = getComputedStyle(grid).gridTemplateRows.split(" ").map(parseFloat);
    const from = { x: e.clientX, y: e.clientY, w: cols[col], h: rows[4] ?? TIMELINE_H };
    const move = (ev: PointerEvent) => {
      if (vertical) useSizes.setState({ inspector: Math.round(Math.min(480, Math.max(240, from.w + widen * (ev.clientX - from.x)))) });
      else useSizes.setState({ timeline: Math.round(Math.min(window.innerHeight * 0.7, Math.max(37, from.h - (ev.clientY - from.y)))) });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      saveSizes();
      window.dispatchEvent(new Event("pixel-shader:fit"));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  const reset = () => {
    useSizes.setState({ [side]: null });
    saveSizes();
    refit();
  };
  // Arrow keys move the line 16px (64 with Shift), toward the arrow; Enter puts it back.
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === "Home") return (e.preventDefault(), reset());
    const dir = vertical ? { ArrowLeft: -widen, ArrowRight: widen }[e.key] : { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const grid = (e.currentTarget as HTMLElement).closest(".editor-grid") as HTMLElement;
    const step = dir * (e.shiftKey ? 64 : 16);
    if (vertical) {
      const w = tracks(grid)[col];
      useSizes.setState({ inspector: Math.round(Math.min(480, Math.max(240, w + step))) });
    } else {
      const h = parseFloat(getComputedStyle(grid).gridTemplateRows.split(" ")[4]) || TIMELINE_H;
      useSizes.setState({ timeline: Math.round(Math.min(window.innerHeight * 0.7, Math.max(37, h + step))) });
    }
    saveSizes();
    refit();
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-label={vertical ? "Resize the inspector" : "Resize the timeline"}
      aria-keyshortcuts={vertical ? "ArrowLeft ArrowRight Enter" : "ArrowUp ArrowDown Enter"}
      title="Drag or use the arrow keys to resize, double-click or Enter to reset"
      onPointerDown={start}
      onDoubleClick={reset}
      onKeyDown={key}
      className={cn("group relative z-30 touch-none outline-none", vertical ? "cursor-ew-resize" : "cursor-ns-resize", className)}
    >
      {/* A wider grab area than the line, which lights up while it's held or hovered. */}
      <span className={cn("absolute", vertical ? "inset-y-0 -inset-x-1" : "inset-x-0 -inset-y-1")} />
      <span className={cn("absolute bg-accent opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100", vertical ? "inset-y-0 -left-px w-[3px]" : "inset-x-0 -top-px h-[3px]")} />
    </div>
  );
}
