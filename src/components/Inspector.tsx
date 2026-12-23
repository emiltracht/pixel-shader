import { fpsText } from "../artFrames";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { kindColor } from "../ui/kind";
import { KeyButton, useZoneNow } from "./Keyframes";
import { keyable } from "../engine/keys";
import { plugged, socketsOf } from "../engine/sockets";
import { BOX, disconnect, openNodes, plugName } from "./nodesUI";
import { CARRIERS, CLIP_BASES, LIGHT_MODES, canRide, clipBase, getBehaviour, isClipped, isWholeLayer, markedPaint, param, paramVisible, type BehaviourDef, type ParamDef } from "../engine/behaviours";
import { frameCount, type BehaviourId, type Stamp, type Zone } from "../engine/types";
import { cycles } from "../engine/util";
import { stateOf } from "../engine/modes";
import { pixelsToCanvas } from "../io";
import { compiledZones, useCompileTick } from "../runtime";
import { useShallow } from "zustand/react/shallow";
import { usePrefs } from "../shortcuts";
import { belowOf, hoverZone, selectedZone, unhoverList, stackBlock, useStore, zoneCounts } from "../store";
import { useFont } from "../theme";
import {
  ChevronIcon, CloseIcon, CopyIcon, DiceIcon, DotsIcon, DownIcon, NodesIcon, PickerIcon, ResetIcon, SoloIcon, StackIcon, TrashIcon, UpIcon,
} from "../ui/icons";
import { AngleDial, Button, HintLabel, IconButton, Popover, Segmented, Slider, Tip, cn } from "../ui/primitives";
import { Keys } from "../ui/keys";
import { ModeIcon } from "../ui/ModeIcon";
import { BehaviourPicker } from "./ZonesPanel";
import { Part } from "../ui/grid";
import { LoopSettings } from "./StageChrome";
import { ExportBar } from "./ExportBar";

export function Inspector() {
  const zone = useStore(selectedZone);
  return (
    // Full height, down past the timeline, as in Final Cut's inspector; Export sits at its foot.
    <aside data-tour="inspector" className="col-[panel] row-span-3 row-start-3 flex min-h-0 flex-col">
      {zone ? <ZoneInspector key={zone.id} zone={zone} /> : <SceneInspector />}
      <ExportBar />
    </aside>
  );
}

/**
 * The zone's settings, in groups that read the same in every behaviour.
 * Anything not claimed by another group belongs to the first one.
 */
type GroupId = "main" | "direction" | "pieces" | "smoothing" | "more";
const GROUP_PARAMS: Partial<Record<GroupId, Set<string>>> = {
  // Where it goes, and how the wind behaves on the way.
  direction: new Set(["direction", "gusts", "spread"]),
  pieces: new Set(["split", "pieceSize", "variation", "stagger"]),
  // Both take the stiffness out: Wave rolls through each piece, Feather fades each step.
  smoothing: new Set(["wave", "waveFrom", "waveDir", "waveHold", "waveBand", "feather", "inbetween"]),
};
const GROUP_ORDER: GroupId[] = ["main", "direction", "pieces", "smoothing", "more"];
/** Behaviours that light or recolour instead of moving pixels: their first group is the Effect. */
const EFFECT_ONLY = new Set<BehaviourId>(["shine", "sparkle", "glow", "shimmer", "cycle", ...LIGHT_MODES]);

function groupOf(p: ParamDef, def: BehaviourDef): GroupId {
  // Which way it goes is never a fine detail: the dial gets its own group, near the top.
  if (p.id === "direction" && p.kind === "angle") return "direction";
  if (def.id === "rays" && ["layout", "sourceX", "sourceY", "opening", "variety"].includes(p.id)) return "direction";
  if (p.advanced) return "more";
  if (GROUP_PARAMS.smoothing!.has(p.id)) return "smoothing";
  // The direction's own group, named after it ("Wind", "Falls toward"…), when it has a dial.
  if (GROUP_PARAMS.direction!.has(p.id) && def.params.some((q) => q.id === "direction" && q.kind === "angle")) return "direction";
  // Variation, stagger… only make a Pieces group where there are pieces to split.
  if (GROUP_PARAMS.pieces!.has(p.id) && def.params.some((q) => q.id === "split")) return "pieces";
  return "main";
}

function groupTitle(g: GroupId, def: BehaviourDef) {
  switch (g) {
    case "main":
      return EFFECT_ONLY.has(def.id) ? "Effect" : "Motion";
    case "direction":
      return def.params.find((p) => p.id === "direction")!.label;
    case "pieces":
      return "Pieces";
    case "smoothing":
      return "Smoothing";
    case "more":
      return "Fine-tune";
  }
}

const ARROWS: [number, string][] = [[0, "→"], [45, "↗"], [90, "↑"], [135, "↖"], [180, "←"], [225, "↙"], [270, "↓"], [315, "↘"]];
/** "0° →": the angle, and the nearest arrow. */
function angleText(v: number) {
  const a = ((Math.round(v) % 360) + 360) % 360;
  return `${a}° ${ARROWS[Math.round(a / 45) % 8][1]}`;
}

/** One line for a folded group: its values, in order. */
function groupSummary(ps: ParamDef[], zone: Zone, def: BehaviourDef, loopSeconds: number) {
  // Folded, a group lists only what was changed in it; untouched, its head stays quiet.
  return ps
    .filter((p) => param(zone.params, def, p.id) !== p.default)
    .map((p) => {
      const v = param(zone.params, def, p.id);
      if (p.kind === "clip") return undefined;
      // Wave off says so once, instead of a 0% and its hidden settings.
      if (p.id === "wave" && v === 0) return "wave off";
      if (p.kind === "select") return p.options?.find((o) => o.value === v)?.label;
      if (p.kind === "angle") return p.id === "direction" ? undefined : `${Math.round(v)}°`;
      // Pixels and times read on their own; a bare percentage needs its name.
      const text = formatValue(p, v, loopSeconds);
      return p.format === "px" || p.format === "cycles" ? text : `${p.label.toLowerCase()} ${text}`;
    })
    .filter(Boolean)
    .join(", ");
}

/** Which groups are folded, remembered across zones and visits. Fine-tune starts folded. */
const GROUPS_KEY = "pixel-shader:inspector-groups";
function useOpenGroups() {
  const [open, setOpen] = useState<Partial<Record<GroupId, boolean>>>(() => {
    try {
      return JSON.parse(localStorage.getItem(GROUPS_KEY) || "{}");
    } catch {
      return {};
    }
  });
  // Folded at first except the main group, so the few sliders that matter most come first.
  const isOpen = (g: GroupId) => open[g] ?? (g === "main" || g === "direction");
  const toggle = (g: GroupId) => {
    const next = { ...open, [g]: !isOpen(g) };
    setOpen(next);
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify(next));
    } catch {}
  };
  return { isOpen, toggle };
}

/**
 * A group of settings under a tracked-caps head. Folded, the head shows its
 * values; `aside` stays in the head either way (the wind's angle, the split).
 */
function Group({ title, summary, changed, aside, open, onToggle, children }: { title: string; summary: string; changed?: boolean; aside?: ReactNode; open: boolean; onToggle: () => void; children?: ReactNode }) {
  return (
    <section className="border-t border-edge first:border-t-0">
      <div className="flex h-11 items-center gap-3 px-5">
        <button type="button" onClick={onToggle} aria-expanded={open} className="group flex h-full min-w-0 flex-1 items-center gap-3 text-left">
          <span className="flex shrink-0 items-center gap-2 text-small font-semibold text-fg transition-colors">
            {title}
            {/* Something in here was changed from its default. */}
            {changed && <span aria-label="changed" className="size-1.5 bg-accent" />}
          </span>
          <span className="min-w-0 flex-1 truncate text-right text-mini text-muted tabular-nums">{!open && summary}</span>
          {/* Every head reads the same: name, values, then the chevron last. */}
          {aside}
          <span className={cn("inline-flex text-muted transition group-hover:text-fg", !open && "-rotate-90")}>
            <ChevronIcon size={12} />
          </span>
        </button>
      </div>
      {open && children && <div className="flex flex-col gap-2 px-5 pb-5">{children}</div>}
    </section>
  );
}

function MenuItem({ children, onClick, disabled, tone, className }: { children: ReactNode; onClick: () => void; disabled?: boolean; tone?: "danger"; className?: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-8 w-full items-center gap-2.5 px-2 text-left text-small whitespace-nowrap hover:bg-elevated disabled:opacity-35 disabled:hover:bg-transparent",
        tone === "danger" ? "text-danger" : "text-fg",
        className,
      )}
    >
      {children}
    </button>
  );
}

function ZoneInspector({ zone }: { zone: Zone }) {
  const def = getBehaviour(zone.behaviour);
  const color = kindColor(zone);
  const v = useStore(
    useShallow((st) => ({
      loopSeconds: st.settings.loopSeconds,
      labelsVersion: st.labelsVersion,
      solo: st.solo,
      zones: st.zones,
      zoneIndex: st.zones.findIndex((z) => z.id === zone.id),
    })),
  );
  const s = { ...useStore.getState(), ...v };
  const [pickOpen, setPickOpen] = useState(false);
  // The ⋯ menu, and the picker it can switch to.
  const [menu, setMenu] = useState<null | "menu" | "onTop" | "stack">(null);
  const groups = useOpenGroups();
  const loopSeconds = v.loopSeconds;
  const zoneCount = v.zones.length;

  const count = useMemo(() => zoneCounts(useStore.getState())[zone.id], [v.labelsVersion, zone.id]);

  const visible = (p: ParamDef) => paramVisible(p, zone.params, def);
  const byGroup = new Map<GroupId, ParamDef[]>();
  for (const p of def.params) {
    if (!visible(p)) continue;
    const g = groupOf(p, def);
    // How it's split comes before what the pieces then do.
    const list = byGroup.get(g) ?? [];
    byGroup.set(g, p.id === "split" ? [p, ...list] : [...list, p]);
  }
  const shown = GROUP_ORDER.filter((g) => byGroup.has(g));
  const isSolo = s.solo === zone.id;
  const zoneIndex = v.zoneIndex;
  const stackOptions = stackTargets(v.zones, zone);
  const stacking = usePrefs((p) => p.stacking);
  const closeMenu = () => setMenu(null);

  return (
    <>
      {/* Header: which zone, what it does (its name is the behaviour unless renamed in the Zones list), and its painted area. */}
      <div className="shrink-0 space-y-3 px-5 pt-3.5 pb-4">
        <div className="flex h-8 items-center gap-1">
          {/* Back to the scene's loop, palette and preview. */}
          <button type="button" onClick={() => s.selectZone(null)} className="-ml-1.5 inline-flex h-8 items-center gap-1 px-1.5 text-mini text-muted hover:text-fg" title="Back to the scene (Esc)">
            <span className="inline-flex rotate-90"><ChevronIcon size={12} /></span> Scene
          </button>
          <span aria-hidden className="text-faint">/</span>
          <span className="flex-1 truncate pl-1 text-base font-semibold whitespace-nowrap text-fg">
            Zone <span className="ml-1 font-mono text-mini font-normal text-muted tabular-nums">{zoneCount - zoneIndex} of {zoneCount}</span>
          </span>
          {/* Top of the list first, as the count reads; only when there's another zone to go to. */}
          {zoneCount > 1 && <>
          <IconButton label="Zone above" side="left" disabled={zoneIndex === zoneCount - 1} onClick={() => s.selectZone(v.zones[zoneIndex + 1].id)} className="text-muted">
            <span className="inline-flex rotate-90"><ChevronIcon size={12} /></span>
          </IconButton>
          <IconButton label="Zone below" side="left" disabled={zoneIndex === 0} onClick={() => s.selectZone(v.zones[zoneIndex - 1].id)} className="text-muted">
            <span className="inline-flex -rotate-90"><ChevronIcon size={12} /></span>
          </IconButton>
          </>}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <div className="flex w-full">
              <button type="button" aria-haspopup="dialog" aria-expanded={pickOpen} aria-label={`${zone.name}: change behaviour`} onClick={() => setPickOpen((o) => !o)} className="group flex w-full min-w-0 items-center gap-2.5 text-left">
                <span
                  className={cn("flex size-10 shrink-0 items-center justify-center border bg-elevated transition-colors", pickOpen ? "border-faint" : "border-edge-strong group-hover:border-faint")}
                  style={{ color }}
                >
                  <ModeIcon id={def.id} size={20} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span className="truncate text-base leading-[22px] font-semibold text-fg">{zone.name}</span>
                    <span className="shrink-0 text-muted group-hover:text-fg"><ChevronIcon size={12} /></span>
                  </span>
                </span>
              </button>
            </div>
            <Popover label="Change behaviour" open={pickOpen} onClose={() => setPickOpen(false)} className="top-full mt-1">
              <BehaviourPicker
                title="Change behaviour"
                current={zone.behaviour}
                onPick={(b, preset) => {
                  s.setBehaviour(zone.id, b, preset);
                  setPickOpen(false);
                }}
              />
            </Popover>
          </div>
          <IconButton label={isSolo ? "Stop soloing" : "Solo: preview only this zone"} action="zone.solo" active={isSolo} onClick={() => s.set({ solo: isSolo ? null : zone.id })}>
            <SoloIcon />
          </IconButton>
          {/* Narrower windows leave the name more room: Reroll moves into More. */}
          <div className="hidden xl:flex">
            <IconButton label="Reroll: new random split and timing" onClick={() => s.reroll(zone.id)}>
              <DiceIcon />
            </IconButton>
          </div>
          <div className="relative">
            <IconButton label="More" active={menu !== null} onClick={() => setMenu((m) => (m ? null : "menu"))}>
              <DotsIcon />
            </IconButton>
              <Popover label="Zone menu" open={menu !== null} onClose={closeMenu} align="right" className="top-full mt-1">
                {menu === "onTop" ? (
                  <BehaviourPicker
                    title={`What should move on top of ${zone.name}?`}
                    onPick={(b, preset) => {
                      s.addZone(b, preset, zone.id);
                      closeMenu();
                    }}
                  />
                ) : menu === "stack" ? (
                  <div className="w-56 p-1">
                    <div className="px-1 pb-2 text-mini text-muted">Moves along with the zone it's on, and keeps its own motion.</div>
                    {stackOptions.map((z) => (
                      <MenuItem
                        key={z.id}
                        onClick={() => {
                          s.stackZone(zone.id, z.id);
                          closeMenu();
                        }}
                      >
                        <span style={{ color: kindColor(z) }}><ModeIcon id={z.behaviour} size={14} /></span>
                        <span className="truncate">{z.name}</span>
                      </MenuItem>
                    ))}
                  </div>
                ) : (
                  <div className="w-56 p-1">
                    <MenuItem className="xl:hidden" onClick={() => (s.reroll(zone.id), closeMenu())}>
                      <DiceIcon size={14} /> Reroll split and timing
                    </MenuItem>
                    <MenuItem onClick={() => (s.duplicateZone(zone.id), closeMenu())}>
                      <CopyIcon size={14} /> Duplicate settings
                    </MenuItem>
                    {CARRIERS.has(zone.behaviour) && (
                      <MenuItem onClick={() => setMenu("onTop")}>
                        <StackIcon size={14} /> Add a zone on top…
                      </MenuItem>
                    )}
                    {stacking && stackOptions.length > 0 && !belowOf(v.zones, zone.id) && (
                      <MenuItem onClick={() => setMenu("stack")}>
                        <StackIcon size={14} /> Stack on…
                      </MenuItem>
                    )}
                    <MenuItem onClick={() => (openNodes(zone.id), setMenu(null))}>
                      <NodesIcon size={14} /> Open in nodes
                    </MenuItem>
                    <div className="my-1 h-px bg-edge" />
                    <MenuItem disabled={zoneIndex === zoneCount - 1} onClick={() => s.moveZone(zone.id, 1)}>
                      <UpIcon size={14} /> Bring forward
                    </MenuItem>
                    <MenuItem disabled={zoneIndex === 0} onClick={() => s.moveZone(zone.id, -1)}>
                      <DownIcon size={14} /> Send backward
                    </MenuItem>
                    <div className="my-1 h-px bg-edge" />
                    <MenuItem onClick={() => (s.resetParams(zone.id), closeMenu())}>
                      <ResetIcon size={14} /> Reset {def.label.toLowerCase()} settings
                    </MenuItem>
                    <MenuItem tone="danger" onClick={() => s.deleteZone(zone.id)}>
                      <TrashIcon size={14} /> Delete zone <span className="ml-auto"><Keys id="zone.delete" /></span>
                    </MenuItem>
                  </div>
                )}
            </Popover>
          </div>
        </div>
        {/* What it does, on a line of its own so it never gets cut off. */}
        <p className="text-mini leading-snug text-muted">{def.blurb}</p>
        {/* Size and area tools once there's an area; before that, the paint card below is the next step. */}
        {(count > 0 || isWholeLayer(zone)) && (
        <div className="flex items-center gap-1.5">
          <span className="mr-auto font-mono text-mini whitespace-nowrap text-soft tabular-nums" title="Painted pixels">{count.toLocaleString()} px</span>
          <Tip label="Grow the area by a pixel">
            <Button disabled={count === 0} onClick={() => s.growZone(zone.id, 1)} className="h-7 px-2! text-mini">Grow</Button>
          </Tip>
          <Tip label="Shrink the area by a pixel">
            <Button disabled={count === 0} onClick={() => s.growZone(zone.id, -1)} className="h-7 px-2! text-mini">Shrink</Button>
          </Tip>
          <Tip label="Clear the painted area">
            <Button disabled={count === 0} onClick={() => s.clearZone(zone.id)} className="h-7 px-2! text-mini">Clear</Button>
          </Tip>
        </div>
        )}
        <StackedOn zone={zone} />
        <PluggedMotion zone={zone} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-edge scrollbar-slim scroll-shade">
        {count === 0 && !isWholeLayer(zone) && (
          <div className="m-5 border p-3" style={{ borderColor: `${color}66`, background: `${color}0d` }}>
            <p className="text-small leading-relaxed text-soft">{def.tip}</p>
            <div className="mt-3 flex gap-2">
              <Button variant="primary" onClick={() => s.setTool("brush")} className="h-7 px-2.5 text-mini">
                Paint <Keys id="tool.brush" />
              </Button>
              <Button onClick={() => s.setTool("wand")} className="h-7 px-2.5 text-mini">
                Magic wand <Keys id="tool.wand" />
              </Button>
            </div>
          </div>
        )}

        {shown.map((g, i) => {
          const all = byGroup.get(g)!;
          // The angle sits in the direction's head, so it shows folded too.
          const dir = g === "direction" ? all.find((p) => p.id === "direction") : undefined;
          const ps = all.filter((p) => p !== dir);
          const aside = dir ? <span className="font-mono text-micro text-soft tabular-nums">{angleText(param(zone.params, def, "direction"))}</span> : undefined;
          const rows = ps.map((p) => (
            <div key={p.id} className="flex flex-col gap-2">
              <ParamControl p={p} zone={zone} loopSeconds={loopSeconds} accent="var(--color-accent)" />
              {p.id === "split" && param(zone.params, def, "split") === 1 && <ManualSplit zone={zone} labelsVersion={v.labelsVersion} />}
              {p.id === markedPaint(zone.behaviour)?.param && param(zone.params, def, p.id) === markedPaint(zone.behaviour)!.value && <PaintedTree zone={zone} />}
            </div>
          ));
          return (
            <Group key={g} title={groupTitle(g, def)} summary={groupSummary(ps, zone, def, loopSeconds)} changed={ps.some((p) => p.kind !== "clip" && param(zone.params, def, p.id) !== p.default)} aside={aside} open={groups.isOpen(g)} onToggle={() => groups.toggle(g)}>
              {dir ? (
                // The dial, and the wind's other settings beside it, or else quick directions.
                <div className="flex items-center gap-3.5">
                  <ParamControl p={dir} zone={zone} loopSeconds={loopSeconds} accent="var(--color-accent)" bare />
                  {rows.length > 0 ? (
                    <div className="flex min-w-0 flex-1 flex-col gap-2 [--label:64px]">{rows}</div>
                  ) : (
                    <div className="grid flex-1 grid-cols-4 gap-1">
                      {([[180, "←"], [90, "↑"], [0, "→"], [270, "↓"]] as const).map(([a, l]) => (
                        <button
                          key={a}
                          type="button"
                          onClick={() => s.setParam(zone.id, "direction", a)}
                          className={cn(
                            "h-7 border text-small transition-colors",
                            Math.round(param(zone.params, def, "direction")) % 360 === a ? "border-accent/50 bg-accent/8 text-accent" : "border-edge-strong text-muted hover:border-faint hover:text-fg",
                          )}
                        >
                          {l}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                rows
              )}
              {i === 0 && (
                <>
                  {((zone.behaviour === "particles" && (param(zone.params, def, "style") === 0 || param(zone.params, def, "colours") === 1)) || zone.behaviour === "glow" ||
                    (zone.behaviour === "falling" && param(zone.params, def, "colours") === 1) ||
                    (zone.behaviour === "drip" && param(zone.params, def, "colours") === 1) ||
                    (zone.behaviour === "smoke" && param(zone.params, def, "colours") === 3) ||
                    ((zone.behaviour === "shine" || zone.behaviour === "sparkle") && param(zone.params, def, "light") !== 1) ||
                    (LIGHT_MODES.includes(zone.behaviour) && param(zone.params, def, "tint") === 1)) && <ColorRow zone={zone} />}
                  {zone.behaviour === "stars" && <StarsPanel zone={zone} labelsVersion={v.labelsVersion} />}
                  {(zone.behaviour === "rain" || zone.behaviour === "snow") && <PrecipPanel zone={zone} labelsVersion={v.labelsVersion} />}
                </>
              )}
            </Group>
          );
        })}
      </div>
    </>
  );
}

/** Manual split: how to mark pieces, and how many are marked. */
function ManualSplit({ zone, labelsVersion }: { zone: Zone; labelsVersion: number }) {
  const tool = useStore((st) => st.tool);
  const marked = useMemo(() => {
    const st = useStore.getState();
    const ids = new Set<number>();
    for (let i = 0; i < st.labels.length; i++) if ((st.labels[i] === zone.id || st.fx[zone.id]?.[i]) && st.pieces[i]) ids.add(st.pieces[i]);
    return ids.size;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelsVersion, zone.id]);
  const s = useStore.getState();
  return (
    <div className="border border-edge p-2.5">
      <p className="text-mini leading-relaxed text-muted">
        {marked === 0
          ? "Draw a stroke across each piece with the piece tool. The rest of the zone grows out from your strokes along the outlines. Until you mark something, it splits automatically."
          : `${marked} piece${marked === 1 ? "" : "s"} marked. Unmarked parts join the nearest piece along the outlines.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button variant={tool === "pieces" ? "primary" : undefined} onClick={() => s.setTool(tool === "pieces" ? "view" : "pieces")} className="h-7 px-2.5 text-mini">
          Mark pieces <Keys id="tool.pieces" />
        </Button>
        {marked > 0 && (
          <Button variant="ghost" onClick={() => s.clearMarks(zone.id)} className="h-7 px-2.5 text-mini">
            Clear marks
          </Button>
        )}
      </div>
    </div>
  );
}

/** Falling leaves, Painted tree (rain and snow, Painted ground; drip, ledges; wind, roots): how to paint it, and whether it's painted. */
function PaintedTree({ zone }: { zone: Zone }) {
  const tool = useStore((st) => st.tool);
  const s = useStore.getState();
  const painted = (zone.tree ?? []).some((p) => s.fx[zone.id]?.[p]);
  const what = markedPaint(zone.behaviour)?.what ?? "tree";
  const rain = zone.behaviour === "rain";
  return (
    <div className="border border-edge p-2.5">
      {what !== "roots" && <p className="text-mini leading-relaxed text-muted">
        {what === "ledges"
          ? painted
            ? "Drops form under what you painted along the top of the area and land on what you painted lower down, or the bottom of the area."
            : "Paint the ledges where they meet the top of the area, and puddles lower down to land on, with the ledge tool. Until you do, drops form along the top of the area."
          : what === "tree"
          ? painted
            ? "Leaves let go where you painted the tree, and fall through the rest of the area."
            : "Paint over the tree inside the area with the tree tool. Until you do, leaves let go of the tree found by its colours."
          : painted
            ? `${rain ? "Drops land and splash" : "Flakes settle"} where you painted the ground, and fall through the rest of the area.`
            : `Paint the ground inside the area with the ground tool. Until you do, ${rain ? "drops" : "flakes"} fall through the whole area.`}
      </p>}
      <div className={`${what === "roots" ? "" : "mt-2 "}flex flex-wrap gap-1.5`}>
        <Button variant={tool === "pieces" ? "primary" : undefined} onClick={() => s.setTool(tool === "pieces" ? "view" : "pieces")} className="h-7 px-2.5 text-mini">
          Paint the {what} <Keys id="tool.pieces" />
        </Button>
        {painted && (
          <Button variant="ghost" onClick={() => s.clearMarks(zone.id)} className="h-7 px-2.5 text-mini">
            Clear {what}
          </Button>
        )}
      </div>
    </div>
  );
}

export function formatValue(p: ParamDef, v: number, loopSeconds: number) {
  switch (p.format) {
    case "px":
      // A keyed value can sit just below 0: never show "-0".
      return `${(p.step >= 1 ? Math.round(v) : Math.round(v * 10) / 10) || 0} px`;
    case "cycles": {
      // What actually plays: the speed snapped to whole cycles of this loop.
      const n = cycles(v, loopSeconds);
      const period = loopSeconds / n;
      return `every ${period < 1 ? period.toFixed(2) : period.toFixed(1)}s`;
    }
    case "pct":
      // Fine steps show a decimal while small.
      return p.step < 0.01 && v < 0.1 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`;
    case "deg":
      return `${p.step >= 1 ? v.toFixed(0) : v.toFixed(1)}°`;
    case "steps":
      return `${v} step${v === 1 ? "" : "s"}`;
    case "rows":
      return `${v} ${p.id === "waveLength" ? "px" : v === 1 ? "row" : "rows"}`;
    default:
      return p.step >= 1 ? String(Math.round(v)) : v.toFixed(2);
  }
}

/** One setting. `bare` leaves out the label: just the direction dial. */
/**
 * A setting with a node plugged in (sockets.ts): the node's name instead of
 * the slider. Click it to open it in the nodes panel, ✕ to unplug.
 */
function PlugRow({ zone, socket, label }: { zone: Zone; socket: string; label: string }) {
  const name = plugName(zone, socket);
  return (
    <div className="flex h-7 items-center gap-2 text-small">
      <span className="w-[var(--label,78px)] shrink-0 truncate text-soft">{label}</span>
      <button
        type="button"
        onClick={() => openNodes(zone.id, socket)}
        title="Played by a node: open it"
        className="flex h-6 min-w-0 flex-1 items-center gap-1.5 border border-accent/40 bg-accent/8 px-2 text-left text-mini text-accent hover:border-accent/70"
      >
        <NodesIcon size={11} />
        <span className="truncate">{name}</span>
      </button>
      <IconButton label={`Unplug ${label}: back to the slider`} onClick={() => disconnect({ kind: "zone", id: zone.id }, BOX, socket)}>
        <CloseIcon size={10} />
      </IconButton>
    </div>
  );
}

/** Parts of the zone's motion played by nodes (Swing, Timing, Time…), on one line. */
function PluggedMotion({ zone }: { zone: Zone }) {
  // A socket that takes over from a setting shows in that setting's place instead.
  const list = socketsOf(zone.behaviour).filter((sk) => sk.kind !== "setting" && !sk.over && zone.graph?.plugs[sk.id] && plugged(zone, sk.id));
  if (!list.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 text-mini">
      <span className="mr-0.5 text-muted"><NodesIcon size={12} /></span>
      {list.map((sk) => (
        <span key={sk.id} className="flex h-6 items-center border border-accent/40 bg-accent/8 text-accent">
          <button type="button" onClick={() => openNodes(zone.id, sk.id)} className="h-full truncate pr-1 pl-1.5 hover:underline" title={`${sk.label} is played by a node: open it`}>
            {sk.label}: {plugName(zone, sk.id)}
          </button>
          <button type="button" aria-label={`Unplug ${sk.label}`} title="Unplug: back to the built-in" onClick={() => disconnect({ kind: "zone", id: zone.id }, BOX, sk.id)} className="flex h-full items-center px-1 text-accent/70 hover:text-danger">
            <CloseIcon size={8} />
          </button>
        </span>
      ))}
    </div>
  );
}

function ParamControl({ p, zone, loopSeconds, accent, bare }: { p: ParamDef; zone: Zone; loopSeconds: number; accent: string; bare?: boolean }) {
  const setParam = useStore((s) => s.setParam);
  const def = getBehaviour(zone.behaviour);
  // Keyed, it shows (and sets) the value at the playhead.
  const now = useZoneNow(zone);
  const v = param(now.params, def, p.id);
  // A node plays it: its name instead of the slider. Gusts give way to a plugged gust rhythm (or Wind's gust),
  // which plays instead of the setting even when that's wired too.
  const over = socketsOf(zone.behaviour).find((sk) => sk.over === p.id && zone.graph?.plugs[sk.id] && plugged(zone, sk.id));
  if (over) return <PlugRow zone={zone} socket={over.id} label={p.label} />;
  if (zone.graph?.plugs[p.id] && plugged(zone, p.id)) return <PlugRow zone={zone} socket={p.id} label={p.label} />;
  const key = keyable(p) ? <KeyButton p={p} zone={zone} /> : undefined;
  if (p.kind === "clip") return <ClipControl p={p} zone={zone} />;
  if (p.kind === "angle") {
    return <AngleDial label={p.label} value={v} hint={p.hint} defaultValue={p.default} adornment={key} compact={bare} onChange={(x) => setParam(zone.id, p.id, x)} />;
  }
  if (p.kind === "select") {
    const options = p.options!.filter((o) => !o.showIf || paramVisible({ ...p, showIf: o.showIf }, zone.params, def));
    return <SelectControl p={p} value={v} options={options} onChange={(x) => setParam(zone.id, p.id, x)} />;
  }

  return (
    <Slider
      label={p.label}
      value={v}
      min={p.min}
      max={p.max}
      step={p.step}
      mid={p.mid}
      defaultValue={p.default}
      hint={p.hint}
      accent={accent}
      adornment={key}
      inline
      format={(x) => formatValue(p, x, loopSeconds)}
      onChange={(x) => setParam(zone.id, p.id, x)}
    />
  );
}

/** Zones this one could be stacked on: ones that move pixels, not already part of its stack. */
function stackTargets(zones: Zone[], zone: Zone) {
  const below = belowOf(zones, zone.id);
  const block = stackBlock(zones, zone.id);
  return canRide(zone) ? zones.filter((z) => CARRIERS.has(z.behaviour) && !block.has(z.id) && z.id !== below).reverse() : [];
}

let measure: CanvasRenderingContext2D | null | undefined;
/** Width of a segmented option's text, as the active (medium) one is drawn. */
function optionWidth(text: string) {
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return text.length * 6.5;
  // Whichever UI font is chosen in Settings, at the options' size.
  const cs = getComputedStyle(document.body);
  measure.font = `${cs.getPropertyValue("--text-mini").trim() || "16px"} ${cs.fontFamily}`;
  return measure.measureText(text).width;
}

/**
 * Choices sit beside their label like the sliders when they fit there at the
 * panel's width, and get the row below the label when they don't.
 */
function SelectControl({ p, value, options, onChange }: { p: ParamDef; value: number; options: { value: number; label: string }[]; onChange: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Text widths change with the font, so measure again when it does.
  useFont((f) => f.font);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // Each option: its text, 8px padding each side, and a 1px divider; the label column and gap: 86px.
  const needed = options.reduce((n, o) => n + optionWidth(o.label) + 17, 1);
  const inline = width > 0 && needed <= width - 86;
  const control = <Segmented label={p.label} value={value} options={options} onChange={onChange} />;
  return (
    <div ref={ref}>
      {inline ? (
        <div className="grid min-h-7 grid-cols-[76px_minmax(0,1fr)] items-center gap-x-2.5">
          <HintLabel label={p.label} hint={p.hint} />
          {control}
        </div>
      ) : (
        <>
          <div className="mb-2 flex h-4 items-center">
            <HintLabel label={p.label} hint={p.hint} />
          </div>
          {control}
        </>
      )}
    </div>
  );
}

/** Stacked on another zone: which one, and taking it off again. Stacking on one is in the ⋯ menu. */
function StackedOn({ zone }: { zone: Zone }) {
  const zones = useStore((st) => st.zones);
  const stackZone = useStore((st) => st.stackZone);
  const below = zones.find((z) => z.id === belowOf(zones, zone.id));
  if (!below) return null;
  return (
    <div className="flex items-center gap-2 text-mini">
      <span className="shrink-0 text-muted"><StackIcon size={13} /></span>
      <span className="min-w-0 flex-1 truncate text-soft" title="Moves along with it">On {below.name}</span>
      <Button onClick={() => stackZone(zone.id, null)} className="h-7 px-2.5 text-mini">Unstack</Button>
    </div>
  );
}

/** Clip to the zone below: on and off, naming that zone, or how to get one there. */
function ClipControl({ p, zone }: { p: ParamDef; zone: Zone }) {
  const zones = useStore((s) => s.zones);
  const clipZone = useStore((s) => s.clipZone);
  const setParam = useStore((s) => s.setParam);
  const i = zones.findIndex((z) => z.id === zone.id);
  // What it would clip onto: the nearest zone below that isn't clipped itself.
  let j = i - 1;
  while (j >= 0 && isClipped(zones[j])) j--;
  const below = j >= 0 && CLIP_BASES.has(zones[j].behaviour) ? zones[j] : undefined;
  const on = !!clipBase(zones, i);
  return (
    <div>
      <div className="mb-2 flex h-4 items-center">
        <HintLabel label="Clip to" hint={p.hint} />
      </div>
      {below ? (
        <Segmented label={p.label}
          value={on ? 1 : 0}
          options={[{ value: 0, label: "Off" }, { value: 1, label: below.name }]}
          onChange={(x) => {
            clipZone(zone.id, x === 1 ? below.id : null);
            // Clipped, Shine has no outline to run around.
            if (x === 1 && zone.behaviour === "shine" && param(zone.params, getBehaviour("shine"), "mode") === 1) setParam(zone.id, "mode", 0);
          }}
        />
      ) : (
        <p className="text-mini leading-relaxed text-muted">
          Drag this zone onto a Snow, Rain, Falling leaves, Particles or Stars zone in the Zones list to light only what it draws.
        </p>
      )}
    </div>
  );
}

const stampUrls = new WeakMap<object, string>();
function stampUrl(st: Stamp) {
  let url = stampUrls.get(st);
  if (!url) {
    url = pixelsToCanvas(Uint32Array.from(st.data, (x) => x >>> 0), st.w, st.h).toDataURL();
    stampUrls.set(st, url);
  }
  return url;
}

/** Stars: how many there are, their colour, and shapes picked from the art. */
function StarsPanel({ zone, labelsVersion }: { zone: Zone; labelsVersion: number }) {
  const s = useStore.getState();
  const def = getBehaviour("stars");
  const source = param(zone.params, def, "source");
  const fromArt = source === 0;
  useCompileTick((t) => t.tick);
  const count = stateOf(compiledZones(s, labelsVersion).get(zone.id), "stars")?.count ?? 0;
  const stamps = zone.stamps ?? [];
  const picked = param(zone.params, def, "shape") === 3 && stamps.length > 0;
  return (
    <>
      {source === 2 ? (
        <p className={cn("text-mini leading-relaxed", count ? "text-muted" : "text-warn")}>
          {count
            ? `${count} star${count === 1 ? "" : "s"} on this layer. No painting needed: every separate shape is a star.`
            : "Nothing on this layer looks like a star. Use a layer that holds only your stars, with nothing behind them."}
        </p>
      ) : fromArt ? (
        <p className={cn("text-mini leading-relaxed", count ? "text-muted" : "text-warn")}>
          {count
            ? `${count} star${count === 1 ? "" : "s"} found in the painted area.`
            : "No stars found in the painted area yet. Paint over the sky, raise Sensitivity, or switch to Scatter."}
        </p>
      ) : (
        <>
          <StampPicker zone={zone} tip="Click stars (or any small shape) in your art to scatter copies of them, in their own colours." />
          {!picked && <ColorRow zone={zone} />}
          <p className="text-mini text-faint">{count} scattered. The dice in the header rerolls where they sit.</p>
        </>
      )}
    </>
  );
}

/** Shapes picked from the art (Stars, Rain, Snow): click one in the art to add it. */
function StampPicker({ zone, tip }: { zone: Zone; tip: string }) {
  const tool = useStore((st) => st.tool);
  const pickMode = useStore((st) => st.pickMode);
  const s = useStore.getState();
  const stamps = zone.stamps ?? [];
  const picking = tool === "picker" && pickMode === "stamp";
  const shapeDefault = getBehaviour(zone.behaviour).params.find((p) => p.id === "shape")?.default ?? 0;
  return (
    <div>
      <div className="mb-2 flex h-4 items-center">
        <HintLabel label="Shapes from the art" hint={tip} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {stamps.map((st, i) => (
          <button
            key={i}
            type="button"
            title="Remove this shape"
            aria-label="Remove this shape"
            onClick={() => {
              const next = stamps.filter((_, k) => k !== i);
              s.updateZone(zone.id, { stamps: next, params: next.length ? zone.params : { ...zone.params, shape: shapeDefault } });
            }}
            className="group relative flex size-8 items-center justify-center border border-edge-strong hover:border-danger"
          >
            <img src={stampUrl(st)} alt="" className="pixelated" style={{ width: st.w * Math.max(1, Math.floor(26 / Math.max(st.w, st.h))), height: st.h * Math.max(1, Math.floor(26 / Math.max(st.w, st.h))) }} />
          </button>
        ))}
        <Button
          variant={picking ? "primary" : undefined}
          onClick={() => {
            if (picking) return s.setTool("view");
            s.setTool("picker");
            s.set({ pickingFor: zone.id, pickMode: "stamp" });
          }}
          className="h-8 px-2.5 text-mini"
        >
          <PickerIcon size={13} /> {picking ? "Done" : stamps.length ? "Pick another" : "Pick from art"}
        </Button>
      </div>
    </div>
  );
}

/** Rain and snow: how many drawn ones were found, shapes picked from the art, the colour. */
function PrecipPanel({ zone, labelsVersion }: { zone: Zone; labelsVersion: number }) {
  const s = useStore.getState();
  const rain = zone.behaviour === "rain";
  const def = getBehaviour(zone.behaviour);
  const source = param(zone.params, def, "source");
  const count = stateOf(compiledZones(s, labelsVersion).get(zone.id), rain ? "rain" : "snow")?.count ?? 0;
  const what = rain ? "drop" : "flake";
  const picked = param(zone.params, def, "shape") === 3 && (zone.stamps ?? []).length > 0;
  if (source === 2) {
    return (
      <p className={cn("text-mini leading-relaxed", count ? "text-muted" : "text-warn")}>
        {count
          ? `${count} ${what}${count === 1 ? "" : "s"} on this layer. No painting needed: every separate shape falls.`
          : `Nothing on this layer looks like ${rain ? "rain" : "snow"}. Use a layer that holds only your ${what}s, with nothing behind them.`}
      </p>
    );
  }
  if (source === 0) {
    return (
      <p className={cn("text-mini leading-relaxed", count ? "text-muted" : "text-warn")}>
        {count
          ? `${count} ${what}${count === 1 ? "" : "s"} found in the painted area.`
          : `No ${what}s found in the painted area yet. Paint over the sky, raise Sensitivity, or switch to Scatter.`}
      </p>
    );
  }
  return (
    <>
      <StampPicker zone={zone} tip={`Click ${rain ? "a raindrop" : "a snowflake"} (or any small shape) in your art to let copies of it fall, in their own colours.`} />
      {!picked && param(zone.params, def, "colours") === 2 && <ColorRow zone={zone} />}
    </>
  );
}

function ColorRow({ zone }: { zone: Zone }) {
  const tool = useStore((st) => st.tool);
  const s = useStore.getState();
  const picking = tool === "picker";
  const swatches = ["#fff3a8", "#d9ff8c", "#ffffff", "#ffb36b", "#ff7a5c", "#9fe8ff", "#e6b8ff"];
  return (
    <div>
      <div className="mb-2 flex h-4 items-center">
        <HintLabel label="Colour" />
      </div>
      <div className="flex items-center gap-1.5">
        <label className="relative size-7 shrink-0 overflow-hidden border border-edge-strong" style={{ background: zone.color }}>
          <input
            type="color"
            value={zone.color}
            onChange={(e) => s.updateZone(zone.id, { color: e.target.value }, `color:${zone.id}`)}
            className="absolute inset-0 cursor-pointer opacity-0"
            aria-label="Colour"
          />
        </label>
        <Tip label="Pick from the art" action="tool.picker" side="top">
          <button
            type="button"
            onClick={() => {
              s.setTool(picking ? "view" : "picker");
              if (!picking) s.set({ pickingFor: zone.id, pickMode: "colour" });
            }}
            className={cn("inline-flex size-7 items-center justify-center border transition-colors", picking ? "border-accent/50 bg-accent/8 text-accent" : "border-edge-strong text-muted hover:border-faint hover:text-fg")}
            aria-label="Eyedropper"
          >
            <PickerIcon size={14} />
          </button>
        </Tip>
        <span className="mx-0.5 h-5 w-px bg-edge" />
        {swatches.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => s.updateZone(zone.id, { color: c })}
            className={cn("size-5 border", zone.color.toLowerCase() === c ? "border-white" : "border-transparent hover:border-edge-strong")}
            style={{ background: c }}
            aria-label={`Use ${c}`}
          />
        ))}
      </div>
    </div>
  );
}

function SceneInspector() {
  const image = useStore((s) => s.image)!;
  const imageName = useStore((s) => s.imageName);
  const nativeScale = useStore((s) => s.nativeScale);
  const zones = useStore((s) => s.zones);
  const fps = useStore((s) => s.settings.fps);
  const frames = useStore((s) => frameCount(s.settings));
  const loopSeconds = useStore((s) => s.settings.loopSeconds);
  const colors = usePalette();
  const folds = useFolds();
  useEffect(() => () => unhoverList("scene"), []);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-slim scroll-shade">
      <Part n={1} title="Scene">
        {/* The tab already names the file: here, the facts about it, exactly. */}
        <div className="truncate text-small text-soft" title={imageName}>{imageName}</div>
        <div className="mt-1 font-mono text-mini text-muted tabular-nums">
          {image.w}×{image.h} px{nativeScale > 1 && `, imported at ${nativeScale}×`}, {frames} frames, {fpsText(fps)} fps
        </div>
      </Part>
      <div className="border-t border-edge">
        <Group title="Loop" summary={`${loopSeconds.toFixed(1)} s, ${fpsText(fps)} fps`} open={folds.isOpen("loop")} onToggle={() => folds.toggle("loop")}>
          <LoopSettings />
        </Group>
        <Group title="Palette" summary={`${colors.length} colours`} open={folds.isOpen("palette")} onToggle={() => folds.toggle("palette")}>
          <Palette colors={colors} />
        </Group>
      </div>
      {zones.length > 0 && (
        // Every zone, one click from tuning: the scene's contents at a glance, as a layer list keeps them.
        <section className="border-t border-edge" aria-label="Zones">
          <div className="flex h-11 items-center justify-between px-5">
            {/* The selected layer's zones: other layers keep their own, listed when they're selected. */}
            <span className="text-small font-semibold text-fg">Zones on this layer</span>
            <span className="text-mini text-muted tabular-nums">{zones.length}</span>
          </div>
          <ul className="px-3 pb-3">
            {zones.map((z) => (
              <li key={z.id}>
                <button
                  type="button"
                  onClick={() => {
                    // The list gives way to the zone's settings, so this row won't see the pointer leave.
                    hoverZone(useStore.getState().activeLayer, z.id, false, "scene");
                    useStore.getState().selectZone(z.id);
                  }}
                  // Pointed at, it's outlined on the art.
                  onPointerEnter={() => hoverZone(useStore.getState().activeLayer, z.id, true, "scene")}
                  onPointerLeave={() => hoverZone(useStore.getState().activeLayer, z.id, false, "scene")}
                  className="flex h-9 w-full items-center gap-2.5 px-2 text-left transition-colors hover:bg-elevated"
                >
                  <span className="inline-flex size-6 shrink-0 items-center justify-center border bg-elevated" style={{ color: kindColor(z), borderColor: `${kindColor(z)}88` }}>
                    <ModeIcon id={z.behaviour} size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-small text-fg">{z.name}</span>
                  {/* The behaviour, unless the zone is already named after it. */}
                  {getBehaviour(z.behaviour).label !== z.name && <span className="shrink-0 text-mini text-muted">{getBehaviour(z.behaviour).label}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * The art's own colours, the only ones motion ever uses (particles and light
 * excepted): a strip of swatches, most used first, with the count.
 */
function usePalette() {
  const image = useStore((s) => s.image)!;
  const others = useStore((s) => s.others);
  return useMemo(() => {
    // Every layer's colours: the scene's palette, not just the selected layer's.
    const n = new Map<number, number>();
    for (const img of [image, ...Object.values(others).map((o) => o.image)]) {
      const d = img.data;
      for (let i = 0; i < d.length; i++) if (d[i] >>> 24 > 127) n.set(d[i] | 0xff000000, (n.get(d[i] | 0xff000000) ?? 0) + 1);
    }
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  }, [image, others]);
}

/** Loop and Palette under Scene: folded until opened, remembered. */
const FOLDS_KEY = "pixel-shader:scene-folds";
function useFolds() {
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLDS_KEY) || "{}");
    } catch {
      return {};
    }
  });
  return {
    isOpen: (k: string) => open[k] ?? true,
    toggle: (k: string) => {
      const next = { ...open, [k]: !(open[k] ?? true) };
      setOpen(next);
      try {
        localStorage.setItem(FOLDS_KEY, JSON.stringify(next));
      } catch {}
    },
  };
}

function Palette({ colors }: { colors: number[] }) {
  const css = (c: number) => `rgb(${c & 255} ${(c >>> 8) & 255} ${(c >>> 16) & 255})`;
  const shown = colors.slice(0, 64);
  if (!colors.length) return <p className="text-mini text-muted">No colours yet: the layers are empty.</p>;
  return (
    <>
      {/* A hairline round each swatch, so dark colours still read on the dark panel. */}
      <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] gap-px">
        {shown.map((c) => (
          <span key={c} className="aspect-square ring-1 ring-edge-strong ring-inset" style={{ background: css(c) }} title={css(c)} />
        ))}
      </div>
      <p className="mt-2 w-fit cursor-help text-mini text-muted" title="Moving zones only use these colours; particles and lights can add one you pick.">
        {colors.length > shown.length ? `${shown.length} most used of ${colors.length} colours` : `${colors.length} colours`}
      </p>
    </>
  );
}

