import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EFFECTS, LIGHT_MODES, getBehaviour } from "../engine/behaviours";
import type { BehaviourId } from "../engine/types";
import { Tip, cn } from "../ui/primitives";
import { ModeIcon } from "../ui/ModeIcon";
import type { ModeKind } from "../theme";
import { PRESETS, type Preset } from "../presets";
import { effectOnly, handDrawn, useStore } from "../store";

type PickerTab = "natural" | "classic" | "presets";
/** The picker's tabs: modes that move the art's pixels, effects that draw over it, and presets. */
type ViewTab = "move" | "fx" | "presets";
const tabOf = (id: BehaviourId): ViewTab => (EFFECTS.has(id) ? "fx" : "move");
/** The groups as one tab shows them: only its kind of mode, empty groups left out. */
const groupsFor = (tab: ViewTab) =>
  GROUPS.map((g) => ({ label: g.label, ids: g.ids.filter((id) => tabOf(id) === tab) })).filter((g) => g.ids.length);

export const GROUPS: { tab: PickerTab; label: string; ids: BehaviourId[] }[] = [
  { tab: "natural", label: "Nature", ids: ["leaves", "falling", "rain", "snow", "drip", "grass", "hanging", "wind", "water", "clouds"] },
  { tab: "natural", label: "Life", ids: ["breathe", "bob", "boil"] },
  { tab: "natural", label: "Light", ids: LIGHT_MODES },
  { tab: "natural", label: "Fire, smoke & sparkle", ids: ["fire", "smoke", "flicker", "shimmer", "cycle", "stars", "particles"] },
  { tab: "natural", label: "UI & items", ids: ["shine", "sparkle", "glow", "letters"] },
  { tab: "classic", label: "Stretch & squash", ids: ["stretch", "bounce", "pulse"] },
  { tab: "classic", label: "Turn & sway", ids: ["rotate", "lean", "turn", "wave"] },
  { tab: "classic", label: "Fade", ids: ["dissolve"] },
];

let lastTab: ViewTab = "move";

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
  const q = query.trim().toLowerCase();
  const found = q
    ? GROUPS.flatMap((g) => g.ids).filter((id, k, all) => all.indexOf(id) === k).filter((id) => {
        const b = getBehaviour(id);
        return allowed(id) && (b.label.toLowerCase().includes(q) || b.blurb.toLowerCase().includes(q));
      })
    : null;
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
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && found?.length) onPick(found[0]);
          // Esc clears the search first, then closes the list.
          if (e.key === "Escape" && query) {
            e.stopPropagation();
            setQuery("");
          }
        }}
        placeholder="Find a mode"
        aria-label="Find a mode"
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
        {found ? (
          found.length ? (
            <div className="grid grid-cols-2 gap-0.5">
              {found.map((id, k) => {
                const b = getBehaviour(id);
                // The first match is what Enter picks, so it's lit like the add menu's.
                return <Row key={id} kind mode={id} title={b.label} sub={b.blurb} active={current === id} next={k === 0} onClick={() => onPick(id)} />;
              })}
            </div>
          ) : (
            <p className="px-1 py-1 text-mini text-muted">No mode matches</p>
          )
        ) : tab === "presets"
          ? PRESETS.filter((g) => g.items.some((p) => allowed(p.behaviour))).map((g) => (
              <Group key={g.label} label={g.label}>
                {g.items.filter((p) => allowed(p.behaviour)).map((p) => (
                  <Row key={p.id} preset mode={p.behaviour} title={p.label}
                    sub={`${p.blurb} (${getBehaviour(p.behaviour).label})`} onClick={() => onPick(p.behaviour, p)} />
                ))}
              </Group>
            ))
          : groupsFor(tab).map((g) => ({ ...g, ids: g.ids.filter(allowed) })).filter((g) => g.ids.length).map((g) => (
              <Group key={g.label} label={g.label}>
                {g.ids.map((id) => {
                  const b = getBehaviour(id);
                  return <Row key={id} mode={id} title={b.label} sub={b.blurb} active={current === id} onClick={() => onPick(id)} />;
                })}
              </Group>
            ))}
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
function Row({ mode, title, sub, active, kind, preset, next, onClick }: { mode: BehaviourId; title: string; sub: string; active?: boolean; kind?: boolean; preset?: boolean; next?: boolean; onClick: () => void }) {
  const k: ModeKind = preset ? "preset" : EFFECTS.has(mode) ? "fx" : "move";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={!!active}
      // What it does, on hover: the row shows the name only.
      title={sub}
      className={cn(
        "group flex min-w-0 items-center gap-2 px-1.5 py-1 text-left text-mini outline-none hover:bg-raised focus-visible:bg-raised",
        active ? "bg-accent/10 text-accent" : next ? "bg-raised text-fg" : "text-fg",
      )}
    >
      <span className={cn("flex shrink-0", active || next ? TINT[k] : cn("text-faint", HOVER_TINT[k]))}>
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
