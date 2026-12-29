import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EFFECTS, getBehaviour } from "../engine/behaviours";
import type { BehaviourId } from "../engine/types";
import { Tip, cn, stepInColumns } from "../ui/primitives";
import { ModeIcon } from "../ui/ModeIcon";
import type { ModeKind } from "../theme";
import { PRESETS, type Preset } from "../presets";
import { effectOnly, handDrawn, useStore } from "../store";
import { GROUPS } from "../zoneUI";

/** The picker's tabs: modes that move the art's pixels, effects that draw over it, and presets. */
type ViewTab = "move" | "fx" | "presets";
const tabOf = (id: BehaviourId): ViewTab => (EFFECTS.has(id) ? "fx" : "move");
/** The groups as one tab shows them: only its kind of mode, empty groups left out. */
const groupsFor = (tab: ViewTab) =>
  GROUPS.map((g) => ({ label: g.label, ids: g.ids.filter((id) => tabOf(id) === tab) })).filter((g) => g.ids.length);

/** One line of the list. */
type Item = { key: string; mode: BehaviourId; title: string; sub: string; preset?: Preset };
const itemOf = (id: BehaviourId): Item => ({ key: id, mode: id, title: getBehaviour(id).label, sub: getBehaviour(id).blurb });

let lastTab: ViewTab = "move";

/** After a new zone is picked: the art takes the focus, not the button that opened the list, so the next key goes to painting. */
export const focusStage = () => document.querySelector<HTMLElement>("[data-stage]")?.focus({ preventScroll: true });

export function BehaviourPicker({
  onPick, current, title,
}: { onPick: (b: BehaviourId, preset?: Preset) => void; current?: BehaviourId; /** A line above the search. */ title?: string }) {
  // Art animated by hand keeps its drawing: only effects that draw over it.
  const hand = useStore(handDrawn);
  const allowed = (id: BehaviourId) => !hand || effectOnly(id);
  if (hand) title = "Animated by hand: this layer takes effects only";
  const [tab, setTab] = useState<ViewTab>(() => (hand ? "fx" : current ? tabOf(current) : lastTab));
  const choose = (t: ViewTab) => {
    lastTab = t;
    setTab(t);
    setAt(null);
  };
  const list = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const atEnd = () => {
    const el = list.current;
    if (el) setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  };
  useLayoutEffect(atEnd, [tab]);
  // Type to find a mode by name or what it does, across every kind.
  const [query, setQuery] = useState("");
  // The line the arrow keys are on; null until one is pressed.
  const [at, setAt] = useState<number | null>(null);
  const listId = useId();
  const search = (text: string) => {
    setQuery(text);
    setAt(null);
  };
  const q = query.trim().toLowerCase();
  const found = q
    ? GROUPS.flatMap((g) => g.ids).filter((id, k, all) => all.indexOf(id) === k).filter((id) => {
        const b = getBehaviour(id);
        return allowed(id) && (b.label.toLowerCase().includes(q) || b.blurb.toLowerCase().includes(q));
      })
    : null;
  const groups: { label: string; items: Item[] }[] = (
    found
      ? [{ label: "", items: found.map(itemOf) }]
      : tab === "presets"
        ? PRESETS.map((g) => ({
            label: g.label,
            items: g.items.filter((p) => allowed(p.behaviour)).map((p) => ({
              key: p.id, mode: p.behaviour, title: p.label, sub: `${p.blurb} (${getBehaviour(p.behaviour).label})`, preset: p,
            })),
          }))
        : groupsFor(tab).map((g) => ({ label: g.label, items: g.ids.filter(allowed).map(itemOf) }))
  ).filter((g) => g.items.length);
  const items = groups.flatMap((g) => g.items);
  // What Enter picks. A search starts on its first match.
  const lit: Item | undefined = items[at ?? (found ? 0 : -1)];
  useLayoutEffect(() => {
    if (at !== null) list.current?.querySelector("[data-lit]")?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const onArrow = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!items.length || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const from = at ?? (found ? 0 : items.findIndex((it) => !it.preset && it.mode === current));
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      // Left and right still edit the text: they change column only from its end, and left only where there's a line to go back to.
      const { selectionStart, selectionEnd, value } = e.currentTarget;
      if (selectionStart !== value.length || selectionEnd !== value.length || (e.key === "ArrowLeft" && from <= 0)) return;
    } else if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    setAt(from < 0 ? (e.key === "ArrowUp" ? items.length - 1 : 0) : stepInColumns(groups.map((g) => g.items.length), from, e.key));
  };
  const row = (it: Item) => (
    <Row
      key={it.key}
      id={`${listId}-${it.key}`}
      kind={!!found}
      preset={!!it.preset}
      mode={it.mode}
      title={it.title}
      sub={it.sub}
      active={!it.preset && current === it.mode}
      lit={it === lit}
      onClick={() => onPick(it.mode, it.preset)}
    />
  );
  const tabs: { value: ViewTab; label: string; title: string }[] = [
    ...(hand ? [] : [{ value: "move" as const, label: "Motion", title: "Moves the art's own pixels: leaves, grass, water, breathing, sway…" }]),
    { value: "fx", label: "Effects", title: "Draws over the art without moving it: light, rain, snow, sparkle, glow…" },
    { value: "presets", label: "Presets", title: "Ready-made idle animations" },
  ];
  return (
    // It fills its popover edge to edge, like the nodes' add menu.
    <div className="-m-2 flex w-[340px] max-w-[calc(100vw-16px)] flex-col">
      {title && <div className="px-2.5 pt-2 pb-1 text-mini text-muted">{title}</div>}
      <input
        type="search"
        value={query}
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          onArrow(e);
          if (e.key === "Enter" && lit) {
            // Picking closes the list, and the same key press would then click the button that opened it.
            e.preventDefault();
            onPick(lit.mode, lit.preset);
          }
          // Esc clears the search first, then closes the list.
          if (e.key === "Escape" && query) {
            e.stopPropagation();
            search("");
          }
        }}
        placeholder="Find a mode"
        aria-label="Find a mode"
        aria-controls={listId}
        aria-activedescendant={lit && `${listId}-${lit.key}`}
        className={cn(
          "h-8 w-full shrink-0 border-b border-edge bg-transparent px-2.5 text-mini text-fg outline-none placeholder:text-faint",
          title && "border-t",
        )}
      />
      {/* Tabs as in the nodes panel: the chosen one outlined, the others plain text. Hidden while searching, which looks in all of them. */}
      {!found && (
        <div
          role="tablist"
          aria-label="Kind of mode"
          className="flex shrink-0 items-center gap-1 px-2 pt-2"
          onKeyDown={(e) => {
            const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
            if (!d) return;
            e.preventDefault();
            const next = tabs[(tabs.findIndex((t) => t.value === tab) + d + tabs.length) % tabs.length].value;
            choose(next);
            const row = e.currentTarget;
            requestAnimationFrame(() => row.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
          }}
        >
          {tabs.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={t.value === tab}
              tabIndex={t.value === tab ? 0 : -1}
              title={t.title}
              onClick={() => choose(t.value)}
              className={cn("h-6 border px-2 text-mini", t.value === tab ? "border-accent/60 bg-accent/10 text-accent" : "border-transparent text-soft hover:text-fg")}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div
        ref={list}
        id={listId}
        onScroll={atEnd}
        role={found ? undefined : "tabpanel"}
        className={cn(
          // One height for every tab, so the box doesn't resize (and the tabs don't
          // move under the mouse) when it switches. Searching hides the tabs, so the
          // list takes their 32px and the search field stays put too.
          "min-h-0 overflow-y-auto p-2 scrollbar-slim",
          found ? "h-[min(552px,calc(100vh-208px))]" : "h-[min(520px,calc(100vh-240px))]",
          // A fade at the bottom while there's more below.
          more && "[mask-image:linear-gradient(to_bottom,black_calc(100%-40px),transparent)]",
        )}
      >
        {!found
          ? groups.map((g) => <Group key={g.label} label={g.label}>{g.items.map(row)}</Group>)
          : items.length
            ? <div className="grid grid-cols-2 gap-0.5">{items.map(row)}</div>
            : <p className="px-1 py-1 text-mini text-muted">No mode matches</p>}
      </div>
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="mb-1.5 last:mb-0">
      {/* Stays in view while its modes scroll under it. */}
      <div className="sticky top-0 z-10 bg-void px-1 pb-0.5 text-micro text-muted">{label}</div>
      <div className="grid grid-cols-2 gap-0.5">{children}</div>
    </div>
  );
}

const TINT: Record<ModeKind, string> = { move: "text-accent", fx: "text-fx", preset: "text-preset" };
// Spelled out, so Tailwind sees each class.
const HOVER_TINT: Record<ModeKind, string> = {
  move: "group-hover:text-accent group-focus-visible:text-accent",
  fx: "group-hover:text-fx group-focus-visible:text-fx",
  preset: "group-hover:text-preset group-focus-visible:text-preset",
};

/**
 * A mode as a line of the list, like a node in the add menu. Its icon waits in
 * grey and takes its kind's colour when the row is lit, so the list stays as
 * quiet as the node names while each mode still has its picture.
 */
function Row({ id, mode, title, sub, active, kind, preset, lit, onClick }: { id: string; mode: BehaviourId; title: string; sub: string; active?: boolean; kind?: boolean; preset?: boolean; /** What Enter picks. */ lit?: boolean; onClick: () => void }) {
  const k: ModeKind = preset ? "preset" : EFFECTS.has(mode) ? "fx" : "move";
  return (
    <button
      id={id}
      type="button"
      data-lit={lit || undefined}
      onClick={onClick}
      aria-pressed={!!active}
      // What it does, on hover: the row shows the name only.
      title={sub}
      className={cn(
        // Scrolled to by the arrow keys, it stops clear of the group's name above and the fade below.
        "group flex min-w-0 scroll-mt-6 scroll-mb-10 items-center gap-2 px-1.5 py-1 text-left text-mini outline-none hover:bg-raised focus-visible:bg-raised",
        active ? cn("text-accent", lit ? "bg-accent/20" : "bg-accent/10") : lit ? "bg-raised text-fg" : "text-fg",
      )}
    >
      <span className={cn("flex shrink-0", active || lit ? TINT[k] : cn("text-faint", HOVER_TINT[k]))}>
        <ModeIcon id={mode} size={16} />
      </span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {/* The tab already says the kind; search results mix them, so there an effect is marked. */}
      {kind && k === "fx" && <span aria-hidden className="shrink-0 font-mono text-micro text-faint">FX</span>}
    </button>
  );
}

/** Whether a zone draws over the art (an effect) or moves it. */
export function KindTag({ effect, kind }: { effect?: boolean; kind?: ModeKind }) {
  const k: ModeKind = kind ?? (effect ? "fx" : "move");
  return (
    <Tip
      label={k === "fx"
        ? "Effect: draws over the art without moving it. It never takes pixels from moving zones."
        : k === "preset"
          ? "Made from a preset: ready-made settings you can still change."
          : "Moves the art's pixels. Zones painted over it move along."}
      side="right"
      className="shrink-0"
    >
      <span className={cn(
        // A filled pill, not a key-cap: what kind of zone, in its colour.
        "inline-flex h-[18px] items-center px-1.5 font-mono text-micro leading-none uppercase",
        k === "fx" ? "bg-fx/15 text-fx" : k === "preset" ? "bg-preset/15 text-preset" : "bg-accent/12 text-accent",
      )}>
        {k === "fx" ? "FX" : k === "preset" ? "Preset" : "Move"}
      </span>
    </Tip>
  );
}
