import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { curveAt, envFor, nodeFn, noisePoints, rleMap, unrleMap, type CurvePt, type Place, type SNode, type ZoneGraph } from "../engine/sockets";
import type { PixelImage, Zone } from "../engine/types";
import type { CompiledZone } from "../engine/compile";
import { sceneSockets } from "../runtime";
import { useStore } from "../store";
import { cn } from "../ui/primitives";
import { patchNode, spanAt, spanOf, type Target } from "./nodesUI";
import { GROUP_COLOR, rgbOf } from "./NodeMenus";

// ---------------------------------------------------------------------------
// What the previews measure against: the zone's art and compiled area
// ---------------------------------------------------------------------------

export interface Ctx {
  zone: Zone | null;
  img: PixelImage | null;
  compiled: CompiledZone | null;
  graph: ZoneGraph;
  target: Target;
  /** The loop moment at the playhead. */
  ph: number;
}
export const NodeCtx = createContext<Ctx>({ zone: null, img: null, compiled: null, graph: { nodes: [], plugs: {} }, target: { kind: "zone", id: 0 }, ph: 0 });
export const useCtx = () => useContext(NodeCtx);

/** Keeps the pointer's moves coming here while it drags (if the browser lets it). */
export function capture(el: Element | null, id: number) {
  try {
    el?.setPointerCapture(id);
  } catch {
    /* not a live pointer */
  }
}

// ---------------------------------------------------------------------------
// Small controls
// ---------------------------------------------------------------------------

/**
 * A number field as in Blender: drag it sideways to scrub (Shift for fine
 * steps), click it to type a value, Enter or leaving keeps it, Esc doesn't.
 * Arrow keys step it. `pct` shows and takes the value as a percentage.
 */
export function Scrub({ label, value, text, onChange, step = 0.05, min = -1e4, max = 1e4, pct, className }: {
  label: string; value: number; text?: string; onChange: (v: number) => void; step?: number; min?: number; max?: number; pct?: boolean; className?: string;
}) {
  // Typing: the text so far, what it opened with (left untouched, nothing changes) and the field's width (kept, so the box doesn't jump).
  const [edit, setEdit] = useState<{ draft: string; was: string; w: number } | null>(null);
  const drag = useRef<{ x0: number; x: number; v: number; moved: boolean } | null>(null);
  const field = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const scale = pct ? 100 : 1;
  // Dragged and stepped values land on the step; typed ones stay as typed, but whole-number settings take whole numbers.
  const set = (v: number, snap = true) => {
    const c = Math.min(max, Math.max(min, v));
    const out = Number(Math.min(max, snap ? Math.round((c - min) / step) * step + min : c).toFixed(4));
    if (out !== value) onChange(out);
  };
  const open = () => {
    const was = String(Number((value * scale).toFixed(3)));
    done.current = false;
    setEdit({ draft: was, was, w: field.current?.offsetWidth ?? 0 });
  };
  const close = (keep: boolean, refocus: boolean) => {
    if (!edit || done.current) return;
    done.current = true;
    const v = parseFloat(edit.draft);
    setEdit(null);
    if (keep && edit.draft !== edit.was && Number.isFinite(v)) set(step === 1 ? Math.round(v / scale) : v / scale, false);
    if (refocus) requestAnimationFrame(() => field.current?.focus());
  };
  const box = "nodrag nopan h-5 min-w-0 border bg-void px-1 text-right font-mono text-micro tabular-nums outline-none";
  if (edit) {
    return (
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        autoFocus
        onFocus={(e) => e.target.select()}
        value={edit.draft}
        onChange={(e) => setEdit({ ...edit, draft: e.target.value })}
        onBlur={() => close(true, false)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") close(true, true);
          if (e.key === "Escape") close(false, true);
        }}
        className={cn(box, "border-accent/70 text-fg", className)}
        style={{ width: Math.max(56, edit.w) }}
      />
    );
  }
  // A whole range fits in ~200px of drag; an open-ended one moves a step every 4px.
  const perPx = max - min <= 1000 ? (max - min) / 200 : step / 4;
  return (
    <div
      ref={field}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={text}
      className={cn(box, "cursor-ew-resize touch-none truncate border-edge-strong text-fg select-none hover:border-muted focus-visible:border-accent/70", className)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        drag.current = { x0: e.clientX, x: e.clientX, v: value, moved: false };
        capture(e.currentTarget, e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!(e.buttons & 1)) return void (drag.current = null);
        if (Math.abs(e.clientX - d.x0) > 3) d.moved = true;
        if (!d.moved) return;
        // Each move adds its own distance, so pressing Shift partway only slows what comes after.
        d.v = Math.min(max, Math.max(min, d.v + (e.clientX - d.x) * perPx * (e.shiftKey ? 0.1 : 1)));
        d.x = e.clientX;
        set(d.v);
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d && !d.moved) open();
      }}
      onPointerCancel={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onKeyDown={(e) => {
        const by = step * (e.shiftKey ? 10 : 1);
        if (e.key === "Enter" || e.key === " ") open();
        else if (e.key === "ArrowRight" || e.key === "ArrowUp") set(value + by);
        else if (e.key === "ArrowLeft" || e.key === "ArrowDown") set(value - by);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {text ?? (Number.isInteger(step) ? String(Math.round(value)) : String(Number(value.toFixed(3))))}
    </div>
  );
}

export function Num({ label, value, onChange, step = 0.05, min = -1e4, max = 1e4, title }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; title?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-1.5 text-micro text-muted" data-tip={title}>
      <span className="truncate">{label}</span>
      <Scrub label={label} value={value} onChange={onChange} step={step} min={min} max={max} className="w-14 shrink-0" />
    </div>
  );
}

export function Pick<T extends number | string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <label className="flex items-center justify-between gap-1.5 text-micro text-muted">
      <span className="shrink-0">{label}</span>
      <select
        aria-label={label}
        value={String(value)}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) onChange(o.value);
        }}
        className="nodrag h-5 min-w-0 max-w-[118px] border border-edge-strong bg-void px-1 text-micro text-fg outline-none focus:border-accent/70"
      >
        {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
      </select>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Previews
// ---------------------------------------------------------------------------

/** The node's value over one span (with the playhead), at the zone's middle. */
export function Spark({ node }: { node: SNode }) {
  // As wide as the node inside its border, so the plot fills it at any width.
  return <Plot id={node.id} width={plotWidth(node)} color={GROUP_COLOR[node.type]} />;
}
/** What node `id` gives over the loop, with a line at the playhead. */
export function Plot({ id, width, color }: { id: string; width: number; color: string }) {
  const { graph, zone, img, compiled, ph } = useCtx();
  // The scene's signals and frame count (Hold reads it), edited apart from this graph.
  const settings = useStore((s) => s.settings);
  const W = width, H = 40, pad = 4;
  // Drawn once per change, not per frame (only the playhead moves): a few
  // samples per screen pixel, so a 64-cycle wave doesn't fall between them.
  const plot = useMemo(() => {
    // As they are now, not as the stage's last frame left them.
    sceneSockets(settings);
    const k = nodeFn(graph, id);
    if (!k || !img) return null;
    const env = envFor(zone, img, compiled ?? null, spanOf(zone, graph, id));
    const mid: Place = compiled ? { x: (compiled.bbox.x0 + compiled.bbox.x1) / 2, y: (compiled.bbox.y0 + compiled.bbox.y1) / 2, r: 0.5, p: -1 } : { x: 0, y: 0, r: 0.5, p: -1 };
    const n = Math.max(64, Math.ceil(W * 3));
    const vals = Array.from({ length: n + 1 }, (_, i) => k.fn(i / n, mid, env));
    let lo = Infinity, hi = -Infinity;
    for (const v of vals) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
    if (hi - lo < 1e-9) (lo -= 0.5), (hi += 0.5);
    const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (H - 2 * pad);
    return { lo, hi, pts: vals.map((v, i) => `${((i / n) * W).toFixed(1)},${y(v).toFixed(1)}`).join(" ") };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, id, zone, img, compiled, settings, W]);
  if (!plot) return null;
  const { lo, hi, pts } = plot;
  const x = spanAt(ph, spanOf(zone, graph, id)) * W;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full border-y border-edge bg-void" style={{ height: H }} aria-hidden>
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} />
      <line x1={x} x2={x} y1={0} y2={H} stroke="var(--color-fg)" strokeOpacity={0.35} />
      <text x={3} y={11} className="fill-muted" fontSize={10}>{fmt(hi)}</text>
      <text x={3} y={H - 3} className="fill-muted" fontSize={10}>{fmt(lo)}</text>
    </svg>
  );
}
/** A Scene signal with none picked (or its signal removed): a blank plot that says so, not a flat line. */
export function NoSignal() {
  return <div className="flex h-10 items-center justify-center border-y border-edge bg-void text-micro text-faint">Pick a signal to see it</div>;
}
export const fmt = (v: number) => String(Number(v.toFixed(2)));
/** A preview's width: the node's, inside its 1px border. */
const plotWidth = (node: SNode) => (node.w ?? 200) - 2;

/** The node's value over the zone (brighter = higher), at the playhead. */
export function MapThumb({ node }: { node: SNode }) {
  const { graph, zone, img, compiled, ph } = useCtx();
  const ref = useRef<HTMLCanvasElement>(null);
  const [range, setRange] = useState<[number, number] | null>(null);
  // Redrawn as the playhead moves only when it changes over time.
  const unit = spanOf(zone, graph, node.id);
  // The scene's frames and signals, which a node may read (Hold, Scene signal).
  const settings = useStore((s) => s.settings);
  const moment = nodeFn(graph, node.id)?.time ? spanAt(ph, unit) : 0;
  useEffect(() => {
    const cv = ref.current;
    const k = nodeFn(graph, node.id);
    if (!cv || !k || !img || !compiled) return;
    const b = box(compiled.bbox, img);
    cv.width = b.w;
    cv.height = b.h;
    const env = envFor(zone, img, compiled, unit);
    const vals = new Float32Array(b.w * b.h);
    const pl: Place = { x: 0, y: 0, r: 0.5, p: 0 };
    const at = indexOf(img, compiled);
    let lo = Infinity, hi = -Infinity;
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
      const X = b.x + x, Y = b.y + y, p = Y * img.w + X;
      const i = at[p];
      pl.x = X; pl.y = Y; pl.p = p; pl.r = i >= 0 ? compiled.pieceRand[compiled.piece[i] * 3] ?? 0.5 : 0.5;
      const v = k.fn(moment, pl, env);
      vals[y * b.w + x] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const data = new ImageData(b.w, b.h);
    // Low a dark grey, high the node's colour; never black, so the zone's shape always shows. A flat map sits halfway.
    const span = hi - lo;
    const [cr, cg, cb] = rgbOf(GROUP_COLOR[node.type]);
    for (let q = 0; q < vals.length; q++) {
      const X = b.x + (q % b.w), Y = b.y + Math.floor(q / b.w);
      const inside = compiled.inZone[Y * img.w + X] === 1;
      const v = span > 1e-9 ? (vals[q] - lo) / span : 0.5;
      data.data[q * 4] = Math.round(44 + v * (cr - 44));
      data.data[q * 4 + 1] = Math.round(48 + v * (cg - 48));
      data.data[q * 4 + 2] = Math.round(47 + v * (cb - 47));
      data.data[q * 4 + 3] = inside ? 255 : 0;
    }
    ctx.putImageData(data, 0, 0);
    setRange((r) => (r && r[0] === lo && r[1] === hi ? r : [lo, hi]));
  }, [graph, node.id, node.type, img, compiled, zone, moment, unit, settings]);
  if (!compiled) return <div className="border-y border-edge bg-void px-2 py-2 text-micro text-muted">Paint the zone to see this</div>;
  return (
    <div className="relative flex h-[72px] items-center justify-center overflow-hidden border-y border-edge bg-void">
      <canvas ref={ref} className="pixelated max-h-full max-w-full" style={{ imageRendering: "pixelated", height: "100%" }} />
      {/* What dark grey and near white stand for here. */}
      {range && Number.isFinite(range[0]) && (
        <span className="absolute right-1 bottom-0.5 font-mono text-micro text-muted tabular-nums" data-tip="Each map is scaled to itself: dark grey is its lowest value across the zone, its colour the highest">
          {fmt(range[0]) === fmt(range[1]) ? fmt(range[0]) : `${fmt(range[0])}–${fmt(range[1])}`}
        </span>
      )}
    </div>
  );
}

/** The zone's box with a few pixels around it, inside the image. */
function box(b: { x0: number; y0: number; x1: number; y1: number }, img: PixelImage) {
  const pad = 2;
  const x = Math.max(0, b.x0 - pad), y = Math.max(0, b.y0 - pad);
  const w = Math.max(1, Math.min(img.w, b.x1 + pad + 1) - x), h = Math.max(1, Math.min(img.h, b.y1 + pad + 1) - y);
  return { x, y, w, h };
}

/** Image pixel → index in the zone's own pixel lists (-1 outside). */
const indexes = new WeakMap<object, Int32Array>();
function indexOf(img: PixelImage, c: CompiledZone) {
  const hit = indexes.get(c);
  if (hit && hit.length === img.w * img.h) return hit;
  const at = new Int32Array(img.w * img.h).fill(-1);
  for (let i = 0; i < c.px.length; i++) at[c.px[i]] = i;
  indexes.set(c, at);
  return at;
}

// ---------------------------------------------------------------------------
// Curve editor
// ---------------------------------------------------------------------------

export function CurveEdit({ node }: { node: SNode }) {
  const { target, ph, zone, graph } = useCtx();
  const head = spanAt(ph, spanOf(zone, graph, node.id));
  // Drawn at the node's own width, so a point sits where the pointer maps it (toPt) at any width.
  const W = plotWidth(node), H = 72, pad = 6;
  // Noise is a curve too: its points start out random (Reroll deals new ones).
  const pts = node.type === "noise" ? noisePoints(node) : node.pts?.length ? node.pts : [[0, 0.5] as CurvePt];
  const [live, setLive] = useState<CurvePt[] | null>(null);
  const shown = live ?? pts;
  const svg = useRef<SVGSVGElement>(null);
  const toPt = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    const t = Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, 1 - ((e.clientY - r.top) / r.height * H - pad) / (H - 2 * pad)));
    return [Number(t.toFixed(3)), Number(v.toFixed(3))];
  };
  const save = (list: CurvePt[]) => patchNode(target, node.id, { pts: [...list].sort((a, b) => a[0] - b[0]) }, `curve:${node.id}`);
  const smooth = node.smooth !== false;
  // The curve, sampled (periodic), drawn twice wide round the seam.
  const path = Array.from({ length: 97 }, (_, i) => {
    const t = i / 96;
    const v = curveAt([...shown].sort((a, b) => a[0] - b[0]), t, smooth);
    return `${(t * W).toFixed(1)},${(pad + (1 - v) * (H - 2 * pad)).toFixed(1)}`;
  }).join(" ");
  const drag = useRef<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  /** A point just added: selected (focused) once it's drawn, so Delete takes it out again. */
  const want = useRef<number | null>(null);
  useEffect(() => {
    if (want.current === null || !svg.current) return;
    const i = pts.findIndex((p) => p[0] === want.current);
    want.current = null;
    if (i >= 0) svg.current.querySelectorAll<SVGRectElement>("[data-pt]")[i]?.focus();
  }, [pts]);
  /** Arrow keys move the focused point (Shift: further), Delete takes it out. */
  const keyPoint = (e: React.KeyboardEvent, i: number) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] } as Record<string, [number, number]>)[e.key];
    if (d) {
      e.preventDefault();
      e.stopPropagation();
      const list = pts.slice();
      const [t, v, ease] = list[i];
      const to: CurvePt = [Number(Math.min(0.999, Math.max(0, t + d[0])).toFixed(3)), Number(Math.min(1, Math.max(0, v + d[1])).toFixed(3))];
      list[i] = ease !== undefined ? [to[0], to[1], ease] : to;
      save(list);
    } else if (e.key === "Insert" || e.key === "+") {
      // A new point halfway to the next one (round the seam), focused next.
      e.preventDefault();
      e.stopPropagation();
      const sorted = [...pts].sort((a, b) => a[0] - b[0]);
      const at = sorted.indexOf(pts[i]), next = sorted[(at + 1) % sorted.length];
      const t1 = next[0] > pts[i][0] ? next[0] : next[0] + 1;
      const t = ((pts[i][0] + t1) / 2) % 1, v = sorted.length > 1 ? (pts[i][1] + next[1]) / 2 : pts[i][1];
      save([...pts, [Number(Math.min(0.999, t).toFixed(3)), Number(v.toFixed(3))]]);
    } else if ((e.key === "Delete" || e.key === "Backspace") && pts.length > 1) {
      e.preventDefault();
      e.stopPropagation();
      save(pts.filter((_, j) => j !== i));
    }
  };
  return (
    <svg
      ref={svg}
      viewBox={`0 0 ${W} ${H}`}
      // Filling the element edge to edge, as toPt maps the pointer (its borders would otherwise shrink and centre it).
      preserveAspectRatio="none"
      className="nodrag nopan block w-full cursor-crosshair touch-none border-y border-edge bg-void"
      style={{ height: H }}
      role="group"
      aria-label="Curve: double-click to add a point; click a point to select it, then drag it, move it with the arrow keys or remove it with Delete (or double-click it)"
      onDoubleClick={(e) => {
        if ((e.target as Element).getAttribute("data-pt")) return;
        const pt = toPt(e);
        if (pts.some((p) => p[0] === pt[0])) return;
        // Selected once it's drawn, so Delete takes it out again.
        want.current = pt[0];
        save([...pts, pt]);
      }}
      onPointerMove={(e) => {
        if (drag.current === null) return;
        const list = (live ?? pts).slice();
        const was = list[drag.current], to = toPt(e);
        // A moved point keeps its ease.
        list[drag.current] = was[2] !== undefined ? [to[0], to[1], was[2]] : to;
        setLive(list);
      }}
      onPointerUp={() => {
        if (drag.current !== null && live) save(live);
        drag.current = null;
        setLive(null);
      }}
    >
      <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="var(--color-edge)" />
      <polyline points={path} fill="none" stroke={GROUP_COLOR[node.type]} strokeWidth={1.5} />
      <line x1={head * W} x2={head * W} y1={0} y2={H} stroke="var(--color-fg)" strokeOpacity={0.3} />
      {shown.map(([t, v], i) => {
        const x = t * W, y = pad + (1 - v) * (H - 2 * pad);
        return (
          <g key={i}>
            <rect x={x - 3} y={y - 3} width={6} height={6} fill={focus === i ? "var(--color-accent)" : "var(--color-fg)"} stroke="var(--color-void)" pointerEvents="none" />
            {/* Focused from the keyboard: a square ring round it, not only a colour. */}
            {focus === i && <rect x={x - 6} y={y - 6} width={12} height={12} fill="none" stroke="var(--color-accent)" strokeWidth={1.5} pointerEvents="none" />}
            {/* A larger, invisible target to grab; it also takes keyboard focus. */}
            <rect
              data-pt="1"
              x={x - 7}
              y={y - 7}
              width={14}
              height={14}
              fill="transparent"
              tabIndex={0}
              role="slider"
              aria-label={`Point ${i + 1} (drag or arrows move it, Insert adds one after it, Delete removes it)`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(v * 100)}
              aria-valuetext={`at ${Math.round(t * 100)}% of the span, ${Math.round(v * 100)}% high`}
              className="nodrag cursor-grab outline-none"
              onFocus={() => setFocus(i)}
              onBlur={() => setFocus(null)}
              onKeyDown={(e) => keyPoint(e, i)}
              onPointerDown={(e) => {
                e.stopPropagation();
                // Selected: Delete takes it out.
                e.currentTarget.focus();
                drag.current = i;
                capture(e.currentTarget.ownerSVGElement, e.pointerId);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (pts.length > 1) save(pts.filter((_, j) => j !== i));
              }}
            />
          </g>
        );
      })}
    </svg>
  );
}


// ---------------------------------------------------------------------------
// Painted map: paint straight onto the zone's art
// ---------------------------------------------------------------------------

export function MapPaint({ node }: { node: SNode }) {
  const { target, img, compiled } = useCtx();
  const ref = useRef<HTMLCanvasElement>(null);
  const data = useRef<Uint8Array | null>(null);
  const [level, setLevel] = useState(255);
  const [size, setSize] = useState(2);
  const painting = useRef(false);
  const n = img ? img.w * img.h : 0;
  if (img && (!data.current || data.current.length !== n)) data.current = (node.map ? unrleMap(node.map, n) : null) ?? new Uint8Array(n);
  // A saved map from elsewhere (undo) replaces what's shown.
  useEffect(() => {
    if (!img || painting.current) return;
    data.current = (node.map ? unrleMap(node.map, n) : null) ?? new Uint8Array(n);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.map, img]);
  const b = img ? box(compiled?.bbox ?? { x0: 0, y0: 0, x1: img.w - 1, y1: img.h - 1 }, img) : { x: 0, y: 0, w: 1, h: 1 };
  const draw = () => {
    const cv = ref.current, m = data.current;
    if (!cv || !m || !img) return;
    cv.width = b.w;
    cv.height = b.h;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const out = new ImageData(b.w, b.h);
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
      const p = (b.y + y) * img.w + b.x + x;
      const c = img.data[p];
      const a = (c >>> 24) / 255;
      const v = m[p] / 255;
      const q = (y * b.w + x) * 4;
      // The art, dimmed, with the map in amber over it.
      out.data[q] = Math.round((c & 255) * 0.35 * (1 - v) + 255 * v * 0.9);
      out.data[q + 1] = Math.round(((c >>> 8) & 255) * 0.35 * (1 - v) + 190 * v);
      out.data[q + 2] = Math.round(((c >>> 16) & 255) * 0.35 * (1 - v) + 60 * v);
      out.data[q + 3] = Math.round(255 * Math.max(a * 0.8, v, 0.15));
    }
    ctx.putImageData(out, 0, 0);
  };
  // Drawn when it opens and when the zone's box changes; painting draws as it goes.
  useEffect(() => draw(), [b.x, b.y, b.w, b.h, img]); // eslint-disable-line react-hooks/exhaustive-deps
  const last = useRef<[number, number] | null>(null);
  const paintAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = ref.current, m = data.current;
    if (!cv || !m || !img) return;
    const r = cv.getBoundingClientRect();
    const px = b.x + Math.floor(((e.clientX - r.left) / r.width) * b.w);
    const py = b.y + Math.floor(((e.clientY - r.top) / r.height) * b.h);
    const v = e.buttons === 2 || e.altKey ? 0 : level;
    const rad = size - 1;
    const stamp = (cx: number, cy: number) => {
      for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        if ((x - cx) ** 2 + (y - cy) ** 2 > rad * rad + rad) continue;
        m[y * img.w + x] = v;
      }
    };
    // Along the line from the last point, so a quick stroke has no gaps.
    const [lx, ly] = last.current ?? [px, py];
    const steps = Math.max(1, Math.abs(px - lx), Math.abs(py - ly));
    for (let k = 0; k <= steps; k++) stamp(Math.round(lx + ((px - lx) * k) / steps), Math.round(ly + ((py - ly) * k) / steps));
    last.current = [px, py];
    draw();
  };
  const save = () => {
    if (data.current) patchNode(target, node.id, { map: rleMap(data.current) }, `map:${node.id}:${Date.now()}`);
  };
  if (!img) return null;
  return (
    <div className="nodrag nopan border-y border-edge bg-black">
      <canvas
        ref={ref}
        className="block w-full cursor-crosshair touch-none"
        style={{ imageRendering: "pixelated", aspectRatio: `${b.w} / ${b.h}`, maxHeight: 160, objectFit: "contain" }}
        aria-label="Paint the map: drag to paint, right-click or Alt to erase"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          capture(e.target as Element, e.pointerId);
          painting.current = true;
          last.current = null;
          paintAt(e);
        }}
        onPointerMove={(e) => painting.current && paintAt(e)}
        onPointerUp={() => {
          if (!painting.current) return;
          painting.current = false;
          save();
        }}
      />
      {/* Two rows, so it fits the narrowest node. */}
      <div className="flex flex-col gap-1 px-1.5 py-1 text-micro text-muted">
        <div className="flex gap-1">
          {[255, 128, 0].map((v) => (
            <button key={v} type="button" onClick={() => setLevel(v)} className={cn("h-5 min-w-0 flex-1 border px-1", level === v ? "border-accent/60 text-accent" : "border-edge text-muted hover:text-fg")}>
              {v === 255 ? "Full" : v === 128 ? "Half" : "Erase"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {[1, 2, 4].map((s) => (
            <button key={s} type="button" data-tip={`Brush ${s} px`} onClick={() => setSize(s)} className={cn("h-5 w-5 shrink-0 border", size === s ? "border-accent/60 text-accent" : "border-edge text-muted hover:text-fg")}>{s}</button>
          ))}
          <span className="flex-1" />
          <button type="button" onClick={() => { data.current?.fill(0); draw(); save(); }} className="h-5 shrink-0 border border-edge px-1.5 hover:text-fg">Clear</button>
        </div>
      </div>
    </div>
  );
}
