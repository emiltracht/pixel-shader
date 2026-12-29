import { create } from "zustand";
import { getBehaviour, param, paramVisible, type ParamDef } from "../engine/behaviours";
import { trackValue, zoneAt, zoneTracks } from "../engine/keys";
import {
  EASE_CODES, NODE_LABEL, PORTS, curveAt, newNodeId, socketOf, socketsOf, unlisted, zoneCycles,
  type CurvePt, type NodeType, type Port, type SceneSignal, type SNode, type SocketDef, type SocketKind, type ZoneGraph,
} from "../engine/sockets";
import type { CompiledZone } from "../engine/compile";
import { builtInLead } from "../engine/render";
import type { BehaviourId, PixelImage, Zone } from "../engine/types";
import { compiledZones, pictureOf } from "../runtime";
import { playhead, useStore } from "../store";
import { cycles } from "../engine/util";

/**
 * The nodes panel beside the canvas: the selected zone opened up (its
 * sockets, and the nodes plugged into them), or the scene's shared signals.
 */
const UI_KEY = "pixel-shader:nodes-panel";
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(UI_KEY) ?? "{}") as { open?: boolean; width?: number; settings?: boolean; pluggedOnly?: boolean; viewRange?: "loop" | "frame" };
  } catch {
    return {};
  }
})();

export interface NodesUI {
  open: boolean;
  /** The zone's box lists only what's plugged in. */
  pluggedOnly: boolean;
  /** A node shown over the art on the canvas (its value at the playhead). */
  view: { zone: number; node: string } | null;
  /** The canvas view's grey scale: lowest to highest over the whole loop (steady), or at this frame only. */
  viewRange: "loop" | "frame";
  width: number;
  /** The zone's settings listed on its box (folded away by default). */
  settings: boolean;
  /** Showing the scene's signals instead of the zone. */
  scene: boolean;
  /** The signal shown in the scene view. */
  signal: string | null;
  selected: string | null;
}

export const useNodesUI = create<NodesUI>(() => ({
  open: !!saved.open, width: saved.width ?? 560, settings: !!saved.settings, pluggedOnly: !!saved.pluggedOnly, view: null, viewRange: saved.viewRange === "frame" ? "frame" : "loop", scene: false, signal: null, selected: null,
}));
useNodesUI.subscribe((s) => {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({ open: s.open, width: s.width, settings: s.settings, pluggedOnly: s.pluggedOnly, viewRange: s.viewRange }));
  } catch {
    /* storage unavailable */
  }
});

/** The canvas fits itself again once the panel has opened or closed. */
export const refit = () => requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event("pixel-shader:fit"))));

export const toggleNodes = () => {
  // Closing lets go of the selection, so opening again starts on the whole graph.
  useNodesUI.setState((s) => ({ open: !s.open, ...(s.open ? { selected: null, view: null } : {}) }));
  refit();
};

/** Opens the panel on a zone (from the inspector), optionally on one socket's node. */
export function openNodes(zoneId?: number, socket?: string) {
  const s = useStore.getState();
  if (zoneId !== undefined && s.selectedZoneId !== zoneId) s.selectZone(zoneId);
  const z = s.zones.find((x) => x.id === zoneId);
  const node = z && socket ? z.graph?.plugs[socket] : undefined;
  const wasOpen = useNodesUI.getState().open;
  useNodesUI.setState({ open: true, scene: false, selected: node ?? null });
  if (!wasOpen) refit();
}

// ---------------------------------------------------------------------------
// What's being edited: a zone's graph or a scene signal's
// ---------------------------------------------------------------------------

export type Target = { kind: "zone"; id: number } | { kind: "signal"; id: string };

export const EMPTY: ZoneGraph = { nodes: [], plugs: {} };

export function graphOf(t: Target, s = useStore.getState()): ZoneGraph {
  if (t.kind === "zone") return s.zones.find((z) => z.id === t.id)?.graph ?? EMPTY;
  return s.settings.signals?.find((x) => x.id === t.id)?.graph ?? EMPTY;
}

/** Saves a graph (undoable). An empty zone graph is dropped, so the zone is as plain as before. */
export function setGraph(t: Target, g: ZoneGraph, tag?: string) {
  const s = useStore.getState();
  if (t.kind === "zone") {
    const empty = !g.nodes.length && !Object.keys(g.plugs).length && !g.frames?.length;
    s.updateZone(t.id, { graph: empty ? undefined : g }, tag ?? `graph:${t.id}`);
  } else {
    const signals = (s.settings.signals ?? []).map((x) => (x.id === t.id ? { ...x, graph: g } : x));
    s.setSettings({ signals });
  }
}

export const editGraph = (t: Target, f: (g: ZoneGraph) => ZoneGraph, tag?: string) => setGraph(t, f(graphOf(t)), tag);

export const patchNode = (t: Target, id: string, patch: Partial<SNode>, tag?: string) =>
  editGraph(t, (g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }), tag ?? `node:${id}:${Object.keys(patch).join(",")}`);

/** Whether node `a` reads (through its inputs, however far back) node `b`. */
export function reads(g: ZoneGraph, a: string, b: string, seen = new Set<string>()): boolean {
  if (a === b) return true;
  if (seen.has(a)) return false;
  seen.add(a);
  const n = g.nodes.find((x) => x.id === a);
  return !!n?.in && Object.values(n.in).some((from) => !!from && reads(g, from, b, seen));
}

/** The graph with `from` wired into a socket of the box ("socket") or a port of another node. */
function wiredIn(g: ZoneGraph, from: string, to: string, port: string): ZoneGraph {
  if (to === BOX) return { ...g, plugs: { ...g.plugs, [port]: from } };
  if (reads(g, from, to)) return g;
  return { ...g, nodes: g.nodes.map((n) => (n.id === to ? { ...n, in: { ...n.in, [port]: from } } : n)) };
}

/** The graph with nothing wired into that socket or port. */
function unwired(g: ZoneGraph, to: string, port: string): ZoneGraph {
  if (to === BOX) {
    const plugs = { ...g.plugs };
    delete plugs[port];
    return { ...g, plugs };
  }
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.id !== to || !n.in) return n;
      const ins = { ...n.in };
      delete ins[port as Port];
      return { ...n, in: Object.keys(ins).length ? ins : undefined };
    }),
  };
}

/** Wires `from` into a socket of the box ("socket") or a port of another node. */
export const connect = (t: Target, from: string, to: string, port: string) => editGraph(t, (g) => wiredIn(g, from, to, port), `wire:${to}:${port}`);

export const disconnect = (t: Target, to: string, port: string) => editGraph(t, (g) => unwired(g, to, port), `unwire:${to}:${port}`);

/** A wire's end moved from one socket to another, in one undo step. */
export const rewire = (t: Target, from: string, was: { to: string; port: string }, now: { to: string; port: string }) =>
  editGraph(t, (g) => wiredIn(unwired(g, was.to, was.port), from, now.to, now.port), `rewire:${was.to}:${was.port}`);

/** Takes nodes out with every wire from them. Nodes nothing uses any more stay (they may be wired again). */
export function removeNodes(t: Target, ids: string[], frames: string[] = []) {
  const gone = new Set(ids);
  editGraph(t, (g) => {
    const out: ZoneGraph = {
      ...g,
      nodes: g.nodes.filter((n) => !gone.has(n.id)).map((n) => {
        if (!n.in) return n;
        const ins = Object.fromEntries(Object.entries(n.in).filter(([, from]) => !gone.has(from!)));
        return { ...n, in: Object.keys(ins).length ? ins : undefined };
      }),
      plugs: Object.fromEntries(Object.entries(g.plugs).filter(([, id]) => !gone.has(id))),
    };
    // Frames selected with them go in the same step.
    if (frames.length && out.frames) {
      out.frames = out.frames.filter((f) => !frames.includes(f.id));
      if (!out.frames.length) delete out.frames;
    }
    return out;
  }, `remove:${[...ids, ...frames].join(",")}`);
  useNodesUI.setState({ selected: null });
}

/** The id the zone's (or signal's) own box goes by in the editor. */
export const BOX = "box";

/** Where a node's output goes: sockets of the box, and ports of other nodes. */
function consumersOf(g: ZoneGraph, id: string) {
  const out: { to: string; port: string }[] = [];
  for (const [socket, from] of Object.entries(g.plugs)) if (from === id) out.push({ to: BOX, port: socket });
  for (const n of g.nodes) for (const [port, from] of Object.entries(n.in ?? {})) if (from === id) out.push({ to: n.id, port });
  return out;
}

/** The node wired into a node's first wired port, if any (what it passes on when muted or dissolved). */
const firstInput = (n: SNode) => PORTS[n.type].map((p) => n.in?.[p]).find(Boolean);

/**
 * Takes nodes out but keeps the chain: whatever fed a node's first port now
 * feeds what the node fed (Blender's Delete with Reconnect). A node with
 * nothing coming in is simply removed.
 */
export function dissolve(t: Target, ids: string[]) {
  editGraph(t, (g0) => {
    let g = g0;
    for (const id of ids) {
      const n = g.nodes.find((x) => x.id === id);
      if (!n) continue;
      const from = firstInput(n);
      const uses = consumersOf(g, id);
      g = { ...g, nodes: g.nodes.filter((x) => x.id !== id) };
      for (const u of uses) g = from ? wiredIn(unwired(g, u.to, u.port), from, u.to, u.port) : unwired(g, u.to, u.port);
    }
    return g;
  }, `dissolve:${ids.join(",")}:${Date.now()}`);
  useNodesUI.setState({ selected: null });
}

/**
 * Lifts nodes out of their wires, keeping the chain: what fed a node's first
 * port now feeds what the node fed (Blender's Alt-drag). Wires between the
 * lifted nodes themselves stay.
 */
export function detachGraph(g0: ZoneGraph, ids: string[]): ZoneGraph {
  let g = g0;
  const lifted = new Set(ids);
  // What feeds a lifted node from outside the lifted ones: back along first inputs, in the graph as it was.
  const upstream = (id: string) => {
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at && lifted.has(at) && !seen.has(at)) {
      seen.add(at);
      const n = g0.nodes.find((x) => x.id === at);
      at = n ? firstInput(n) : undefined;
    }
    return at && !lifted.has(at) ? at : undefined;
  };
  for (const id of ids) {
    const n = g.nodes.find((x) => x.id === id);
    if (!n) continue;
    const from = upstream(id);
    for (const u of consumersOf(g, id)) {
      if (lifted.has(u.to)) continue;
      g = unwired(g, u.to, u.port);
      if (from) g = wiredIn(g, from, u.to, u.port);
    }
    for (const p of PORTS[n.type]) {
      const f = g.nodes.find((x) => x.id === id)?.in?.[p];
      if (f && !lifted.has(f)) g = unwired(g, id, p);
    }
  }
  return g;
}

/** Takes out several wires ("to:port" each) in one undo step (Ctrl right-drag across them). */
export function cutWires(t: Target, wires: { to: string; port: string }[]) {
  if (!wires.length) return;
  editGraph(t, (g) => wires.reduce((acc, w) => unwired(acc, w.to, w.port), g), `cut:${Date.now()}`);
}

/** A Reroute put into a wire at `at` (double-click on a wire): a bend to route it by. */
export function rerouteWire(t: Target, wire: { from: string; to: string; port: string }, at: { x: number; y: number }) {
  if (!room(t, 1)) return;
  const n = freshNode("reroute", undefined, { x: at.x - 12, y: at.y - 7 });
  editGraph(t, (g) => insertGraph({ ...g, nodes: [...g.nodes, n] }, n.id, wire) ?? g, `reroute:${n.id}`);
}

// ---------------------------------------------------------------------------
// Frames: labelled boxes grouping nodes
// ---------------------------------------------------------------------------

/** A frame round nodes `ids` (their drawn boxes: `box(id)`), with room for its label. Returns its id. */
export function addFrame(t: Target, ids: string[], box: (id: string) => { x: number; y: number; w: number; h: number } | null): string | null {
  const b = ids.map(box).filter((x): x is NonNullable<typeof x> => !!x);
  if (!b.length) return null;
  const pad = 20, head = 28;
  const x0 = Math.min(...b.map((r) => r.x)) - pad, y0 = Math.min(...b.map((r) => r.y)) - pad - head;
  const x1 = Math.max(...b.map((r) => r.x + r.w)) + pad, y1 = Math.max(...b.map((r) => r.y + r.h)) + pad;
  const f = { id: newNodeId(), label: "Frame", x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
  editGraph(t, (g) => ({ ...g, frames: [...(g.frames ?? []), f] }), `frame:${f.id}`);
  return f.id;
}
export function patchFrame(t: Target, id: string, patch: Partial<{ label: string; x: number; y: number; w: number; h: number }>, tag?: string) {
  editGraph(t, (g) => ({ ...g, frames: g.frames?.map((f) => (f.id === id ? { ...f, ...patch } : f)) }), tag ?? `frame:${id}:${Object.keys(patch).join(",")}`);
}
export function removeFrames(t: Target, ids: string[]) {
  editGraph(t, (g) => {
    const frames = g.frames?.filter((f) => !ids.includes(f.id));
    const out = { ...g, frames };
    if (!frames?.length) delete out.frames;
    return out;
  }, `unframe:${ids.join(",")}`);
}

/** Copies of nodes, a little down and right; wires between the copied nodes are copied too. Returns the new ids. */
export function duplicate(t: Target, ids: string[]): string[] {
  const g = graphOf(t);
  const pick = g.nodes.filter((n) => ids.includes(n.id));
  if (!pick.length || !room(t, pick.length)) return [];
  const map = new Map(pick.map((n) => [n.id, newNodeId()]));
  const copies = pick.map((n): SNode => {
    const ins = Object.fromEntries(Object.entries(n.in ?? {}).filter(([, from]) => map.has(from!)).map(([p, from]) => [p, map.get(from!)!]));
    const c: SNode = { ...n, id: map.get(n.id)!, x: n.x + 32, y: n.y + 32, in: Object.keys(ins).length ? ins : undefined };
    if (!c.in) delete c.in;
    return c;
  });
  setGraph(t, { ...g, nodes: [...g.nodes, ...copies] }, `duplicate:${ids.join(",")}:${Date.now()}`);
  return copies.map((c) => c.id);
}

/** Nodes copied with Ctrl+C (and the wires between them), for pasting into any zone or signal. */
let clipboard: SNode[] = [];
export function copyNodes(t: Target, ids: string[]) {
  clipboard = graphOf(t).nodes.filter((n) => ids.includes(n.id)).map((n) => ({ ...n }));
}
/** Pastes the copied nodes with their top left at `at`; returns the new ids. */
export function pasteNodes(t: Target, at: { x: number; y: number }): string[] {
  if (!clipboard.length || !room(t, clipboard.length)) return [];
  const g = graphOf(t);
  const map = new Map(clipboard.map((n) => [n.id, newNodeId()]));
  const x0 = Math.min(...clipboard.map((n) => n.x)), y0 = Math.min(...clipboard.map((n) => n.y));
  const copies = clipboard.map((n): SNode => {
    const ins = Object.fromEntries(Object.entries(n.in ?? {}).filter(([, from]) => map.has(from!)).map(([p, from]) => [p, map.get(from!)!]));
    const c: SNode = { ...n, id: map.get(n.id)!, x: Math.round(at.x + n.x - x0), y: Math.round(at.y + n.y - y0), in: Object.keys(ins).length ? ins : undefined };
    if (!c.in) delete c.in;
    return c;
  });
  setGraph(t, { ...g, nodes: [...g.nodes, ...copies] }, `paste:${Date.now()}`);
  return copies.map((c) => c.id);
}

/**
 * Puts a node into a wire: the wire's source feeds the node's first port and
 * the node feeds where the wire went. Null when it can't (no port, already
 * wired, or it would loop).
 */
export function insertGraph(g: ZoneGraph, id: string, wire: { from: string; to: string; port: string }): ZoneGraph | null {
  const n = g.nodes.find((x) => x.id === id);
  const port = n && PORTS[n.type][0];
  if (!n || !port || wire.from === id || wire.to === id) return null;
  if (reads(g, wire.from, id) || (wire.to !== BOX && reads(g, id, wire.to))) return null;
  const fed = wiredIn(g, wire.from, id, port);
  return wiredIn(fed, id, wire.to, wire.port);
}
export function insertOnWire(t: Target, id: string, wire: { from: string; to: string; port: string }) {
  const g = insertGraph(graphOf(t), id, wire);
  if (g) setGraph(t, g, `insert:${id}:${Date.now()}`);
}

/** Mutes (or unmutes, when all are muted) nodes. */
export function toggleMute(t: Target, ids: string[]) {
  const g = graphOf(t);
  const on = !ids.every((id) => g.nodes.find((n) => n.id === id)?.mute);
  setGraph(t, { ...g, nodes: g.nodes.map((n) => (ids.includes(n.id) ? withFlag(n, "mute", on) : n)) }, `mute:${ids.join(",")}:${Date.now()}`);
}

/** Folds nodes to their title and ports (or opens them again). */
export function toggleFold(t: Target, ids: string[]) {
  const g = graphOf(t);
  const on = !ids.every((id) => g.nodes.find((n) => n.id === id)?.fold);
  setGraph(t, { ...g, nodes: g.nodes.map((n) => (ids.includes(n.id) ? withFlag(n, "fold", on) : n)) }, `fold:${ids.join(",")}:${Date.now()}`);
}

function withFlag(n: SNode, k: "mute" | "fold", on: boolean): SNode {
  const c = { ...n };
  if (on) c[k] = true;
  else delete c[k];
  return c;
}

/**
 * Tidies the nodes into columns that read left to right: those plugged into
 * the box next to it, what feeds them one column further out, and so on.
 * Each node sits level with what it feeds where there's room; nodes that
 * feed nothing go in a column of their own. `height` is each node's drawn
 * height; `inY` how far down a node (or the box) its input `port` sits.
 */
/** How far apart Tidy's columns are (and where new nodes go): nodes are 200 wide, leaving 100 for the wires. */
export const COLUMN = 300;

export function arrange(t: Target, height: (id: string) => number, inY: (id: string, port: string) => number, width: (id: string) => number = () => 200) {
  editGraph(t, (g) => {
    // Which nodes each frame holds now, so it can follow them.
    const inside = (g.frames ?? []).map((f) => ({
      f,
      ids: g.nodes.filter((n) => n.x >= f.x && n.y >= f.y && n.x + width(n.id) <= f.x + f.w && n.y + height(n.id) <= f.y + f.h).map((n) => n.id),
    }));
    const depth = new Map<string, number>();
    for (const id of Object.values(g.plugs)) depth.set(id, 1);
    // Out from the box: a node is one column further than the furthest node it feeds.
    for (let pass = 0; pass < g.nodes.length + 1; pass++) {
      let moved = false;
      for (const m of g.nodes) {
        const d = depth.get(m.id);
        if (d === undefined) continue;
        for (const from of Object.values(m.in ?? {})) {
          if (from && (depth.get(from) ?? 0) < d + 1 && d + 1 <= 32) (depth.set(from, d + 1), (moved = true));
        }
      }
      if (!moved) break;
    }
    const deepest = Math.max(0, ...depth.values());
    const at = new Map<string, { x: number; y: number }>();
    // Columns 100px apart (nodes are 200 wide), so wires between them don't run together.
    const gap = 24, W = COLUMN;
    // Level with the highest input it feeds (its output sits 14px down its title).
    const want = (n: SNode): number => {
      let best = Infinity;
      for (const [socket, from] of Object.entries(g.plugs)) if (from === n.id) best = Math.min(best, inY(BOX, socket) - 14);
      for (const m of g.nodes) {
        const pm = at.get(m.id);
        for (const [port, from] of Object.entries(m.in ?? {})) if (from === n.id && pm) best = Math.min(best, pm.y + inY(m.id, port) - 14);
      }
      return Number.isFinite(best) ? best : n.y;
    };
    // Each column as wide as its widest node (resized ones too), with the same room for wires.
    let right = 0;
    for (let d = 1; d <= deepest + 1; d++) {
      const col = g.nodes.filter((n) => (depth.get(n.id) ?? deepest + 1) === d).map((n) => ({ n, y: want(n) })).sort((a, b) => a.y - b.y);
      if (!col.length) continue;
      const wide = Math.max(...col.map(({ n }) => width(n.id)));
      const x = right - (W - 200) - wide;
      right = x;
      let bottom = -Infinity;
      for (const { n, y } of col) {
        const top = Math.max(y, bottom + gap);
        at.set(n.id, { x: Math.round(x + wide - width(n.id)), y: Math.round(top) });
        bottom = top + height(n.id);
      }
    }
    const nodes = g.nodes.map((n) => ({ ...n, ...at.get(n.id) }));
    const frames = inside.map(({ f, ids }) => {
      const ns = nodes.filter((n) => ids.includes(n.id));
      if (!ns.length) return f;
      const pad = 20, head = 28;
      const x0 = Math.min(...ns.map((n) => n.x)) - pad, y0 = Math.min(...ns.map((n) => n.y)) - pad - head;
      const x1 = Math.max(...ns.map((n) => n.x + width(n.id))) + pad, y1 = Math.max(...ns.map((n) => n.y + height(n.id))) + pad;
      return { ...f, x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
    });
    return { ...g, nodes, ...(frames.length ? { frames } : {}) };
  }, `arrange:${Date.now()}`);
}

// ---------------------------------------------------------------------------
// New nodes
// ---------------------------------------------------------------------------

/** A node of `type`, set up to suit the socket it's for (its range), if any. */
export function freshNode(type: NodeType, sk?: Pick<SocketDef, "lo" | "hi" | "kind">, at = { x: 0, y: 0 }): SNode {
  const lo = sk?.lo ?? 0, hi = sk?.hi ?? 1;
  const n: SNode = { id: newNodeId(), type, x: Math.round(at.x), y: Math.round(at.y) };
  switch (type) {
    case "value": n.v = sk ? lo + (hi - lo) / 2 : 1; break;
    case "curve": Object.assign(n, { lo, hi, smooth: true, pts: [[0, 0.2], [0.35, 1], [0.7, 0.4]] }); break;
    case "wave": Object.assign(n, { lo, hi, form: 0, cycles: 1, phase: 0 }); break;
    case "noise": Object.assign(n, { lo, hi, cycles: 4, seed: (Math.random() * 1e6) | 0 }); break;
    case "random": Object.assign(n, { lo: 0, hi: sk?.kind === "timing" ? 0.5 : 1, seed: (Math.random() * 1e6) | 0 }); break;
    case "gradient": Object.assign(n, { lo: 0, hi: sk?.kind === "timing" ? 0.5 : 1, angle: 0 }); break;
    case "radial": Object.assign(n, { lo: 0, hi: sk?.kind === "timing" ? 0.5 : 1, cx: 0.5, cy: 0.5 }); break;
    case "bright": case "edge": case "map": Object.assign(n, { lo: 0, hi: sk?.kind === "timing" ? 0.5 : 1 }); break;
    case "mix": n.amount = 0.5; break;
    case "remap": Object.assign(n, { lo, hi }); break;
    case "steps": n.n = 4; break;
    case "delay": n.amount = 0.25; break;
    case "hold": n.n = 2; break;
    case "ease": Object.assign(n, { amount: 1, per: 0 }); break;
    case "pause": Object.assign(n, { at: 0, len: 0.25 }); break;
  }
  return n;
}

/** Adds a node; plugged into `socket` (of the box) or `port` of node `into`, if given. */
/** As many nodes as a graph keeps when it's saved and opened again (sanitizeGraph). */
export const MAX_NODES = 200;
/** Whether `more` nodes still fit; says so when they don't. */
function room(t: Target, more: number) {
  if (graphOf(t).nodes.length + more <= MAX_NODES) return true;
  useStore.getState().notify(`A graph holds at most ${MAX_NODES} nodes`);
  return false;
}

export function addNode(t: Target, n: SNode, into?: { to: string; port: string }) {
  if (!room(t, 1)) return;
  editGraph(t, (g) => {
    const nodes = [...g.nodes, n];
    if (!into) return { ...g, nodes };
    if (into.to === BOX) return { ...g, nodes, plugs: { ...g.plugs, [into.port]: n.id } };
    return { ...g, nodes: nodes.map((x) => (x.id === into.to ? { ...x, in: { ...x.in, [into.port]: n.id } } : x)) };
  }, `add:${n.id}`);
  useNodesUI.setState({ selected: n.id });
}

/**
 * A socket's built-in way, unfolded into a node you can edit: the built-in
 * curve drawn as points, a setting's value (or its keys) as a curve. The
 * zone's art (`img`, `c`) places a rolling built-in's shape in time; a
 * shape is drawn at the settings as they play at loop moment `ph` (keyed or
 * wired Gusts, Spread…).
 */
export function unfold(z: Zone, socket: string, img: PixelImage | null = null, c: CompiledZone | null = null, ph = 0): SNode | null {
  const sk = socketOf(z.behaviour, socket);
  if (!sk) return null;
  const def = getBehaviour(z.behaviour);
  const P = (id: string) => param(z.params, def, id);
  const at = { x: -300, y: 0 };
  if (sk.kind === "setting") {
    const p = def.params.find((x) => x.id === socket)!;
    const span = p.max - p.min || 1;
    const keys = zoneTracks(z)[socket];
    // Each key keeps its way out to the next (Hold, Linear, In, Out; Smooth is the curve's own).
    const pts: CurvePt[] = keys
      ? keys.map((k) => {
          const e = EASE_CODES.indexOf(k.ease ?? "smooth");
          return e > 0 ? [k.t, (k.v - p.min) / span, e] : [k.t, (k.v - p.min) / span];
        })
      : [[0, (P(socket) - p.min) / span]];
    void trackValue;
    return { ...freshNode("curve", sk, at), lo: p.min, hi: p.max, pts };
  }
  if ((sk.kind === "shape" || sk.kind === "swell") && sk.sample) {
    const now = zoneAt(z, ph);
    const Q = (id: string) => param(now.params, def, id);
    // Gusts swell this many times a loop (render.ts: gustCyc); the curve spans the whole loop.
    const reps = sk.kind === "swell" ? cycles(1) : 1;
    const N = Math.min(512, 128 * reps);
    // A node plays from the moment the wind first reaches the zone; the built-in is this far on by then.
    const lead = builtInLead(now, socket, img, c);
    const vals = Array.from({ length: N }, (_, i) => sk.sample!((((i * reps) / N + lead) % 1 + 1) % 1, Q));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 1e-6) (lo = Math.min(sk.lo, lo)), (hi = Math.max(sk.hi, hi));
    lo = Math.floor(lo * 100) / 100;
    hi = Math.ceil(hi * 100) / 100;
    const ys = vals.map((v) => (v - lo) / (hi - lo));
    const pts = fitPoints(ys);
    // A built-in that jumps back at the end of its cycle (a particle's life:
    // gone, then born bright) holds its last point, rather than easing back up.
    if (Math.abs(ys[N - 1] - ys[0]) > 0.5 && pts.length) {
      const [t, v] = pts[pts.length - 1];
      pts[pts.length - 1] = [t, v, EASE_CODES.indexOf("hold")];
    }
    return { ...freshNode("curve", sk, at), lo, hi, pts };
  }
  switch (sk.kind) {
    case "amount": return { ...freshNode("curve", sk, at), lo: 0, hi: 1, pts: [[0, 1]] };
    case "reach": return { ...freshNode("curve", sk, at), lo: 0, hi: 1, pts: [[0, 1]] };
    // Timing adds to Wave: a gradient along its direction that starts flat
    // (High 0), so nothing moves until you raise it.
    case "timing": {
      const dir = def.params.some((p) => p.id === "waveDir") ? P("waveDir") : 0;
      return { ...freshNode("gradient", sk, at), angle: dir, lo: 0, hi: 0 };
    }
    // The clock as it runs: a Delay of nothing, ready to shift or swap.
    case "time": return { ...freshNode("delay", sk, at), amount: 0 };
    default: return freshNode("curve", sk, at);
  }
}

/**
 * A few curve points that draw `ys` (one loop, evenly sampled): its peaks
 * and troughs first (eased between them, a sine is close to exact), each
 * stretch taking the way between points that fits it best (eased, straight,
 * in or out), then the sample furthest off, until every one is within 3%.
 */
export function fitPoints(ys: number[], tol = 0.03, most = 16): CurvePt[] {
  const N = ys.length;
  const at = (i: number) => ys[((i % N) + N) % N];
  const keep = new Set<number>();
  for (let i = 0; i < N; i++) {
    const a = at(i - 1), b = ys[i], c = at(i + 1);
    if ((b > a && b >= c) || (b < a && b <= c)) keep.add(i);
  }
  if (keep.size < 2) {
    keep.add(ys.indexOf(Math.max(...ys)));
    keep.add(ys.indexOf(Math.min(...ys)));
  }
  // More turns than points allowed (a busy shape): the ones furthest from the middle.
  if (keep.size > most) {
    const mean = ys.reduce((a, b) => a + b, 0) / N;
    const top = [...keep].sort((a, b) => Math.abs(ys[b] - mean) - Math.abs(ys[a] - mean)).slice(0, most);
    keep.clear();
    for (const i of top) keep.add(i);
  }
  const round = (v: number) => Number(v.toFixed(4));
  for (;;) {
    const idx = [...keep].sort((x, y) => x - y);
    const pts: CurvePt[] = idx.map((i) => [round(i / N), round(ys[i])]);
    // Each stretch (to the next point, round the seam): the ease that fits it best.
    let worst = -1, off = 0;
    idx.forEach((i0, k) => {
      const i1 = k + 1 < idx.length ? idx[k + 1] : idx[0] + N;
      let best = Infinity, bestCode = 0, bestAt = -1, bestOff = 0;
      for (const code of [0, 1, 2, 3]) {
        const trial = pts.slice();
        trial[k] = [pts[k][0], pts[k][1], code];
        let e = 0, eAt = -1;
        for (let i = i0 + 1; i < i1; i++) {
          const d = Math.abs(curveAt(trial, (i % N) / N, false) - at(i));
          if (d > e) (e = d), (eAt = i % N);
        }
        // Eased unless another way is clearly closer.
        if (e < best - 0.005) (best = e), (bestCode = code), (bestAt = eAt), (bestOff = e);
      }
      pts[k] = [pts[k][0], pts[k][1], bestCode];
      if (bestOff > off) (off = bestOff), (worst = bestAt);
    });
    if (off <= tol || keep.size >= most || worst < 0) {
      // All eased: plain points (the curve's own Eased); otherwise each keeps its way.
      return pts.every((p) => !p[2]) ? pts.map(([t, v]): CurvePt => [t, v]) : pts;
    }
    keep.add(worst);
  }
}

/**
 * "Between points" on a curve: Eased (1) or Straight (0) for every point, or
 * Per point (2) while points carry eases of their own (from keys, or a built-in fitted).
 * Picking Eased or Straight clears those.
 */
export const betweenOf = (n: SNode) => (n.pts?.some((p) => p[2] !== undefined) ? 2 : n.smooth === false ? 0 : 1);
export function betweenPatch(n: SNode, v: number): Partial<SNode> | null {
  if (v === 2) return null;
  return { smooth: v === 1, ...(betweenOf(n) === 2 ? { pts: n.pts!.map(([t, y]): CurvePt => [t, y]) } : {}) };
}

/** Rows of settings each node type shows under its preview. */
const FIELDS: Record<NodeType, number> = {
  value: 1, curve: 4, wave: 6, noise: 7, random: 3, gradient: 3, radial: 4, bright: 2, edge: 2, map: 2, signal: 2,
  add: 0, mul: 0, mix: 1, remap: 2, invert: 0, steps: 1, delay: 1, hold: 1, ease: 2, pause: 2, reroute: 0,
};
const TALL = new Set<NodeType>(["curve", "noise", "gradient", "radial", "bright", "edge", "random"]);
/** About how tall a node's box is (title, preview, ports, settings), before it's drawn. */
export function heightOf(n: Pick<SNode, "type">) {
  if (n.type === "reroute") return 14;
  const preview = n.type === "map" ? 200 : TALL.has(n.type) ? 72 : 40;
  return 28 + preview + PORTS[n.type].length * 20 + (PORTS[n.type].length ? 4 : 0) + FIELDS[n.type] * 24 + 12;
}

/** Room for one more node (`h` tall) left of the box, near row height `y`, clear of the others there. */
export function freeSpot(g: ZoneGraph, y = 0, h = 160) {
  // In Tidy's first column, so wires keep 100px between the nodes and the box.
  const x = -COLUMN, gap = 24;
  const near = g.nodes.filter((n) => Math.abs(n.x - x) < 240);
  let at = y;
  const hit = () => near.find((n) => at < n.y + heightOf(n) + gap && n.y < at + h + gap);
  for (let n = hit(); n; n = hit()) at = n.y + heightOf(n) + gap;
  return { x, y: at };
}

/** Plugs the socket's unfolded built-in into it. */
export function unfoldInto(z: Zone, socket: string) {
  const s = useStore.getState();
  // The zone as painted now (compiled here if the worker hasn't yet): it places the built-in in time.
  const c = s.image ? compiledZones(s as import("../store").Doc, s.labelsVersion, true).get(z.id) ?? null : null;
  const n = unfold(z, socket, s.image && pictureOf(s as import("../store").Doc, s.labelsVersion, z.id), c, playhead(s));
  if (n) plugNew(z, socket, n);
}

function plugNew(z: Zone, socket: string, n: SNode) {
  Object.assign(n, freeSpot(z.graph ?? EMPTY, 0, heightOf(n)));
  addNode({ kind: "zone", id: z.id }, n, { to: BOX, port: socket });
}

/** A ready-made start for a socket: a node set up for a common job. */
export interface Recipe {
  label: string;
  type: NodeType;
  /** On top of what `freshNode` sets up for the socket. */
  patch?: Partial<Omit<SNode, "id" | "type" | "x" | "y">>;
}

/** What each kind of socket is often used for, offered under it in the input picker. */
export const RECIPES: Record<SocketKind, readonly Recipe[]> = {
  timing: [
    { label: "Roll across", type: "gradient" },
    { label: "Each piece on its own", type: "random" },
    { label: "From the centre out", type: "radial" },
    // Bright high means later: turned round, the brightest go first.
    { label: "Brightest first", type: "bright", patch: { lo: 0.5, hi: 0 } },
  ],
  reach: [
    { label: "Fade in and out", type: "wave", patch: { cycles: 1, lo: 0, hi: 1 } },
    { label: "Only part of it", type: "gradient" },
    { label: "Paint where", type: "map" },
  ],
  time: [
    { label: "On twos", type: "hold" },
    { label: "Pause a while", type: "pause" },
    { label: "Ease", type: "ease" },
  ],
  shape: [{ label: "Jittery", type: "noise" }],
  swell: [{ label: "Random gusts", type: "noise" }],
  amount: [
    { label: "Bursts", type: "wave", patch: { form: 2, cycles: 4 } },
    // Up over most of the loop, held at full, then it starts again.
    { label: "Builds up", type: "curve", patch: { pts: [[0, 0], [0.9, 1, EASE_CODES.indexOf("hold")]] } },
  ],
  setting: [{ label: "Changes over the loop", type: "wave" }],
};

export function plugRecipe(z: Zone, socket: string, r: Recipe) {
  const sk = socketOf(z.behaviour, socket);
  if (sk) plugNew(z, socket, { ...freshNode(r.type, sk), ...r.patch });
}

// ---------------------------------------------------------------------------
// The zone's box
// ---------------------------------------------------------------------------

/** The settings artists reach for most in each mode, shown first on its box (after Speed, where it has one). */
export const KEY_FIELDS: Record<BehaviourId, readonly string[]> = {
  leaves: ["strength", "direction"], falling: ["count", "fall"], rain: ["count", "fall"], snow: ["count", "fall"], drip: ["count"],
  grass: ["strength", "direction"], hanging: ["strength", "direction"], wind: ["strength", "direction"], breathe: ["depth", "widen"],
  bob: ["strength", "direction"], water: ["strength", "ripples"], clouds: ["strength", "direction"], flicker: ["intensity", "jitter"],
  fire: ["strength", "intensity"], smoke: ["density", "direction"], shimmer: ["intensity", "direction"], shine: ["opacity", "width"],
  sparkle: ["count", "size"], glow: ["reach", "opacity"], light: ["direction", "steps"], relight: ["reach", "darkness"],
  wander: ["reach", "drift"], emit: ["reach", "brighten"], lightning: ["count", "steps"], shadows: ["direction", "steps"],
  caustics: ["scale", "steps"], rays: ["count", "steps"], letters: ["strength", "spread"], cycle: ["band", "direction"],
  boil: ["rate", "amount"], stars: ["count", "twinkle"], particles: ["count", "travel"], wave: ["strength", "direction"],
  stretch: ["strength", "volume"], rotate: ["angle"], lean: ["strength", "stiffness"], pulse: ["strength"], turn: ["angle"],
  bounce: ["strength", "squash"], dissolve: ["fade", "gone"],
};

export const keyFieldsOf = (b: BehaviourId): string[] => [...(getBehaviour(b).params.some((p) => p.id === "speed") ? ["speed"] : []), ...KEY_FIELDS[b]];

/**
 * What a zone's box lists, by id: its key settings as fields, then every
 * socket something is plugged into (unlisted ones too, so old graphs show),
 * then its other settings under More. Unplugged sockets that aren't settings
 * aren't listed (Add input offers them). Each id is listed once: a key
 * setting that's plugged in is listed as plugged, and a setting a plugged
 * socket plays instead (Gusts under Gust rhythm) isn't listed at all.
 */
export function boxLayout(z: Zone) {
  const def = getBehaviour(z.behaviour);
  const plugs = z.graph?.plugs ?? {};
  const sockets = socketsOf(z.behaviour);
  const plugged = sockets.filter((s) => plugs[s.id]).map((s) => s.id);
  const taken = new Set([...plugged, ...sockets.filter((s) => s.over && plugs[s.id]).map((s) => s.over!)]);
  // As the inspector shows them; the clip switch names another zone, so it stays there.
  const shown = (p: ParamDef) => p.kind !== "clip" && !taken.has(p.id) && paramVisible(p, z.params, def);
  const parallax = z.behaviour === "clouds" && z.params.mode === 1;
  const key = parallax ? ["pace", "layers"] : keyFieldsOf(z.behaviour);
  const fields = key.filter((id) => def.params.some((p) => p.id === id && shown(p)));
  const more = def.params.filter((p) => shown(p) && !key.includes(p.id)).map((p) => p.id);
  const controls = new Set([...fields, ...more]);
  const offered = sockets.filter((s) => {
    if (plugs[s.id]) return true;
    if (s.kind === "setting") return controls.has(s.id);
    if (parallax) return s.kind === "time";
    return !unlisted(z.behaviour, s);
  });
  return { fields, plugged, more, offered };
}

/** A node's name as its box shows it. */
export const titleOf = (n: SNode) => n.name || NODE_LABEL[n.type];

/** The node a wire really comes from: back through any Reroutes. */
export function sourceThrough(g: ZoneGraph, id: string | undefined): SNode | undefined {
  let n = id ? g.nodes.find((x) => x.id === id) : undefined;
  const seen = new Set<string>();
  while (n?.type === "reroute" && n.in?.in && !seen.has(n.id)) {
    seen.add(n.id);
    const from: string = n.in.in;
    n = g.nodes.find((x) => x.id === from);
  }
  return n;
}

/**
 * How much of the loop one unit of node `id`'s time is, as it plays: one
 * cycle of the motion when everything it feeds plays once a cycle (Swing,
 * Motion, Pulse…), otherwise the whole loop. Its previews span that much.
 */
export function spanOf(z: Zone | null, g: ZoneGraph, id: string): number {
  if (!z) return 1;
  const fed = socketsOf(z.behaviour).filter((s) => g.plugs[s.id] && reads(g, g.plugs[s.id], id));
  return fed.length && fed.every((s) => s.domain === "cycle") ? 1 / zoneCycles(z) : 1;
}

/** The same for what socket `id` itself plays: a cycle of the motion or the loop. */
export const socketSpan = (z: Zone | null, id: string) =>
  z && socketsOf(z.behaviour).find((s) => s.id === id)?.domain === "cycle" ? 1 / zoneCycles(z) : 1;

/** Where in its span (0..1) a node is at loop time `ph`. */
export const spanAt = (ph: number, span: number) => {
  const t = ph / span;
  return t - Math.floor(t);
};

/** What's plugged into a zone's socket, by name (through Reroutes; null: nothing). */
export function plugName(z: Zone, socket: string): string | null {
  const n = z.graph ? sourceThrough(z.graph, z.graph.plugs[socket]) : undefined;
  return n ? titleOf(n) : null;
}

/** Ports a node type reads, labelled. */
export const PORT_LABEL: Record<Port, string> = { a: "A", b: "B", f: "Mix", in: "In", by: "By" };
export const portsOf = (n: SNode) => PORTS[n.type];

// ---------------------------------------------------------------------------
// Scene signals
// ---------------------------------------------------------------------------

export function addSignal(name = "Scene wind"): SceneSignal {
  const s = useStore.getState();
  const out = freshNode("noise", { lo: 0, hi: 1, kind: "swell" }, { x: -300, y: 0 });
  out.cycles = 3;
  const sig: SceneSignal = { id: newNodeId(), name, graph: { nodes: [out], plugs: { out: out.id } } };
  s.setSettings({ signals: [...(s.settings.signals ?? []), sig] });
  return sig;
}

export function renameSignal(id: string, name: string) {
  const s = useStore.getState();
  s.setSettings({ signals: (s.settings.signals ?? []).map((x) => (x.id === id ? { ...x, name: name.slice(0, 60) } : x)) });
}

export function removeSignal(id: string) {
  const s = useStore.getState();
  const left = (s.settings.signals ?? []).filter((x) => x.id !== id);
  s.setSettings({ signals: left.length ? left : undefined });
  if (useNodesUI.getState().signal === id) useNodesUI.setState({ signal: left[0]?.id ?? null });
}
