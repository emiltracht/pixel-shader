import { useState, type ReactNode } from "react";
import { markedPaint } from "../engine/behaviours";
import { frameCount } from "../engine/types";
import { selectedZone, useStore, ZOOM_STEP, type Tool } from "../store";
import {
  BrushIcon, ChevronIcon, CompareIcon, CursorIcon, EraserIcon, FitIcon, PanelsIcon, HandIcon, MaskIcon, MinusIcon,
  CutIcon, NodesIcon, PiecesIcon, PlusIcon, PreviewIcon, RectIcon, LassoIcon, WandIcon,
} from "../ui/icons";
import { toggleNodes, useNodesUI } from "./nodesUI";
import { HintLabel, IconButton, Kbd, Popover, Segmented, Slider, Switch, Tip, cn } from "../ui/primitives";
import { Keys } from "../ui/keys";
import { useKeyLabel, usePrefs, type ActionId } from "../shortcuts";
import { usePreviewWindow } from "./PreviewWindow";
import { MAX_ART_FRAMES, fpsText, passesOf, useArtNotice } from "../artFrames";
import { aiAvailable, useAi } from "../aiSelect";

const TOOLS: { id: Tool; label: string; action: ActionId; icon: ReactNode }[] = [
  { id: "view", label: "Select zone / preview", action: "tool.view", icon: <CursorIcon /> },
  { id: "brush", label: "Paint zone", action: "tool.brush", icon: <BrushIcon /> },
  { id: "eraser", label: "Erase from zone", action: "tool.eraser", icon: <EraserIcon /> },
  { id: "wand", label: "Magic wand: select by colour", action: "tool.wand", icon: <WandIcon /> },
  { id: "rect", label: "Rectangle fill", action: "tool.rect", icon: <RectIcon /> },
  { id: "lasso", label: "Lasso: draw around an area", action: "tool.lasso", icon: <LassoIcon /> },
  { id: "pieces", label: "Mark pieces: split the zone by hand (Falling leaves: paint the tree; rain and snow: the ground)", action: "tool.pieces", icon: <CutIcon /> },
  { id: "hand", label: "Pan", action: "tool.hand", icon: <HandIcon /> },
];

// Stage chrome floats over the art on a dark plate, square and borderless,
// so it reads on any picture without drawing boxes inside the grid.
const plate = "bg-void/85 backdrop-blur-sm";

/**
 * Where the tools sit (Settings): down the stage's left edge, as in Photoshop
 * or Krita, its right, as in Aseprite, or in a row across the top centre.
 * The active tool's options sit beside them, like Aseprite's context bar,
 * or under the row.
 */
const PLACES = {
  left: { tools: "top-0 left-0", options: "top-0 left-[45px] max-w-[calc(100%-45px)]", tips: "right" },
  right: { tools: "top-0 right-0", options: "top-0 left-0 max-w-[calc(100%-45px)]", tips: "left" },
  // Centred by margins, not a transform, so the pixel font stays on whole pixels.
  centre: { tools: "inset-x-0 top-0 mx-auto w-fit", options: "inset-x-0 top-[45px] mx-auto w-fit max-w-full", tips: "bottom" },
} as const;

export function StageTop() {
  const place = PLACES[usePrefs((p) => p.toolsSide)];
  return (
    <>
      <div
        data-tour="tools"
        className={cn(plate, "absolute z-20", place.tools)}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <Toolbar tipSide={place.tips} />
      </div>
      <div
        className={cn(plate, "absolute z-20 flex", place.options)}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <OptionsBar />
      </div>
      <ArtBadge />
    </>
  );
}

/** Restricted mode, on the stage while it's on: the art is animated by hand. Opens the notice again. */
function ArtBadge() {
  const art = useStore((s) => s.art);
  if (!art) return null;
  return (
    // Bottom left, above the cursor readout: the options bar and view controls stay clear.
    <div className={cn(plate, "absolute bottom-11 left-0 z-20 p-1.5")} onPointerDown={(e) => e.stopPropagation()}>
      <Tip label={`Animated by hand: ${art.frames} frames at ${fpsText(1000 / art.ms)} fps, kept as drawn. Click for what that means.`} side="top">
        <button
          type="button"
          onClick={() => useArtNotice.setState({ open: true })}
          className="inline-flex h-7 items-center gap-1.5 border border-warn/50 bg-warn/10 px-2 font-mono text-mini text-warn transition-colors hover:border-warn"
        >
          Restricted
        </button>
      </Tip>
    </div>
  );
}

function Toolbar({ tipSide }: { tipSide: "left" | "right" | "bottom" }) {
  const tool = useStore((s) => s.tool);
  const setTool = useStore((s) => s.setTool);
  const row = tipSide === "bottom";
  return (
    <div role="toolbar" aria-label="Tools" aria-orientation={row ? "horizontal" : "vertical"} className={cn("flex items-center gap-0.5 p-1.5", !row && "flex-col")}>
      {TOOLS.map((t) => (
        <IconButton key={t.id} label={t.label} action={t.action} side={tipSide} active={tool === t.id} onClick={() => setTool(t.id)}>
          {t.icon}
        </IconButton>
      ))}
    </div>
  );
}

function OptionsBar() {
  const tool = useStore((s) => s.tool);
  const zone = useStore(selectedZone);
  const brushSize = useStore((s) => s.brushSize);
  const setBrushSize = useStore((s) => s.setBrushSize);
  const overwrite = useStore((s) => s.overwrite);
  // Without stacking, painting never takes another zone's pixels.
  const stacking = usePrefs((p) => p.stacking);
  const setOverwrite = useStore((s) => s.setOverwrite);
  const smaller = useKeyLabel("brush.smaller");
  const bigger = useKeyLabel("brush.bigger");
  const tol = useStore((s) => s.wandTolerance);
  const contiguous = useStore((s) => s.wandContiguous);
  const setWand = useStore((s) => s.setWand);
  const wandMode = useStore((s) => s.wandMode);
  const wandAuto = useStore((s) => s.wandAuto);
  const objectTolerance = useStore((s) => s.objectTolerance);
  const wandAutoValue = useStore((s) => s.wandAutoValue);
  const wandAiSize = useStore((s) => s.wandAiSize);
  const ai = useAi();
  const set = useStore((s) => s.set);
  const pickMode = useStore((s) => s.pickMode);
  const hasZones = useStore((s) => s.zones.length > 0);

  const painting = tool === "brush" || tool === "eraser" || tool === "wand" || tool === "rect" || tool === "lasso" || tool === "pieces";
  let body: ReactNode;
  if (tool === "brush" || tool === "eraser" || tool === "pieces") {
    body = (
      <>
        <Label>Size</Label>
        <div className="flex items-center border border-edge-strong" title={`Brush size: ${[smaller, bigger].filter(Boolean).join(" ")} or Ctrl+scroll. Hold Alt to erase`}>
          <button type="button" className="inline-flex size-8 items-center justify-center text-muted hover:text-fg" onClick={() => setBrushSize(brushSize - 1)} aria-label="Smaller brush">
            <MinusIcon size={12} />
          </button>
          <span className="w-9 text-center font-mono text-mini tabular-nums">{brushSize}px</span>
          <button type="button" className="inline-flex size-8 items-center justify-center text-muted hover:text-fg" onClick={() => setBrushSize(brushSize + 1)} aria-label="Bigger brush">
            <PlusIcon size={12} />
          </button>
        </div>
        {tool === "pieces" && (
          <>
            <Sep />
            <span className="text-small text-muted">
              {zone && markedPaint(zone.behaviour) ? (
                <>Paint the {markedPaint(zone.behaviour)!.what}, <Kbd>Alt</Kbd> erases</>
              ) : (
                <>Stroke = new piece, <Kbd>Shift</Kbd> adds, <Kbd>Alt</Kbd> erases</>
              )}
            </span>
            {zone && (
              <>
                <Sep />
                <button type="button" className="text-mini text-soft hover:text-fg" onClick={() => useStore.getState().clearMarks(zone.id)}>
                  Clear marks
                </button>
              </>
            )}
          </>
        )}
        {tool === "brush" && stacking && (
          <>
            <Sep />
            <label className="flex items-center gap-2 text-mini text-soft">
              <Switch checked={overwrite} onChange={setOverwrite} label="Paint over other zones" />
              Paint over other zones
            </label>
          </>
        )}
      </>
    );
  } else if (tool === "wand") {
    body = (
      <>
        <Segmented label="Magic wand mode"
          size="sm"
          className="w-36"
          value={wandMode}
          onChange={(v) => setWand({ mode: v })}
          options={[
            { value: "object", label: "Object", title: "Select whole objects across their shading, up to their outline" },
            { value: "colour", label: "Colour", title: "Select pixels of a similar colour" },
          ]}
        />
        <Sep />
        {/* The desktop app picks objects with its object finder (aiSelect.ts); the browser, and the desktop if that fails, by tolerance. */}
        {wandMode === "object" && aiAvailable && ai.status !== "error" ? (
          <>
            <Segmented label="Object size"
              size="sm"
              className="w-56"
              value={wandAiSize}
              onChange={(v) => setWand({ aiSize: v })}
              options={[
                { value: "auto", label: "Auto", title: "The likeliest object under the cursor" },
                { value: "small", label: "Small", title: "The smallest part under the cursor" },
                { value: "medium", label: "Medium", title: "Between small and large" },
                { value: "large", label: "Large", title: "The most that reads as one thing" },
              ]}
            />
            {ai.status === "reading" && <span className="text-mini text-soft">Reading the layer…</span>}
          </>
        ) : wandMode === "object" ? (
          <>
            <label className="flex items-center gap-2 text-mini text-soft" title="Pick the tolerance per click: the largest selection that doesn't spill into the background">
              <Switch checked={wandAuto} onChange={(v) => setWand({ auto: v, objectTolerance: v ? objectTolerance : wandAutoValue ?? objectTolerance })} label="Auto tolerance" />
              Auto
              {wandAuto && wandAutoValue !== null && <span className="font-mono text-micro text-faint">({wandAutoValue})</span>}
            </label>
            {!wandAuto && (
              <div className="w-36">
                <Slider label="Tolerance" value={objectTolerance} min={0} max={140} step={1} defaultValue={60} format={(v) => String(v)} onChange={(v) => setWand({ objectTolerance: v })} />
              </div>
            )}
          </>
        ) : (
          <>
            <div className="w-36">
              <Slider label="Tolerance" value={tol} min={0} max={120} step={1} defaultValue={24} format={(v) => String(v)} onChange={(v) => setWand({ tolerance: v })} />
            </div>
            <label className="flex items-center gap-2 text-mini text-soft">
              <Switch checked={contiguous} onChange={(v) => setWand({ contiguous: v })} label="Contiguous" />
              Contiguous
            </label>
          </>
        )}
        <Sep />
        <span className="text-small text-muted">
          Drag to add more, <Kbd>Alt</Kbd> removes
        </span>
      </>
    );
  } else if (tool === "rect") {
    body = (
      <span className="text-small text-muted">
        Drag to fill a rectangle, <Kbd>Alt</Kbd> removes
      </span>
    );
  } else if (tool === "lasso") {
    body = (
      <span className="text-small text-muted">
        Draw around an area and release to fill it, <Kbd>Alt</Kbd> removes
      </span>
    );
  } else if (tool === "hand") {
    body = <span className="text-small text-muted">Drag to pan, scroll or pinch to zoom</span>;
  } else if (tool === "picker") {
    body = (
      <span className="text-small text-muted">
        {pickMode === "stamp" ? "Click a small shape in the art to use it, V when done" : <>Click a pixel to use its colour, <Kbd>Alt</Kbd> takes it with the effects on it</>}
      </span>
    );
  } else if (hasZones) {
    // Nothing to select before the first zone: the Zones column says where to start.
    body = (
      <span className="text-small text-muted">
        Click the art to select its zone, <Keys id="tool.brush" /> to paint
      </span>
    );
  }

  return (
    // Wraps rather than clips when the stage is narrow: every option stays reachable.
    <div className="flex min-h-11 max-w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 empty:hidden">
      {painting && !zone && (
        <>
          <button type="button" className="text-mini text-warn hover:underline" onClick={() => set({ pickerOpen: true })}>
            No zone selected: add one
          </button>
          <Sep />
        </>
      )}
      {body}
    </div>
  );
}

/** The loop's length and frame rate, as a button that opens their settings. */
export function LoopTiming({ compact = false }: { compact?: boolean }) {
  const settings = useStore((s) => s.settings);
  const [timingOpen, setTimingOpen] = useState(false);
  return (
      <div className="relative shrink-0">
        <Tip label="Loop settings: length and frame rate" side="top">
          <button
            type="button"
            onClick={() => setTimingOpen((o) => !o)}
            aria-label={`Loop settings: ${settings.loopSeconds.toFixed(1)} seconds at ${fpsText(settings.fps)} fps`}
            aria-expanded={timingOpen}
            className={cn(
              cn(compact ? "h-7 px-1.5" : "h-8 px-2", "border font-mono text-mini whitespace-nowrap transition-colors"),
              timingOpen ? "border-edge-strong text-fg" : "border-transparent text-soft hover:border-edge-strong hover:text-fg",
            )}
          >
            <span className={compact ? "hidden" : "max-[1100px]:hidden"}>{settings.loopSeconds.toFixed(1)}s </span>{fpsText(settings.fps)}fps
            <span aria-hidden className={cn("ml-1 inline-flex align-middle transition-transform", timingOpen ? "rotate-180" : "")}>
              <ChevronIcon size={12} />
            </span>
          </button>
        </Tip>
        <Popover label="Loop timing" open={timingOpen} onClose={() => setTimingOpen(false)} className="bottom-full mb-2 w-72 p-4">
          <LoopSettings />
        </Popover>
      </div>

  );
}

/** Bottom right of the stage: compare with the original, zoom and fit. */
/** Full view on and off; the art is fitted again to the space it now has. */
export function togglePanels() {
  const s = useStore.getState();
  s.set({ panelsHidden: !s.panelsHidden });
  requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event("pixel-shader:fit"))));
}

export function ViewControls() {
  const panelsHidden = useStore((s) => s.panelsHidden);
  const showMasks = useStore((s) => s.showMasks);
  const showPieces = useStore((s) => s.showPieces);
  const zoom = useStore((s) => s.zoom);
  const compare = useStore((s) => s.compare);
  const set = useStore((s) => s.set);
  const preview = usePreviewWindow((p) => p.open);
  const nodesOpen = useNodesUI((u) => u.open);
  // The corner across from the tools, so a short stage never stacks them.
  const toolsRight = usePrefs((p) => p.toolsSide === "right");
  const zoomBy = (d: number) => {
    const s = useStore.getState();
    s.zoomAround(s.zoom * ZOOM_STEP ** d);
  };
  return (
    <div
      className={cn(plate, "absolute bottom-0 z-20 flex items-center gap-0.5 p-1.5", toolsRight ? "left-0" : "right-0")}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* A narrow stage (the nodes panel open in a small window) keeps these on their shortcuts only. */}
      <span className="hidden items-center gap-0.5 @[420px]:flex">
        <IconButton label="Always show zone masks" action="view.masks" side="top" active={showMasks} onClick={() => set({ showMasks: !showMasks })}>
          <MaskIcon />
        </IconButton>
        <IconButton label="Show how the zone is split into pieces" action="view.pieces" side="top" active={showPieces} onClick={() => set({ showPieces: !showPieces })}>
          <PiecesIcon />
        </IconButton>
        <span className="mx-1 h-4 w-px bg-edge" />
      </span>
      <Tip label="Hold to compare with the original" action="compare.hold" side="top">
        <button
          type="button"
          onPointerDown={() => set({ compare: true })}
          onPointerUp={() => set({ compare: false })}
          onPointerLeave={() => compare && set({ compare: false })}
          // Held from the keyboard too: Space or Enter shows the original while down.
          onKeyDown={(e) => {
            if (e.key !== " " && e.key !== "Enter") return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) set({ compare: true });
          }}
          onKeyUp={(e) => {
            if (e.key !== " " && e.key !== "Enter") return;
            e.preventDefault();
            set({ compare: false });
          }}
          onBlur={() => compare && set({ compare: false })}
          aria-pressed={compare}
          className={cn(
            "inline-flex size-8 items-center justify-center border transition-colors",
            compare ? "border-warn/50 bg-warn/10 text-warn" : "border-transparent text-muted hover:border-edge-strong hover:text-fg",
          )}
          aria-label="Compare with original"
        >
          <CompareIcon />
        </button>
      </Tip>
      <span className="mx-1 h-4 w-px bg-edge" />
      <IconButton label="Zoom out" action="zoom.out" side="top" onClick={() => zoomBy(-1)}>
        <MinusIcon size={14} />
      </IconButton>
      <span className="w-11 text-center font-mono text-mini text-soft tabular-nums" title="Zoom">{Math.round(zoom * 100)}%</span>
      <IconButton label="Zoom in" action="zoom.in" side="top" onClick={() => zoomBy(1)}>
        <PlusIcon size={14} />
      </IconButton>
      <IconButton label="Fit to screen" action="fit" side="top" onClick={() => window.dispatchEvent(new Event("pixel-shader:fit"))}>
        <FitIcon size={14} />
      </IconButton>
      <span className="mx-1 h-4 w-px bg-edge" />
      <IconButton label="Preview" side="top" active={preview} onClick={() => usePreviewWindow.getState().toggle()}>
        <PreviewIcon size={14} />
      </IconButton>
      <IconButton label={nodesOpen ? "Hide nodes" : "Nodes: open the selected zone up"} side="top" active={nodesOpen} onClick={toggleNodes}>
        <NodesIcon size={14} />
      </IconButton>
      <IconButton label={panelsHidden ? "Show panels" : "Full view: hide panels"} action="view.panels" side="top" active={panelsHidden} onClick={togglePanels}>
        <PanelsIcon size={14} />
      </IconButton>
    </div>
  );
}

const Sep = () => <span className="h-5 w-px bg-edge" />;
const Label = ({ children }: { children: ReactNode }) => <span className="text-mini text-soft">{children}</span>;

/** Loop length and frame rate: in the timeline's popover, and in the inspector before a zone is picked. */
export function LoopSettings() {
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const art = useStore((s) => s.art);
  const n = frameCount(settings);
  if (art) {
    // Whole passes of the drawn frames, at the speed they were drawn.
    const fps = 1000 / art.ms;
    const most = Math.min(16, Math.floor(MAX_ART_FRAMES / art.frames));
    return (
      <div className="space-y-4">
        {most < 2 ? (
          <div>
            <div className="mb-1.5 flex"><HintLabel label="Loop length" hint={`The drawing is ${art.frames} frames: the longest loop there is, so it plays once.`} /></div>
            <div className="font-mono text-mini text-soft">{art.frames} frames, {(art.frames / fps).toFixed(1)} s</div>
          </div>
        ) : <Slider
          label="Loop length"
          value={passesOf(settings, art)}
          min={1}
          max={most}
          step={1}
          defaultValue={1}
          format={(k) => `${k * art.frames} frames, ${((k * art.frames) / fps).toFixed(1)} s`}
          hint={`The art is animated by hand in ${art.frames} frames, so the loop plays it a whole number of times: ${art.frames}, ${art.frames * 2}, ${art.frames * 3}… frames. More passes give effects room for slower cycles.`}
          onChange={(k) => setSettings({ loopSeconds: (k * art.frames) / fps })}
        />}
        <div>
          <div className="mb-1.5 flex"><HintLabel label="Frame rate" hint="Set by the art's frame lengths in Aseprite, so it plays as drawn." /></div>
          <div className="font-mono text-mini text-soft">{fpsText(fps)} fps ({art.ms} ms a frame)</div>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <Slider
        label="Loop length"
        value={settings.loopSeconds}
        min={1}
        max={16}
        step={0.5}
        defaultValue={4}
        format={(v) => `${v.toFixed(1)} s`}
        hint="Motion keeps its speed: a longer loop fits more cycles, with more variety before it repeats. Every zone still completes whole cycles, so the loop has no seam."
        onChange={(v) => setSettings({ loopSeconds: v })}
      />
      <div>
        <div className="mb-1.5 flex"><HintLabel label="Frame rate" hint={`${n} frames. 8–12 fps looks most hand-made.`} /></div>
        <Segmented label="Frame rate"
          value={settings.fps}
          onChange={(v) => setSettings({ fps: v })}
          options={[6, 8, 10, 12, 15, 24].map((f) => ({ value: f, label: String(f) }))}
        />
      </div>
    </div>
  );
}

/**
 * Which frames get a number on the ruler: the first, every `major`-th, and the
 * last, which takes the place of a landmark too close to it to read.
 */
export function frameLabels(n: number, major: number) {
  const out = [0];
  for (let i = major - 1; i < n; i += major) if (i > 0) out.push(i);
  if (out[out.length - 1] !== n - 1) {
    if (n - 1 - out[out.length - 1] < major * 0.7 && out.length > 1) out.pop();
    out.push(n - 1);
  }
  return out;
}
