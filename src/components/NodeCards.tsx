import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { BaseEdge, EdgeLabelRenderer, Handle, Position, getBezierPath, useStore as useFlowStore, useUpdateNodeInternals, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import { getBehaviour, param, paramVisible, type ParamDef } from "../engine/behaviours";
import { isKeyed } from "../engine/keys";
import { NODE_LABEL, SPATIAL, envFor, nodeFn, signalReaches, socketOf, zoneCycles, type NodeType, type Place, type SNode, type SocketDef } from "../engine/sockets";
import type { Zone } from "../engine/types";
import { SPEED_REF } from "../engine/util";
import { useStore } from "../store";
import { cn } from "../ui/primitives";
import type { GraphFrame } from "../engine/sockets";
import { ChevronIcon, CloseIcon, DiceIcon, EyeIcon, EyeOffIcon, PlusIcon, UnfoldIcon } from "../ui/icons";
import { formatValue } from "./Inspector";
import { BOX, PORT_LABEL, addSignal, betweenOf, betweenPatch, disconnect, patchFrame, patchNode, portsOf, removeNodes, socketSpan, spanAt, spanOf, titleOf, toggleFold, unfoldInto, useNodesUI } from "./nodesUI";
import { type Ctx, useCtx, capture, Num, Scrub, Pick, Spark, Plot, NoSignal, fmt, MapThumb, CurveEdit, MapPaint } from "./NodeParts";
import { GROUP_COLOR } from "./NodeMenus";

const ROW = 24;
const HEAD = 34;
/**
 * Any output plugs into any socket, so sockets and wires wear one neutral
 * colour: hollow while empty, filled once wired. The accent marks only
 * what's selected.
 */
export const WIRE = "var(--color-muted)";
export const HOT = "var(--color-accent)";
// Each has a larger, invisible target that keeps its screen size as the graph zooms (styles.css).
const SOCKET = "!size-2.5 !rounded-none !border-2 hover:!border-accent";
const socketClass = (wired: boolean) => cn(SOCKET, wired ? "!border-soft !bg-soft" : "!border-muted !bg-panel");

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const FORMS = [
  { value: 0, label: "Sine" }, { value: 1, label: "Triangle" }, { value: 2, label: "Square" }, { value: 3, label: "Saw" }, { value: 4, label: "Blip" },
];

function Fields({ node }: { node: SNode }) {
  const { target, zone, graph } = useCtx();
  // What its span is where it plays: a swing (Swing, Motion, Pulse…) or the loop.
  const per = spanOf(zone, graph, node.id) < 1 ? "one cycle of the motion" : "the loop";
  const signals = useStore((s) => s.settings.signals);
  const set = (patch: Partial<SNode>) => patchNode(target, node.id, patch);
  const range = (
    <>
      <Num label="Low" value={node.lo ?? 0} onChange={(lo) => set({ lo })} title="What 0 of this node becomes" />
      <Num label="High" value={node.hi ?? 1} onChange={(hi) => set({ hi })} title="What 1 of this node becomes" />
    </>
  );
  const between = (
    <Pick
      label="Between points"
      value={betweenOf(node)}
      options={[...(betweenOf(node) === 2 ? [{ value: 2, label: "Per point" }] : []), { value: 1, label: "Eased" }, { value: 0, label: "Straight" }]}
      onChange={(v) => {
        const patch = betweenPatch(node, v);
        if (patch) set(patch);
      }}
    />
  );
  const vary = <Num label="Out of step" value={node.vary ?? 0} min={0} max={1} onChange={(vary) => set({ vary })} title={`Each piece runs this much of ${per} out of step, at random`} />;
  const reroll = (
    <button type="button" data-tip="Reroll" onClick={() => set({ seed: (Math.random() * 1e6) | 0, pts: undefined })} className="nodrag flex h-5 items-center gap-1 border border-edge px-1.5 text-micro text-muted hover:text-fg">
      <DiceIcon size={10} /> Reroll
    </button>
  );
  switch (node.type) {
    case "value":
      return <Num label="Value" value={node.v ?? 0} onChange={(v) => set({ v })} />;
    case "curve":
      return <>{between}{range}{vary}</>;
    case "wave":
      return (
        <>
          <Pick label="Shape" value={node.form ?? 0} options={FORMS} onChange={(form) => set({ form })} />
          <Num label="Cycles" value={node.cycles ?? 1} step={1} min={1} max={64} onChange={(cycles) => set({ cycles })} />
          <Num label="Phase" value={node.phase ?? 0} min={0} max={1} onChange={(phase) => set({ phase })} />
          {range}
          {vary}
        </>
      );
    case "noise":
      return (
        <>
          <Num label="Changes" value={node.pts?.length ?? node.cycles ?? 4} step={1} min={1} max={64} onChange={(cycles) => set({ cycles, pts: undefined })} title={`How many random points over ${per} (new ones replace any you moved)`} />
          {between}
          {range}
          {vary}
          {reroll}
        </>
      );
    case "random":
      return <>{range}{reroll}</>;
    case "gradient":
      return <><Num label="Toward °" value={node.angle ?? 0} step={15} min={-360} max={360} onChange={(angle) => set({ angle })} title="It rises toward this direction: 0 right, 90 up" />{range}</>;
    case "radial":
      return (
        <>
          <Num label="Centre x" value={node.cx ?? 0.5} min={0} max={1} onChange={(cx) => set({ cx })} />
          <Num label="Centre y" value={node.cy ?? 0.5} min={0} max={1} onChange={(cy) => set({ cy })} />
          {range}
        </>
      );
    case "bright": case "edge": case "map":
      return range;
    case "signal":
      return (
        <>
          <Pick
            label="Signal"
            value={node.signal ?? ""}
            options={[
              { value: "", label: "Pick one" },
              // A signal that was removed from the scene: said so, until another is picked.
              ...(node.signal && !signals?.some((s) => s.id === node.signal) ? [{ value: node.signal, label: "Missing signal" }] : []),
              // In a signal's own nodes, not itself or one that reads it (that would loop).
              ...(signals ?? []).filter((s) => target.kind !== "signal" || !signalReaches(signals, s.id, target.id)).map((s) => ({ value: s.id, label: s.name })),
              { value: "+", label: "New signal…" },
            ]}
            onChange={(v) => {
              if (v === "+") set({ signal: addSignal().id });
              else set({ signal: v || undefined });
            }}
          />
          {node.signal && (
            <button
              type="button"
              className="nodrag text-left text-micro text-accent hover:underline"
              onClick={() => useNodesUI.setState({ scene: true, signal: node.signal!, selected: null })}
            >
              Edit the signal →
            </button>
          )}
        </>
      );
    case "mix":
      // Wired, the Mix port decides; the number would do nothing.
      if (node.in?.f) return null;
      return <Num label="Mix" value={node.amount ?? 0.5} min={0} max={1} onChange={(amount) => set({ amount })} title="How much of B, when nothing is wired into Mix" />;
    case "remap":
      return <>{range}</>;
    case "steps":
      return <Num label="Levels" value={node.n ?? 4} step={1} min={1} max={64} onChange={(n) => set({ n })} />;
    case "delay":
      return <Num label="By" value={node.amount ?? 0.25} min={-1} max={1} onChange={(amount) => set({ amount })} title={`How far back (share of ${per}); times what's wired into By`} />;
    case "hold":
      return <Num label="Frames" value={node.n ?? 2} step={1} min={1} max={64} onChange={(n) => set({ n })} title="Each drawing stays this many frames: 2 is on twos" />;
    case "ease":
      return (
        <>
          <Num label="Strength" value={node.amount ?? 1} min={0} max={1} onChange={(amount) => set({ amount })} />
          <Pick label="Each" value={node.per ?? 0} options={[{ value: 0, label: "Loop" }, { value: 1, label: zone ? `Cycle (${zoneCycles(zone)}×)` : "Cycle" }]} onChange={(per) => set({ per })} />
        </>
      );
    case "pause":
      return (
        <>
          <Num label="At" value={node.at ?? 0} min={0} max={1} onChange={(at) => set({ at })} title={`Where in ${per} it stops`} />
          <Num label="For" value={node.len ?? 0.25} min={0} max={0.95} onChange={(len) => set({ len })} title={`How long it stays still (share of ${per})`} />
        </>
      );
    default:
      return null;
  }
}

type SrcData = { node: SNode };

/**
 * What a node gives at the playhead: one number, or (when it differs across
 * the zone) its lowest to highest there. Null when it gives nothing.
 */
function liveValue(c: Ctx, id: string, socket?: string): string | null {
  const k = nodeFn(c.graph, id);
  if (!k || !c.img) return null;
  // Read at a socket, at that socket's pace (a node may feed a swing and the loop both);
  // Timing reads each place once, at the start of the loop.
  const span = socket ? socketSpan(c.zone, socket) : spanOf(c.zone, c.graph, id);
  const env = envFor(c.zone, c.img, c.compiled, span);
  const once = !!socket && !!c.zone && socketOf(c.zone.behaviour, socket)?.domain === "space";
  const t = once ? 0 : spanAt(c.ph, span);
  const cz = c.compiled;
  if (!k.space || !cz) {
    const mid: Place = cz ? { x: (cz.bbox.x0 + cz.bbox.x1) / 2, y: (cz.bbox.y0 + cz.bbox.y1) / 2, r: 0.5, p: -1 } : { x: 0, y: 0, r: 0.5, p: -1 };
    const v = k.fn(t, mid, env);
    return Number.isFinite(v) ? fmt(v) : null;
  }
  // Across the zone: a few thousand of its pixels are enough to find the range.
  const step = Math.max(1, Math.ceil(cz.px.length / 3000));
  let lo = Infinity, hi = -Infinity;
  const pl: Place = { x: 0, y: 0, r: 0.5, p: 0 };
  for (let i = 0; i < cz.px.length; i += step) {
    const p = cz.px[i];
    pl.x = p % c.img.w;
    pl.y = (p / c.img.w) | 0;
    pl.p = p;
    pl.r = cz.pieceRand[cz.piece[i] * 3] ?? 0.5;
    const v = k.fn(t, pl, env);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo)) return null;
  return fmt(lo) === fmt(hi) ? fmt(lo) : `${fmt(lo)} to ${fmt(hi)}`;
}

/** A small square button in a node's title bar. */
function HeadButton({ label, onClick, active, reveal, faint, children, danger, className }: {
  label: string; onClick: () => void; active?: boolean; reveal?: boolean; faint?: boolean; danger?: boolean; children: ReactNode; className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      data-tip={label}
      onClick={(e) => (e.stopPropagation(), onClick())}
      className={cn(
        "nodrag relative flex size-5 shrink-0 items-center justify-center before:absolute before:-inset-0.5 before:content-['']",
        active ? "text-accent" : "text-muted",
        danger ? "hover:text-danger" : "hover:text-fg",
        // Out of the way until the node is pointed at, picked or reached by keyboard
        // (faint: always there to be found, brighter then).
        reveal && !active && (faint ? "opacity-45" : "opacity-0") + " group-hover/node:opacity-100 group-[.picked]/node:opacity-100 focus-visible:opacity-100",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** A node: a Reroute is a dot, anything else a card. */
const SourceNode = memo(function SourceNode(props: NodeProps<Node<SrcData>>) {
  return props.data.node.type === "reroute" ? <RerouteNode {...props} /> : <CardNode {...props} />;
});

/** A bend in a wire: one input, one output, nothing else (Blender's reroute). */
function RerouteNode({ data, selected }: NodeProps<Node<SrcData>>) {
  const { node } = data;
  const { graph } = useCtx();
  const used = Object.values(graph.plugs).includes(node.id) || graph.nodes.some((n) => Object.values(n.in ?? {}).includes(node.id));
  return (
    // Its middle drags it; its ends take and give wires (small targets, so the middle stays free).
    <div className={cn("reroute relative h-3.5 w-6 border-2 bg-panel", selected ? "border-accent" : "border-soft")} data-tip="Reroute: a bend to route a wire by (drag its middle to move it)">
      <Handle type="target" position={Position.Left} id="in" style={{ top: 5, left: -3 }} className={socketClass(!!node.in?.in)} aria-label="Reroute input" />
      <Handle type="source" position={Position.Right} id="out" style={{ top: 5, right: -3 }} className={socketClass(used)} aria-label="Reroute output" />
    </div>
  );
}

/** Drag the right edge to make a node wider or narrower (saved). */
function WidthGrip({ id, width, live, setLive }: { id: string; width: number; live: number | null; setLive: (w: number | null) => void }) {
  const { target } = useCtx();
  const zoom = useFlowStore((st) => st.transform[2]);
  const drag = useRef<{ x: number; w: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Node width: drag, or arrow keys"
      aria-valuenow={Math.round(live ?? width)}
      aria-valuemin={160}
      aria-valuemax={420}
      tabIndex={0}
      data-tip="Drag to resize"
      // Below the title bar, clear of the output socket; a thin line lights up as on the app's other edges.
      className="group/grip nodrag nopan absolute top-8 -right-1 bottom-0 z-10 w-2 cursor-ew-resize outline-none"
      onPointerDown={(e) => {
        e.stopPropagation();
        drag.current = { x: e.clientX, w: width };
        capture(e.currentTarget, e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setLive(Math.round(Math.min(420, Math.max(160, d.w + (e.clientX - d.x) / zoom))));
      }}
      onPointerUp={() => {
        if (drag.current && live !== null && live !== width) patchNode(target, id, { w: live === 200 ? undefined : live }, `width:${id}`);
        drag.current = null;
        setLive(null);
      }}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" ? 20 : e.key === "ArrowLeft" ? -20 : 0;
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        const w = Math.min(420, Math.max(160, width + d));
        patchNode(target, id, { w: w === 200 ? undefined : w }, `width:${id}`);
      }}
    >
      <span className={cn("absolute inset-y-0 left-[3px] w-0.5 bg-accent transition-opacity group-hover/grip:opacity-60 group-focus-visible/grip:opacity-100", live !== null ? "opacity-100" : "opacity-0")} />
    </div>
  );
}

const CardNode = memo(function CardNode({ data, selected }: NodeProps<Node<SrcData>>) {
  const { node } = data;
  const { target, graph } = useCtx();
  const signals = useStore((s) => (node.type === "signal" ? s.settings.signals : undefined));
  const viewing = useNodesUI((u) => u.view?.node === node.id);
  // The one picked last (Blender's active node): a brighter outline than the rest of the selection.
  const active = useNodesUI((u) => u.selected === node.id);
  const k = nodeFn(graph, node.id);
  const ports = portsOf(node);
  const spatialOnly = !!k && k.space && !k.time;
  const wired = (p: string) => !!node.in?.[p as keyof NonNullable<SNode["in"]>];
  const used = Object.values(graph.plugs).includes(node.id) || graph.nodes.some((n) => Object.values(n.in ?? {}).includes(node.id));
  const folded = !!node.fold;
  const color = GROUP_COLOR[node.type];
  const [liveW, setLiveW] = useState<number | null>(null);
  const width = liveW ?? node.w ?? 200;
  return (
    <div
      className={cn(
        "group/node relative border bg-panel text-left shadow-float",
        selected ? (active ? "picked border-accent outline outline-1 outline-accent/50" : "picked border-accent/55") : "border-edge-strong hover:border-faint",
      )}
      style={{ width }}
    >
      {/* Its kind's colour fills the title bar faintly, with a line along the top; the outline is left for selection. */}
      <div className="flex h-7 items-center gap-0.5 pr-1 pl-1 text-mini" style={{ background: `color-mix(in srgb, ${color} 15%, var(--color-panel))`, boxShadow: `inset 0 2px 0 ${color}` }}>
        <HeadButton
          label={folded ? "Open the node (H)" : "Fold the node (H)"}
          onClick={() => toggleFold(target, [node.id])}
        >
          <span className={cn("flex transition-transform", folded && "-rotate-90")}><ChevronIcon size={9} /></span>
        </HeadButton>
        <span className={cn("min-w-0 flex-1 truncate", node.mute ? "text-muted line-through decoration-faint" : "text-fg")} data-tip={node.name && node.name !== NODE_LABEL[node.type] ? NODE_LABEL[node.type] : undefined}>
          {titleOf(node)}
        </span>
        {node.mute && <span className="shrink-0 px-1 text-micro text-muted">Muted</span>}
        {target.kind === "zone" && (
          <HeadButton
            label={viewing ? "Viewing on the canvas: stop (V)" : "View on the canvas (V)"}
            active={viewing}
            reveal
            faint
            // Viewed: the eye stays lit in white, apart from the selection's mint.
            className={viewing ? "bg-fg !text-void" : undefined}
            onClick={() => useNodesUI.setState({ view: viewing ? null : { zone: target.id, node: node.id } })}
          >
            <EyeIcon size={10} />
          </HeadButton>
        )}
        <HeadButton label={`Remove ${titleOf(node)} (Delete)`} reveal danger onClick={() => removeNodes(target, [node.id])}>
          <CloseIcon size={9} />
        </HeadButton>
        <Handle type="source" position={Position.Right} id="out" style={{ top: 14 }} className={socketClass(used)} aria-label={`${titleOf(node)} output`} />
      </div>
      <div>
        {/* Muted, only the preview dims: the settings stay readable and editable. */}
        {!folded && (
          <div className={cn(node.mute && "opacity-40")}>
            {node.type === "curve" || node.type === "noise" ? <CurveEdit node={node} /> : node.type === "map" ? <MapPaint node={node} /> : spatialOnly || SPATIAL.has(node.type) ? <MapThumb node={node} /> : node.type === "signal" && !signals?.some((s) => s.id === node.signal) ? <NoSignal /> : <Spark node={node} />}
          </div>
        )}
        {ports.length > 0 && (
          <div className={cn("flex flex-col", folded ? "pb-1" : "pt-1")}>
            {ports.map((p) => (
              <div key={p} className="relative flex h-5 items-center pl-3 text-micro text-muted">
                <Handle type="target" position={Position.Left} id={p} style={{ top: 10, left: -1 }} className={socketClass(wired(p))} aria-label={`${titleOf(node)} ${PORT_LABEL[p]} input`} />
                {PORT_LABEL[p]}
                {wired(p) ? (
                  <button
                    type="button"
                    aria-label={`Unplug ${PORT_LABEL[p]}`}
                    data-tip="Unplug"
                    onClick={() => disconnect(target, node.id, p)}
                    className="nodrag relative mr-1.5 ml-auto flex size-4 items-center justify-center text-muted opacity-80 before:absolute before:-inset-1 before:content-[''] hover:text-danger hover:opacity-100"
                  >
                    <CloseIcon size={8} />
                  </button>
                ) : (
                  // What it reads with nothing wired in, at the far end so "B" and "1" don't run together.
                  <span className="mr-2 ml-auto font-mono text-faint tabular-nums">{p === "in" && TIME_DEFAULT.has(node.type) ? "time" : p === "f" ? "" : p === "by" ? "1" : node.type === "mul" ? "1" : "0"}</span>
                )}
              </div>
            ))}
          </div>
        )}
        {!folded && (
          <div className="flex flex-col gap-1 px-2 py-1.5">
            <Fields node={node} />
          </div>
        )}
      </div>
      <WidthGrip id={node.id} width={node.w ?? 200} live={liveW} setLive={setLiveW} />
    </div>
  );
});
const TIME_DEFAULT = new Set<NodeType>(["delay", "hold", "ease", "pause"]);

// ---------------------------------------------------------------------------
// The zone's own box (or the signal's output)
// ---------------------------------------------------------------------------

interface Row {
  id: string;
  label: string;
  kind: string;
  text: string;
  hint: string;
  plugged: boolean;
  /** Its built-in can be unfolded into a node. */
  unfold: boolean;
  /** The setting it edits in place, with nothing plugged in. */
  edit?: ParamDef;
  /** A setting that can't take a node (Speed, ones that re-split the zone): edited here, with no socket. */
  bare?: boolean;
}
export type BoxData = {
  title: string; sub: string; icon?: ReactNode;
  /** The mode's key settings, then what's plugged in (a scene signal: its output). */
  rows: Row[];
  /** The zone's other settings, folded away by default. */
  more?: { open: boolean; rows: Row[] };
  /** Opens the input picker under the element clicked (the editor sets it). */
  onAddInput?: (el: HTMLElement) => void;
  /** Listing only what's plugged in (some rows hidden). */
  only?: { on: boolean; hidden: number };
  /** Every socket the box offers, shown or not (for Plug into… and Add input). */
  all?: { id: string; label: string; kind: SocketDef["kind"]; hint: string }[];
  /** A scene signal's box: what it gives over the loop, under its title. */
  plot?: boolean;
};
/** The signal box's width: fixed, so its plot is drawn at the size it shows. */
const PLOT_BOX = 230;

const BoxNode = memo(function BoxNode({ data }: NodeProps<Node<BoxData>>) {
  const ctx = useCtx();
  const { target, zone, graph } = ctx;
  const updateHandles = useUpdateNodeInternals();
  const handleRows = JSON.stringify([data.rows.map((r) => r.bare ? null : r.id), data.more?.open ? data.more.rows.map((r) => r.bare ? null : r.id) : []]);
  useLayoutEffect(() => updateHandles(BOX), [updateHandles, handleRows]);
  // The row pointed at shows its live value in place of the node's name.
  const [hover, setHover] = useState<string | null>(null);
  const row = (r: Row) => {
    const live = hover === r.id && r.plugged && graph.plugs[r.id] ? liveValue(ctx, graph.plugs[r.id], r.id) : null;
    const def = zone && getBehaviour(zone.behaviour);
    return (
      <div
        key={r.id}
        className="group relative flex items-center gap-1.5 border-t border-edge/60 pr-1.5 pl-3 text-micro"
        style={{ height: ROW }}
        data-tip={r.hint}
        onPointerEnter={() => setHover(r.id)}
        onPointerLeave={() => setHover((h) => (h === r.id ? null : h))}
      >
        {!r.bare && (
          <Handle
            type="target"
            position={Position.Left}
            id={r.id}
            style={{ top: ROW / 2, left: -1 }}
            className={socketClass(r.plugged)}
            aria-label={`${r.label} socket`}
          />
        )}
        <span className={cn("min-w-0 flex-1 truncate", r.plugged ? "text-fg" : "text-soft")}>{r.label}</span>
        {/* Pointed at, the live value shows beside the node's name (which stays). */}
        {live !== null && <span className="ml-2 shrink-0 font-mono text-micro text-soft tabular-nums">{live}</span>}
        {r.edit && !r.plugged && zone && def ? (
          r.edit.kind === "select" ? (
            <select
              aria-label={r.label}
              value={String(param(zone.params, def, r.edit.id))}
              onChange={(e) => useStore.getState().setParam(zone.id, r.edit!.id, Number(e.target.value))}
              className="nodrag ml-2 h-5 min-w-0 max-w-[140px] shrink border border-edge-strong bg-void px-1 text-micro text-fg outline-none focus:border-accent/70"
            >
              {r.edit.options!.filter((o) => !o.showIf || paramVisible({ ...r.edit!, showIf: o.showIf }, zone.params, def)).map((o) => (
                <option key={o.value} value={String(o.value)}>{o.label}</option>
              ))}
            </select>
          ) : (
            <Scrub
              label={r.label}
              value={param(zone.params, def, r.edit.id)}
              text={r.text}
              min={r.edit.min}
              max={r.edit.max}
              step={r.edit.step}
              pct={r.edit.format === "pct"}
              onChange={(v) => useStore.getState().setParam(zone.id, r.edit!.id, v)}
              className="ml-2 max-w-[140px] shrink"
            />
          )
        ) : (
          <span className={cn("ml-2 min-w-0 shrink truncate text-right", r.plugged ? "text-fg" : "text-muted")}>{r.text}</span>
        )}
        {r.plugged ? (
          <button
            type="button"
            aria-label={`Unplug ${r.label}`}
            data-tip="Unplug: back to the built-in"
            onClick={() => disconnect(target, BOX, r.id)}
            className="nodrag relative flex size-4 shrink-0 items-center justify-center text-muted opacity-80 before:absolute before:-inset-1 before:content-[''] hover:text-danger hover:opacity-100"
          >
            <CloseIcon size={8} />
          </button>
        ) : r.unfold && zone ? (
          <button
            type="button"
            aria-label={`Edit ${r.label} as a node`}
            data-tip="Take the built-in out into a node you can edit"
            onClick={() => unfoldInto(zone, r.id)}
            className="nodrag relative flex size-4 shrink-0 items-center justify-center text-muted opacity-0 before:absolute [@media(hover:none)]:opacity-60 before:-inset-1 before:content-[''] group-hover:opacity-100 hover:text-accent focus-visible:opacity-100"
          >
            <UnfoldIcon size={9} />
          </button>
        ) : (
          <span className="size-4 shrink-0" />
        )}
      </div>
    );
  };
  const foot = "nodrag flex w-full items-center gap-1.5 border-t border-edge/60 px-3 text-left text-micro text-muted hover:text-fg";
  return (
    // As wide as its longest row (within reason), so names aren't cut short.
    // The graph's anchor, the mode: in the app's own mint (title bar, outline, icon), so it reads apart
    // from the nodes. The box can't be selected, so the mint never means "selected" here.
    <div
      className={cn("border bg-panel text-left shadow-float", !data.plot && "w-max min-w-[230px] max-w-[320px]")}
      style={{ width: data.plot ? PLOT_BOX : undefined, borderColor: "color-mix(in srgb, var(--color-accent) 55%, var(--color-edge-strong))", boxShadow: "inset 0 2px 0 var(--color-accent), var(--shadow-float)" }}
    >
      <div
        className="flex items-center gap-1.5 pr-1 pl-2.5 text-mini"
        style={{ height: HEAD, background: "color-mix(in srgb, var(--color-accent) 16%, var(--color-elevated))" }}
      >
        {data.icon && <span className="shrink-0 text-accent">{data.icon}</span>}
        <span className="min-w-0 flex-1 truncate text-fg">{data.title}</span>
        {data.sub.toLowerCase() !== data.title.toLowerCase() && <span className="min-w-0 shrink truncate text-micro text-muted">{data.sub}</span>}
        {data.only && (
          <HeadButton
            label={data.only.on ? `Show everything (${data.only.hidden} hidden)` : "Show only what's plugged in"}
            active={data.only.on}
            onClick={() => useNodesUI.setState((u) => ({ pluggedOnly: !u.pluggedOnly }))}
          >
            {data.only.on ? <EyeOffIcon size={10} /> : <EyeIcon size={10} />}
          </HeadButton>
        )}
      </div>
      {/* Big and small at a glance: the signal every zone using it reads, with the playhead. */}
      {data.plot && graph.plugs.out && <Plot id={graph.plugs.out} width={PLOT_BOX - 2} color="var(--color-accent)" />}
      {data.rows.map(row)}
      {data.onAddInput && (
        <button
          type="button"
          data-tip="Plug something into this zone: its motion's timing, reach, clock, or any setting (or drop a wire on the box)"
          onClick={(e) => data.onAddInput!(e.currentTarget)}
          className={foot}
          style={{ height: ROW }}
        >
          <PlusIcon size={8} /> Add input…
        </button>
      )}
      {data.more && data.more.rows.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => useNodesUI.setState((u) => ({ settings: !u.settings }))}
            aria-expanded={data.more.open}
            className={foot}
            style={{ height: ROW }}
          >
            <span className={cn("flex transition-transform", !data.more.open && "-rotate-90")}><ChevronIcon size={8} /></span>
            More settings ({data.more.rows.length})
          </button>
          {data.more.open && data.more.rows.map(row)}
        </>
      )}
    </div>
  );
});

type FrameData = { frame: GraphFrame };

/**
 * A frame: a labelled box behind nodes, to group them (Blender's Ctrl J).
 * Dragging it moves the nodes inside; double-click its label to rename it;
 * its corner resizes it.
 */
const FrameNode = memo(function FrameNode({ data, selected }: NodeProps<Node<FrameData>>) {
  const { frame } = data;
  const { target } = useCtx();
  const zoom = useFlowStore((st) => st.transform[2]);
  const [editing, setEditing] = useState(false);
  const [live, setLive] = useState<{ w: number; h: number } | null>(null);
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const size = live ?? frame;
  return (
    <div
      className={cn("relative border bg-raised/25", selected ? "border-accent/70" : "border-edge-strong")}
      style={{ width: size.w, height: size.h }}
    >
      <div className="flex h-7 items-center px-2 text-mini text-soft" onDoubleClick={(e) => (e.stopPropagation(), setEditing(true))}>
        {editing ? (
          <input
            autoFocus
            aria-label="Frame label"
            defaultValue={frame.label}
            className="nodrag h-5 w-full border border-edge-strong bg-void px-1 text-mini text-fg outline-none focus:border-accent/70"
            onBlur={(e) => {
              setEditing(false);
              const label = e.target.value.slice(0, 60);
              if (label !== frame.label) patchFrame(target, frame.id, { label });
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setEditing(false);
            }}
          />
        ) : (
          <span className="truncate" data-tip="Double-click to rename">{frame.label || "Frame"}</span>
        )}
      </div>
      <div
        role="separator"
        aria-label="Resize the frame"
        data-tip="Drag to resize"
        className="nodrag nopan absolute right-0 bottom-0 size-3 cursor-nwse-resize border-r-2 border-b-2 border-faint hover:border-accent"
        onPointerDown={(e) => {
          e.stopPropagation();
          drag.current = { x: e.clientX, y: e.clientY, w: frame.w, h: frame.h };
          capture(e.currentTarget, e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) setLive({ w: Math.round(Math.max(120, d.w + (e.clientX - d.x) / zoom)), h: Math.round(Math.max(80, d.h + (e.clientY - d.y) / zoom)) });
        }}
        onPointerUp={() => {
          if (drag.current && live) patchFrame(target, frame.id, live, `frame-size:${frame.id}`);
          drag.current = null;
          setLive(null);
        }}
      />
    </div>
  );
});

export const nodeTypes = { box: BoxNode, src: SourceNode, frame: FrameNode };

export type WireData = { label: string; onCut: () => void; from: string; hover: boolean; /** Into the box: the socket it plays. */ socket?: string };

/**
 * A wire. Pointed at, it shows the value running through it at the
 * playhead; selected, it also carries a small × to unplug it.
 */
const Wire = memo(function Wire({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, selected, data }: EdgeProps<Edge<WireData>>) {
  const [path, x, y] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  return (
    <>
      <BaseEdge id={id} path={path} style={style} interactionWidth={14} />
      {data && (data.hover || selected) && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-auto absolute flex items-center gap-1"
            // Above the nodes, so a wire's value isn't hidden under a node it passes.
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, zIndex: 1001 }}
          >
            <WireValue from={data.from} socket={data.socket} />
            {selected && (
              <button
                type="button"
                aria-label={data.label}
                data-tip={`${data.label} (Delete)`}
                onClick={data.onCut}
                className="flex size-5 items-center justify-center border border-accent/60 bg-void text-accent hover:border-danger hover:text-danger"
              >
                <CloseIcon size={8} />
              </button>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
export const edgeTypes = { wire: Wire };

/** The value a wire carries at the playhead (only the wire pointed at or selected follows playback). */
function WireValue({ from, socket }: { from: string; socket?: string }) {
  const value = liveValue(useCtx(), from, socket);
  return value === null ? null : <span className="border border-edge-strong bg-void px-1 font-mono text-micro text-soft tabular-nums">{value}</span>;
}

export function fieldRow(z: Zone, p: ParamDef, loopSeconds: number): Row {
  const v = param(z.params, getBehaviour(z.behaviour), p.id);
  const socket = !!socketOf(z.behaviour, p.id);
  const keyed = isKeyed(z, p.id);
  const text = keyed ? "Keys" : p.kind === "select" ? p.options?.find((o) => o.value === v)?.label ?? ""
    : p.format === "cycles" ? `${v} / ${SPEED_REF}s` : formatValue(p, v, loopSeconds);
  return { id: p.id, label: p.label, kind: "setting", text, hint: p.hint ?? "", plugged: false, unfold: socket, bare: !socket, edit: keyed ? undefined : p };
}
