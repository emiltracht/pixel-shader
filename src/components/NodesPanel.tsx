import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BackgroundVariant, ReactFlow, ReactFlowProvider, SelectionMode, getNodesBounds,
  useNodesInitialized, useReactFlow, useViewportStore,
  type Connection, type Edge, type FinalConnectionState, type Node, type NodeChangeset, type OnConnectEnd,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { getBehaviour } from "../engine/behaviours";
import {
  PORTS, SPATIAL, nodeFn, readsOnePlace, socketOf, socketsOf,
  type NodeType, type SNode, type SocketDef, type SocketKind, type ZoneGraph,
} from "../engine/sockets";
import type { Zone } from "../engine/types";
import { compiledZones, pictureOf, sceneSockets, useCompileTick } from "../runtime";
import { playhead, useStore, ZOOM_STEP } from "../store";
import { ModeIcon } from "../ui/ModeIcon";
import { Button, IconButton, PanelTips, Tip, cn } from "../ui/primitives";
import { CloseIcon, FitIcon, PlusIcon, TidyIcon } from "../ui/icons";
import {
  BOX, EMPTY, PORT_LABEL, addFrame, addNode, addSignal, arrange, boxLayout, connect, cutWires, detachGraph, disconnect, dissolve, duplicate, editGraph, freeSpot, freshNode, graphOf, heightOf,
  copyNodes, insertGraph, pasteNodes, plugRecipe, sourceThrough, reads, refit, removeFrames, rerouteWire, rewire, removeNodes, removeSignal, renameSignal, titleOf, toggleFold, toggleMute, toggleNodes,
  unfoldInto, useNodesUI, type Recipe, type Target,
} from "./nodesUI";
import { type Ctx, NodeCtx, capture } from "./NodeParts";
import { WIRE, HOT, type BoxData, nodeTypes, type WireData, edgeTypes, fieldRow } from "./NodeCards";
import { AddMenu, NodeMenu, SocketMenu } from "./NodeMenus";
import { pickZone } from "./TimelinePanel";
import { isGroup } from "../layers";
import { isMouseWheel, wheelNotches } from "../ui/wheel";

/**
 * The nodes panel: the selected zone opened up. Its box lists its sockets;
 * each plays the mode's built-in way until a node is plugged in. Nodes are
 * small functions of time and place: curves, waves, maps, a signal the scene
 * shares, and a little maths to combine them. With no zone selected it
 * lists the zones that have nodes.
 */

/**
 * Zooms where the pixel font lands on whole screen pixels: each font pixel
 * is 1/8 of the text size, so at zoom z it covers (size / 8) × z × dpr
 * screen pixels, crisp when that's whole. Null with the smooth font, which
 * reads at any zoom.
 */
function crispSteps(): number[] | null {
  if (document.documentElement.dataset.font === "smooth") return null;
  const size = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--text-mini")) || 16;
  const u = (size / 8) * (window.devicePixelRatio || 1);
  const out: number[] = [];
  for (let k = 1; k / u <= 1.6 + 1e-6; k++) if (k / u >= 0.3 - 1e-6) out.push(k / u);
  return out.length ? out : null;
}
/** The crisp zoom at or below `z` (the smallest one when none is). */
function crispBelow(z: number, steps = crispSteps()) {
  if (!steps) return z;
  // Smaller than every crisp zoom: the zoom it needs, so everything still fits.
  return [...steps].reverse().find((s) => s <= z + 1e-6) ?? z;
}
/** The smallest zoom the graph opens and frames at: about 2/3 to 4/5, crisp where a step falls there. */
function readableZoom(steps = crispSteps()) {
  return steps?.find((s) => s >= 0.66 && s <= 0.85) ?? 0.8;
}
/** A viewport moved to whole screen pixels, so text isn't drawn between them. */
function onPixels(v: { x: number; y: number; zoom: number }) {
  const d = window.devicePixelRatio || 1;
  return { zoom: v.zoom, x: Math.round(v.x * d) / d, y: Math.round(v.y * d) / d };
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

function Editor({ target, graph, boxData }: { target: Target; graph: ZoneGraph; boxData: BoxData }) {
  const graphNow = graph;
  /** Nodes Alt-dragged out of their wires (saved with the move), and the graph as it shows meanwhile. */
  const lifting = useRef<string[] | null>(null);
  const [lift, setLift] = useState<ZoneGraph | null>(null);
  // A node selected in another zone's (or signal's) graph isn't selected here.
  const picked = useNodesUI((u) => u.selected);
  const selected = picked && graph.nodes.some((n) => n.id === picked) ? picked : null;
  const flow = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edgeSel, setEdgeSel] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  /** The wire a dragged node would go into if dropped now. */
  const [insertAt, setInsertAt] = useState<string | null>(null);
  const insertRef = useRef<string | null>(null);
  /** A node's right-click menu. */
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; ids: string[]; plug?: boolean; frame?: boolean } | null>(null);
  /** The pointer over the canvas, for Shift+A (the add menu where you are). */
  const pointer = useRef({ x: 40, y: 60 });
  /** Nodes to select once the graph next changes (copies just made). */
  const forceSel = useRef<string[] | null>(null);
  /**
   * The menu over the graph: the add menu (a new node where it was asked for,
   * wired to a dropped wire's socket or output), or the zone's input picker
   * (+ Add input…, or an output's wire dropped on the box).
   */
  const [menu, setMenu] = useState<
    | { kind: "add"; x: number; y: number; flow?: { x: number; y: number }; into?: { to: string; port: string }; from?: string }
    | { kind: "inputs"; x: number; y: number; from?: string; was?: { to: string; port: string } }
    | null
  >(null);
  const openInputs = useCallback((el: HTMLElement) => {
    const r = el.getBoundingClientRect(), w = wrap.current?.getBoundingClientRect();
    if (w) setMenu({ kind: "inputs", x: r.left - w.left, y: r.bottom - w.top + 2 });
  }, []);
  /** A wire refused where it was dropped: said beside the node it was for, its socket flashing red. */
  const [refused, setRefused] = useState<{ x: number; y: number } | null>(null);
  /** A wire that went back where it was (a refused move): lit briefly, so you see where. */
  const [flashEdge, setFlashEdge] = useState<string | null>(null);
  const refuseTimer = useRef(0);
  const refuse = useCallback((e: MouseEvent | TouchEvent, to?: { nodeId: string; id?: string | null } | null, kept?: string) => {
    const pt = "changedTouches" in e ? e.changedTouches[0] : e;
    const el = wrap.current;
    const r = el?.getBoundingClientRect();
    if (!el || !r) return;
    let x = pt.clientX - r.left + 12, y = pt.clientY - r.top + 12;
    const card = to && el.querySelector(`.react-flow__node[data-id="${CSS.escape(to.nodeId)}"]`);
    if (card) {
      // Beside the node (right of it, or left when there's no room), not over its ports.
      const b = card.getBoundingClientRect();
      x = b.right - r.left + 8 + 220 <= r.width ? b.right - r.left + 8 : b.left - r.left - 228;
      y = b.top - r.top;
    }
    setRefused({ x: Math.max(8, Math.min(x, r.width - 220)), y: Math.max(8, Math.min(y, r.height - 40)) });
    const h = to && el.querySelector(`.react-flow__handle[data-nodeid="${CSS.escape(to.nodeId)}"][data-handleid="${CSS.escape(to.id ?? "")}"]`);
    if (h) {
      h.classList.remove("socket-refused");
      void (h as HTMLElement).offsetWidth;
      h.classList.add("socket-refused");
      window.setTimeout(() => h.classList.remove("socket-refused"), 800);
    }
    if (kept) setFlashEdge(kept);
    clearTimeout(refuseTimer.current);
    refuseTimer.current = window.setTimeout(() => (setRefused(null), setFlashEdge(null)), 1800);
  }, []);
  useEffect(() => () => clearTimeout(refuseTimer.current), []);
  const rows = boxData.rows;
  const count = graph.nodes.length;
  const seen = useRef(count);
  /**
   * Everything in view, as large as fits (up to 100%). On opening, when that
   * would make the text too small, it fits the width instead and starts at
   * the top (or, in a very narrow panel, keeps the zone's box whole at the
   * right); the Fit button always shows everything.
   */
  const fit = useCallback((duration = 200, readable = false) => {
    const el = wrap.current;
    const all = flow.getNodes();
    if (!el || !all.length) return;
    // Room at the bottom too, so the last node doesn't touch the edge.
    const W = el.clientWidth, H = el.clientHeight, pad = 12, top = 16, bottom = 36;
    const b = getNodesBounds(all);
    const steps = crispSteps(), min = readableZoom(steps);
    // Only zooms where the pixel font is whole pixels.
    const z = crispBelow(Math.max(0.3, Math.min(1, (W - 2 * pad) / b.width, (H - top - bottom) / b.height)), steps);
    if (z >= min - 1e-6 || !readable) {
      flow.setViewport(onPixels({ zoom: z, x: (W - b.width * z) / 2 - b.x * z, y: top + (H - top - bottom - b.height * z) / 2 - b.y * z }), { duration });
      return;
    }
    const zw = Math.max(min, crispBelow(Math.min(1, (W - 2 * pad) / b.width), steps));
    const y = top - b.y * zw;
    if (b.width * zw <= W - 2 * pad) {
      flow.setViewport(onPixels({ zoom: zw, x: (W - b.width * zw) / 2 - b.x * zw, y }), { duration });
      return;
    }
    const box = flow.getNode(BOX);
    const bw = box?.measured?.width ?? 230;
    flow.setViewport(onPixels({ zoom: zw, x: W - pad - (bw + (box?.position.x ?? 0)) * zw, y }), { duration });
  }, [flow]);
  /** Frames nodes `ids` at a readable, crisp zoom (up to 100%). */
  const frameOn = useCallback((ids: string[]) => {
    const el = wrap.current;
    const ns = ids.map((id) => flow.getNode(id)).filter((n): n is Node => !!n);
    if (!el || !ns.length) return;
    const b = getNodesBounds(ns);
    const steps = crispSteps();
    const z = Math.max(readableZoom(steps), crispBelow(Math.min(1, (el.clientWidth - 80) / b.width, (el.clientHeight - 80) / b.height), steps));
    flow.setViewport(onPixels({ zoom: z, x: el.clientWidth / 2 - (b.x + b.width / 2) * z, y: el.clientHeight / 2 - (b.y + b.height / 2) * z }), { duration: 200 });
  }, [flow]);
  /**
   * The wheel, as in design tools: a mouse wheel zooms round the pointer,
   * two fingers on a trackpad pan (1:1, following the fingers), and a pinch
   * (or Ctrl/Cmd + scroll) zooms. Zoom is smooth; Fit, F and 100% land on
   * zooms where the pixel font is sharp.
   */
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const t = e.target as Element;
      if (!t.closest(".react-flow") || t.closest(".nowheel")) return;
      e.preventDefault();
      const vp = flow.getViewport();
      const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * line, dy = e.deltaY * line;
      const mouse = isMouseWheel(e);
      if (e.ctrlKey || e.metaKey || mouse) {
        // Pinches come in small steps, wheel notches in large ones.
        const notches = mouse ? wheelNotches(e) : null;
        const k = notches !== null ? ZOOM_STEP ** notches : Math.pow(2, -dy * (e.ctrlKey && !mouse ? 0.01 : 0.002));
        const zoom = Math.min(1.6, Math.max(0.3, vp.zoom * k));
        const r = el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
        flow.setViewport({ zoom, x: px - ((px - vp.x) * zoom) / vp.zoom, y: py - ((py - vp.y) * zoom) / vp.zoom });
      } else {
        // Shift + scroll pans sideways.
        flow.setViewport({ zoom: vp.zoom, x: vp.x - (e.shiftKey && !dx ? dy : dx), y: vp.y - (e.shiftKey && !dx ? 0 : dy) });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false, capture: true });
    return () => el.removeEventListener("wheel", wheel, { capture: true });
  }, [flow]);
  /** Back to 100%: on the selected node, or where the view is. */
  const actualSize = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const id = useNodesUI.getState().selected;
    const n = id ? flow.getNode(id) : undefined;
    const vp = flow.getViewport();
    if (n) {
      const w = n.measured?.width ?? 200, h = n.measured?.height ?? 120;
      const y = Math.min(el.clientHeight / 2 - (n.position.y + h / 2), 16 - n.position.y);
      flow.setViewport(onPixels({ zoom: 1, x: el.clientWidth / 2 - (n.position.x + w / 2), y }), { duration: 200 });
      return;
    }
    const cx = el.clientWidth / 2, cy = el.clientHeight / 2;
    flow.setViewport(onPixels({ zoom: 1, x: cx - (cx - vp.x) / vp.zoom, y: cy - (cy - vp.y) / vp.zoom }), { duration: 200 });
  }, [flow]);
  const ready = useNodesInitialized();
  const fitted = useRef(false);
  useEffect(() => {
    if (!ready || fitted.current) return;
    fitted.current = true;
    fit(0, true);
    // Opened on one node (an inspector chip): that node is shown too.
    if (shownSel.current) reveal(shownSel.current);
  }, [ready, fit]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Moves the view only as far as it takes to show node `id` (its top left first, if it's bigger than the view). */
  const reveal = useCallback((id: string) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = wrap.current, n = flow.getNode(id);
      if (!el || !n) return;
      const { x, y, zoom } = flow.getViewport();
      const w = (n.measured?.width ?? 200) * zoom, h = (n.measured?.height ?? 160) * zoom;
      const sx = n.position.x * zoom + x, sy = n.position.y * zoom + y;
      const pad = 16, top = 16;
      const dx = sx < pad ? pad - sx : sx + w > el.clientWidth - pad ? Math.max(pad - sx, el.clientWidth - pad - sx - w) : 0;
      const dy = sy < top ? top - sy : sy + h > el.clientHeight - pad ? Math.max(top - sy, el.clientHeight - pad - sy - h) : 0;
      if (dx || dy) flow.setViewport(onPixels({ x: x + dx, y: y + dy, zoom }), { duration: 200 });
    }));
  }, [flow]);
  // A node added (or unfolded), or picked from outside (the inspector's plug chips): brought into view.
  const known = useRef(new Set(graph.nodes.map((n) => n.id)));
  useEffect(() => {
    const fresh = graph.nodes.filter((n) => !known.current.has(n.id));
    if (count > seen.current && fresh.length) reveal(fresh[fresh.length - 1].id);
    known.current = new Set(graph.nodes.map((n) => n.id));
    seen.current = count;
  }, [count, graph.nodes, reveal]);
  // Only a selection made after opening moves the view (opening shows the graph as a whole).
  const shownSel = useRef(selected);
  useEffect(() => {
    if (selected && selected !== shownSel.current) reveal(selected);
    shownSel.current = selected;
  }, [selected, reveal]);

  // Several nodes can be selected (Shift-click, Shift-drag a box); `selected` is the one
  // picked last. Picking one from outside (a chip, a new node) selects just that one.
  const lastPicked = useRef(selected);
  useEffect(() => {
    const pickedNow = lastPicked.current !== selected;
    lastPicked.current = selected;
    const force = forceSel.current;
    forceSel.current = null;
    setNodes((prev) => {
      const was = new Set(prev.filter((p) => p.selected).map((p) => p.id));
      // The selection stays as it is, unless something new was picked from outside it.
      const keep = !pickedNow || selected === null ? !pickedNow : was.has(selected);
      const isSel = (id: string) => (force ? force.includes(id) : keep ? was.has(id) : id === selected);
      return [
        // Frames first and below everything (wires too).
        ...(graph.frames ?? []).map((f) => ({
          id: f.id, type: "frame", position: { x: f.x, y: f.y }, data: { frame: f }, zIndex: -1, selected: isSel(f.id), ...measuredOf(prev, f.id),
        })),
        { id: BOX, type: "box", position: { x: 0, y: 0 }, data: target.kind === "zone" ? { ...boxData, onAddInput: openInputs } : boxData, draggable: false, selectable: false, deletable: false,
          // A node that can neither be selected nor dragged gets no clicks from React Flow: its buttons need them.
          style: { pointerEvents: "all" }, ...measuredOf(prev, BOX) },
        ...graph.nodes.map((n) => ({
          id: n.id, type: "src", position: { x: n.x, y: n.y }, data: { node: n }, selected: isSel(n.id), ...measuredOf(prev, n.id),
        })),
      ];
    });
  }, [graph, boxData, selected, target.kind, openInputs]);
  const sel = useMemo(() => nodes.filter((n) => n.selected && n.type === "src").map((n) => n.id), [nodes]);
  const frameSel = useMemo(() => nodes.filter((n) => n.selected && n.type === "frame").map((n) => n.id), [nodes]);
  const frameIds = useMemo(() => new Set((graph.frames ?? []).map((f) => f.id)), [graph.frames]);
  const frameIdsRef = useRef(frameIds);
  frameIdsRef.current = frameIds;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  const edges: Edge<WireData>[] = useMemo(() => {
    // While Alt-dragging, the wires as they'll be once it's put down.
    const graph = lift ?? graphNow;
    const out: Edge<WireData>[] = [];
    const cut = (to: string, port: string) => () => (disconnect(target, to, port), setEdgeSel(null));
    const picked = new Set(sel);
    const muted = new Set(graph.nodes.filter((n) => n.mute).map((n) => n.id));
    // The selected wire, the wires of selected nodes, and a wire a dragged node would go into, light up.
    // Wires out of a muted node are dashed: what they carry is passed through.
    const look = (id: string, from: string, to: string) => {
      const hot = id === edgeSel || id === insertAt || id === flashEdge || picked.has(from) || picked.has(to);
      return { strokeWidth: id === edgeSel || id === insertAt || id === flashEdge ? 3 : 2, stroke: hot ? HOT : WIRE, ...(muted.has(from) ? { strokeDasharray: "4 3" } : {}) };
    };
    for (const [socket, from] of Object.entries(graph.plugs)) {
      const r = rows.find((x) => x.id === socket);
      if (!r) continue;
      const id = `${BOX}:${socket}`;
      out.push({
        id, type: "wire", source: from, sourceHandle: "out", target: BOX, targetHandle: socket, reconnectable: "target", selected: id === edgeSel, style: look(id, from, BOX),
        data: { label: `Unplug ${r.label}`, onCut: cut(BOX, socket), from, hover: id === hoverEdge, socket },
      });
    }
    for (const n of graph.nodes) {
      for (const [port, from] of Object.entries(n.in ?? {})) {
        const id = `${n.id}:${port}`;
        out.push({
          id, type: "wire", source: from!, sourceHandle: "out", target: n.id, targetHandle: port, reconnectable: "target", selected: id === edgeSel, style: look(id, from!, n.id),
          data: { label: `Unplug ${titleOf(n)} ${PORT_LABEL[port as keyof typeof PORT_LABEL] ?? ""}`.trim(), onCut: cut(n.id, port), from: from!, hover: id === hoverEdge },
        });
      }
    }
    return out;
  }, [graphNow, lift, rows, edgeSel, sel, target, insertAt, hoverEdge, flashEdge]);

  const mouseDrag = useRef(false);
  const onNodesChange = useCallback((changes: NodeChangeset) => {
    const before = nodesRef.current;
    let next = changes.applyTo(before);
    const stillSel = next.filter((n) => n.selected && n.type === "src").map((n) => n.id);
    const moved = new Map<string, { x: number; y: number }>();
    for (const c of changes) {
      if (c.type === "select" && c.id !== BOX && !frameIdsRef.current.has(c.id)) {
        // The one picked last leads; letting go of it hands the lead to one still selected.
        if (c.selected) useNodesUI.setState({ selected: c.id });
        else if (useNodesUI.getState().selected === c.id) useNodesUI.setState({ selected: stillSel[stillSel.length - 1] ?? null });
        if (c.selected) setEdgeSel(null);
      }
      // Arrow keys move selected nodes too; those moves are saved here (a mouse drag on its release).
      if (c.type === "position" && c.position && c.id !== BOX && !mouseDrag.current && !c.dragging) moved.set(c.id, { x: Math.round(c.position.x), y: Math.round(c.position.y) });
    }
    // A frame nudged with the arrow keys takes the nodes inside it along, as a drag does.
    for (const [id, to] of [...moved]) {
      const f = before.find((n) => n.id === id && n.type === "frame");
      if (!f) continue;
      const dx = to.x - Math.round(f.position.x), dy = to.y - Math.round(f.position.y);
      const fw = f.measured?.width ?? 0, fh = f.measured?.height ?? 0;
      for (const n of before) {
        if (n.type !== "src" || moved.has(n.id)) continue;
        const w = n.measured?.width ?? 200, h = n.measured?.height ?? 120;
        if (n.position.x >= f.position.x && n.position.y >= f.position.y && n.position.x + w <= f.position.x + fw && n.position.y + h <= f.position.y + fh) {
          moved.set(n.id, { x: Math.round(n.position.x + dx), y: Math.round(n.position.y + dy) });
        }
      }
      next = next.map((n) => (moved.has(n.id) && n.type === "src" ? { ...n, position: moved.get(n.id)! } : n));
    }
    nodesRef.current = next;
    setNodes(next);
    if (moved.size) editGraph(target, (g) => movedGraph(g, moved), `nudge:${[...moved.keys()].join(",")}`);
  }, [target]);

  /** A wire by its id ("to:port"), with where it comes from. */
  const wireOf = (g: ZoneGraph, id: string) => {
    const i = id.indexOf(":");
    const to = id.slice(0, i), port = id.slice(i + 1);
    const from = to === BOX ? g.plugs[port] : g.nodes.find((n) => n.id === to)?.in?.[port as keyof NonNullable<SNode["in"]>];
    return from ? { from, to, port } : null;
  };

  /**
   * A lone node with nothing wired, dragged over a wire, offers to go into
   * it: the wire lights up, and dropping it there splices it in (Blender).
   */
  /** Points along each wire, in the graph's units, sampled when a drag that could insert starts. */
  const wirePts = useRef<{ id: string; pts: { x: number; y: number }[] }[] | null>(null);
  /** Nodes inside a dragged frame, with where they started (they move with it). */
  const frameKids = useRef<{ frame: string; start: { x: number; y: number }; kids: Map<string, { x: number; y: number }> } | null>(null);
  const sampleWires = () => {
    if (!wrap.current) return;
    wirePts.current = [...wrap.current.querySelectorAll<SVGGElement>(".react-flow__edge")].flatMap((el) => {
      const id = el.getAttribute("data-id"), path = el.querySelector<SVGPathElement>("path.react-flow__edge-path");
      if (!id || !path) return [];
      const len = path.getTotalLength();
      return [{ id, pts: Array.from({ length: 23 }, (_, k) => path.getPointAtLength((len * (k + 1)) / 24)).map((p) => ({ x: p.x, y: p.y })) }];
    });
  };
  const onNodeDragStart = useCallback((e: MouseEvent | TouchEvent, node: Node, dragged: Node[]) => {
    mouseDrag.current = true;
    wirePts.current = null;
    frameKids.current = null;
    // A frame dragged on its own takes the nodes inside it along.
    if (node.type === "frame" && dragged.length === 1) {
      const f = node.position, fw = node.measured?.width ?? 0, fh = node.measured?.height ?? 0;
      const kids = new Map(nodesRef.current.filter((n) => n.type === "src").filter((n) => {
        const w = n.measured?.width ?? 200, h = n.measured?.height ?? 120;
        return n.position.x >= f.x && n.position.y >= f.y && n.position.x + w <= f.x + fw && n.position.y + h <= f.y + fh;
      }).map((n) => [n.id, { ...n.position }]));
      frameKids.current = { frame: node.id, start: { ...f }, kids };
      return;
    }
    const ids = dragged.filter((d) => d.type === "src").map((d) => d.id);
    // Alt-drag lifts the nodes out of their wires, keeping the chain whole (Blender).
    const g = e.altKey && ids.length ? detachGraph(graph, ids) : graph;
    // Lifted out: shown at once, saved with the move as one step when it's let go.
    if (g !== graph) {
      lifting.current = ids;
      setLift(g);
    }
    const n = g.nodes.find((x) => x.id === node.id);
    const loose = n && dragged.length === 1 && PORTS[n.type].length > 0 && !Object.keys(n.in ?? {}).length
      && !Object.values(g.plugs).includes(n.id) && !g.nodes.some((m) => Object.values(m.in ?? {}).includes(n.id));
    if (!loose) return;
    // Lifted out just now: its wires are drawn anew first.
    if (g !== graph) requestAnimationFrame(() => requestAnimationFrame(() => mouseDrag.current && sampleWires()));
    else sampleWires();
  }, [graph, target]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * A lone node with nothing wired, dragged over a wire, offers to go into
   * it: the wire lights up, and dropping it there splices it in (Blender).
   */
  const onNodeDrag = useCallback((_: unknown, node: Node) => {
    const fk = frameKids.current;
    if (fk && node.id === fk.frame) {
      const dx = node.position.x - fk.start.x, dy = node.position.y - fk.start.y;
      setNodes((prev) => prev.map((n) => {
        const s0 = fk.kids.get(n.id);
        return s0 ? { ...n, position: { x: s0.x + dx, y: s0.y + dy } } : n;
      }));
      return;
    }
    let hit: string | null = null;
    const w = node.measured?.width ?? 200, h = node.measured?.height ?? 120, { x, y } = node.position;
    for (const wire of wirePts.current ?? []) {
      if (wire.pts.some((p) => p.x > x + 6 && p.x < x + w - 6 && p.y > y + 6 && p.y < y + h - 6)) {
        hit = wire.id;
        break;
      }
    }
    if (hit !== insertRef.current) {
      insertRef.current = hit;
      setInsertAt(hit);
    }
  }, []);

  /** Moved nodes are saved in one step (and a node dropped on a wire goes into it). */
  const onNodeDragStop = useCallback((_: unknown, _node: Node, dragged: Node[]) => {
    mouseDrag.current = false;
    wirePts.current = null;
    const pos = new Map(dragged.filter((d) => d.id !== BOX).map((d) => [d.id, { x: Math.round(d.position.x), y: Math.round(d.position.y) }]));
    // A frame's nodes moved with it: saved in the same step.
    const fk = frameKids.current;
    frameKids.current = null;
    if (fk) {
      const f = pos.get(fk.frame);
      if (f) for (const [id, s0] of fk.kids) pos.set(id, { x: Math.round(s0.x + f.x - fk.start.x), y: Math.round(s0.y + f.y - fk.start.y) });
    }
    const into = insertRef.current;
    insertRef.current = null;
    setInsertAt(null);
    const lifted = lifting.current;
    lifting.current = null;
    setLift(null);
    if (!pos.size) return;
    editGraph(target, (g) => {
      const moved = movedGraph(lifted ? detachGraph(g, lifted) : g, pos);
      const w = into && dragged.length === 1 && dragged[0].type === "src" ? wireOf(moved, into) : null;
      return (w && insertGraph(moved, dragged[0].id, w)) || moved;
    }, `move:${[...pos.keys()].join(",")}:${Date.now()}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const valid = useCallback((c: Connection | Edge) => {
    if (!c.source || !c.target || c.source === BOX) return false;
    if (c.target === BOX) return true;
    return !reads(graph, c.source, c.target);
  }, [graph]);

  const onConnect = useCallback((c: Connection) => {
    if (!valid(c)) return;
    connect(target, c.source, c.target, c.targetHandle ?? "in");
  }, [target, valid]);

  const boxDrop = useCallback((e: MouseEvent | TouchEvent) => {
    const pt = "changedTouches" in e ? e.changedTouches[0] : e;
    const el = wrap.current;
    const box = document.elementFromPoint(pt.clientX, pt.clientY)?.closest(`.react-flow__node[data-id="${BOX}"]`);
    if (target.kind !== "zone" || !el || !box || !el.contains(box)) return null;
    const r = el.getBoundingClientRect();
    return { x: pt.clientX - r.left, y: pt.clientY - r.top };
  }, [target.kind]);

  // A wire's end dragged off its socket: onto another one moves it, anywhere else unplugs it.
  const moved = useRef(false);
  const onReconnect = useCallback((was: Edge, c: Connection) => {
    moved.current = true;
    if (!valid(c) || (c.target === was.target && c.targetHandle === was.targetHandle)) return;
    rewire(target, was.source, { to: was.target, port: was.targetHandle ?? "in" }, { to: c.target, port: c.targetHandle ?? "in" });
  }, [target, valid]);
  const onReconnectEnd = useCallback((e: MouseEvent | TouchEvent, was: Edge, _: unknown, state: FinalConnectionState) => {
    const port = was.targetHandle ?? "in";
    if (state.toHandle && !state.isValid) refuse(e, state.toHandle, was.id);
    else if (!moved.current) {
      const at = state.toHandle ? null : boxDrop(e);
      if (at) setMenu({ kind: "inputs", ...at, from: was.source, was: { to: was.target, port } });
      else disconnect(target, was.target, port);
    }
    moved.current = false;
  }, [target, refuse, boxDrop]);

  /**
   * A wire dropped on empty canvas: pick what to make there, wired in. From
   * a socket, the new node feeds it; from an output, the new node reads it.
   */
  const onConnectEnd: OnConnectEnd = useCallback((e, state) => {
    if (state.isValid || !state.fromHandle) return;
    // Dropped on a socket that can't take it (it would loop back): say so, make nothing.
    if (state.toHandle) return refuse(e, state.toHandle);
    const pt = "changedTouches" in e ? e.changedTouches[0] : e;
    const r = wrap.current!.getBoundingClientRect();
    const at = { x: pt.clientX - r.left, y: pt.clientY - r.top, flow: flow.screenToFlowPosition({ x: pt.clientX, y: pt.clientY }) };
    if (state.fromHandle.type === "target") return setMenu({ kind: "add", ...at, into: { to: state.fromHandle.nodeId, port: state.fromHandle.id ?? "in" } });
    setMenu({ kind: boxDrop(e) ? "inputs" : "add", ...at, from: state.fromHandle.nodeId });
  }, [flow, refuse, boxDrop]);

  const pick = (type: NodeType) => {
    if (menu?.kind !== "add") return;
    const sk = menu.into?.to === BOX ? socketFor(target, menu.into.port) : undefined;
    // Where it was asked for (a dropped wire, a right-click), or free room left of the box.
    // A node reading a dropped output sits to the right of the drop; one feeding a socket, to the left.
    const at = menu.flow ? { x: menu.flow.x - (menu.from ? -10 : 210), y: menu.flow.y - 14 } : freeSpot(graph, 0, heightOf({ type }));
    const n = freshNode(type, sk, at);
    if (menu.from) n.in = { [PORTS[type][0]]: menu.from };
    addNode(target, n, menu.into);
    setMenu(null);
  };

  const inputSource = menu?.kind === "inputs" && menu.from ? graph.nodes.find((n) => n.id === menu.from) : undefined;
  const pickInput = (socket: string, recipe?: Recipe) => {
    const z = target.kind === "zone" ? useStore.getState().zones.find((x) => x.id === target.id) : undefined;
    if (menu?.kind !== "inputs" || !z) return;
    setMenu(null);
    if (menu.from) {
      if (!inputSource) return;
      if (menu.was) {
        if (menu.was.to !== BOX || menu.was.port !== socket) rewire(target, inputSource.id, menu.was, { to: BOX, port: socket });
      } else connect(target, inputSource.id, BOX, socket);
    } else if (recipe) plugRecipe(z, socket, recipe);
    else unfoldInto(z, socket);
  };

  const remove = () => {
    if (edgeSel) {
      const w = wireOf(graph, edgeSel);
      if (w) disconnect(target, w.to, w.port);
      setEdgeSel(null);
    } else if (sel.length) removeNodes(target, sel, frameSel);
    else if (frameSel.length) removeFrames(target, frameSel);
  };

  /** A node's height as drawn (estimated before it's measured). */
  const fullHeight = (id: string) => flow.getInternalNode(id)?.measured.height ?? heightOf(graph.nodes.find((x) => x.id === id) ?? { type: "value" });
  /** The node actions, on the selection (or on `ids`, from a node's menu). */
  const act = {
    view: (ids = sel) => {
      const id = ids[ids.length - 1];
      if (!id || target.kind !== "zone") return;
      const on = useNodesUI.getState().view?.node === id;
      useNodesUI.setState({ view: on ? null : { zone: target.id, node: id } });
    },
    fold: (ids = sel) => ids.length && toggleFold(target, ids),
    mute: (ids = sel) => ids.length && toggleMute(target, ids),
    duplicate: (ids = sel) => {
      const made = duplicate(target, ids);
      if (!made.length) return;
      forceSel.current = made;
      useNodesUI.setState({ selected: made[made.length - 1] });
      // The copies follow the pointer until a click puts them down (Blender's Shift D).
      startGrab(made);
    },
    grab: (ids = sel) => ids.length && startGrab(ids),
    frame: (ids = sel) => {
      if (!ids.length) return;
      addFrame(target, ids, (id) => {
        const n = flow.getNode(id);
        return n ? { x: n.position.x, y: n.position.y, w: n.measured?.width ?? 200, h: fullHeight(id) } : null;
      });
    },
    dissolve: (ids = sel) => ids.length && dissolve(target, ids),
    remove: (ids = sel) => ids.length && removeNodes(target, ids),
  };

  /**
   * Moving nodes with the pointer (G, and copies after Shift D): they follow
   * it until a click or Enter puts them down; Esc or a right-click puts them back.
   */
  const grab = useRef<{ ids: string[]; at: { x: number; y: number }; starts: Map<string, { x: number; y: number }>; d: { x: number; y: number } } | null>(null);
  /** The pointer (in the panel's pixels) in the graph's units, wherever the view is now. */
  const toFlow = (p: { x: number; y: number }) => {
    const r = wrap.current!.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: p.x + r.left, y: p.y + r.top });
  };
  const [grabbing, setGrabbing] = useState(false);
  function startGrab(ids: string[]) {
    const g = graphOf(target);
    const starts = new Map(g.nodes.filter((n) => ids.includes(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));
    if (!starts.size) return;
    // Where the pointer was, in the graph's units, so panning or zooming meanwhile doesn't make them slip.
    grab.current = { ids, at: toFlow(pointer.current), starts, d: { x: 0, y: 0 } };
    setGrabbing(true);
    wrap.current?.focus({ preventScroll: true });
  }
  const moveGrab = (p: { x: number; y: number }) => {
    const gb = grab.current;
    if (!gb) return;
    const now = toFlow(p);
    gb.d = { x: now.x - gb.at.x, y: now.y - gb.at.y };
    setNodes((prev) => prev.map((n) => {
      const s0 = gb.starts.get(n.id);
      return s0 ? { ...n, position: { x: s0.x + gb.d.x, y: s0.y + gb.d.y } } : n;
    }));
  };
  /** The click that put nodes down goes no further (it would clear the selection). */
  const swallowClick = useRef(false);
  useEffect(() => {
    if (!grabbing) return;
    // Pointing anywhere outside the graph puts the move back.
    const down = (e: PointerEvent) => !wrap.current?.contains(e.target as globalThis.Node) && endGrab(false);
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [grabbing]); // eslint-disable-line react-hooks/exhaustive-deps
  const endGrab = (keep: boolean) => {
    const gb = grab.current;
    grab.current = null;
    setGrabbing(false);
    if (!gb) return;
    if (keep && (gb.d.x || gb.d.y)) {
      const pos = new Map([...gb.starts].map(([id, s0]) => [id, { x: Math.round(s0.x + gb.d.x), y: Math.round(s0.y + gb.d.y) }]));
      editGraph(target, (g) => movedGraph(g, pos), `grab:${gb.ids.join(",")}:${Date.now()}`);
    } else {
      setNodes((prev) => prev.map((n) => (gb.starts.has(n.id) ? { ...n, position: gb.starts.get(n.id)! } : n)));
    }
  };

  // The graph changed from elsewhere (undo, the inspector) while moving: the move lets go, keeping what's there.
  useEffect(() => {
    const gb = grab.current;
    if (!gb) return;
    const same = [...gb.starts].every(([id, s0]) => {
      const n = graph.nodes.find((x) => x.id === id);
      return n && n.x === s0.x && n.y === s0.y;
    });
    if (!same) {
      grab.current = null;
      setGrabbing(false);
    }
  }, [graph]);

  /** Ctrl right-drag across wires cuts them (Blender's knife): the line drawn, in the panel's pixels. */
  const [cut, setCut] = useState<{ x: number; y: number }[] | null>(null);
  const cutRef = useRef<{ x: number; y: number }[] | null>(null);
  /** A right-click that ended a cut or a grab opens no menu. */
  const quietMenu = useRef(0);
  /** A cut dropped without cutting (the pointer was cancelled or lost, the window lost focus). */
  const dropCut = () => {
    if (!cutRef.current) return;
    cutRef.current = null;
    setCut(null);
  };
  useEffect(() => {
    window.addEventListener("blur", dropCut);
    return () => window.removeEventListener("blur", dropCut);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const finishCut = () => {
    const pts = cutRef.current;
    cutRef.current = null;
    setCut(null);
    quietMenu.current = performance.now();
    if (!pts || pts.length < 2 || !wrap.current) return;
    const vp = flow.getViewport();
    const hits: { to: string; port: string }[] = [];
    for (const el of wrap.current.querySelectorAll<SVGGElement>(".react-flow__edge")) {
      const id = el.getAttribute("data-id"), path = el.querySelector<SVGPathElement>("path.react-flow__edge-path");
      if (!id || !path) continue;
      const len = path.getTotalLength();
      const wire = Array.from({ length: 33 }, (_, k) => path.getPointAtLength((len * k) / 32)).map((p) => ({ x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y }));
      const hit = pts.some((a, i) => i > 0 && wire.some((c, j) => j > 0 && crosses(pts[i - 1], a, wire[j - 1], c)));
      const w = hit ? wireOf(graph, id) : null;
      if (w) hits.push({ to: w.to, port: w.port });
    }
    cutWires(target, hits);
    setEdgeSel(null);
  };

  const closeNodeMenu = useCallback(() => setNodeMenu(null), []);
  /** Whether node `src` can change a box socket of this kind: one that only varies from place to place is a constant where it's read once. */
  const fitsBox = (src: string, kind: string) => {
    const k = nodeFn(graph, src);
    return !(k && k.space && !k.time && readsOnePlace(kind as SocketKind));
  };
  /** Box sockets node `id` ends up feeding, through every node downstream of it (Reroutes too). */
  const socketsFed = (id: string, seen = new Set<string>()): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    return [
      ...Object.keys(graph.plugs).filter((sk) => graph.plugs[sk] === id),
      ...graph.nodes.filter((n) => Object.values(n.in ?? {}).includes(id)).flatMap((n) => socketsFed(n.id, seen)),
    ];
  };
  /**
   * Whether a node added here could only ever be read once, at one spot: put
   * into such a socket or into a node that only feeds those, or, with nowhere
   * named, in a zone whose every socket is one.
   */
  const onePlaceOnly = (into?: { to: string; port: string }) => {
    // A node that feeds nothing yet can only end up in one of the zone's sockets.
    const fed = into ? (into.to === BOX ? [into.port] : socketsFed(into.to)) : [];
    const kinds = fed.length ? fed.map((id) => socketFor(target, id)?.kind) : (boxData.all ?? []).map((s) => s.kind);
    return target.kind === "zone" && kinds.length > 0 && kinds.every((k) => !!k && readsOnePlace(k));
  };
  /**
   * Where node `src` could plug in: every socket of the box (hidden ones
   * too), and other nodes' ports it wouldn't loop through, each with what's
   * plugged in there now.
   */
  const plugTargets = (src: string) => [
    ...(boxData.all ?? rows).filter((r) => fitsBox(src, r.kind)).map((r) => {
      const now = graph.nodes.find((n) => n.id === graph.plugs[r.id]);
      return { label: r.label, to: BOX, port: r.id, now: now && now.id !== src ? nameIn(now) : undefined };
    }),
    ...graph.nodes
      .filter((n) => n.id !== src && n.type !== "reroute" && !reads(graph, src, n.id))
      .flatMap((n) => PORTS[n.type].map((port) => {
        const now = graph.nodes.find((m) => m.id === n.in?.[port]);
        return { label: `${nameIn(n)} ${PORT_LABEL[port]}`, to: n.id, port, now: now && now.id !== src ? nameIn(now) : undefined };
      })),
    // Reroutes by what they lead to.
    ...graph.nodes
      .filter((n) => n.id !== src && n.type === "reroute" && !reads(graph, src, n.id))
      .map((n) => {
        const now = graph.nodes.find((m) => m.id === n.in?.in);
        return { label: nameIn(n), to: n.id, port: "in", now: now && now.id !== src ? nameIn(now) : undefined };
      }),
  ];
  /** A node's name, numbered when others in the graph share it (Delay, Delay 2…). */
  function nameIn(n: SNode) {
    const same = graph.nodes.filter((m) => titleOf(m) === titleOf(n));
    return same.length > 1 ? `${titleOf(n)} ${same.indexOf(n) + 1}` : titleOf(n);
  }
  /** Opens a node's menu from the keyboard (the menu key, or Shift F10), beside the node. */
  const menuFromKeys = () => {
    const id = sel[sel.length - 1];
    const el = id ? wrap.current?.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`) : null;
    if (!el || !wrap.current) return;
    const r = el.getBoundingClientRect(), w = wrap.current.getBoundingClientRect();
    setNodeMenu({ x: r.left - w.left + 24, y: r.top - w.top + 28, ids: sel });
  };
  const viewing = useNodesUI((u) => u.view?.node ?? null);

  /** Tidies the graph into columns (one undo step), then shows it all. */
  const tidy = () => {
    const internal = (id: string) => flow.getInternalNode(id);
    arrange(
      target,
      (id) => fullHeight(id),
      (id, port) => {
        const h = internal(id)?.internals.handleBounds?.target?.find((b) => b.id === port);
        return h ? h.y + h.height / 2 : 14;
      },
      (id) => internal(id)?.measured.width ?? graph.nodes.find((n) => n.id === id)?.w ?? 200,
    );
    requestAnimationFrame(() => requestAnimationFrame(() => fit()));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
    {/* The graph's own bar, so nothing floats over the nodes. */}
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-edge px-2">
      <Tip side="bottom" label="Add a node (or right-click the canvas; drag from a socket to plug one straight in)" keys="Shift A">
        <Button onClick={() => setMenu({ kind: "add", x: 8, y: 8 })} className="h-7 px-2 text-mini">
          <PlusIcon size={11} /> Add node
        </Button>
      </Tip>
      <span className="flex-1" />
      <KeysHelp />
      <ZoomButton onClick={actualSize} />
      <IconButton label="Tidy the nodes into columns" side="bottom" onClick={tidy}>
        <TidyIcon size={12} />
      </IconButton>
      <IconButton label="Fit the nodes in view (F)" side="bottom" onClick={() => fit()}>
        <FitIcon size={12} />
      </IconButton>
    </div>
    <div
      ref={wrap}
      tabIndex={-1}
      className="relative min-h-0 flex-1 outline-none"
      // Using the canvas gives it the keyboard, so its keys work (not while typing in a field).
      data-grabbing={grabbing || undefined}
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest("input, select, textarea, button, [role=slider], [role=menu]")) wrap.current?.focus({ preventScroll: true });
      }}
      // The middle button pans here, so not Firefox's autoscroll too (the event still reaches React Flow).
      onMouseDownCapture={(e) => e.button === 1 && e.preventDefault()}
      onPointerDownCapture={(e) => {
        // Moving nodes with the pointer: a click puts them down, a right-click puts them back.
        if (grab.current) {
          e.preventDefault();
          e.stopPropagation();
          if (e.button === 2) quietMenu.current = performance.now();
          swallowClick.current = true;
          endGrab(e.button === 0);
          return;
        }
        // The middle button only pans (React Flow, on mousedown): nothing inside a node takes it as a left click.
        if (e.button === 1) return void e.stopPropagation();
        // Ctrl (or Cmd) right-drag: cut the wires the line crosses.
        if (e.button === 2 && (e.ctrlKey || e.metaKey) && !(e.target as HTMLElement).closest("[role=menu], input, select, textarea")) {
          e.preventDefault();
          e.stopPropagation();
          const r = wrap.current!.getBoundingClientRect();
          cutRef.current = [{ x: e.clientX - r.left, y: e.clientY - r.top }];
          setCut(cutRef.current);
          quietMenu.current = performance.now();
          capture(wrap.current, e.pointerId);
        }
      }}
      onPointerMove={(e) => {
        const r = wrap.current!.getBoundingClientRect();
        pointer.current = { x: e.clientX - r.left, y: e.clientY - r.top };
        if (grab.current) moveGrab(pointer.current);
        if (cutRef.current) {
          cutRef.current = [...cutRef.current, pointer.current];
          setCut(cutRef.current);
        }
      }}
      onPointerUpCapture={() => cutRef.current && finishCut()}
      onPointerCancelCapture={dropCut}
      onClickCapture={(e) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        e.stopPropagation();
      }}
      // Keyboard focus leaving the graph mid-move puts it back.
      onBlur={(e) => grab.current && !wrap.current?.contains(e.relatedTarget as globalThis.Node | null) && endGrab(false)}
      onLostPointerCaptureCapture={dropCut}
      onContextMenuCapture={(e) => {
        if (cutRef.current || performance.now() - quietMenu.current < 600) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      // Blender's keys: X/Delete remove, Ctrl+X removes keeping the wire, Shift+D copies,
      // M mutes, H folds, Shift+A adds where the pointer is, F frames, V views on the canvas.
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("input, select, textarea, [role=slider], [role=menu]")) return;
        const key = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
        const run = (f: () => void) => {
          e.preventDefault();
          e.stopPropagation();
          f();
        };
        if (grab.current) {
          if (e.key === "Enter") run(() => endGrab(true));
          else if (e.key === "Escape") run(() => endGrab(false));
          // Undo or redo while moving: the move is put back first, then the app's undo runs.
          else if (mod && (key === "z" || key === "y")) endGrab(false);
          return;
        }
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) run(menuFromKeys);
        else if (key === "x" && mod) run(() => act.dissolve());
        else if (key === "j" && mod) run(() => act.frame());
        else if (key === "c" && mod && sel.length) run(() => copyNodes(target, sel));
        else if (key === "v" && mod) {
          run(() => {
            const at = pointer.current, r = wrap.current!.getBoundingClientRect();
            const made = pasteNodes(target, flow.screenToFlowPosition({ x: at.x + r.left, y: at.y + r.top }));
            if (made.length) (forceSel.current = made), useNodesUI.setState({ selected: made[made.length - 1] });
          });
        }
        else if (e.key === "Delete" || e.key === "Backspace" || (key === "x" && !mod && !e.altKey)) run(remove);
        else if (mod || e.altKey) return;
        else if (key === "d" && e.shiftKey) run(() => act.duplicate());
        else if (key === "a" && e.shiftKey) {
          run(() => {
            const at = pointer.current;
            setMenu({ kind: "add", ...at, flow: flow.screenToFlowPosition({ x: at.x + wrap.current!.getBoundingClientRect().left, y: at.y + wrap.current!.getBoundingClientRect().top }) });
          });
        } else if (e.shiftKey) return;
        else if (key === "m") run(() => act.mute());
        else if (key === "h") run(() => act.fold());
        else if (key === "v") run(() => act.view());
        else if (key === "g") run(() => act.grab());
        else if (key === "f") {
          // F frames the selected nodes (or everything, with nothing selected).
          run(() => (sel.length ? frameOn(sel) : fit()));
        }
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        onReconnectStart={() => (moved.current = false)}
        onReconnect={onReconnect}
        onReconnectEnd={onReconnectEnd}
        isValidConnection={valid}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onNodeContextMenu={(e, node) => {
          if (node.id === BOX) return;
          e.preventDefault();
          if (node.type === "frame") {
            const r = wrap.current!.getBoundingClientRect();
            setNodeMenu({ x: e.clientX - r.left, y: e.clientY - r.top, ids: [node.id], frame: true });
            return;
          }
          const ids = sel.includes(node.id) ? sel : [node.id];
          if (!sel.includes(node.id)) useNodesUI.setState({ selected: node.id });
          const r = wrap.current!.getBoundingClientRect();
          setNodeMenu({ x: e.clientX - r.left, y: e.clientY - r.top, ids });
        }}
        onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
        onEdgeMouseLeave={(_, e) => setHoverEdge((h) => (h === e.id ? null : h))}
        onEdgeClick={(_, e) => (setEdgeSel(e.id), useNodesUI.setState({ selected: null }))}
        // Double-click a wire: a Reroute there, to bend it by.
        onEdgeDoubleClick={(ev, e) => {
          const w = wireOf(graph, e.id);
          if (w) rerouteWire(target, w, flow.screenToFlowPosition({ x: ev.clientX, y: ev.clientY }));
        }}
        onPaneClick={() => (setEdgeSel(null), useNodesUI.setState({ selected: null }), setMenu(null))}
        // Shift-, Ctrl- or Cmd-click (or drag) adds to the selection.
        multiSelectionKeyCode={["Shift", "Meta", "Control"]}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          const r = wrap.current!.getBoundingClientRect();
          setMenu({ kind: "add", x: e.clientX - r.left, y: e.clientY - r.top, flow: flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
        }}
        deleteKeyCode={null}
        forceColorMode="dark"
        minZoom={0.3}
        maxZoom={1.6}
        // The wheel is handled above (a mouse wheel zooms, two fingers pan, pinch zooms). A left drag
        // on empty canvas selects with a box; the middle button (or Space + drag) pans.
        zoomOnScroll={false}
        zoomOnPinch={false}
        panOnScroll={false}
        panOnDrag={[1]}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        zoomOnDoubleClick={false}
        // A selected frame stays behind its nodes (React Flow would lift it above them).
        elevateNodesOnSelect={false}
        elevateEdgesOnSelect={false}
        connectionRadius={28}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--color-edge-strong)" />
        <ZoomVar wrap={wrap} />
      </ReactFlow>
      {cut && (
        <svg className="pointer-events-none absolute inset-0 z-20 size-full" aria-hidden>
          <polyline points={cut.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--color-danger)" strokeWidth={1.5} strokeDasharray="4 3" />
        </svg>
      )}
      {/* From an output, only nodes that read an input can take it; where it can only be read once, none that only vary from place to place. */}
      {menu?.kind === "add" && (
        <AddMenu
          at={menu}
          onPick={pick}
          onClose={() => setMenu(null)}
          only={menu.from ? (t) => PORTS[t].length > 0 : onePlaceOnly(menu.into) ? (t) => !SPATIAL.has(t) : undefined}
        />
      )}
      {menu?.kind === "inputs" && (!menu.from || inputSource) && (
        <SocketMenu
          at={menu}
          from={inputSource ? nameIn(inputSource) : undefined}
          sockets={(boxData.all ?? []).filter((s) => !menu.from || fitsBox(menu.from, s.kind)).map((s) => {
            const now = graph.nodes.find((n) => n.id === graph.plugs[s.id]);
            return { ...s, now: now && now.id !== menu.from ? nameIn(now) : undefined };
          })}
          onPick={pickInput}
          onClose={() => setMenu(null)}
        />
      )}
      {nodeMenu?.plug && (
        // Plugging from the keyboard: where this node's output can go, by name.
        <NodeMenu
          key="plug"
          at={nodeMenu}
          onClose={closeNodeMenu}
          items={plugTargets(nodeMenu.ids[nodeMenu.ids.length - 1]).map((p) => ({
            id: `${p.to}:${p.port}`,
            label: p.label,
            keys: p.now ? `now ${p.now}` : "",
            run: () => connect(target, nodeMenu.ids[nodeMenu.ids.length - 1], p.to, p.port),
          }))}
        />
      )}
      {nodeMenu?.frame && (
        <NodeMenu
          key="frame"
          at={nodeMenu}
          onClose={closeNodeMenu}
          items={[{ label: "Remove the frame (keeps its nodes)", keys: "X", run: () => removeFrames(target, nodeMenu.ids), danger: true }]}
        />
      )}
      {nodeMenu && !nodeMenu.plug && !nodeMenu.frame && (
        <NodeMenu
          key="main"
          at={nodeMenu}
          onClose={closeNodeMenu}
          items={[
            ...(plugTargets(nodeMenu.ids[nodeMenu.ids.length - 1]).length ? [{ label: "Plug into…", keys: "", run: () => setNodeMenu({ ...nodeMenu, plug: true }) }] : []),
            ...(target.kind === "zone" ? [{ label: viewing === nodeMenu.ids[nodeMenu.ids.length - 1] ? "Stop viewing on the canvas" : "View on the canvas", keys: "V", run: () => act.view(nodeMenu.ids) }] : []),
            { label: nodeMenu.ids.every((id) => graph.nodes.find((n) => n.id === id)?.fold) ? "Open" : "Fold", keys: "H", run: () => act.fold(nodeMenu.ids) },
            { label: nodeMenu.ids.every((id) => graph.nodes.find((n) => n.id === id)?.mute) ? "Unmute" : "Mute", keys: "M", run: () => act.mute(nodeMenu.ids) },
            { label: "Move", keys: "G", run: () => act.grab(nodeMenu.ids) },
            { label: "Duplicate", keys: "Shift D", run: () => act.duplicate(nodeMenu.ids) },
            { label: "Put in a frame", keys: "Ctrl J", run: () => act.frame(nodeMenu.ids) },
            { label: "Copy", keys: "Ctrl C", run: () => copyNodes(target, nodeMenu.ids) },
            { label: "Remove, keep the wire", keys: "Ctrl X", run: () => act.dissolve(nodeMenu.ids) },
            { label: "Remove", keys: "X", run: () => act.remove(nodeMenu.ids), danger: true },
          ]}
        />
      )}
      {refused && (
        <div role="status" className="pointer-events-none absolute z-20 border border-danger/60 bg-void px-2 py-1 text-micro text-danger" style={{ left: refused.x, top: refused.y }}>
          That would feed back into itself
        </div>
      )}
    </div>
    </div>
  );
}

/** The graph's zoom; clicking it goes back to 100% (reading size), where the view is. */
function ZoomButton({ onClick }: { onClick: () => void }) {
  const zoom = useViewportStore((s) => s.transform[2]);
  return (
    <button
      type="button"
      data-tip="Back to 100% (on the selected node)"
      aria-label={`Zoom ${Math.round(zoom * 100)}%: back to 100%`}
      onClick={onClick}
      className="h-7 w-12 font-mono text-micro text-muted tabular-nums hover:text-fg"
    >
      {Math.round(zoom * 100)}%
    </button>
  );
}

/** The graph with nodes and frames moved to `pos`. */
function movedGraph(g: ZoneGraph, pos: Map<string, { x: number; y: number }>): ZoneGraph {
  return {
    ...g,
    nodes: g.nodes.map((n) => (pos.has(n.id) ? { ...n, ...pos.get(n.id) } : n)),
    ...(g.frames ? { frames: g.frames.map((f) => (pos.has(f.id) ? { ...f, ...pos.get(f.id) } : f)) } : {}),
  };
}

/** Whether segments ab and cd cross. */
function crosses(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }) {
  const s = (p: typeof a, q: typeof a, r: typeof a) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return s(a, b, c) * s(a, b, d) < 0 && s(c, d, a) * s(c, d, b) < 0;
}

/** The graph's zoom as a CSS variable, so sockets keep a screen-sized target (styles.css). */
function ZoomVar({ wrap }: { wrap: React.RefObject<HTMLDivElement | null> }) {
  const zoom = useViewportStore((s) => s.transform[2]);
  useEffect(() => wrap.current?.style.setProperty("--flow-zoom", String(zoom)), [zoom, wrap]);
  return null;
}

/** The graph's keys, listed (every one also has its place in a menu or a button). */
const KEYS: [string, string][] = [
  ["Mouse wheel, pinch", "Zoom"],
  ["Two-finger scroll", "Pan (Ctrl or Cmd: zoom)"],
  ["Middle drag, Space drag", "Pan"],
  ["Drag on empty canvas", "Select with a box (Shift adds)"],
  ["Shift A", "Add a node where the pointer is"],
  ["Drag from a socket", "Plug in, or pick a node to make, wired"],
  ["Double-click a wire", "Add a Reroute to bend it by"],
  ["Ctrl right-drag", "Cut the wires the line crosses"],
  ["G", "Move the selection with the pointer"],
  ["Alt drag", "Lift a node out of its wires"],
  ["Shift D", "Duplicate, then place the copies"],
  ["Ctrl C, Ctrl V", "Copy and paste (into any zone)"],
  ["X, Delete", "Remove"],
  ["Ctrl X", "Remove, keep the wire"],
  ["Ctrl J", "Put the selection in a frame"],
  ["M", "Mute: pass the input through"],
  ["H", "Fold to title and ports"],
  ["V", "View the node's values on the canvas"],
  ["F", "Frame the selection (or everything)"],
  ["Menu key, Shift F10", "The node's menu"],
];
function KeysHelp() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as globalThis.Node) && setOpen(false);
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Keys for the graph"
        data-tip="Keys for the graph"
        onClick={() => setOpen((o) => !o)}
        className={cn("h-7 px-1.5 text-micro hover:text-fg", open ? "text-fg" : "text-muted")}
      >
        Keys
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Keys for the graph"
          className="absolute top-8 right-0 z-30 w-[300px] max-w-[calc(100vw-24px)] border border-edge-strong bg-void p-2 shadow-float"
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setOpen(false))}
        >
          {KEYS.map(([k, what]) => (
            <div key={k} className="flex items-baseline gap-2 py-0.5 text-micro">
              <span className="w-[112px] shrink-0 font-mono text-fg">{k}</span>
              <span className="text-muted">{what}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const measuredOf = (prev: Node[], id: string) => {
  const was = prev.find((p) => p.id === id);
  return was?.measured ? { measured: was.measured } : {};
};

/** A socket's name, told apart from another of the mode's with the same name (Swing the shape, Swing the setting). */
function socketLabel(all: SocketDef[], sk: SocketDef) {
  return all.some((other) => other.id !== sk.id && other.label === sk.label)
    ? `${sk.label} (${sk.kind === "setting" ? "setting" : sk.kind === "reach" ? "mask" : "shape"})`
    : sk.label;
}

function socketFor(t: Target, socket: string): SocketDef | undefined {
  if (t.kind === "signal") return { id: "out", label: "Signal", kind: "swell", domain: "loop", lo: 0, hi: 1, hint: "" };
  const z = useStore.getState().zones.find((x) => x.id === t.id);
  return z ? socketsOf(z.behaviour).find((s) => s.id === socket) : undefined;
}

// ---------------------------------------------------------------------------
// Zone and scene views
// ---------------------------------------------------------------------------

function useFrameCtx(target: Target, graph: ZoneGraph, zone: Zone | null): Ctx {
  const art = useStore((s) => s.image);
  const frame = useStore((s) => s.frame);
  const settings = useStore((s) => s.settings);
  const labelsVersion = useStore((s) => s.labelsVersion);
  useCompileTick((t) => t.tick);
  const compiled = zone && art ? compiledZones(useStore.getState(), labelsVersion).get(zone.id) ?? null : null;
  // What the zone works on: an effect on an empty layer reads the picture below it.
  const image = zone && art ? pictureOf(useStore.getState(), labelsVersion, zone.id) : art;
  const ph = playhead({ frame, settings });
  // The scene's loop length and frames, as they are now (spans and Hold read them), not as the last render left them.
  sceneSockets(settings);
  return useMemo(() => ({ zone, img: image, compiled, graph, target, ph }), [zone, image, compiled, graph, target, ph, settings]); // eslint-disable-line react-hooks/exhaustive-deps
}

function ZoneView({ zone }: { zone: Zone }) {
  const graph = zone.graph ?? EMPTY;
  const target = useMemo<Target>(() => ({ kind: "zone", id: zone.id }), [zone.id]);
  const loopSeconds = useStore((s) => s.settings.loopSeconds);
  const showSettings = useNodesUI((u) => u.settings);
  const pluggedOnly = useNodesUI((u) => u.pluggedOnly);
  // A node of another zone viewed on the canvas stops when this zone opens.
  useEffect(() => {
    const v = useNodesUI.getState().view;
    if (v && v.zone !== zone.id) useNodesUI.setState({ view: null });
  }, [zone.id]);
  const ctx = useFrameCtx(target, graph, zone);
  const def = getBehaviour(zone.behaviour);
  const boxData = useMemo<BoxData>(() => {
    const all = socketsOf(zone.behaviour);
    const layout = boxLayout(zone);
    const field = (id: string) => fieldRow(zone, def.params.find((p) => p.id === id)!, loopSeconds);
    const labelOf = (sk: SocketDef) => socketLabel(all, sk);
    const plugged = layout.plugged.map((id) => {
      const sk = socketOf(zone.behaviour, id)!;
      // Named by the node the wire comes from (through any Reroutes).
      const text = titleOf(sourceThrough(graph, graph.plugs[id]) ?? { id: "", type: "value", x: 0, y: 0 });
      return { id, label: labelOf(sk), kind: sk.kind, plugged: true, text, hint: sk.hint, unfold: true };
    });
    // Only what's plugged in (Blender's Ctrl H), when asked and there's something plugged.
    const only = pluggedOnly && plugged.length > 0;
    return {
      title: zone.name,
      sub: def.label,
      icon: <ModeIcon id={zone.behaviour} size={14} />,
      rows: [...(only ? [] : layout.fields.map(field)), ...plugged],
      more: only ? undefined : { open: showSettings, rows: layout.more.map(field) },
      all: layout.offered.map((sk) => ({ id: sk.id, label: labelOf(sk), kind: sk.kind, hint: sk.hint })),
      only: plugged.length ? { on: only, hidden: only ? layout.fields.length + layout.more.length : 0 } : undefined,
    };
  }, [zone, graph, loopSeconds, showSettings, pluggedOnly, def]);
  return (
    <NodeCtx.Provider value={ctx}>
      <ReactFlowProvider key={zone.id}>
        <Editor target={target} graph={graph} boxData={boxData} />
      </ReactFlowProvider>
    </NodeCtx.Provider>
  );
}

/** With no zone selected: every zone, on every layer, that has nodes, and what they play, top first as the timeline lists them. Picking one opens it. */
function ZonesWithNodes() {
  const zones = useStore((s) => s.zones);
  const others = useStore((s) => s.others);
  const layers = useStore((s) => s.layers);
  const active = useStore((s) => s.activeLayer);
  // As the timeline: a group holds zones only when animated as one.
  const list = layers.filter((l) => !isGroup(l) || l.merged).flatMap((l) => (l.id === active ? zones : others[l.id]?.zones ?? []).filter((z) => z.graph?.nodes.length).map((z) => ({ layer: l.id, z }))).reverse();
  // Zones of the same name (on different layers) are told apart by their layer.
  const named = new Map<string, number>();
  for (const { z } of list) named.set(z.name, (named.get(z.name) ?? 0) + 1);
  if (!list.length) {
    return <div className="flex flex-1 items-center justify-center px-4 text-center text-mini text-muted">No zone uses nodes yet. Select a zone to add some.</div>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      <div className="px-1.5 pb-1 text-micro text-muted">Zones with nodes</div>
      {list.map(({ layer, z }) => {
        const all = socketsOf(z.behaviour);
        const plugged = all.filter((sk) => z.graph!.plugs[sk.id]).map((sk) => socketLabel(all, sk));
        return (
          <button
            key={`${layer}:${z.id}`}
            type="button"
            onClick={() => (pickZone(layer, z.id), useNodesUI.setState({ scene: false, selected: null }))}
            className="flex w-full items-center gap-2 px-1.5 py-1 text-left text-mini text-fg hover:bg-raised"
          >
            <span className="flex shrink-0"><ModeIcon id={z.behaviour} size={12} /></span>
            <span className="max-w-[60%] min-w-0 truncate">{z.name}{named.get(z.name)! > 1 && <span className="text-faint"> · {layers.find((l) => l.id === layer)?.name}</span>}</span>
            <span className={cn("min-w-0 flex-1 truncate text-right text-micro", plugged.length ? "text-accent" : "text-faint")}>
              {plugged.length ? plugged.join(" · ") : "not plugged in"}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const SIGNAL_HINT = "One rhythm many zones share: one wind for the trees, the grass and the flags, so they move together";

function SceneView() {
  const signals = useStore((s) => s.settings.signals);
  const chosen = useNodesUI((u) => u.signal);
  const sig = signals?.find((s) => s.id === chosen) ?? signals?.[0];
  const target = useMemo<Target>(() => ({ kind: "signal", id: sig?.id ?? "" }), [sig?.id]);
  const graph = sig?.graph ?? EMPTY;
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId) ?? null);
  const zones = useStore((s) => s.zones);
  const users = useMemo(() => zones.filter((z) => sig && z.graph?.nodes.some((n) => n.type === "signal" && n.signal === sig.id)).map((z) => z.name), [zones, sig]);
  const ctx = useFrameCtx(target, graph, zone);
  const boxData = useMemo<BoxData>(() => ({
    title: sig?.name ?? "",
    sub: "Scene signal",
    rows: [{ id: "out", label: "Signal", kind: "swell", plugged: !!graph.plugs.out, text: graph.plugs.out ? titleOf(sourceThrough(graph, graph.plugs.out) ?? { id: "", type: "value", x: 0, y: 0 }) : "Nothing", hint: "What every zone using this signal reads.", unfold: false }],
    plot: true,
  }), [sig, graph]);
  const newSignal = () => useNodesUI.setState({ signal: addSignal(signals?.length ? `Signal ${signals.length + 1}` : "Scene wind").id, selected: null });
  if (!sig) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5">
        <span className="text-mini text-muted">No scene signals yet</span>
        <Tip label={SIGNAL_HINT}>
          <Button onClick={newSignal} className="h-7 px-2 text-mini">
            <PlusIcon size={10} /> Scene signal
          </Button>
        </Tip>
      </div>
    );
  }
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-edge px-3 py-1.5 text-mini">
        {(signals ?? []).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => useNodesUI.setState({ signal: s.id, selected: null })}
            className={cn("h-6 border px-2", s.id === sig?.id ? "border-accent/60 text-accent" : "border-edge text-soft hover:text-fg")}
          >
            {s.name}
          </button>
        ))}
        <Tip side="bottom" label={SIGNAL_HINT}>
          <Button onClick={newSignal} className="h-6 px-2 text-mini">
            <PlusIcon size={10} /> Signal
          </Button>
        </Tip>
        {sig && (
          <>
            <span className="flex-1" />
            <input
              aria-label="Signal name"
              value={sig.name}
              onChange={(e) => renameSignal(sig.id, e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              className="h-6 w-28 border border-edge-strong bg-void px-1.5 text-mini text-fg outline-none focus:border-accent/70"
            />
            <button
              type="button"
              data-tip="Remove this signal (zones using it lose it; Undo brings it back)"
              className="h-6 border border-danger/40 px-2 text-mini text-danger hover:bg-danger/10"
              onClick={() => {
                const gone = sig, at = (signals ?? []).indexOf(sig);
                removeSignal(sig.id);
                // Undo puts this signal back where it was (not whatever was done last).
                useStore.getState().notify(`Removed ${gone.name}`, {
                  label: "Undo",
                  run: () => {
                    const now = useStore.getState().settings.signals ?? [];
                    if (now.some((x) => x.id === gone.id)) return;
                    useStore.getState().setSettings({ signals: [...now.slice(0, at), gone, ...now.slice(at)] });
                    useNodesUI.setState({ signal: gone.id });
                  },
                });
              }}
            >
              Remove
            </button>
          </>
        )}
      </div>
      <NodeCtx.Provider value={ctx}>
        <ReactFlowProvider key={sig.id}>
          <Editor target={target} graph={graph} boxData={boxData} />
        </ReactFlowProvider>
      </NodeCtx.Provider>
      <div
        className="shrink-0 truncate border-t border-edge px-3 py-1.5 text-micro text-muted"
        data-tip={users.length ? users.join(", ") : "In a zone, add a Scene signal node and pick this signal"}
      >
        {users.length ? `Used by ${users.join(", ")}` : "Not used by any zone yet"}
      </div>
    </>
  );
}

export function NodesPanel() {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId) ?? null);
  const scene = useNodesUI((u) => u.scene);
  const width = useNodesUI((u) => u.width);
  const showScene = scene;

  const aside = useRef<HTMLElement>(null);
  const startResize = (e: React.PointerEvent) => {
    // From the width it shows (a small window caps it), not the one asked for.
    const x0 = e.clientX, w0 = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().width;
    const move = (ev: PointerEvent) => useNodesUI.setState({ width: Math.min(1100, Math.max(340, w0 + x0 - ev.clientX)) });
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      refit();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <aside
      ref={aside}
      aria-label="Nodes"
      className="@container relative flex min-h-0 shrink-0 flex-col border-l border-edge bg-surface"
      // In a small window the canvas keeps about 340px beside it.
      style={{ width: `max(280px, min(${width}px, calc(100cqw - 340px)))` }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the nodes panel"
        aria-valuenow={Math.round(width)}
        aria-valuemin={340}
        aria-valuemax={1100}
        tabIndex={0}
        onPointerDown={startResize}
        // Left widens, right narrows (the panel grows leftward).
        onKeyDown={(e) => {
          const d = e.key === "ArrowLeft" ? 20 : e.key === "ArrowRight" ? -20 : 0;
          if (!d) return;
          e.preventDefault();
          e.stopPropagation();
          const shown = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().width;
          useNodesUI.setState({ width: Math.min(1100, Math.max(340, shown + d)) });
          refit();
        }}
        className="group absolute inset-y-0 -left-1 z-10 w-2 cursor-ew-resize touch-none outline-none"
      >
        {/* The line lights up while it's hovered or held, as on the inspector's and timeline's edges. */}
        <span className="absolute inset-y-0 left-[2px] w-[3px] bg-accent opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100" />
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-edge px-3">
        {/* In a narrow panel the tabs keep the room; the title goes. */}
        <span className="mr-2 hidden shrink-0 text-small font-medium text-fg @[360px]:inline">Nodes</span>
        {/* Tabs: the active one is outlined, the other is plain text, so neither reads as an action. */}
        <div role="tablist" aria-label="Show" className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={!showScene}
            data-tip={zone?.name}
            onClick={() => useNodesUI.setState({ scene: false, selected: null })}
            className={cn("h-6 max-w-[160px] min-w-12 truncate border px-2 text-mini", !showScene ? "border-accent/60 bg-accent/10 text-accent" : "border-transparent text-soft hover:text-fg")}
          >
            {zone ? zone.name : "Zones"}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={showScene}
            onClick={() => useNodesUI.setState({ scene: true, selected: null, view: null })}
            className={cn("h-6 shrink-0 border px-2 text-mini", showScene ? "border-accent/60 bg-accent/10 text-accent" : "border-transparent text-soft hover:text-fg")}
          >
            Scene signals
          </button>
        </div>
        <span className="flex-1" />
        <IconButton label="Close the nodes panel" onClick={toggleNodes}>
          <CloseIcon size={12} />
        </IconButton>
      </div>
      {showScene ? <SceneView /> : zone ? <ZoneView key={zone.id} zone={zone} /> : <ZonesWithNodes />}
      {/* Every hint here (data-tip) in the app's own tooltip. */}
      <PanelTips root={aside} />
    </aside>
  );
}
