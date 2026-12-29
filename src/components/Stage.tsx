import { celAt } from "../artFrames";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { getBehaviour, markedPaint, param, stackRiders, zoneColor } from "../engine/behaviours";
import { frameCount, type PixelImage, type Zone } from "../engine/types";
import { A, packedToHex } from "../engine/util";
import { smokeMouth } from "../engine/smoke";
import { emitterSource } from "../engine/emitter";

import { stateOf } from "../engine/modes";
import { allLayers, artFrame, artMoves, compiledZones, drawAhead, latestDrawn, layerStack, previewFrame, releaseFrames, renderComposite, shapeAt, useCompileTick, type LayerLike, type StackLayer } from "../runtime";
import { edgeRuns, hsl, markHue, paintPieces, spotOf, spotPixel, spotShare } from "../overlay";
import { brushOffsets, lassoIndices, magicWand, rectIndices, strokeIndices } from "../selection";
import { objectAt } from "../smartSelect";
import { aiAhead, aiAvailable, aiObjectAt, aiObjectLater, aiPrepare, aiReleaseSoon, useAi } from "../aiSelect";
import { isOverlay, playhead, restoredViews, takeDirty, useStore, useZoneHover, ZOOM_STEP, type Tool } from "../store";
import { PathGuide, putPosition } from "./Keyframes";
import { zoneAt, zoneTracks } from "../engine/keys";
import { cn, useSize } from "../ui/primitives";
import { usePrefs } from "../shortcuts";
import { shapeSetting, withColour, withShape } from "../zoneUI";
import { StageTop as StageTopRaw, ViewControls as ViewControlsRaw } from "./StageChrome";
import { StarDust as StarDustRaw } from "../ui/grid";
import { PreviewWindow } from "./PreviewWindow";
import { NodeView, NodeViewBadge } from "./NodeView";
import { isMouseWheel, wheelNotches } from "../ui/wheel";

// The stage re-renders on every brush dab; these don't depend on it.
const StageTop = memo(StageTopRaw);
const ViewControls = memo(ViewControlsRaw);
const StarDust = memo(StarDustRaw);
/** The pixel grid shows from this zoom up (Settings). */
const GRID_ZOOM = 4;
/** How long playback waits on the render workers before the page draws the frame itself. */
const MAX_STILL_MS = 200;
/** The stage's checks: far enough apart to read as transparency next to the dark UI (the panels keep the quieter ones). */
const CHECKS = { ["--checker-a" as string]: "#4a524f", ["--checker-b" as string]: "#353b39" };

const PAINT_TOOLS: Tool[] = ["brush", "eraser", "wand", "rect", "lasso"];

/**
 * The image pixel under the pointer. Kept out of the Stage's own state so a
 * mouse move re-renders only what follows the pointer, not the whole stage.
 */
const useHover = create<{ p: { x: number; y: number } | null }>(() => ({ p: null }));

function setHover(p: { x: number; y: number } | null) {
  const cur = useHover.getState().p;
  if (p === cur || (p && cur && p.x === cur.x && p.y === cur.y)) return;
  useHover.setState({ p });
}

/**
 * The zone a click with the select tool picks at (x, y): the topmost layer
 * with one there, a zone under the pointer before an effect drawn over it.
 */
function zoneUnder(s: ReturnType<typeof useStore.getState>, x: number, y: number): { layer: StackLayer; id: number } | null {
  if (!s.image || x < 0 || y < 0 || x >= s.image.w || y >= s.image.h) return null;
  const i = y * s.image.w + x;
  for (const l of allLayers(layerStack(s, s.labelsVersion)).reverse()) {
    const { labels, fx, zones } = l.data;
    // The topmost moving zone there (one may be painted over another), then an effect.
    const id = zones.findLast((z) => !isOverlay(z.behaviour) && (labels[i] === z.id || fx[z.id]?.[i]))?.id || labels[i] || zones.findLast((z) => fx[z.id]?.[i])?.id;
    if (id) return { layer: l, id };
  }
  return null;
}

/** The undo history as it stands: changes with every commit, undo and redo, so it tells whether anything happened. */
type History = readonly unknown[];
const historyOf = (s: ReturnType<typeof useStore.getState>): History => [s.past, s.future, s.lastCommit];
const sameHistory = (a: History, b: History) => a.every((v, i) => v === b[i]);

/** What the wand would select at (x, y) with the current settings; null while the AI works on it. */
function wandSelect(x: number, y: number, flipContiguous = false): number[] | null {
  const s = useStore.getState();
  if (!s.image || x < 0 || y < 0 || x >= s.image.w || y >= s.image.h) return [];
  // Art animated by hand: the picture on the frame shown.
  const image = celAt(s.art, s.activeLayer, s.image, s.frame);
  // The desktop app's object finder, unless it failed. A transparent click selects the empty area around it, which needs no model.
  if (s.wandMode === "object" && aiAvailable && useAi.getState().status !== "error" && A(image.data[y * image.w + x]) > 0) {
    return aiObjectAt(image, x, y, s.wandAiSize);
  }
  if (s.wandMode === "object") {
    const r = objectAt(image, x, y, s.wandAuto ? null : s.objectTolerance);
    if (s.wandAuto && s.wandAutoValue !== r.tolerance) s.set({ wandAutoValue: r.tolerance });
    return r.pixels;
  }
  return magicWand(image, x, y, s.wandTolerance, flipContiguous ? !s.wandContiguous : s.wandContiguous);
}

/** The pictures colours are picked from, kept while the pointer moves over them and the picker is on. */
let sampled: { from: unknown[]; art: { frame: number; data: Uint32Array } | null; shown: { frame: number; data: Uint32Array } | null } = { from: [], art: null, shown: null };
const dropSampled = () => {
  sampled = { from: [], art: null, shown: null };
};
/** The colour at (x, y) on any layer, as the art has it; where it's transparent, or with `shown`, as it shows. 0: none. */
function colourUnder(x: number, y: number, shown: boolean): number {
  const s = useStore.getState();
  if (!s.image || x < 0 || y < 0 || x >= s.image.w || y >= s.image.h) return 0;
  // What the stage shows: the untouched art while comparing, the one zone soloed.
  const opts = { original: s.compare, solo: s.solo !== null && s.zones.some((z) => z.id === s.solo) ? s.solo : null };
  const from = [s.image, s.zones, s.layers, s.others, s.settings, s.art, s.labelsVersion, opts.original, opts.solo, useCompileTick.getState().tick];
  if (!from.every((v, i) => v === sampled.from[i])) sampled = { from, art: null, shown: null };
  const i = y * s.image.w + x;
  if (!shown) {
    // Art that stands still is the same picture on every frame.
    const frame = opts.original || !artMoves(s) ? -1 : s.frame;
    if (sampled.art?.frame !== frame) sampled.art = { frame, data: artFrame(s, s.labelsVersion, s.frame, opts).data };
    const c = sampled.art!.data[i];
    if (c >>> 24) return c;
  }
  if (sampled.shown?.frame !== s.frame) {
    const data = sampled.shown?.data ?? new Uint32Array(s.image.w * s.image.h);
    previewFrame(s, s.labelsVersion, s.frame, frameCount(s.settings), data, opts);
    sampled.shown = { frame: s.frame, data };
  }
  return sampled.shown!.data[i] >>> 24 ? sampled.shown!.data[i] : 0;
}

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function Stage() {
  const image = useStore((s) => s.image);
  const zoom = useStore((s) => s.zoom);
  const panX = useStore((s) => s.panX);
  const panY = useStore((s) => s.panY);
  const tool = useStore((s) => s.tool);
  const brushSize = useStore((s) => s.brushSize);
  const [stageRef, size] = useSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const [rect, setRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  /** The lasso outline being drawn, in image pixels. */
  const [lasso, setLasso] = useState<[number, number][] | null>(null);
  const lassoPoints = useRef<[number, number][]>([]);
  const [altDown, setAltDown] = useState(false);
  // Whether the physical Control key is held. A trackpad pinch also arrives
  // as a ctrlKey wheel event, so e.ctrlKey alone can't tell the two apart.
  const ctrlHeld = useRef(false);
  const brushWheel = useRef(0);

  // ---- fit to view --------------------------------------------------------
  const fit = useCallback(() => {
    const s = useStore.getState();
    const el = stageRef.current;
    if (!s.image || !el) return;
    const W = el.clientWidth;
    const H = el.clientHeight;
    // The art fills the stage with a slim margin, letting the hint and the
    // view controls float over its edges.
    const z = Math.max(1, Math.min(48, (W - 32) / s.image.w, (H - 16) / s.image.h));
    s.setView({ zoom: z, panX: Math.round((W - s.image.w * z) / 2), panY: Math.round((H - s.image.h * z) / 2) });
  }, [stageRef]);

  const fittedFor = useRef<unknown>(null);
  useLayoutEffect(() => {
    if (image && size.w > 0 && fittedFor.current !== image) {
      fittedFor.current = image;
      // Switching back to a tab keeps its own zoom and pan.
      if (restoredViews.has(image)) restoredViews.delete(image);
      else fit();
    }
  }, [image, size.w, fit]);

  // When the stage changes size (the window, or a column), the view keeps its
  // centre, so the art doesn't slide off to one side.
  const lastSize = useRef(size);
  useLayoutEffect(() => {
    const was = lastSize.current;
    lastSize.current = size;
    if (!was.w || !size.w || (was.w === size.w && was.h === size.h)) return;
    const s = useStore.getState();
    s.setView({ panX: s.panX + Math.round((size.w - was.w) / 2), panY: s.panY + Math.round((size.h - was.h) / 2) });
  }, [size]);

  useEffect(() => {
    const onFit = () => fit();
    window.addEventListener("pixel-shader:fit", onFit);
    return () => window.removeEventListener("pixel-shader:fit", onFit);
  }, [fit]);

  // ---- playback + render loop ----------------------------------------------
  useEffect(() => {
    if (!image) return;
    // The canvas is looked up every frame: if React ever swaps the element
    // (or it wasn't there yet), the loop picks up the new one instead of
    // drawing into a detached canvas.
    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let warned = false;
    const out = new Uint32Array(image.w * image.h);
    const imgData = new ImageData(new Uint8ClampedArray(out.buffer), image.w, image.h);
    let raf = 0;
    let anchor = performance.now();
    let anchorFrame = useStore.getState().frame;
    let wasPlaying = false;
    /** When the canvas last changed. */
    let shownAt = 0;
    const last = {
      frame: -1, zones: null as Zone[] | null, lv: -1, compare: false, solo: null as number | null,
      img: null as unknown, settings: null as unknown, layers: null as unknown, others: null as unknown, tick: -1,
    };

    const tick = (now: number) => {
      const s = useStore.getState();
      const n = frameCount(s.settings);
      let frame = s.frame;
      if (s.playing) {
        if (!wasPlaying) {
          anchor = now;
          anchorFrame = s.frame;
        }
        frame = (anchorFrame + Math.floor(((now - anchor) / 1000) * s.settings.fps)) % n;
        if (frame !== s.frame) s.setFrame(frame);
      }
      wasPlaying = s.playing;

      // Mid tab-switch the store already holds another document; this loop
      // is about to be replaced, so don't mix the two.
      if (s.image !== image) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (canvasRef.current !== canvas || !ctx) {
        canvas = canvasRef.current;
        ctx = canvas?.getContext("2d") ?? null;
        if (canvas) {
          canvas.width = image.w;
          canvas.height = image.h;
        }
        last.frame = -1; // redraw
      }

      const zones = s.pickPreview?.of === s.zones ? s.pickPreview.zones : s.zones;
      if (
        ctx && (frame !== last.frame || zones !== last.zones || s.labelsVersion !== last.lv ||
        s.compare !== last.compare || s.solo !== last.solo || s.image !== last.img || s.settings !== last.settings ||
        s.layers !== last.layers || s.others !== last.others || useCompileTick.getState().tick !== last.tick)
      ) {
        let drew = true;
        const solo = s.solo !== null && s.zones.some((z) => z.id === s.solo) ? s.solo : null;
        // The colour under the eyedropper, tried on.
        const trying = !s.compare && zones !== s.zones;
        try {
          if (trying) renderComposite({ ...s, zones }, s.labelsVersion, frame / n, out, { solo });
          // While playing, frames the render workers are bringing show as they
          // land, unless the picture has been standing still for too long.
          else drew = previewFrame(s, s.labelsVersion, frame, n, out, { original: s.compare, solo, wait: s.playing && now - shownAt < MAX_STILL_MS });
        } catch (err) {
          // One bad frame must never stop playback for good.
          if (!warned) console.error("Pixel Shader: frame failed to render", err);
          warned = true;
          renderComposite(s, s.labelsVersion, 0, out, { original: true });
        }
        if (!drew) {
          // Until it lands, the newest frame that has moves the picture on.
          const near = latestDrawn(s, s.labelsVersion, frame, last.frame, n, out, { original: s.compare, solo });
          if (near >= 0) {
            ctx.putImageData(imgData, 0, 0);
            shownAt = now;
            last.frame = near;
          }
        } else {
          ctx.putImageData(imgData, 0, 0);
          shownAt = now;
          Object.assign(last, { frame, zones, lv: s.labelsVersion, compare: s.compare, solo: s.solo, img: s.image, settings: s.settings, layers: s.layers, others: s.others, tick: useCompileTick.getState().tick });
        }
        // The rest of the loop, drawn ahead in the render workers.
        try {
          if (!trying) drawAhead(s, s.labelsVersion, frame, n, out.length, { original: s.compare, solo, evict: true, playing: s.playing });
        } catch (err) {
          if (!warned) console.error("Pixel Shader: frames failed to render ahead", err);
          warned = true;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [image]);

  useEffect(() => releaseFrames, []);
  // Nothing holds on to the pictures (of a tab since closed, say) once picking is over.
  useEffect(() => {
    if (tool === "picker") return dropSampled;
  }, [tool, image]);

  // ---- overlay: masks and pieces -------------------------------------------
  const labelsTick = useStore((s) => s.labelsTick);
  const labelsVersion = useStore((s) => s.labelsVersion);
  const selectedZoneId = useStore((s) => s.selectedZoneId);
  const zones = useStore((s) => s.zones);
  const showMasks = useStore((s) => s.showMasks);
  const showPieces = useStore((s) => s.showPieces);
  const compare = useStore((s) => s.compare);
  const outline = !usePrefs((p) => p.fillZones);
  const backdrop = usePrefs((p) => p.backdrop);
  const pixelGrid = usePrefs((p) => p.pixelGrid);
  const starDust = usePrefs((p) => p.starDust);
  const selectionAnts = usePrefs((p) => p.selectionAnts);
  const overlayVisible = !compare && (showMasks || showPieces || PAINT_TOOLS.includes(tool) || tool === "pieces");
  // Pieces come from the compiled zone, which may land a moment later.
  const compileTick = useCompileTick((t) => (showPieces || tool === "pieces" ? t.tick : 0));
  const outlineVisible = outline && !compare && selectedZoneId !== null && (showMasks || PAINT_TOOLS.includes(tool));
  // The selected zone stays marked on the art while it's tuned, not only while
  // painting, unless Settings turns that off to watch the animation unmarked.
  const selectionVisible = outlineVisible || (selectionAnts && !compare && selectedZoneId !== null && tool === "view");
  // Unmarked, a zone just picked blinks three times so you see which it is,
  // then the art is left unmarked again.
  const activeLayer = useStore((s) => s.activeLayer);
  const [pulse, setPulse] = useState(0);
  const picked = useRef(`${activeLayer}:${selectedZoneId}`);
  // Whether it would show is decided when the zone is picked: ants already
  // showing (or comparing) mean no blink, not one saved for later.
  const unmarked = !selectionVisible && !compare;
  const unmarkedRef = useRef(unmarked);
  unmarkedRef.current = unmarked;
  useEffect(() => {
    const now = `${activeLayer}:${selectedZoneId}`;
    if (picked.current === now) return;
    picked.current = now;
    setPulse((k) => (selectedZoneId === null || !unmarkedRef.current ? 0 : k + 1));
  }, [activeLayer, selectedZoneId]);
  // Cut short (ants shown, or compare held), a blink is over, not replayed after.
  useEffect(() => {
    if (!unmarked) setPulse(0);
  }, [unmarked]);

  /** The overlay's pixels and what they were drawn from, kept between brush dabs. */
  const overlayBuf = useRef<{ id: ImageData; from: unknown[] } | null>(null);
  useEffect(() => {
    const s = useStore.getState();
    const c = overlayRef.current;
    if (!image || !c) return;
    const painted = takeDirty();
    if (c.width !== image.w || c.height !== image.h) {
      c.width = image.w;
      c.height = image.h;
      overlayBuf.current = null;
    }
    const ctx = c.getContext("2d")!;
    if (!overlayVisible) {
      ctx.clearRect(0, 0, c.width, c.height);
      overlayBuf.current = null;
      return;
    }
    const sel = s.zones.find((z) => z.id === s.selectedZoneId);
    const selOverlay = sel && isOverlay(sel.behaviour);
    const masksShown = showMasks || PAINT_TOOLS.includes(s.tool);
    const piecesShown = (showPieces || s.tool === "pieces") && sel && !isOverlay(sel.behaviour);
    // While painting only the masks change, and only where the brush went:
    // redraw just that box. (Pieces take their colour from marks anywhere
    // in the piece, so they always redraw in full.)
    const from = [image, labelsVersion, selectedZoneId, zones, showMasks, showPieces, tool, outline];
    const prev = overlayBuf.current;
    const partial = painted && masksShown && !piecesShown && prev && prev.from.every((v, k) => v === from[k]) ? painted : null;
    const id = partial ? prev!.id : ctx.createImageData(image.w, image.h);
    overlayBuf.current = { id, from };
    const px = new Uint32Array(id.data.buffer);
    const rgb = new Map<number, [number, number, number]>();
    for (const z of s.zones) {
      const hex = zoneColor(z.id);
      rgb.set(z.id, [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]);
    }
    const put = (i: number, c: [number, number, number], a: number) => {
      px[i] = ((Math.round(a * 255) << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
    };
    const { w } = image;
    // Mask colours per zone id, looked up once (this runs over every pixel).
    // With "Fill the zones" off no zone is filled: the selected one gets
    // marching ants (SelectionOutline), the others a thin line (ZoneOutlines).
    const packed = (c: [number, number, number], a: number) => ((Math.round(a * 255) << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
    const labelCol = new Uint32Array(256);
    for (const [zid, c] of rgb) labelCol[zid] = packed(c, zid === s.selectedZoneId ? 0.5 : selOverlay ? 0.06 : 0.13);
    if (outline) labelCol.fill(0);
    const selRgb = s.selectedZoneId !== null && !outline ? rgb.get(s.selectedZoneId) : undefined;
    const hatch = selRgb ? packed(selRgb, 0.75) : 0;
    const soft = selRgb ? packed(selRgb, 0.18) : 0;
    const { labels } = s;
    const fx = sel && isOverlay(sel.behaviour) ? s.fx[sel.id] : undefined;
    // A selected zone others are stacked on shows its whole shape, theirs included.
    const mine = new Uint8Array(256);
    if (s.selectedZoneId !== null) for (const k of stackRiders(s.zones, s.selectedZoneId)) mine[k] = 1;
    // Moving zones painted over others: the selected one shows (with what's stacked on it), else the topmost.
    const rank = new Int16Array(256).fill(-1);
    s.zones.forEach((z, k) => (rank[z.id] = k));
    const planes = s.zones.filter((z) => !isOverlay(z.behaviour) && s.fx[z.id]).map((z) => [z.id, s.fx[z.id]] as const);
    const mask = (i: number) => {
      let l = labels[i];
      if (planes.length && !mine[l] && l !== s.selectedZoneId) {
        for (const [id, m] of planes) {
          if (!m[i]) continue;
          if (id === s.selectedZoneId || mine[id]) {
            l = id;
            break;
          }
          if (rank[id] > rank[l]) l = id;
        }
      }
      const col = mine[l] ? labelCol[s.selectedZoneId!] : labelCol[l];
      if (l && col) px[i] = col;
      if (hatch && fx?.[i]) {
        // Overlay zones show as a diagonal hatch so the art stays readable.
        const x = i % w;
        const y = (i - x) / w;
        if ((x + y) % 3 === 0) px[i] = hatch;
        else if (!l) px[i] = soft;
      }
    };
    if (partial) {
      for (let y = partial.y; y < partial.y + partial.h; y++) {
        for (let i = y * w + partial.x, end = i + partial.w; i < end; i++) {
          px[i] = 0;
          mask(i);
        }
      }
      ctx.putImageData(id, 0, 0, partial.x, partial.y, partial.w, partial.h);
      return;
    }
    if (masksShown) for (let i = 0; i < s.labels.length; i++) mask(i);
    if (piecesShown && sel) {
      const cz = compiledZones(s, s.labelsVersion).get(sel.id);
      if (cz) {
        paintPieces(cz, s.pieces, w, put);
      }
      if (s.tool === "pieces") {
        // The marks themselves, solid.
        for (let i = 0; i < s.pieces.length; i++) {
          const m = s.pieces[i];
          if (m && (s.labels[i] === sel.id || s.fx[sel.id]?.[i])) put(i, hsl(markHue(m), 0.8, 0.62), 0.9);
        }
      }
    }
    if (s.tool === "pieces" && sel && markedPaint(sel.behaviour) && sel.tree) {
      // The painted tree (or ground), solid in the zone's colour.
      const c = rgb.get(sel.id)!;
      for (const i of sel.tree) if (s.fx[sel.id]?.[i]) put(i, c, 0.85);
    }
    ctx.putImageData(id, 0, 0);
  }, [image, labelsTick, labelsVersion, selectedZoneId, zones, showMasks, showPieces, tool, overlayVisible, compileTick, outline]);

  // ---- wand hover preview ---------------------------------------------------
  // Shows exactly what a click would select, in the zone's colour, so the
  // tolerance can be judged before committing.
  const wandMode = useStore((s) => s.wandMode);
  const wandAuto = useStore((s) => s.wandAuto);
  const objectTolerance = useStore((s) => s.objectTolerance);
  const wandTolerance = useStore((s) => s.wandTolerance);
  const wandContiguous = useStore((s) => s.wandContiguous);
  const wandAiSize = useStore((s) => s.wandAiSize);
  const aiTick = useAi((a) => a.tick);
  // Desktop: the object finder reads the art as soon as it opens (and each layer and frame shown), so the wand's clicks needn't wait,
  // and answers ahead while the wand is out.
  const cel = useStore((s) => (s.image && s.wandMode === "object" && aiAvailable ? celAt(s.art, s.activeLayer, s.image, s.frame) : null));
  useEffect(() => {
    if (cel) aiPrepare(cel);
  }, [cel]);
  useEffect(() => {
    aiAhead(tool === "wand" && wandMode === "object");
    return () => aiAhead(false);
  }, [tool, wandMode]);
  // It holds a few hundred MB: let it go when Colour is picked for a while.
  useEffect(() => {
    if (wandMode !== "object" || !aiAvailable) return;
    return aiReleaseSoon;
  }, [wandMode]);
  // Only the wand follows the pointer here; other tools don't re-render on a move.
  const wandHover = useHover((h) => (tool === "wand" ? h.p : null));
  const hx = wandHover?.x ?? -1;
  const hy = wandHover?.y ?? -1;
  useEffect(() => {
    const c = previewRef.current;
    const s = useStore.getState();
    if (!c || !image) return;
    if (c.width !== image.w || c.height !== image.h) {
      c.width = image.w;
      c.height = image.h;
    }
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (tool !== "wand" || !s.selectedZoneId || hx < 0 || hy < 0 || hx >= image.w || hy >= image.h || drag.current) return;
    const raf = requestAnimationFrame(() => {
      const idx = wandSelect(hx, hy) ?? [];
      const hex = zoneColor(s.selectedZoneId!);
      const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
      const id = ctx.createImageData(image.w, image.h);
      const px = new Uint32Array(id.data.buffer);
      const inSel = new Uint8Array(image.w * image.h);
      for (const i of idx) inSel[i] = 1;
      const fill = ((150 << 24) | (b << 16) | (g << 8) | r) >>> 0;
      const edge = 0xf0ffffff;
      const w = image.w;
      for (const i of idx) {
        const x = i % w;
        const onEdge = x === 0 || x === w - 1 || !inSel[i - 1] || !inSel[i + 1] || !inSel[i - w] || !inSel[i + w];
        px[i] = onEdge ? edge : fill;
      }
      ctx.putImageData(id, 0, 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [image, tool, hx, hy, selectedZoneId, wandMode, wandAuto, objectTolerance, wandTolerance, wandContiguous, wandAiSize, aiTick, labelsVersion]);

  // ---- pointer interaction -------------------------------------------------
  const drag = useRef<{ kind: "pan" | "paint" | "rect" | "lasso" | "wand" | "pieces" | "tree"; sx: number; sy: number; px: number; py: number; lx: number; ly: number; erase: boolean; piece?: number; begun?: boolean; history?: History } | null>(null);
  /** Moves on every press, so an AI answer that comes back late only lands if nothing has happened since. */
  const pressCount = useRef(0);
  /** Last piece marked, so Shift can keep adding to it. */
  const lastPiece = useRef<{ zone: number; id: number } | null>(null);

  const toImage = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const s = useStore.getState();
    return { x: Math.floor((e.clientX - r.left) / s.zoom), y: Math.floor((e.clientY - r.top) / s.zoom) };
  };

  const requireZone = () => {
    const s = useStore.getState();
    if (s.selectedZoneId) return s.selectedZoneId;
    s.notify("Add a zone first: choose what you're animating");
    s.set({ pickerOpen: true });
    return null;
  };


  // Touch: one finger uses the tool, two pan and pinch-zoom (whole steps, like the wheel).
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; zoom: number; mx: number; my: number; px: number; py: number } | null>(null);
  const gesture = () => {
    const [a, b] = [...touches.current.values()];
    const r = stageRef.current!.getBoundingClientRect();
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
  };
  const onPointerDown = (e: React.PointerEvent) => {
    const s = useStore.getState();
    const press = ++pressCount.current;
    if (!s.image) return;
    if (e.pointerType === "touch") {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        // A second finger turns the stroke the first one started into a gesture,
        // and takes back what that first finger painted on its way down.
        if (drag.current && drag.current.kind !== "pan") {
          const painted = drag.current.kind === "paint" || drag.current.kind === "pieces" || drag.current.kind === "tree" || (drag.current.kind === "wand" && !!drag.current.begun);
          s.endStroke();
          if (painted) s.undo();
          setRect(null);
          setLasso(null);
        }
        drag.current = null;
        const g = gesture();
        pinch.current = { ...g, zoom: s.zoom, px: s.panX, py: s.panY };
        return;
      }
      if (touches.current.size > 2) return;
    }
    const { x, y } = toImage(e);
    const erase = e.altKey || s.tool === "eraser";
    if (e.button === 1 || e.button === 2 || s.tool === "hand") {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, px: s.panX, py: s.panY, lx: x, ly: y, erase };
      return;
    }
    if (e.button !== 0) return;
    // ⌘-click (Ctrl-click elsewhere), with any tool: select the frontmost layer
    // with a pixel there, like auto-select in Photoshop or Figma.
    if (MAC ? e.metaKey : e.ctrlKey) {
      if (x < 0 || y < 0 || x >= s.image.w || y >= s.image.h) return;
      const i = y * s.image.w + x;
      const hit = allLayers(layerStack(s, s.labelsVersion)).reverse().find((l) => celAt(s.art, l.info.id, l.data.image, s.frame).data[i] >>> 24 > 0);
      if (hit && !hit.active) s.selectLayer(hit.info.id);
      return;
    }
    switch (s.tool) {
      case "view": {
        // Click the art to select the zone underneath.
        const hit = zoneUnder(s, x, y);
        if (!hit) return s.selectZone(null);
        if (!hit.layer.active) s.selectLayer(hit.layer.info.id);
        useStore.getState().selectZone(hit.id);
        return;
      }
      case "picker": {
        if (x < 0 || y < 0 || x >= s.image.w || y >= s.image.h) return;
        const zone = s.zones.find((z) => z.id === s.pickingFor);
        if (!zone) return s.stopPick();
        if (s.pickMode === "stamp") {
          const stamp = shapeAt(s, s.labelsVersion, x, y, s.frame, { original: s.compare, solo: s.solo });
          if (!stamp) return s.notify(`Click right on ${shapeSetting(zone)?.what ?? "a small shape"}: a small shape that stands out from what's around it`);
          s.updateZone(zone.id, withShape(zone, stamp), null);
          s.notify(`Shape added (${stamp.w}×${stamp.h}). Pick more, or press V when done`);
          return;
        }
        const c = colourUnder(x, y, e.altKey);
        if (!c) return s.notify("Nothing there to pick a colour from");
        s.updateZone(zone.id, withColour(zone, s.pickSlot, packedToHex(c)), null);
        s.stopPick();
        return;
      }
      case "brush":
      case "eraser": {
        const zid = requireZone();
        if (!zid) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        s.beginStroke();
        s.paint(strokeIndices(s.image.w, s.image.h, x, y, x, y, s.brushSize), zid, erase);
        drag.current = { kind: "paint", sx: 0, sy: 0, px: 0, py: 0, lx: x, ly: y, erase };
        return;
      }
      case "pieces": {
        const zid = requireZone();
        if (!zid) return;
        const zone = s.zones.find((z) => z.id === zid)!;
        const def = getBehaviour(zone.behaviour);
        const marked = markedPaint(zone.behaviour);
        if (marked) {
          // Falling leaves: paint where the tree is inside the area; rain and snow: the ground.
          e.currentTarget.setPointerCapture(e.pointerId);
          s.beginStroke();
          if (param(zone.params, def, marked.param) !== marked.value) {
            useStore.getState().setParam(zid, marked.param, marked.value);
            s.notify(marked.note);
          }
          useStore.getState().markTree(strokeIndices(s.image.w, s.image.h, x, y, x, y, s.brushSize), zid, erase);
          drag.current = { kind: "tree", sx: 0, sy: 0, px: 0, py: 0, lx: x, ly: y, erase };
          return;
        }
        if (!def.params.some((p) => p.id === "split") || (zone.behaviour === "clouds" && param(zone.params, def, "mode") === 1)) {
          s.notify(`${def.label} moves the zone as a whole, so there are no pieces to mark`);
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        s.beginStroke();
        if (param(zone.params, def, "split") !== 1) {
          useStore.getState().setParam(zid, "split", 1);
          s.notify("Split switched to Manual: each stroke marks one piece");
        }
        const last = lastPiece.current;
        const id = e.shiftKey && last?.zone === zid ? last.id : useStore.getState().freePieceId(zid);
        if (!erase) lastPiece.current = { zone: zid, id };
        useStore.getState().markPieces(strokeIndices(s.image.w, s.image.h, x, y, x, y, s.brushSize), zid, id, erase);
        drag.current = { kind: "pieces", sx: 0, sy: 0, px: 0, py: 0, lx: x, ly: y, erase, piece: id };
        return;
      }
      case "wand": {
        const zid = requireZone();
        if (!zid) return;
        // Click selects one object; keep dragging to sweep up more of them.
        e.currentTarget.setPointerCapture(e.pointerId);
        // The stroke (one undo step) starts with its first paint, which the AI may give later.
        const d = { kind: "wand" as const, sx: 0, sy: 0, px: 0, py: 0, lx: x, ly: y, erase, begun: false, history: historyOf(s) };
        drag.current = d;
        const sel = wandSelect(x, y, e.shiftKey);
        if (sel?.length) {
          s.beginStroke();
          d.begun = true;
          d.history = historyOf(useStore.getState());
          s.paint(sel, zid, erase);
        } else if (!sel) {
          const img = celAt(s.art, s.activeLayer, s.image, s.frame);
          void aiObjectLater(img, x, y, s.wandAiSize).then((later) => {
            const t = useStore.getState();
            // Lands only if nothing happened since but this drag's own painting: no other press, undo or edit.
            if (press !== pressCount.current || !t.image || celAt(t.art, t.activeLayer, t.image, t.frame) !== img || t.tool !== "wand" || t.wandMode !== "object") return;
            if (t.selectedZoneId !== zid || !t.zones.some((z) => z.id === zid) || !sameHistory(historyOf(t), d.history)) return;
            // The model failed meanwhile: the click falls back to the browser's Object wand.
            const px = later.length ? later : useAi.getState().status === "error" ? (wandSelect(x, y) ?? []) : [];
            if (!px.length) return;
            const held = drag.current === d;
            // A drag that already painted (held or just let go) takes the answer into its own undo step.
            if (!d.begun) t.beginStroke();
            d.begun = true;
            t.paint(px, zid, erase);
            if (held) d.history = historyOf(useStore.getState());
            else t.endStroke();
          });
        }
        return;
      }
      case "rect": {
        const zid = requireZone();
        if (!zid) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { kind: "rect", sx: x, sy: y, px: 0, py: 0, lx: x, ly: y, erase };
        setRect({ x0: x, y0: y, x1: x, y1: y });
        return;
      }
      case "lasso": {
        const zid = requireZone();
        if (!zid) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { kind: "lasso", sx: x, sy: y, px: 0, py: 0, lx: x, ly: y, erase };
        lassoPoints.current = [[x, y]];
        setLasso([[x, y]]);
        return;
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = useStore.getState();
    if (!s.image) return;
    if (e.pointerType === "touch" && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p0 = pinch.current;
      if (p0 && touches.current.size === 2) {
        const g = gesture();
        const z = Math.max(1, Math.min(48, (p0.zoom * g.d) / p0.d));
        // The art point under the fingers' first midpoint stays under their midpoint now.
        const ax = (p0.mx - p0.px) / p0.zoom;
        const ay = (p0.my - p0.py) / p0.zoom;
        s.setView({ zoom: z, panX: Math.round(g.mx - ax * z), panY: Math.round(g.my - ay * z) });
        return;
      }
    }
    const p = toImage(e);
    setHover(p);
    const d = drag.current;
    if (!d && s.tool === "picker" && s.pickMode === "colour") {
      const c = colourUnder(p.x, p.y, e.altKey);
      s.previewPick(c ? packedToHex(c) : null);
    }
    if (!d) return;
    if (d.kind === "pan") {
      s.setView({ panX: d.px + e.clientX - d.sx, panY: d.py + e.clientY - d.sy });
    } else if (d.kind === "paint") {
      if (p.x === d.lx && p.y === d.ly) return;
      const zid = s.selectedZoneId;
      if (zid) s.paint(strokeIndices(s.image.w, s.image.h, d.lx, d.ly, p.x, p.y, s.brushSize), zid, d.erase);
      d.lx = p.x;
      d.ly = p.y;
    } else if (d.kind === "pieces") {
      if (p.x === d.lx && p.y === d.ly) return;
      const zid = s.selectedZoneId;
      if (zid) s.markPieces(strokeIndices(s.image.w, s.image.h, d.lx, d.ly, p.x, p.y, s.brushSize), zid, d.piece!, d.erase);
      d.lx = p.x;
      d.ly = p.y;
    } else if (d.kind === "tree") {
      if (p.x === d.lx && p.y === d.ly) return;
      const zid = s.selectedZoneId;
      if (zid) s.markTree(strokeIndices(s.image.w, s.image.h, d.lx, d.ly, p.x, p.y, s.brushSize), zid, d.erase);
      d.lx = p.x;
      d.ly = p.y;
    } else if (d.kind === "rect") {
      setRect({ x0: d.sx, y0: d.sy, x1: p.x, y1: p.y });
    } else if (d.kind === "lasso") {
      if (p.x === d.lx && p.y === d.ly) return;
      d.lx = p.x;
      d.ly = p.y;
      lassoPoints.current.push([p.x, p.y]);
      setLasso([...lassoPoints.current]);
    } else if (d.kind === "wand") {
      // A tool switched by key, or an undo mid-drag, ends what this drag may do.
      if (s.tool !== "wand" || !sameHistory(historyOf(s), d.history!)) return;
      if (p.x === d.lx && p.y === d.ly) return;
      d.lx = p.x;
      d.ly = p.y;
      const zid = s.selectedZoneId;
      if (!zid || p.x < 0 || p.y < 0 || p.x >= s.image.w || p.y >= s.image.h) return;
      // Only pixels whose state would change start a new selection.
      const i = p.y * s.image.w + p.x;
      const zone = s.zones.find((z) => z.id === zid);
      const has = (!zone || !isOverlay(zone.behaviour)) && s.labels[i] === zid || s.fx[zid]?.[i] === zid;
      if (d.erase ? !has : has) return;
      // shortcut: while dragging, the AI only adds objects it has already answered for (the hover asks ahead).
      const sel = wandSelect(p.x, p.y, e.shiftKey);
      if (!sel?.length) return;
      if (!d.begun) {
        s.beginStroke();
        d.begun = true;
        d.history = historyOf(useStore.getState());
      }
      s.paint(sel, zid, d.erase);
    }
  };

  const onPointerUp = (e?: React.PointerEvent) => {
    if (e?.pointerType === "touch") {
      touches.current.delete(e.pointerId);
      if (pinch.current) {
        if (touches.current.size === 0) pinch.current = null;
        return;
      }
    }
    const s = useStore.getState();
    const d = drag.current;
    drag.current = null;
    if (!d || !s.image) return;
    if (d.kind === "paint" || (d.kind === "wand" && d.begun) || d.kind === "pieces" || d.kind === "tree") s.endStroke();
    if (d.kind === "rect" && rect && s.selectedZoneId) {
      s.beginStroke();
      s.paint(rectIndices(s.image.w, s.image.h, rect.x0, rect.y0, rect.x1, rect.y1), s.selectedZoneId, d.erase);
      s.endStroke();
      setRect(null);
    }
    if (d.kind === "lasso") {
      const pts = lassoPoints.current;
      // A click without a drag selects nothing.
      if (pts.length > 2 && s.selectedZoneId) {
        s.beginStroke();
        s.paint(lassoIndices(s.image.w, s.image.h, pts), s.selectedZoneId, d.erase);
        s.endStroke();
      }
      lassoPoints.current = [];
      setLasso(null);
    }
  };

  // Wheel: pinch / ctrl+wheel / mouse-wheel notches zoom around the cursor;
  // trackpad two-finger scrolling pans.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = useStore.getState();
      if (!s.image) return;
      // Ctrl + scroll resizes the brush (pinch-to-zoom still zooms).
      if (ctrlHeld.current && (s.tool === "brush" || s.tool === "eraser" || s.tool === "pieces")) {
        // A mouse-wheel notch is one size step; trackpad deltas are small,
        // so accumulate them into steps.
        if (e.deltaMode === 1 || Math.abs(e.deltaY) >= 50) {
          brushWheel.current = 0;
          s.setBrushSize(s.brushSize + Math.sign(e.deltaY));
          return;
        }
        brushWheel.current += e.deltaY;
        const steps = Math.trunc(brushWheel.current / 30);
        if (steps !== 0) {
          brushWheel.current -= steps * 30;
          s.setBrushSize(s.brushSize + steps);
        }
        return;
      }
      // As in the nodes panel, so a mouse wheel zooms in both.
      const mouseNotch = isMouseWheel(e);
      // A mouse wheel zooms, or pans when Settings say so (Shift pans sideways).
      const wheelPans = mouseNotch && usePrefs.getState().wheel === "pan";
      if (wheelPans && !e.ctrlKey && !e.metaKey) {
        s.setView(e.shiftKey ? { panX: s.panX - e.deltaY } : { panY: s.panY - e.deltaY });
        return;
      }
      if (e.ctrlKey || e.metaKey || mouseNotch) {
        const r = el.getBoundingClientRect();
        const cx = e.clientX - r.left;
        const cy = e.clientY - r.top;
        // As in the nodes panel: pinches come in small steps, wheel notches in large ones (about 15%).
        const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
        const notches = mouseNotch ? wheelNotches(e) : null;
        s.zoomAround(s.zoom * (notches !== null ? ZOOM_STEP ** notches : Math.pow(2, -e.deltaY * line * (e.ctrlKey && !mouseNotch ? 0.01 : 0.002))), cx, cy);
      } else {
        s.setView({ panX: s.panX - e.deltaX, panY: s.panY - e.deltaY });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stageRef, image]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      setAltDown(e.altKey);
      ctrlHeld.current = e.ctrlKey;
    };
    // Keys released while the window was in the background never send keyup.
    const blur = () => {
      setAltDown(false);
      ctrlHeld.current = false;
    };
    window.addEventListener("keydown", k);
    window.addEventListener("keyup", k);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", k);
      window.removeEventListener("keyup", k);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const brushColor = selectedZoneId !== null ? zoneColor(selectedZoneId) : "#fff";
  if (!image) return null;

  const cursor =
    tool === "hand" ? (drag.current?.kind === "pan" ? "cursor-grabbing" : "cursor-grab")
    : tool === "brush" || tool === "eraser" || tool === "pieces" ? "cursor-none"
    : tool === "wand" || tool === "picker" || tool === "rect" || tool === "lasso" ? "cursor-crosshair"
    : ""; // the pixel arrow (styles.css)

  return (
    <div
      ref={stageRef}
      data-stage
      // Takes the focus when a new zone is picked (focusStage), not from Tab.
      tabIndex={-1}
      // A light backdrop lightens the ground around the art too, so it shows even where the art is opaque.
      className={cn("@container relative col-start-1 row-start-3 min-h-0 min-w-0 flex-1 touch-none overflow-hidden outline-none", backdrop === "light" && "bg-[#c4cbc8]", cursor)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        setHover(null);
        useStore.getState().previewPick(null);
      }}
      // On the art, no list row is pointed at (one that went away can miss its pointerleave).
      onPointerEnter={() => useZoneHover.setState(null, true)}
      onContextMenu={(e) => e.preventDefault()}
      // Middle-drag pans: keep the browser's autoscroll from starting under it.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
    >
      {starDust && <StarDust ink={backdrop === "light" ? "dark" : "light"} />}
      <div
        className={cn(
          "absolute shadow-[0_0_0_1px_rgba(255,255,255,0.06)]",
          backdrop === "checker" ? "checker" : backdrop === "dark" ? "bg-black" : "bg-[#e8ece9]",
        )}
        style={{ left: panX, top: panY, width: image.w * zoom, height: image.h * zoom, ["--checker-size" as string]: `${Math.max(8, zoom * 4)}px`, ...CHECKS }}
      >
        <canvas ref={canvasRef} data-frame className="absolute inset-0 size-full pixelated" />
        <canvas
          ref={overlayRef}
          className={cn("pointer-events-none absolute inset-0 size-full pixelated transition-opacity", overlayVisible ? "opacity-100" : "opacity-0")}
        />
        <canvas ref={previewRef} className="pointer-events-none absolute inset-0 size-full pixelated" />
        {/* One line per art pixel once they're big enough to tell apart (Settings). */}
        {pixelGrid && zoom >= GRID_ZOOM && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage: "linear-gradient(to right, rgba(255,255,255,0.09) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.09) 1px, transparent 1px)",
              backgroundSize: `${zoom}px ${zoom}px`,
            }}
          />
        )}
        {outlineVisible && <ZoneOutlines w={image.w} h={image.h} zoom={zoom} />}
        {selectionVisible && <SelectionOutline w={image.w} h={image.h} />}
        {pulse > 0 && !selectionVisible && !compare && selectedZoneId !== null && <SelectionOutline key={pulse} w={image.w} h={image.h} onDone={() => setPulse(0)} />}
        {!compare && <HoverOutline w={image.w} h={image.h} select={tool === "view"} marked={selectionVisible || pulse > 0} />}
        {!compare && <ClipOutline w={image.w} h={image.h} />}
        {(tool === "brush" || tool === "eraser" || tool === "pieces") && (
          <BrushCursor zoom={zoom} size={brushSize} erase={tool === "eraser" || altDown} color={brushColor} />
        )}
        {!compare && <BreatheGuide zoom={zoom} />}
        {!compare && <PathGuide zoom={zoom} />}
        <LayerOutline zoom={zoom} />
        {!compare && <NodeView zoom={zoom} />}
        {!compare && <LampGuide zoom={zoom} />}
        {!compare && <SmokeGuide zoom={zoom} />}
        {!compare && <EmitterGuide zoom={zoom} />}
        {!compare && <DriftGuide zoom={zoom} />}
        {!compare && <SpotGuide zoom={zoom} />}
        {lasso && lasso.length > 1 && (
          <svg className="pointer-events-none absolute inset-0 size-full overflow-visible">
            {/* Dark under white so the outline reads on any art; the dashed
                segment shows how it will close. */}
            {["rgba(0,0,0,0.65)", "#fff"].map((stroke, k) => (
              <g key={stroke} fill={k ? "rgba(255,255,255,0.1)" : "none"} stroke={stroke} strokeWidth={k ? 1 : 3} strokeLinejoin="round">
                <polyline points={lasso.map(([x, y]) => `${(x + 0.5) * zoom},${(y + 0.5) * zoom}`).join(" ")} />
                <line
                  x1={(lasso[lasso.length - 1][0] + 0.5) * zoom} y1={(lasso[lasso.length - 1][1] + 0.5) * zoom}
                  x2={(lasso[0][0] + 0.5) * zoom} y2={(lasso[0][1] + 0.5) * zoom}
                  strokeDasharray="4 3" fill="none"
                />
              </g>
            ))}
          </svg>
        )}
        {rect && (
          <div
            className="pointer-events-none absolute border border-dashed border-white bg-white/10"
            style={{
              left: Math.min(rect.x0, rect.x1) * zoom,
              top: Math.min(rect.y0, rect.y1) * zoom,
              width: (Math.abs(rect.x1 - rect.x0) + 1) * zoom,
              height: (Math.abs(rect.y1 - rect.y0) + 1) * zoom,
            }}
          />
        )}
      </div>
      <StageTop />
      <NodeViewBadge />
      <ViewControls />
      <PreviewWindow bounds={size} />
      <HoverCoords w={image.w} h={image.h} />
      <FullViewHint />
    </div>
  );
}

/**
 * An SVG path along every pixel edge between inside and outside, in picture
 * pixels. Each run of edges in a row or column becomes one segment.
 */
function edgePath(inside: Uint8Array, w: number, h: number) {
  const runs = edgeRuns(inside, w, h);
  let path = "";
  for (let i = 0; i < runs.length; i += 4) path += `M${runs[i]} ${runs[i + 1]}${runs[i + 3] ? "v" : "h"}${runs[i + 2]}`;
  return path;
}

/**
 * Like edgePath, but each edge moved `d` picture pixels into the shape, with
 * the ends of each run stretched or cut so the lines meet at the corners.
 */
function insetPath(inside: Uint8Array, w: number, h: number, d: number) {
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? inside[y * w + x] : 0);
  const n = (v: number) => +v.toFixed(3);
  let path = "";
  // 1: the inside is below (right of) the edge, 2: above (left of) it.
  for (let y = 0; y <= h; y++) {
    const side = (x: number) => (x < w && at(x, y - 1) !== at(x, y) ? (at(x, y) ? 1 : 2) : 0);
    for (let x = 0; x < w; ) {
      const o = side(x);
      if (!o) { x++; continue; }
      const x0 = x;
      while (side(x) === o) x++;
      const yIn = o === 1 ? y : y - 1;
      const sx = x0 + (at(x0 - 1, yIn) ? -d : d);
      const ex = x + (at(x, yIn) ? d : -d);
      path += `M${n(sx)} ${n(o === 1 ? y + d : y - d)}H${n(ex)}`;
    }
  }
  for (let x = 0; x <= w; x++) {
    const side = (y: number) => (y < h && at(x - 1, y) !== at(x, y) ? (at(x, y) ? 1 : 2) : 0);
    for (let y = 0; y < h; ) {
      const o = side(y);
      if (!o) { y++; continue; }
      const y0 = y;
      while (side(y) === o) y++;
      const xIn = o === 1 ? x : x - 1;
      const sy = y0 + (at(xIn, y0 - 1) ? -d : d);
      const ey = y + (at(xIn, y) ? d : -d);
      path += `M${n(o === 1 ? x + d : x - d)} ${n(sy)}V${n(ey)}`;
    }
  }
  return path;
}

/**
 * With "Fill the zones" off, the zones that aren't selected show as a thin
 * line in their colour instead of a tinted fill, so painting over one keeps
 * the Aseprite look. Each line sits a little inside its zone, so zones that
 * touch show two lines apart and none touches the ants; effects drawn over
 * another zone get a dashed line further in, apart from the zone under them. Zones stacked on
 * the selected one are inside its ants.
 */
function ZoneOutlines({ w, h, zoom }: { w: number; h: number; zoom: number }) {
  const id = useStore((s) => s.selectedZoneId);
  const tick = useStore((s) => s.labelsTick);
  const version = useStore((s) => s.labelsVersion);
  const zones = useStore((s) => s.zones);
  const paths = useMemo(() => {
    const { labels, fx } = useStore.getState();
    const skip = new Uint8Array(256);
    if (id !== null) for (const k of [id, ...stackRiders(zones, id)]) skip[k] = 1;
    // Zones' lines 2 screen pixels in from the edge, effects' 5. Zoomed out
    // they stay within a fifth and two fifths of a picture pixel, so they
    // still don't cross in a 1-pixel-wide part or meet each other.
    const inset = (px: number, most: number) => Math.min((px + 0.5) / zoom, most);
    const out: { id: number; effect: boolean; d: string }[] = [];
    const inside = new Uint8Array(w * h);
    for (const z of zones) {
      if (skip[z.id]) continue;
      const effect = isOverlay(z.behaviour);
      const own = fx[z.id];
      if (effect && !own) continue;
      let any = false;
      for (let i = 0; i < w * h; i++) {
        const on = (!effect && labels[i] === z.id) || own?.[i] === z.id ? 1 : 0;
        inside[i] = on;
        any ||= !!on;
      }
      if (any) out.push({ id: z.id, effect, d: insetPath(inside, w, h, effect ? inset(5, 0.4) : inset(2, 0.2)) });
    }
    return out;
    // tick and version say the labels changed (they're mutated in place).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick, version, zones, w, h, zoom]);
  if (!paths.length) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" shapeRendering="crispEdges">
      {paths.map((p) => (
        <path
          key={p.id}
          d={p.d}
          fill="none"
          stroke={zoneColor(p.id)}
          strokeWidth={1}
          strokeDasharray={p.effect ? "4 3" : undefined}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

/**
 * Marching ants along the edges of the selected zone's pixels, the way
 * Aseprite draws a selection. Drawn in picture pixels and stroked 1 screen
 * pixel wide at any zoom.
 */
function SelectionOutline({ w, h, onDone }: { w: number; h: number; /** Blinks three times, then this is called. */ onDone?: () => void }) {
  const id = useStore((s) => s.selectedZoneId);
  const tick = useStore((s) => s.labelsTick);
  const version = useStore((s) => s.labelsVersion);
  const zones = useStore((s) => s.zones);
  const d = useMemo(
    () => (id === null ? "" : zoneEdge(useStore.getState(), id, w, h)),
    // tick and version say the labels changed (they're mutated in place).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, tick, version, zones, w, h],
  );
  // Nothing to blink (an empty zone, or its pixels gone): the blink is over, not saved for the first stroke.
  useEffect(() => {
    if (!d) onDone?.();
  }, [d, onDone]);
  if (!d) return null;
  return (
    <svg
      className={cn("pointer-events-none absolute inset-0 size-full overflow-visible", onDone && "animate-zone-pulse")}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      // Its own blinks, not the ants crawling inside it.
      onAnimationEnd={(e) => e.target === e.currentTarget && onDone?.()}
    >
      <path d={d} fill="none" stroke="#000" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke="#fff" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" className="animate-ants" />
    </svg>
  );
}

/** The edges of zone `id` in a layer's pixels: the zones stacked on it and its effect paint included. */
function zoneEdge(data: Pick<LayerLike, "labels" | "fx" | "zones">, id: number, w: number, h: number) {
  // A zone others are stacked on covers their pixels too.
  const mine = new Uint8Array(256);
  const ids = [id, ...stackRiders(data.zones, id)];
  for (const k of ids) mine[k] = 1;
  const inside = new Uint8Array(w * h);
  // Its own mask (effect paint, or a moving zone's own), and those of the moving zones stacked on it.
  const own = data.zones.filter((z) => z.id === id || (mine[z.id] && !isOverlay(z.behaviour))).map((z) => data.fx[z.id]).filter((m) => !!m);
  for (let i = 0; i < w * h; i++) if (mine[data.labels[i]] || own.some((m) => m[i])) inside[i] = 1;
  return edgePath(inside, w, h);
}

/**
 * The zone pointed at, outlined in its colour: one in a list (the timeline,
 * the scene's zones), or on the art with the select tool the one a click
 * would pick. Not the selected zone on the art: it's marked already, or
 * left unmarked on purpose.
 */
function HoverOutline({ w, h, select, marked }: { w: number; h: number; select: boolean; /** The selection's ants are showing, or blinking. */ marked: boolean }) {
  const listed = useZoneHover();
  const p = useHover((s) => (select ? s.p : null));
  // Only what the outline is drawn from, so a frame ticking by doesn't hit-test again.
  const tick = useStore((s) => s.labelsTick);
  const version = useStore((s) => s.labelsVersion);
  const others = useStore((s) => s.others);
  const zones = useStore((s) => s.zones);
  const layers = useStore((s) => s.layers);
  const activeLayer = useStore((s) => s.activeLayer);
  const selected = useStore((s) => s.selectedZoneId);
  // Which zone, as a key: moving within one zone doesn't redraw its outline.
  const at = useMemo(() => {
    const s = useStore.getState();
    if (listed) {
      // Its layer as shown: a hidden one draws nothing.
      const l = allLayers(layerStack(s, s.labelsVersion)).find((l) => l.info.id === listed.layer);
      return l && l.data.zones.some((z) => z.id === listed.id) && !(marked && l.active && listed.id === selected) ? `${listed.id}:${listed.layer}` : null;
    }
    const hit = p && zoneUnder(s, p.x, p.y);
    return hit && !(hit.layer.active && hit.id === selected) ? `${hit.id}:${hit.layer.info.id}` : null;
    // tick and version say the labels changed (they're mutated in place).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listed, p, marked, tick, version, others, zones, layers, activeLayer, selected]);
  const d = useMemo(() => {
    if (!at) return null;
    const cut = at.indexOf(":");
    const id = Number(at.slice(0, cut)), layer = at.slice(cut + 1);
    const s = useStore.getState();
    const l = allLayers(layerStack(s, s.labelsVersion)).find((l) => l.info.id === layer);
    return l ? { path: zoneEdge(l.data, id, w, h), color: zoneColor(id) } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, tick, version, others, zones, layers, w, h]);
  if (!d?.path) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" shapeRendering="crispEdges">
      <path d={d.path} fill="none" stroke="#000" strokeOpacity={0.7} strokeWidth={3} vectorEffect="non-scaling-stroke" />
      <path d={d.path} fill="none" stroke={d.color} strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * Where the animation is clipped to (the selection it came with from
 * Aseprite): a still dashed line, apart from a zone's marching ants.
 */
function ClipOutline({ w, h }: { w: number; h: number }) {
  const clip = useStore((s) => s.settings.clip);
  const d = useMemo(() => (clip?.length === w * h ? edgePath(clip, w, h) : null), [clip, w, h]);
  if (!d) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible text-warn" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" shapeRendering="crispEdges">
      <path d={d} fill="none" stroke="#000" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * The brush under the pointer, drawn as the exact pixels it will paint: an
 * outline along their edges, stepped like the art, in the zone's colour.
 */
function BrushCursor({ zoom, size, erase, color }: { zoom: number; size: number; erase: boolean; color: string }) {
  const hover = useHover((h) => h.p);
  const d = useMemo(() => {
    const offs = brushOffsets(size);
    const r = Math.max(...offs.map(([dx, dy]) => Math.max(Math.abs(dx), Math.abs(dy)))) + 1;
    const w = r * 2 + 1;
    const mask = new Uint8Array(w * w);
    for (const [dx, dy] of offs) mask[(dy + r) * w + dx + r] = 1;
    return { path: edgePath(mask, w, w), r, w };
  }, [size]);
  if (!hover) return null;
  const stroke = erase ? "var(--color-danger)" : color;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute overflow-visible"
      style={{ left: (hover.x - d.r) * zoom, top: (hover.y - d.r) * zoom, width: d.w * zoom, height: d.w * zoom }}
      viewBox={`0 0 ${d.w} ${d.w}`}
      shapeRendering="crispEdges"
    >
      <path d={d.path} fill="none" stroke="#000" strokeOpacity={0.7} strokeWidth={3} vectorEffect="non-scaling-stroke" />
      <path d={d.path} fill="none" stroke={stroke} strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** The pixel position under the pointer, in the stage's bottom corner. */
function HoverCoords({ w, h }: { w: number; h: number }) {
  const hover = useHover((s) => s.p);
  const inside = hover && hover.x >= 0 && hover.y >= 0 && hover.x < w && hover.y < h;
  // The zone painted under the pointer, by name, as Aseprite names the layer under it.
  const zone = useStore((s) => {
    if (!inside || !s.labels) return undefined;
    const i = hover.y * w + hover.x;
    // The topmost moving zone there: one may be painted over another.
    return s.zones.findLast((z) => !isOverlay(z.behaviour) && (s.labels[i] === z.id || s.fx[z.id]?.[i]))?.name;
  });
  // Under the tools, so the view controls keep the other corner.
  const toolsRight = usePrefs((p) => p.toolsSide === "right");
  // Always the art's size, like a status line; the pointer's pixel while it's over the art.
  return (
    // A narrow stage (the nodes panel open in a small window) leaves the bottom row to the view controls.
    <div className={cn("pointer-events-none absolute bottom-0 z-20 hidden h-11 items-center gap-3 px-5 font-mono text-mini text-muted tabular-nums @[640px]:flex", toolsRight ? "right-0" : "left-0")}>
      <span>{w}×{h}</span>
      {/* A fixed slot, so the readout doesn't jump the zone name around. */}
      <span className={cn("min-w-[13ch]", inside ? "text-soft" : "text-faint")} aria-hidden={!inside}>
        x {inside ? hover.x : "–"}&nbsp;&nbsp;y {inside ? hover.y : "–"}
      </span>
      {zone && <span className="font-sans text-soft">{zone}</span>}
    </div>
  );
}

/**
 * For a selected Breathe zone: a line across the body where it stretches,
 * with a handle you can drag along the rise axis (sets "Pivot").
 */
function BreatheGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const labelsVersion = useStore((s) => s.labelsVersion);
  useCompileTick((t) => t.tick);
  const setParam = useStore((s) => s.setParam);
  const image = useStore((s) => s.image);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!zone || zone.behaviour !== "breathe" || !image) return null;
  const cz = compiledZones(useStore.getState(), labelsVersion).get(zone.id);
  const ax = cz?.axis;
  if (!ax) return null;
  const P = (id: string) => param(zone.params, getBehaviour("breathe"), id);
  const pivot = P("pivot");
  const softness = P("softness");
  const seams = Math.round(P("depth"));
  const span = Math.max(1, ax.tMax - ax.tMin);
  const bx = -ax.ay;
  const by = ax.ax;
  // A point at fraction f along the axis, s across it (in pixel units). The
  // seam is drawn on the boundary just before the first row that moves, half
  // a pixel back toward the planted side of the pixel centres.
  const pt = (f: number, sv: number) => {
    const t = ax.tMin + f * span - 0.5;
    return [(ax.ax * t + bx * sv + 0.5) * zoom, (ax.ay * t + by * sv + 0.5) * zoom];
  };
  const line = (f: number) => {
    const [x1, y1] = pt(f, ax.sMin - 2);
    const [x2, y2] = pt(f, ax.sMax + 2);
    return { x1, y1, x2, y2 };
  };
  const [hx, hy] = pt(pivot, ax.sMax + 2);
  const color = zoneColor(zone.id);

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const r = svgRef.current!.getBoundingClientRect();
    const px = (e.clientX - r.left) / zoom - 0.5;
    const py = (e.clientY - r.top) / zoom - 0.5;
    const t = px * ax.ax + py * ax.ay + 0.5;
    const f = Math.min(1, Math.max(0, (t - ax.tMin) / span));
    setParam(zone.id, "pivot", Math.round(f * 100) / 100);
  };

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      {/* Extra fixed seams when Rise is 2 px or more (same layout as the renderer). */}
      {seams > 1 &&
        Array.from({ length: seams }, (_, k) => pivot + softness * (k / (seams - 1) - 0.5)).map((f, k) => (
          <line key={k} {...line(f)} stroke={color} strokeOpacity={0.55} strokeDasharray="2 3" />
        ))}
      <line {...line(pivot)} stroke="black" strokeOpacity={0.5} strokeWidth={3} />
      <line {...line(pivot)} stroke={color} strokeWidth={1.5} strokeDasharray="6 4" />
      <g
        className="pointer-events-auto cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          e.stopPropagation();
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
      >
        <circle cx={hx} cy={hy} r={9} fill="transparent" />
        <circle cx={hx} cy={hy} r={5} fill={color} stroke="black" strokeOpacity={0.6} strokeWidth={1.5} />
        <text x={hx + 10} y={hy + 4} fontSize={11} fill={color} style={{ paintOrder: "stroke", stroke: "rgba(0,0,0,0.7)", strokeWidth: 3 }}>
          stretch
        </text>
      </g>
    </svg>
  );
}

/** Relight: the lamp, dragged to where the light comes from, and how far it reaches. */
function LampGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const t = useStore((s) => playhead(s));
  const image = useStore((s) => s.image);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!zone || zone.behaviour !== "relight" || !image) return null;
  const def = getBehaviour("relight");
  // Where the lamp is at this frame, when it's keyed.
  const P = (id: string) => param(zoneAt(zone, t).params, def, id);
  const hx = (P("lightX") * (image.w - 1) + 0.5) * zoom;
  const hy = (P("lightY") * (image.h - 1) + 0.5) * zoom;
  const reach = P("reach") * Math.max(image.w, image.h) * zoom;
  const color = zoneColor(zone.id);

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const r = svgRef.current!.getBoundingClientRect();
    const at = (v: number, size: number) => Math.round(Math.min(1, Math.max(0, (v / zoom - 0.5) / Math.max(1, size - 1))) * 100) / 100;
    putPosition(zone, at(e.clientX - r.left, image.w), at(e.clientY - r.top, image.h), `lamp:${zone.id}`);
  };

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <circle cx={hx} cy={hy} r={reach} fill="none" stroke="black" strokeOpacity={0.4} strokeWidth={3} />
      <circle cx={hx} cy={hy} r={reach} fill="none" stroke={color} strokeOpacity={0.8} strokeWidth={1.5} strokeDasharray="6 4" />
      <g
        className="pointer-events-auto cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          e.stopPropagation();
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
      >
        <circle cx={hx} cy={hy} r={12} fill="transparent" />
        {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
          const c = Math.cos((a * Math.PI) / 180), s = Math.sin((a * Math.PI) / 180);
          return <line key={a} x1={hx + c * 8} y1={hy + s * 8} x2={hx + c * 11} y2={hy + s * 11} stroke={color} strokeWidth={2} />;
        })}
        <circle cx={hx} cy={hy} r={5.5} fill={color} stroke="black" strokeOpacity={0.6} strokeWidth={1.5} />
        <text x={hx + 14} y={hy + 4} fontSize={11} fill={color} style={{ paintOrder: "stroke", stroke: "rgba(0,0,0,0.7)", strokeWidth: 3 }}>
          lamp
        </text>
      </g>
    </svg>
  );
}

/**
 * Smoke: where it comes out, and an arrow the way it rises. Drag the marker
 * onto the chimney; that switches "Source" to a point.
 */
function SmokeGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const labelsVersion = useStore((s) => s.labelsVersion);
  useCompileTick((t) => t.tick);
  const t = useStore((s) => playhead(s));
  const image = useStore((s) => s.image);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!zone || zone.behaviour !== "smoke" || !image) return null;
  const def = getBehaviour("smoke");
  const at = zoneAt(zone, t);
  const P = (id: string) => param(at.params, def, id);
  const placed = P("source") === 1;
  const cz = compiledZones(useStore.getState(), labelsVersion).get(zone.id);
  const smoke = stateOf(cz, "smoke");
  // Nothing painted yet: only a placed mouth has somewhere to be.
  if (!placed && (!smoke || !cz?.mask.length)) return null;
  const deg = P("direction");
  const m = smoke && cz?.mask.length
    ? smokeMouth(smoke, image, cz.mask, deg, placed ? [P("srcX"), P("srcY")] : null)
    : { x: Math.round(P("srcX") * (image.w - 1)), y: Math.round(P("srcY") * (image.h - 1)) };
  const hx = (m.x + 0.5) * zoom, hy = (m.y + 0.5) * zoom;
  const a = (deg * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
  const len = 28;
  const ex = hx + ux * len, ey = hy + uy * len;
  const color = zoneColor(zone.id);

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const r = svgRef.current!.getBoundingClientRect();
    const f = (v: number, size: number) => Math.round(Math.min(1, Math.max(0, (v / zoom - 0.5) / Math.max(1, size - 1))) * 100) / 100;
    putPosition(useStore.getState().zones.find((z) => z.id === zone.id) ?? zone, f(e.clientX - r.left, image.w), f(e.clientY - r.top, image.h), `smoke:${zone.id}`);
  };

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <line x1={hx} y1={hy} x2={ex} y2={ey} stroke="black" strokeOpacity={0.5} strokeWidth={3} />
      <line x1={hx} y1={hy} x2={ex} y2={ey} stroke={color} strokeWidth={1.5} strokeDasharray="4 3" />
      <path d={`M ${ex} ${ey} l ${-ux * 6 - uy * 4} ${-uy * 6 + ux * 4} M ${ex} ${ey} l ${-ux * 6 + uy * 4} ${-uy * 6 - ux * 4}`} stroke={color} strokeWidth={1.5} fill="none" />
      <g
        className="pointer-events-auto cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          e.stopPropagation();
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          // Picking it up places the mouth where it is now.
          if (!placed) {
            const f = (v: number, size: number) => Math.round((v / Math.max(1, size - 1)) * 100) / 100;
            useStore.getState().updateZone(zone.id, { params: { ...zone.params, source: 1, srcX: f(m.x, image.w), srcY: f(m.y, image.h) } }, `smoke:${zone.id}`);
          }
          setDragging(true);
        }}
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
      >
        <circle cx={hx} cy={hy} r={11} fill="transparent" />
        <rect x={hx - 5} y={hy - 5} width={10} height={10} fill={color} fillOpacity={placed ? 1 : 0.35} stroke={color} strokeWidth={1.5} />
        <text x={hx + 12} y={hy + 4} fontSize={11} fill={color} style={{ paintOrder: "stroke", stroke: "rgba(0,0,0,0.7)", strokeWidth: 3 }}>
          {placed ? "smoke" : "smoke, drag to place"}
        </text>
      </g>
    </svg>
  );
}

/**
 * Particles (Emitter): where they come out, a point or the two ends of a
 * line, and an arrow the way they fly with the edges of their cone. Dragging
 * a marker places the source there (Position: Placed).
 */
function EmitterGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const labelsVersion = useStore((s) => s.labelsVersion);
  useCompileTick((t) => t.tick);
  const t = useStore((s) => playhead(s));
  const image = useStore((s) => s.image);
  const [dragging, setDragging] = useState<null | "a" | "b">(null);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!zone || zone.behaviour !== "particles" || !image) return null;
  const def = getBehaviour("particles");
  const at = zoneAt(zone, t);
  const P = (id: string) => param(at.params, def, id);
  if (P("style") !== 1 || P("source") === 2) return null;
  const cz = compiledZones(useStore.getState(), labelsVersion).get(zone.id);
  const src = emitterSource(P, image, cz?.mask ?? new Int32Array(0), stateOf(cz, "particles")?.art ?? null);
  if (!src) return null;
  const placed = P("place") === 1;
  const line = src.kind === 1;
  const scr = (x: number, y: number) => [(x + 0.5) * zoom, (y + 0.5) * zoom] as const;
  const [ax, ay] = scr(src.ax, src.ay);
  const [bx, by] = scr(src.bx, src.by);
  const cx = (ax + bx) / 2, cy = (ay + by) / 2;
  const deg = P("direction"), spread = Math.min(360, Math.max(0, P("spread")));
  const ray = (d: number, len: number) => {
    const a = (d * Math.PI) / 180;
    return [cx + Math.cos(a) * len, cy - Math.sin(a) * len] as const;
  };
  const [ex, ey] = ray(deg, 28);
  const a = (deg * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
  const color = zoneColor(zone.id);
  // Whole pixels, stored exactly (a percent can miss a pixel on a big canvas).
  const frac = (px: number, size: number) => px / Math.max(1, size - 1);
  const fromScreen = (v: number, size: number) => frac(Math.min(size - 1, Math.max(0, Math.round(v / zoom - 0.5))), size);

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const r = svgRef.current!.getBoundingClientRect();
    const fx = fromScreen(e.clientX - r.left, image.w), fy = fromScreen(e.clientY - r.top, image.h);
    const s = useStore.getState();
    const now = s.zones.find((z) => z.id === zone.id) ?? zone;
    const tag = `emitter:${zone.id}`;
    if (dragging === "a") return putPosition(now, fx, fy, tag);
    // The line's end: keyed at the playhead when it's keyed, as the start is.
    const tracks = zoneTracks(now);
    if (tracks.endX || tracks.endY) {
      s.setKey(zone.id, "endX", playhead(s), fx, tag);
      s.setKey(zone.id, "endY", playhead(s), fy, tag);
    } else s.updateZone(zone.id, { params: { ...now.params, endX: fx, endY: fy } }, tag);
  };
  const grab = (which: "a" | "b") => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    // Picking it up places the source where it is now.
    if (!placed) {
      useStore.getState().updateZone(zone.id, {
        params: { ...zone.params, place: 1, srcX: frac(src.ax, image.w), srcY: frac(src.ay, image.h), endX: frac(src.bx, image.w), endY: frac(src.by, image.h) },
      }, `emitter:${zone.id}`);
    }
    setDragging(which);
  };
  const handle = (which: "a" | "b", hx: number, hy: number, label: string) => (
    <g className="pointer-events-auto cursor-grab active:cursor-grabbing" onPointerDown={grab(which)} onPointerMove={onMove} onPointerUp={() => setDragging(null)}>
      <circle cx={hx} cy={hy} r={11} fill="transparent" />
      <rect x={hx - 5} y={hy - 5} width={10} height={10} fill={color} fillOpacity={placed ? 1 : 0.35} stroke={color} strokeWidth={1.5} />
      <text x={hx + 12} y={hy + 4} fontSize={11} fill={color} style={{ paintOrder: "stroke", stroke: "rgba(0,0,0,0.7)", strokeWidth: 3 }}>
        {placed ? label : `${label}, drag to place`}
      </text>
    </g>
  );

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      {line && <line x1={ax} y1={ay} x2={bx} y2={by} stroke={color} strokeWidth={1.5} strokeOpacity={0.8} />}
      {spread > 0 && spread < 360 && [deg - spread / 2, deg + spread / 2].map((d) => {
        const [x, y] = ray(d, 22);
        return <line key={d} x1={cx} y1={cy} x2={x} y2={y} stroke={color} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="2 3" />;
      })}
      <line x1={cx} y1={cy} x2={ex} y2={ey} stroke="black" strokeOpacity={0.5} strokeWidth={3} />
      <line x1={cx} y1={cy} x2={ex} y2={ey} stroke={color} strokeWidth={1.5} strokeDasharray="4 3" />
      <path d={`M ${ex} ${ey} l ${-ux * 6 - uy * 4} ${-uy * 6 + ux * 4} M ${ex} ${ey} l ${-ux * 6 + uy * 4} ${-uy * 6 - ux * 4}`} stroke={color} strokeWidth={1.5} fill="none" />
      {handle("a", ax, ay, line ? "line start" : "particles")}
      {line && handle("b", bx, by, "line end")}
    </svg>
  );
}

/** Light shafts' opening, or a pivot placed by hand: a marker to drag. */
function SpotGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const labelsVersion = useStore((s) => s.labelsVersion);
  useCompileTick((t) => t.tick);
  const t = useStore((s) => playhead(s));
  const image = useStore((s) => s.image);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!zone || (zone.behaviour !== "rays" && zone.behaviour !== "rotate") || !image) return null;
  const spot = spotOf(zone, image, compiledZones(useStore.getState(), labelsVersion).get(zone.id));
  if (!spot) return null;
  const { x0, y0, x1, y1 } = spot.box;
  const at = zoneAt(zone, t), def = getBehaviour(zone.behaviour);
  const hx = (spotPixel(param(at.params, def, spot.x), x0, x1) + 0.5) * zoom;
  const hy = (spotPixel(param(at.params, def, spot.y), y0, y1) + 0.5) * zoom;
  const color = zoneColor(zone.id);

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const r = svgRef.current!.getBoundingClientRect();
    const s = useStore.getState();
    const now = s.zones.find((z) => z.id === zone.id);
    if (!now) return;
    const vx = spotShare(spot, (e.clientX - r.left) / zoom - 0.5, x0, x1), vy = spotShare(spot, (e.clientY - r.top) / zoom - 0.5, y0, y1);
    const tag = `spot:${zone.id}`, tracks = zoneTracks(now);
    if (tracks[spot.x] || tracks[spot.y]) {
      s.setKey(zone.id, spot.x, playhead(s), vx, tag);
      s.setKey(zone.id, spot.y, playhead(s), vy, tag);
    } else s.updateZone(zone.id, { params: { ...now.params, [spot.x]: vx, [spot.y]: vy } }, tag);
  };

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <g
        className="pointer-events-auto cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          e.stopPropagation();
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
      >
        <circle cx={hx} cy={hy} r={11} fill="transparent" />
        <rect x={hx - 5} y={hy - 5} width={10} height={10} fill={color} stroke="black" strokeOpacity={0.6} strokeWidth={1.5} />
        <text x={hx + 12} y={hy + 4} fontSize={11} fill={color} style={{ paintOrder: "stroke", stroke: "rgba(0,0,0,0.7)", strokeWidth: 3 }}>
          {spot.label}
        </text>
      </g>
    </svg>
  );
}

/**
 * Wandering light: the line the light swings around (drag it to move the
 * centre) and, dashed, how far it drifts to each side.
 */
function DriftGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const updateZone = useStore((s) => s.updateZone);
  const image = useStore((s) => s.image);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  if (!zone || zone.behaviour !== "wander" || !image) return null;
  const def = getBehaviour("wander");
  const P = (id: string) => param(zone.params, def, id);
  const size = Math.max(image.w, image.h);
  // Along the drift (screen angles: 90° = up; image y runs down), from the image's middle.
  const a = (P("direction") * Math.PI) / 180;
  const ux = Math.cos(a), uy = -Math.sin(a);
  const mx = (image.w - 1) / 2, my = (image.h - 1) / 2;
  const centre = (P("centre") - 0.5) * size;
  const drift = P("drift") * size;
  const long = Math.hypot(image.w, image.h);
  const line = (d: number) => {
    const cx = (mx + d * ux + 0.5) * zoom, cy = (my + d * uy + 0.5) * zoom;
    return { x1: cx + uy * long * zoom, y1: cy - ux * long * zoom, x2: cx - uy * long * zoom, y2: cy + ux * long * zoom, cx, cy };
  };
  const c = line(centre);
  const color = zoneColor(zone.id);
  const clip = `drift-clip-${zone.id}`;

  const onMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const r = svgRef.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / zoom - 0.5, y = (e.clientY - r.top) / zoom - 0.5;
    const at = Math.round(Math.min(1, Math.max(0, 0.5 + ((x - mx) * ux + (y - my) * uy) / size)) * 100) / 100;
    updateZone(zone.id, { params: { ...zone.params, centre: at } }, `drift:${zone.id}`);
  };

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <defs>
        <clipPath id={clip}>
          <rect width={image.w * zoom} height={image.h * zoom} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        {drift > 0 && [-drift, drift].map((d) => {
          const l = line(centre + d);
          return (
            <g key={d}>
              <line {...l} stroke="black" strokeOpacity={0.4} strokeWidth={3} />
              <line {...l} stroke={color} strokeOpacity={0.8} strokeWidth={1.5} strokeDasharray="6 4" />
            </g>
          );
        })}
        <line {...c} stroke="black" strokeOpacity={0.5} strokeWidth={3} />
        <line {...c} stroke={color} strokeWidth={1.5} />
      </g>
      <g
        className="pointer-events-auto cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          e.stopPropagation();
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={onMove}
        onPointerUp={() => setDragging(false)}
      >
        <line {...c} stroke="transparent" strokeWidth={12} clipPath={`url(#${clip})`} />
        <circle cx={c.cx} cy={c.cy} r={12} fill="transparent" />
        {/* Arrows along the drift, either side of the handle. */}
        {[-1, 1].map((s) => (
          <polygon
            key={s}
            points={[[13, 0], [8, -3.5], [8, 3.5]].map(([p, q]) => `${c.cx + s * (p * ux - q * uy)},${c.cy + s * (p * uy + q * ux)}`).join(" ")}
            fill={color}
          />
        ))}
        <circle cx={c.cx} cy={c.cy} r={5.5} fill={color} stroke="black" strokeOpacity={0.6} strokeWidth={1.5} />
        <text x={c.cx + 16} y={c.cy - 8} fontSize={11} fill={color} style={{ paintOrder: "stroke", stroke: "rgba(0,0,0,0.7)", strokeWidth: 3 }}>
          centre
        </text>
      </g>
    </svg>
  );
}

/** Entering full view says, for a moment, how to leave it. */
function FullViewHint() {
  const full = useStore((s) => s.panelsHidden);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!full) return setShown(false);
    setShown(true);
    const t = window.setTimeout(() => setShown(false), 2600);
    return () => window.clearTimeout(t);
  }, [full]);
  if (!shown) return null;
  return (
    <div role="status" className="pointer-events-none absolute bottom-16 left-1/2 z-20 -translate-x-1/2 border border-edge-strong bg-void/90 px-3 py-1.5 text-small text-soft shadow-float animate-pop">
      Full view, <kbd className="font-mono text-mini text-fg">Shift F</kbd> to bring the panels back
    </div>
  );
}

/** The box around a picture's drawn pixels, or null when it's empty. */
const bounds = new WeakMap<PixelImage, { x: number; y: number; w: number; h: number } | null>();
function boundsOf(img: PixelImage) {
  if (bounds.has(img)) return bounds.get(img)!;
  let x0 = img.w, y0 = img.h, x1 = -1, y1 = -1;
  for (let y = 0; y < img.h; y++)
    for (let x = 0; x < img.w; x++)
      if (img.data[y * img.w + x] >>> 24) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  const b = x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  bounds.set(img, b);
  return b;
}

/** Whether ⌘ (Ctrl elsewhere) is held down. */
function useLayerKey() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => setHeld(MAC ? e.metaKey : e.ctrlKey);
    const off = () => setHeld(false);
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  return held;
}

/**
 * Holding ⌘ (Ctrl), as in Aseprite: an outline around the layer a click
 * would select (the frontmost with a pixel under the pointer), and a fainter
 * one around the layer you're on, to compare their extents.
 */
function LayerOutline({ zoom }: { zoom: number }) {
  const held = useLayerKey();
  const hover = useHover((h) => h.p);
  const image = useStore((s) => s.image);
  useStore((s) => s.layers);
  useStore((s) => s.others);
  if (!held || !image) return null;
  const st = useStore.getState();
  const stack = allLayers(layerStack(st, st.labelsVersion)).reverse();
  const inside = hover && hover.x >= 0 && hover.y >= 0 && hover.x < image.w && hover.y < image.h;
  const hit = inside ? stack.find((l) => l.data.image.data[hover.y * image.w + hover.x] >>> 24 > 0) : undefined;
  const box = (b: ReturnType<typeof boundsOf>, strong: boolean) =>
    b && (
      <span
        className={cn("pointer-events-none absolute", strong ? "outline outline-1 outline-accent" : "outline outline-1 outline-dashed outline-accent/50")}
        style={{ left: b.x * zoom, top: b.y * zoom, width: b.w * zoom, height: b.h * zoom }}
      />
    );
  return (
    <>
      {box(boundsOf(image), !hit || hit.active)}
      {hit && !hit.active && box(boundsOf(hit.data.image), true)}
    </>
  );
}
