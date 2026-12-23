import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { NODE_LABEL, type NodeType, type SocketKind } from "../engine/sockets";
import { cn } from "../ui/primitives";
import { RECIPES, type Recipe } from "./nodesUI";

/**
 * A menu over the graph: kept inside the panel wherever it was asked for,
 * closed by pointing outside it, and giving focus back to whatever had it
 * when it closes.
 */
function useMenuPlace(at: { x: number; y: number }, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  const close = useRef(onClose);
  close.current = onClose;
  // Once, on opening (playback re-renders every frame; focus mustn't jump about).
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as globalThis.Node) && close.current();
    window.addEventListener("pointerdown", down, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      if (was?.isConnected) was.focus();
    };
  }, []);
  useLayoutEffect(() => {
    const el = ref.current, room = el?.parentElement;
    if (!el || !room) return;
    setPos({
      x: Math.max(4, Math.min(at.x, room.clientWidth - el.offsetWidth - 4)),
      y: Math.max(4, Math.min(at.y, room.clientHeight - el.offsetHeight - 4)),
    });
  }, [at.x, at.y]);
  return { ref, pos };
}

// ---------------------------------------------------------------------------
// Add menu
// ---------------------------------------------------------------------------

/**
 * Grouped by what a node gives: a number that changes as the loop plays, one
 * that differs from pixel to pixel, maths on other nodes, or the clock bent.
 */
const MENU: { title: string; color: string; types: NodeType[] }[] = [
  // Blue, not the accent: the accent marks what's selected.
  { title: "Over time", color: "var(--color-preset)", types: ["curve", "wave", "noise", "signal"] },
  { title: "Across the zone", color: "var(--color-warn)", types: ["gradient", "radial", "bright", "edge", "random", "map"] },
  { title: "Combine", color: "var(--color-soft)", types: ["value", "add", "mul", "mix", "remap", "invert", "steps", "reroute"] },
  { title: "Retime", color: "var(--color-fx)", types: ["delay", "hold", "ease", "pause"] },
];
/**
 * A node's colour says what kind of node it is (its group in the add menu):
 * on its title bar and its preview. Sockets and wires stay neutral, since
 * any output plugs into any input.
 */
export const GROUP_COLOR = Object.fromEntries(MENU.flatMap((g) => g.types.map((t) => [t, g.color]))) as Record<NodeType, string>;
/** A CSS colour variable as RGB, for drawing into canvases. */
const rgbCache = new Map<string, [number, number, number]>();
export function rgbOf(cssVar: string): [number, number, number] {
  const hit = rgbCache.get(cssVar);
  if (hit) return hit;
  const hex = getComputedStyle(document.documentElement).getPropertyValue(cssVar.slice(4, -1)).trim();
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex);
  const rgb: [number, number, number] = m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [230, 233, 232];
  rgbCache.set(cssVar, rgb);
  return rgb;
}
/** What each node does, shown on hover in the menu. */
const BLURB: Record<NodeType, string> = {
  value: "One number", curve: "Draw it over the loop", wave: "Sine, square, saw…", noise: "Wanders at random, loops",
  gradient: "Rises across the zone", radial: "From a centre outward", bright: "Lit parts high, dark low", edge: "Edge low, middle high",
  random: "A number per piece", map: "Paint it yourself", signal: "One the whole scene shares",
  add: "A + B", mul: "A × B", mix: "From A to B", remap: "0..1 to Low..High", invert: "1 − In", steps: "In a few levels",
  delay: "Later (by a map: in order)", hold: "On twos, threes…", ease: "Slow at the ends", pause: "Stops a while",
  reroute: "A bend to route a wire by (or double-click a wire)",
};

/** More words each node answers to when you type in the menu. */
const ALSO: Record<NodeType, string> = {
  value: "number constant", curve: "draw keys shape", wave: "sine oscillate pulse", noise: "wind wobble jitter random",
  gradient: "direction sweep ramp order linear", radial: "circle centre distance", bright: "light luminance value", edge: "outline border inside",
  random: "per piece vary", map: "paint mask brush", signal: "wind shared global scene",
  add: "plus sum", mul: "times scale multiply", mix: "blend lerp", remap: "range scale map", invert: "flip reverse", steps: "quantize levels posterize",
  delay: "offset shift later order", hold: "twos threes stepped choppy", ease: "slow smooth", pause: "stop wait still rest",
  reroute: "bend dot elbow route wire",
};
const matches = (t: NodeType, q: string) => {
  const words = `${NODE_LABEL[t]} ${BLURB[t]} ${ALSO[t]}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => words.includes(w));
};

/**
 * The add menu: type to narrow it down, arrows and Enter to pick. It stays
 * inside the panel, and gives focus back to whatever had it when it closes.
 */
export function AddMenu({ at, onPick, onClose, only }: { at: { x: number; y: number }; onPick: (t: NodeType) => void; onClose: () => void; only?: (t: NodeType) => boolean }) {
  const { ref, pos } = useMenuPlace(at, onClose);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();
  const groups = MENU.map((g) => ({ ...g, types: g.types.filter((t) => (!only || only(t)) && matches(t, q)) })).filter((g) => g.types.length);
  const flat = groups.flatMap((g) => g.types);
  const cur = flat[Math.min(active, flat.length - 1)];
  const key = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter" && cur) onPick(cur);
    else if (cur && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !q) {
      // Left and right walk the two columns; with text typed they move the caret.
      e.preventDefault();
      const at = flat.indexOf(cur);
      setActive(Math.max(0, Math.min(flat.length - 1, at + (e.key === "ArrowRight" ? 1 : -1))));
    } else if (cur && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      // Up and down keep the column, running on from one group into the next.
      e.preventDefault();
      const rows = groups.flatMap((g) => Array.from({ length: Math.ceil(g.types.length / 2) }, (_, i) => g.types.slice(i * 2, i * 2 + 2)));
      const r = rows.findIndex((row) => row.includes(cur));
      const next = rows[(r + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length];
      setActive(flat.indexOf(next[Math.min(rows[r].indexOf(cur), next.length - 1)]));
    }
  };
  return (
    <div
      ref={ref}
      className="absolute z-20 flex w-[300px] max-w-[calc(100%-8px)] flex-col border border-edge-strong bg-void shadow-float"
      style={{ left: pos.x, top: pos.y, maxHeight: "calc(100% - 8px)" }}
    >
      <input
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={cur ? `${id}-${cur}` : undefined}
        aria-label="Find a node"
        placeholder="Find a node"
        value={q}
        onChange={(e) => (setQ(e.target.value), setActive(0))}
        onKeyDown={key}
        className="h-8 shrink-0 border-b border-edge bg-transparent px-2.5 text-mini text-fg outline-none placeholder:text-faint"
      />
      <div id={id} role="listbox" aria-label="Nodes" className="min-h-0 overflow-y-auto p-2">
        {groups.map((g) => (
          <div key={g.title} role="group" aria-label={g.title} className="mb-1.5 last:mb-0">
            <div className="flex items-center gap-1.5 px-1 pb-0.5 text-micro" style={{ color: g.color }}>
              <span className="size-1.5 shrink-0" style={{ background: g.color }} />
              {g.title}
            </div>
            <div className="grid grid-cols-2 gap-0.5">
              {g.types.map((t) => (
                <div
                  key={t}
                  id={`${id}-${t}`}
                  role="option"
                  aria-selected={t === cur}
                  onPointerEnter={() => setActive(flat.indexOf(t))}
                  onClick={() => onPick(t)}
                  data-tip={BLURB[t]}
                  className={cn("cursor-default px-1.5 py-1 text-left text-mini text-fg", t === cur && "bg-raised")}
                >
                  {NODE_LABEL[t]}
                </div>
              ))}
            </div>
          </div>
        ))}
        {!flat.length && <div className="px-1 py-1 text-mini text-muted">No node matches</div>}
      </div>
    </div>
  );
}

/** A node's right-click menu: what can be done to it, with its key. */
export function NodeMenu({ at, items, onClose }: { at: { x: number; y: number }; items: { id?: string; label: string; keys: string; run: () => void; danger?: boolean }[]; onClose: () => void }) {
  const { ref, pos } = useMenuPlace(at, onClose);
  useEffect(() => ref.current?.querySelector<HTMLButtonElement>("button")?.focus(), [ref]);
  return (
    <div
      ref={ref}
      role="menu"
      className="absolute z-20 flex w-[220px] flex-col overflow-y-auto border border-edge-strong bg-void py-1 shadow-float"
      style={{ left: pos.x, top: pos.y, maxHeight: "calc(100% - 8px)" }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const list = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
      }}
    >
      {items.map((it) => (
        <button
          key={it.id ?? it.label}
          type="button"
          role="menuitem"
          onClick={() => (onClose(), it.run())}
          className={cn("flex h-7 items-center justify-between gap-3 px-2.5 text-left text-mini outline-none hover:bg-raised focus-visible:bg-raised", it.danger ? "text-danger" : "text-fg")}
        >
          {it.label}
          <span className="font-mono text-micro text-faint">{it.keys}</span>
        </button>
      ))}
    </div>
  );
}

/** A socket the input picker offers, with the node plugged into it now (if another). */
export type InputChoice = { id: string; label: string; kind: SocketKind; hint: string; now?: string };

/**
 * The input picker (+ Add input…, or a wire dropped on the zone's box): each
 * socket the box offers (what it does on hover). With a dropped wire, picking a
 * socket plugs that node in. Without one, a socket gives its built-in as a
 * node to edit, and the recipes under it a node set up for a common job.
 * Either way, what was plugged in there is unplugged (it stays in the graph).
 */
export function SocketMenu({ at, sockets, from, onPick, onClose }: {
  at: { x: number; y: number }; sockets: InputChoice[]; from?: string; onPick: (socket: string, recipe?: Recipe) => void; onClose: () => void;
}) {
  const { ref, pos } = useMenuPlace(at, onClose);
  const [q, setQ] = useState("");
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const items = sockets.flatMap((s) => {
    const socketText = `${s.label} ${s.hint}`.toLowerCase();
    const matches = (text: string) => words.every((w) => text.includes(w));
    const socket: { s: InputChoice; r?: Recipe } = { s };
    // Settings only have the one recipe: listed together under it, not one heading each.
    if (s.kind === "setting" && !from) return matches(`${socketText} ${RECIPES.setting[0].label.toLowerCase()}`) ? [{ s, r: RECIPES.setting[0] }] : [];
    const recipes = from ? [] : RECIPES[s.kind].filter((r) => matches(`${socketText} ${r.label.toLowerCase()}`));
    return [...(matches(socketText) ? [socket] : []), ...recipes.map((r) => ({ s, r }))];
  });
  const group = (i: number) => (items[i].r && items[i].s.kind === "setting" ? "setting" : items[i].s.id);
  const exact = items.findIndex(({ s, r }) => (r && s.kind !== "setting" ? r.label : s.label).toLowerCase() === q.trim().toLowerCase());
  const cur = Math.min(active ?? Math.max(0, exact), items.length - 1);
  const key = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter" && items[cur]) onPick(items[cur].s.id, items[cur].r);
    else if (items.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const next = (cur + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
      setActive(next);
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
    }
  };
  return (
    <div
      ref={ref}
      className="absolute z-20 flex w-[300px] max-w-[calc(100%-8px)] flex-col border border-edge-strong bg-void shadow-float"
      style={{ left: pos.x, top: pos.y, maxHeight: "calc(100% - 8px)" }}
    >
      {from && <div className="shrink-0 truncate border-b border-edge px-2.5 py-1 text-micro text-muted">Plug {from} into…</div>}
      <input
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={items[cur] ? `${id}-${cur}` : undefined}
        aria-label="Find an input"
        placeholder="Find an input"
        value={q}
        onChange={(e) => (setQ(e.target.value), setActive(null))}
        onKeyDown={key}
        className="h-8 shrink-0 border-b border-edge bg-transparent px-2.5 text-mini text-fg outline-none placeholder:text-faint"
      />
      <div id={id} role="listbox" aria-label="Inputs" className="min-h-0 overflow-y-auto p-1">
        {items.map(({ s, r }, i) => (
          <Fragment key={`${s.id}:${r?.label ?? ""}`}>
            {i > 0 && group(i - 1) !== group(i) && <div aria-hidden className="mx-1.5 my-1 h-px bg-edge" />}
            {group(i) === "setting" && (i === 0 || group(i - 1) !== "setting") && (
              <div aria-hidden className="px-1.5 py-0.5 text-micro text-muted">
                {RECIPES.setting[0].label}
              </div>
            )}
            <div
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === cur}
              aria-label={`${r ? `${r.label} · ` : ""}${s.label}${s.now ? `, replaces ${s.now}` : ""}`}
              onPointerEnter={() => setActive(i)}
              onClick={() => onPick(s.id, r)}
              data-tip={r ? `A ${NODE_LABEL[r.type]} node, plugged into ${s.label}` : s.hint}
              className={cn(
                "flex h-6 cursor-default items-center gap-2 text-mini",
                r ? "pr-1.5 pl-4 text-soft" : "px-1.5 text-fg",
                i === cur && "bg-raised text-fg",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{r && s.kind !== "setting" ? (words.length ? `${r.label} · ${s.label}` : r.label) : s.label}</span>
              {!r && s.now && <span className="shrink-0 text-micro text-muted">replaces {s.now}</span>}
            </div>
          </Fragment>
        ))}
        {!items.length && <div className="px-1 py-1 text-mini text-muted">{sockets.length ? "No input matches" : "No input here can use it: it'd only be one number"}</div>}
      </div>
    </div>
  );
}
