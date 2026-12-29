import { useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { envFor, nodeFn, type Place } from "../engine/sockets";
import { compiledZones, pictureOf, sceneSockets, useCompileTick } from "../runtime";
import { playhead, useStore } from "../store";
import { CloseIcon } from "../ui/icons";
import { Tip } from "../ui/primitives";
import { spanAt, spanOf, titleOf, useNodesUI } from "./nodesUI";

/** The lowest and highest value the viewed node gives over its zone (at the playhead, or over the loop), and whether it changes over time. */
const useRange = create<{ lo: number; hi: number; time: boolean } | null>(() => null);
const fmt = (v: number) => String(Number(v.toFixed(2)));

/**
 * One node's value drawn over the art, on the stage itself (Blender's
 * viewer): its zone's pixels from dark grey (low) to near white (high) at the
 * playhead, the rest of the art left as it is. Picked from a node's eye
 * button or V; Esc or the button again puts the art back.
 */
export function NodeView({ zoom }: { zoom: number }) {
  const view = useNodesUI((u) => u.view);
  const zone = useStore((s) => (view ? s.zones.find((z) => z.id === view.zone) ?? null : null));
  const art = useStore((s) => s.image);
  const frame = useStore((s) => s.frame);
  const settings = useStore((s) => s.settings);
  const labelsVersion = useStore((s) => s.labelsVersion);
  useCompileTick((t) => t.tick);
  const ref = useRef<HTMLCanvasElement>(null);
  const graph = zone?.graph;
  const node = view && graph?.nodes.find((n) => n.id === view.node);
  // Gone (the node or its zone): nothing to show.
  useEffect(() => {
    if (view && !node) useNodesUI.setState({ view: null });
  }, [view, node]);
  useEffect(() => {
    if (!view) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A menu, search field or dialog that's open takes its Escape first.
      const at = document.activeElement;
      // Nodes being moved with the pointer take it too (Esc puts them back).
      if (at instanceof Element && at.closest("[role=menu], [role=combobox], [role=dialog], dialog, input, select, textarea, [data-grabbing]")) return;
      e.stopPropagation();
      useNodesUI.setState({ view: null });
    };
    // Before the editor's own Escape (which lets go of the zone).
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [view]);
  // What the zone works on: an effect on an empty layer reads the picture below it.
  const image = zone && art ? pictureOf(useStore.getState(), labelsVersion, zone.id) : art;
  const compiled = zone && image ? compiledZones(useStore.getState(), labelsVersion).get(zone.id) ?? null : null;
  // The same function while nothing it reads changes, so a still map isn't redrawn every frame.
  const signals = useStore((s) => s.settings.signals);
  // The scene's loop length and frames as they are now (spans and Hold read them).
  sceneSockets(settings);
  const k = useMemo(() => (graph && node ? nodeFn(graph, node.id) : null), [graph, node, signals]); // eslint-disable-line react-hooks/exhaustive-deps
  const unit = graph && node ? spanOf(zone ?? null, graph, node.id) : 1;
  const moment = k?.time ? spanAt(playhead({ frame, settings }), unit) : 0;
  const steady = useNodesUI((u) => u.viewRange === "loop");
  /**
   * Its lowest and highest over the whole loop (24 moments, a few thousand of
   * its pixels): a steady scale, so a quiet moment reads quiet while it plays.
   */
  const params = zone?.params, behaviour = zone?.behaviour;
  const loopRange = useMemo(() => {
    if (!steady || !k || !k.time || !image || !compiled || !zone) return null;
    const env = envFor(zone, image, compiled, unit);
    const step = Math.max(1, Math.ceil(compiled.px.length / 3000));
    const pl: Place = { x: 0, y: 0, r: 0.5, p: 0 };
    let lo = Infinity, hi = -Infinity;
    for (let m = 0; m < 24; m++) {
      for (let i = 0; i < compiled.px.length; i += step) {
        const p = compiled.px[i];
        pl.x = p % image.w;
        pl.y = (p / image.w) | 0;
        pl.p = p;
        pl.r = compiled.pieceRand[compiled.piece[i] * 3] ?? 0.5;
        const v = k.fn(m / 24, pl, env);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    return Number.isFinite(lo) ? { lo, hi } : null;
    // Worked out again only when what it reads changes (not on every edit to the zone).
  }, [steady, k, image, compiled, params, behaviour, unit, settings]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !k || !image || !compiled || !zone) return;
    cv.width = image.w;
    cv.height = image.h;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const env = envFor(zone, image, compiled, unit);
    const t = moment - Math.floor(moment);
    const n = compiled.px.length;
    const vals = new Float32Array(n);
    let lo = Infinity, hi = -Infinity;
    const pl: Place = { x: 0, y: 0, r: 0.5, p: 0 };
    for (let i = 0; i < n; i++) {
      const p = compiled.px[i];
      pl.x = p % image.w;
      pl.y = (p / image.w) | 0;
      pl.p = p;
      pl.r = compiled.pieceRand[compiled.piece[i] * 3] ?? 0.5;
      const v = k.fn(t, pl, env);
      vals[i] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const out = new ImageData(image.w, image.h);
    // Steady: scaled to the whole loop (taking in this frame, which the sampling may miss).
    if (steady && loopRange) {
      lo = Math.min(lo, loopRange.lo);
      hi = Math.max(hi, loopRange.hi);
    }
    const span = hi - lo;
    const was = useRange.getState();
    if (!was || was.lo !== lo || was.hi !== hi || was.time !== k.time) useRange.setState({ lo, hi, time: k.time }, true);
    for (let i = 0; i < n; i++) {
      const g = Math.round(48 + (span > 1e-9 ? Math.min(1, Math.max(0, (vals[i] - lo) / span)) : 0.5) * 182);
      const q = compiled.px[i] * 4;
      out.data[q] = g;
      out.data[q + 1] = Math.round(g * 1.02);
      out.data[q + 2] = Math.round(g * 0.98);
      out.data[q + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  }, [k, image, compiled, zone, moment, steady, loopRange, unit, settings]);
  if (!view || !image || !k) return null;
  return (
    <canvas
      ref={ref}
      aria-label="The viewed node's values over the zone"
      // Over every layer of the art, under the stage's guides; framed, so it's not taken for the art.
      className="pointer-events-none absolute top-0 left-0 z-10 outline outline-1 outline-accent/70"
      style={{ width: image.w * zoom, height: image.h * zoom, imageRendering: "pixelated" }}
    />
  );
}

/**
 * While a node is viewed on the canvas: what's shown and its range, top
 * right of the stage, with the way back to the art.
 */
export function NodeViewBadge() {
  const view = useNodesUI((u) => u.view);
  const node = useStore((s) => (view ? s.zones.find((z) => z.id === view.zone)?.graph?.nodes.find((n) => n.id === view.node) : undefined));
  const range = useRange();
  const viewRange = useNodesUI((u) => u.viewRange);
  if (!view || !node) return null;
  return (
    <div
      role="status"
      className="absolute top-2 right-2 z-20 flex h-7 items-center gap-2 border border-accent/60 bg-void/90 pr-1 pl-2 text-mini text-fg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="text-accent">Viewing {titleOf(node)}</span>
      {range && (
        <Tip side="bottom" label={range.time && viewRange === "loop" ? "Dark grey is its lowest value over the whole loop, near white its highest" : "Dark grey is the lowest value here at this frame, near white the highest"}>
          <span className="font-mono text-micro text-muted tabular-nums">
            {fmt(range.lo) === fmt(range.hi) ? fmt(range.lo) : `${fmt(range.lo)} to ${fmt(range.hi)}`}
          </span>
        </Tip>
      )}
      {/* Only a node that changes over time scales differently frame by frame. */}
      {range?.time && (
        <Tip side="bottom" label={viewRange === "loop" ? "Scaled to the whole loop, so it's steady as it plays: scale to each frame instead" : "Scaled to each frame: scale to the whole loop instead (steady as it plays)"}>
          <button
            type="button"
            onClick={() => useNodesUI.setState({ viewRange: viewRange === "loop" ? "frame" : "loop" })}
            className="h-5 border border-edge-strong px-1.5 text-micro text-soft hover:text-fg"
          >
            {viewRange === "loop" ? "Whole loop" : "This frame"}
          </button>
        </Tip>
      )}
      <Tip side="bottom" label="Stop viewing" keys="Esc">
        <button
          type="button"
          aria-label="Stop viewing (Esc)"
          onClick={() => useNodesUI.setState({ view: null })}
          className="flex size-5 items-center justify-center text-muted hover:text-fg"
        >
          <CloseIcon size={9} />
        </button>
      </Tip>
    </div>
  );
}
