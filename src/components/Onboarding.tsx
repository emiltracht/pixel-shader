import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { create } from "zustand";
import { isWholeLayer } from "../engine/behaviours";
import { useStore, zoneCounts } from "../store";
import { CloseIcon } from "../ui/icons";
import { Keys } from "../ui/keys";
import { Button, cn } from "../ui/primitives";
import { useInward } from "./Rails";

/**
 * The tutorial: small cards, each pointing at the one part of the editor that
 * matters right then, so a first visit isn't the whole editor at once. Two say
 * where things are, then it follows what the visitor does rather than a Next
 * button: adding a zone moves on to painting, painting moves on to tuning.
 * Shown once per browser on the first picture, demo scenes included, even if
 * it's left halfway; the landing page and Settings can bring it back.
 */

const DONE = "pixel-shader:tour-done";
const RESTART = "pixel-shader:tour";

function seen() {
  try {
    return !!localStorage.getItem(DONE);
  } catch {
    return true;
  }
}

function markSeen() {
  try {
    localStorage.setItem(DONE, String(Date.now()));
  } catch {}
}

/** Starts the tour again from the top (from the landing page and Settings). */
export function restartTour() {
  try {
    localStorage.removeItem(DONE);
  } catch {}
  window.dispatchEvent(new Event(RESTART));
}

type Step = "stage" | "timeline" | "pick" | "paint" | "tune" | "export";
const STEPS: Step[] = ["stage", "timeline", "pick", "paint", "tune", "export"];

/**
 * The tour's current step, or null when it isn't showing, and how many zones
 * there were when it started: adding one more moves it on.
 */
export const useTour = create<{ step: Step | null; from: number }>(() => ({ step: null, from: 0 }));
const setStep = (step: Step | null) => useTour.setState({ step });
const start = () => useTour.setState({ step: "stage", from: useStore.getState().zones.length });

export function Tour() {
  const image = useStore((s) => s.image);
  const zones = useStore((s) => s.zones);
  const pickerOpen = useStore((s) => s.pickerOpen);
  const exportOpen = useStore((s) => s.exportOpen);
  const labelsVersion = useStore((s) => s.labelsVersion);
  const selectedZoneId = useStore((s) => s.selectedZoneId);
  const step = useTour((t) => t.step);
  const from = useTour((t) => t.from);

  // Starts on the first picture, a demo scene's too.
  useEffect(() => {
    if (step === null && image && !seen()) {
      // Remembered once it's finished or dismissed, not merely started.
      start();
    }
  }, [step, image]);
  useEffect(() => {
    window.addEventListener(RESTART, start);
    return () => window.removeEventListener(RESTART, start);
  }, []);

  // Moves on as the visitor does each thing.
  const zone = zones.find((z) => z.id === selectedZoneId) ?? zones[zones.length - 1];
  const painted = useMemo(
    () => !!zone && (isWholeLayer(zone) || (zoneCounts(useStore.getState())[zone.id] ?? 0) > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [zone, labelsVersion],
  );
  const inward = useInward();
  useEffect(() => {
    if (step === "pick" && zones.length > from) setStep(painted ? "tune" : "paint");
    else if (step === "paint" && painted) setStep("tune");
  }, [step, from, zones.length, painted]);

  const finish = () => {
    markSeen();
    setStep(null);
  };
  // Closing the picture (or its tab) puts the tour away for now.
  if (!step || !image) return null;
  // Out of the way while the picker or the export dialog is up.
  if ((step === "pick" && pickerOpen) || exportOpen) return null;

  const n = STEPS.indexOf(step) + 1;
  switch (step) {
    case "stage":
      return (
        <Coach target="stage" side="inside" pad={-6} n={n} title="Your art" onSkip={finish}>
          <p>Everything you add plays here, live, as a seamless loop.</p>
          <Button variant="primary" className="mt-3 h-7 text-mini" onClick={() => setStep("timeline")}>
            Next
          </Button>
        </Coach>
      );
    case "timeline":
      return (
        <Coach target="timeline" side="top" pad={-2} n={n} title="Layers and zones" onSkip={finish}>
          <p>Each layer of your art is a row here. Its zones sit under it: a zone is one kind of motion on part of the art.</p>
          <Button variant="primary" className="mt-3 h-7 text-mini" onClick={() => setStep("pick")}>
            Next
          </Button>
        </Coach>
      );
    case "pick":
      // One line beside the layer's + Zone, in the timeline.
      return (
        <Coach target="add-zone" side="right" n={n} title="Choose what moves" onSkip={finish} width={208}>
          <p>Add a zone and pick its motion: leaves, water, breathing and more.</p>
        </Coach>
      );
    case "paint":
      return (
        <Coach target="tools" side="bottom" n={n} title={zone ? `Paint where ${zone.name} goes` : "Paint the area"} onSkip={finish}>
          <p>
            Brush <Keys id="tool.brush" /> over the art, or take a whole shape with the wand <Keys id="tool.wand" />. It moves as soon as you paint.
          </p>
        </Coach>
      );
    case "tune":
      return (
        <Coach target="inspector" side={inward} n={n} title="Tune it" onSkip={finish}>
          <p>The top sliders matter most. Calm motion is 1–2 pixels.</p>
          <Button variant="primary" className="mt-3 h-7 text-mini" onClick={() => setStep("export")}>
            Next
          </Button>
        </Coach>
      );
    case "export":
      return (
        <Coach target="export" side="top" n={n} title="Export" onSkip={finish}>
          <p>GIF, sprite sheet or frames. Every loop is seamless.</p>
          <Button variant="primary" className="mt-3 h-7 text-mini" onClick={finish}>
            Got it
          </Button>
        </Coach>
      );
  }
}

/** `inside`: in the element's top-right corner, for one as big as the stage. */
type Side = "right" | "left" | "bottom" | "top" | "inside";
const GAP = 14;
const WIDTH = 300;

/**
 * A card next to an element marked `data-tour={target}`, and a mint frame
 * around that element, with the rest of the editor slightly dimmed. Nothing
 * is blocked: the steps are done in the editor itself.
 */
function Coach({ target, side, n, title, onSkip, children, pad = 4, width = WIDTH }: {
  target: string; side: Side; n: number; title: string; onSkip: () => void; children: ReactNode; width?: number;
  /** How far the frame sits outside the element; negative keeps it inside a column. */
  pad?: number;
}) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: width, h: 0 });
  // Follows the element as panels resize or scroll.
  useLayoutEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      const el = document.querySelector(`[data-tour="${target}"]`);
      const r = el?.getBoundingClientRect() ?? null;
      const key = r ? `${r.x},${r.y},${r.width},${r.height}` : "";
      if (key !== last) {
        last = key;
        setRect(r && r.width ? r : null);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [target]);
  useLayoutEffect(() => {
    if (!card) return;
    const ro = new ResizeObserver(() => setSize({ w: card.offsetWidth, h: card.offsetHeight }));
    ro.observe(card);
    return () => ro.disconnect();
  }, [card]);
  if (!rect) return null;

  // Beside the element, kept inside the window, on whole pixels.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x = side === "right" ? rect.right + GAP : side === "left" ? rect.left - GAP - size.w : rect.left + rect.width / 2 - size.w / 2;
  let y = side === "bottom" ? rect.bottom + GAP : side === "top" ? rect.top - GAP - size.h : rect.top - 8;
  // An element as tall as the window (the inspector): beside its sliders,
  // below the stage's toolbar.
  if ((side === "left" || side === "right") && rect.height > vh / 2) y = rect.top + 150;
  if (side === "inside") {
    x = rect.right - size.w - 16;
    y = rect.top + 16;
  }
  x = Math.round(Math.min(Math.max(12, x), vw - size.w - 12));
  y = Math.round(Math.min(Math.max(12, y), vh - size.h - 12));

  return (
    <>
      <span
        aria-hidden
        // The huge spread dims everything around the frame; clicks still go through.
        className={cn(
          "pointer-events-none fixed z-[45] outline outline-accent",
          title ? "shadow-[0_0_0_4px_rgb(15_230_158/0.12),0_0_0_100vmax_rgb(0_0_0/0.4)]" : "shadow-[0_0_0_4px_rgb(15_230_158/0.12)]",
        )}
        style={{ left: Math.round(rect.left) - pad, top: Math.round(rect.top) - pad, width: Math.round(rect.width) + pad * 2, height: Math.round(rect.height) + pad * 2 }}
      />
      {/* Without a title it's just the frame: the element says it itself. */}
      {title && <div
        ref={setCard}
        role="dialog"
        aria-label={title}
        key={n}
        className="fixed z-[46] border border-edge-strong bg-void p-4 text-mini leading-relaxed text-muted shadow-float animate-pop"
        style={{ left: x, top: y, width }}
      >
        <div className="mb-1.5 flex items-center gap-2">
          <span className="font-mono text-micro text-faint tabular-nums">
            {String(n).padStart(2, "0")}/{String(STEPS.length).padStart(2, "0")}
          </span>
          <span className="flex-1 text-small font-semibold text-fg">{title}</span>
          <button type="button" onClick={onSkip} aria-label="Skip the tour" title="Skip the tour" className="-mr-1.5 inline-flex size-6 items-center justify-center text-faint hover:text-fg">
            <CloseIcon size={13} />
          </button>
        </div>
        {children}
      </div>}
    </>
  );
}
