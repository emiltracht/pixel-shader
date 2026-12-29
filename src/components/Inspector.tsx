import { fpsText } from "../artFrames";
import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { BLEND_MODES } from "../engine/blend";
import { kindColor } from "../ui/kind";
import { KeyButton, useZoneNow } from "./Keyframes";
import { keyable } from "../engine/keys";
import { plugged, socketsOf } from "../engine/sockets";
import { BOX, disconnect, openNodes, plugName } from "./nodesUI";
import { CARRIERS, CLIP_BASES, canRide, clipBase, getBehaviour, isClipped, isWholeLayer, markedPaint, param, paramVisible, type BehaviourDef, type ParamDef } from "../engine/behaviours";
import { frameCount, type BehaviourId, type Zone } from "../engine/types";
import { stateOf } from "../engine/modes";
import { realPace } from "../engine/parallax";
import { compiledZones, useCompileTick } from "../runtime";
import { useShallow } from "zustand/react/shallow";
import { usePrefs } from "../shortcuts";
import { belowOf, hoverZone, isOverlay, selectedZone, unhoverList, stackBlock, useStore, zoneCounts } from "../store";
import { GROUP_ORDER, atMost, formatValue, groupOf, groupTitle, shapeSetting, wantsShapes, type GroupId } from "../zoneUI";
import { ColourRows, MixRows, ShapePicker, usePalette } from "./LookFields";
import {
  ChevronIcon, CloseIcon, CopyIcon, DiceIcon, DotsIcon, DownIcon, EyeIcon, GrowIcon, MotionIcon, NodesIcon, PiecesIcon, ResetIcon, SettingsIcon, ShrinkIcon, SoloIcon, StackIcon, TrashIcon, UpIcon,
} from "../ui/icons";
import { arrowIcon, optionIcon } from "../ui/optionIcons";
import { Button, HintLabel, IconButton, IconChoice, Popover, Slider, Tip, ValueText, cn, useSize } from "../ui/primitives";
import { pictureOf, snapAngle, wrap } from "../pictures";
import { ZonePicture } from "./Picture";
import { Keys } from "../ui/keys";
import { ModeIcon } from "../ui/ModeIcon";
import { BehaviourPicker, focusStage } from "./ZonesPanel";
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

/** "0° →": the angle, and the nearest arrow. */
function angleText(v: number) {
  const a = Math.round(wrap(v)) % 360;
  return `${a}° ${"→↗↑↖←↙↓↘"[Math.round(a / 45) % 8]}`;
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
      if (p.kind === "angle") return `${Math.round(v)}°`;
      // Pixels and times read on their own; a bare percentage needs its name.
      const text = formatValue(p, v, loopSeconds);
      return p.format === "px" || p.format === "cycles" ? text : `${p.label.toLowerCase()} ${text}`;
    })
    .filter(Boolean)
    .join(", ");
}

/** Which groups are folded, remembered across zones and visits. Only Fine-tune starts folded. */
const GROUPS_KEY = "pixel-shader:settings-groups";
function useOpenGroups() {
  const [open, setOpen] = useState<Partial<Record<GroupId, boolean>>>(() => {
    try {
      return JSON.parse(localStorage.getItem(GROUPS_KEY) || "{}");
    } catch {
      return {};
    }
  });
  const isOpen = (g: GroupId) => open[g] ?? g !== "more";
  const toggle = (g: GroupId) => {
    const next = { ...open, [g]: !isOpen(g) };
    setOpen(next);
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify(next));
    } catch {}
  };
  return { isOpen, toggle };
}

/** A part of the scene's settings. Folded, its head shows its values. */
function Group({ title, summary, open, onToggle, children }: { title: string; summary: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  return (
    <section className="border-t border-edge first:border-t-0">
      <button type="button" onClick={onToggle} aria-expanded={open} className="group flex h-11 w-full items-center gap-3 px-5 text-left">
        <span className="shrink-0 text-small font-semibold text-fg">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right text-mini text-muted tabular-nums">{!open && summary}</span>
        <span className={cn("inline-flex text-muted transition group-hover:text-fg", !open && "-rotate-90")}>
          <ChevronIcon size={12} />
        </span>
      </button>
      {open && <div className="flex flex-col gap-2 px-5 pb-5">{children}</div>}
    </section>
  );
}

const GROUP_ICONS = { motion: MotionIcon, look: EyeIcon, pieces: PiecesIcon, more: SettingsIcon };
/** Sliders side by side where there's room for two. */
const PAIRS = "grid grid-cols-[repeat(auto-fill,minmax(8.4em,1fr))] gap-x-5 gap-y-2 text-mini";

/** A group of a zone's settings: a quiet head to find it by, that folds it. Folded, it lists what was changed in it. */
function ZoneGroup({ id, mode, title, summary, open, onToggle, children }: { id: GroupId; mode: BehaviourId; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const Icon = id === "what" ? null : GROUP_ICONS[id];
  return (
    <section className="border-t border-edge first:border-t-0">
      <button type="button" onClick={onToggle} aria-expanded={open} className="group flex h-10 w-full items-center gap-2 pr-(--side) pl-5 text-left text-mini text-muted hover:text-fg">
        <span className="flex w-4 shrink-0">{Icon ? <Icon size={12} /> : <ModeIcon key={mode} id={mode} size={14} />}</span>
        <span className="shrink-0">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right text-fg tabular-nums">{!open && summary}</span>
        <span className={cn("inline-flex transition", open ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : "-rotate-90")}>
          <ChevronIcon size={12} />
        </span>
      </button>
      {open && <div className="flex flex-col gap-2 pr-(--side) pb-4 pl-5">{children}</div>}
    </section>
  );
}

/**
 * A group's settings in the order to lay them out: the sliders, then the
 * choices, then the ones that only show because of how those are set. So what
 * comes and goes does it below, never under the pointer.
 */
function steps(ps: ParamDef[]) {
  const needs = (c: ParamDef["showIf"]): string[] => (c ? [c].flat().flatMap((o) => [o.param, ...needs(o.or)]) : []);
  const depth = new Map<string, number>();
  const deep = (p: ParamDef): number => {
    const known = depth.get(p.id);
    if (known !== undefined) return known;
    depth.set(p.id, 0);
    const on = ps.filter((q) => q !== p && needs(p.showIf).includes(q.id));
    const d = on.length ? 1 + Math.max(...on.map(deep)) : 0;
    depth.set(p.id, d);
    return d;
  };
  const out: { sliders: ParamDef[]; choices: ParamDef[] }[] = [];
  for (const p of ps) {
    const step = (out[deep(p)] ??= { sliders: [], choices: [] });
    (!p.kind || p.kind === "slider" ? step.sliders : step.choices).push(p);
  }
  return out.filter(Boolean);
}

/** Settings that say where a mode's colours come from. */
const COLOUR_PARAMS = new Set(["colours", "tint", "glintColours", "light"]);

/** An effect's opacity and blend mode, when they were changed. */
function mixSummary(zone: Zone) {
  if (!isOverlay(zone.behaviour)) return "";
  const { opacity, blend } = zone;
  return [opacity !== undefined && opacity < 255 && `${Math.round(opacity / 2.55)}%`, blend && blend !== "normal" && BLEND_MODES.find((b) => b.id === blend)?.label.toLowerCase()].filter(Boolean).join(", ");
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

  const most = atMost(zone);
  // Keyed, settings show (and set) their value at the playhead.
  const now = useZoneNow(zone);
  const [panel, size] = useSize<HTMLDivElement>();
  const width = size.w || 300;
  // The scrollbar takes its room from the margin, so nothing reflows when it comes and goes.
  const bar = size.w ? Math.min(12, panel.current!.offsetWidth - size.w) : 0;
  const visible = (p: ParamDef) => paramVisible(p, most.params, def);
  const picture = pictureOf(def, (id) => param(now.params, def, id), (id) => {
    const p = def.params.find((q) => q.id === id);
    return !!p && visible(p) && !playedBy(zone, id);
  }, width);
  const byGroup = new Map<GroupId, ParamDef[]>();
  for (const p of def.params) {
    if (!visible(p) || picture?.params.includes(p.id)) continue;
    const g = groupOf(p, def);
    // How it's split comes before what the pieces then do.
    const list = byGroup.get(g) ?? [];
    byGroup.set(g, p.id === "split" ? [p, ...list] : [...list, p]);
  }
  // An effect always has a look: how strong it is, and how it mixes.
  const mixes = isOverlay(zone.behaviour);
  const shown = GROUP_ORDER.filter((g) => byGroup.has(g) || (g === "look" && mixes));
  const isSolo = s.solo === zone.id;
  const zoneIndex = v.zoneIndex;
  const stackOptions = stackTargets(v.zones, zone);
  const stacking = usePrefs((p) => p.stacking);
  const closeMenu = () => setMenu(null);

  return (
    <>
      {/* Which zone, and what to do with it; then its area. */}
      <div className="shrink-0">
        <div className="flex h-12 items-center pr-3.5 pl-3">
          <IconButton label="Back to the scene (Esc)" onClick={() => s.selectZone(null)} className="size-7!">
            <span className="inline-flex rotate-90"><ChevronIcon size={12} /></span>
          </IconButton>
          <div className="relative min-w-0 flex-1">
            <Tip label={def.blurb} side="bottom" className="flex w-full min-w-0">
              <button type="button" aria-haspopup="dialog" aria-expanded={pickOpen} aria-label={`${zone.name}: change behaviour`} onClick={() => setPickOpen((o) => !o)} className="group flex h-8 w-full min-w-0 items-center gap-2 pl-1.5 text-left">
                <span className="flex shrink-0" style={{ color }}><ModeIcon key={def.id} id={def.id} size={14} /></span>
                <span className="truncate text-base font-semibold text-fg">{zone.name}</span>
                <span className="shrink-0 text-muted group-hover:text-fg"><ChevronIcon size={12} /></span>
              </button>
            </Tip>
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
          {/* Top of the list first; only when there's another zone to go to. */}
          {zoneCount > 1 && <>
            <IconButton label={`Zone above (this is ${zoneCount - zoneIndex} of ${zoneCount})`} disabled={zoneIndex === zoneCount - 1} onClick={() => s.selectZone(v.zones[zoneIndex + 1].id)} className="size-7!">
              <span className="inline-flex rotate-180"><ChevronIcon size={12} /></span>
            </IconButton>
            <IconButton label={`Zone below (this is ${zoneCount - zoneIndex} of ${zoneCount})`} disabled={zoneIndex === 0} onClick={() => s.selectZone(v.zones[zoneIndex - 1].id)} className="size-7!">
              <ChevronIcon size={12} />
            </IconButton>
          </>}
          <IconButton label={isSolo ? "Stop soloing" : "Solo: preview only this zone"} action="zone.solo" active={isSolo} onClick={() => s.set({ solo: isSolo ? null : zone.id })} className="size-7!">
            <SoloIcon />
          </IconButton>
          <div className="relative">
            <IconButton label="More" active={menu !== null} onClick={() => setMenu((m) => (m ? null : "menu"))} className="size-7!">
              <DotsIcon />
            </IconButton>
              <Popover label="Zone menu" open={menu !== null} onClose={closeMenu} align="right" className="top-full mt-1">
                {menu === "onTop" ? (
                  <BehaviourPicker
                    title={`What should move on top of ${zone.name}?`}
                    onPick={(b, preset) => {
                      s.addZone(b, preset, zone.id);
                      closeMenu();
                      focusStage();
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
        {/* Its area's tools once there's an area; before that, the paint card below is the next step. */}
        {(count > 0 || isWholeLayer(zone)) && (
          <div className="flex h-8 items-center border-t border-edge pr-3.5 pl-5">
            <span className="mr-auto font-mono text-mini whitespace-nowrap text-muted tabular-nums" title="Painted pixels">{count.toLocaleString()} px</span>
            <IconButton label="Reroll: new random split and timing" onClick={() => s.reroll(zone.id)} className="size-7!"><DiceIcon /></IconButton>
            <IconButton label="Grow the area by a pixel" disabled={count === 0} onClick={() => s.growZone(zone.id, 1)} className="size-7!"><GrowIcon /></IconButton>
            <IconButton label="Shrink the area by a pixel" disabled={count === 0} onClick={() => s.growZone(zone.id, -1)} className="size-7!"><ShrinkIcon /></IconButton>
            <IconButton label="Clear the painted area" disabled={count === 0} onClick={() => s.clearZone(zone.id)} className="size-7!"><CloseIcon /></IconButton>
          </div>
        )}
        <StackedOn zone={zone} />
        <PluggedMotion zone={zone} />
      </div>

      <div ref={panel} style={{ "--side": `${20 - bar}px` } as CSSProperties} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto border-t border-edge scrollbar-slim scroll-shade">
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

        {picture && (
          <div className="border-b border-edge">
            <ZonePicture zone={zone} now={now} def={def} picture={picture} width={width} />
            {/* Half each, unless one's name needs more. */}
            <div className={cn("grid gap-x-5 border-t border-edge pr-(--side) pl-5", picture.params.length > 1 && (picture.params.some((id) => def.params.find((p) => p.id === id)!.label.length > 10) ? "grid-cols-[minmax(0,auto)_minmax(0,auto)]" : "grid-cols-2"))}>
              {picture.params.map((id) => <PictureValue key={id} p={def.params.find((p) => p.id === id)!} zone={zone} now={now} loopSeconds={loopSeconds} />)}
            </div>
          </div>
        )}

        {shown.map((g) => {
          const ps = byGroup.get(g) ?? [];
          // The colours sit under the setting that says where they come from.
          const colourAt = g === "look" ? ps.find((p) => COLOUR_PARAMS.has(p.id) || (p.id === "glow" && zone.behaviour === "dissolve")) : undefined;
          const control = (p: ParamDef) => <ParamControl key={p.id} p={p} zone={zone} now={now} loopSeconds={loopSeconds} narrow={width + bar < 300} />;
          return (
            <ZoneGroup key={g} id={g} mode={def.id} title={groupTitle(g, def)} summary={[groupSummary(ps, zone, def, loopSeconds), g === "look" && mixSummary(zone)].filter(Boolean).join(", ")} open={groups.isOpen(g)} onToggle={() => groups.toggle(g)}>
              {steps(ps).map(({ sliders, choices }, i) => (
                <Fragment key={i}>
                  {sliders.length > 0 && <div className={PAIRS}>{sliders.map(control)}</div>}
                  {choices.map((p) => (
                    <Fragment key={p.id}>
                      {control(p)}
                      {p.id === "split" && param(zone.params, def, "split") === 1 && <ManualSplit zone={zone} labelsVersion={v.labelsVersion} />}
                      {p.id === "source" && zone.behaviour === "stars" && <StarsPanel zone={zone} labelsVersion={v.labelsVersion} />}
                      {p.id === "source" && (zone.behaviour === "rain" || zone.behaviour === "snow") && <PrecipPanel zone={zone} labelsVersion={v.labelsVersion} />}
                      {p.id === markedPaint(zone.behaviour)?.param && param(zone.params, def, p.id) === markedPaint(zone.behaviour)!.value && <PaintedTree zone={zone} />}
                      {p.id === shapeSetting(zone)?.param && wantsShapes(zone) && <ShapePicker zone={zone} />}
                      {p === colourAt && <ColourRows zone={zone} />}
                    </Fragment>
                  ))}
                </Fragment>
              ))}
              {g === "look" && !colourAt && <ColourRows zone={zone} />}
              {g === "look" && mixes && <MixRows zone={zone} />}
            </ZoneGroup>
          );
        })}
      </div>
    </>
  );
}

/** One of the picture's settings, under it: its name and value. */
function PictureValue({ p, zone, now, loopSeconds }: { p: ParamDef; zone: Zone; now: Zone; loopSeconds: number }) {
  const setParam = useStore((s) => s.setParam);
  return (
    <div className="group/slider flex h-8 min-w-0 items-center text-mini">
      <HintLabel label={p.label} hint={p.hint} oneLine />
      <span className="min-w-1.5 flex-1" />
      {keyable(p) && <KeyButton p={p} zone={zone} />}
      <ValueText label={p.label} value={param(now.params, getBehaviour(zone.behaviour), p.id)} min={p.min} max={p.max} step={p.step} defaultValue={p.default} snap={p.kind === "angle" ? snapAngle : undefined}
        format={(x) => (p.kind === "angle" ? angleText(x) : formatValue(p, x, loopSeconds))} onChange={(x) => setParam(zone.id, p.id, x)} />
    </div>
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

/**
 * A setting with a node plugged in (sockets.ts): the node's name instead of
 * the slider. Click it to open it in the nodes panel, ✕ to unplug.
 */
function PlugRow({ zone, socket, label }: { zone: Zone; socket: string; label: string }) {
  const name = plugName(zone, socket);
  return (
    <div className="col-span-full flex h-7 items-center gap-2 text-mini">
      <span className="w-[76px] shrink-0 truncate text-soft">{label}</span>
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
    <div className="flex flex-wrap items-center gap-1 border-t border-edge px-5 py-1.5 text-mini">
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

/** The node socket that plays a setting instead of its slider, if one does: its own, or one that takes over from it. */
function playedBy(zone: Zone, id: string) {
  // Gusts give way to a plugged gust rhythm (or Wind's gust), which plays instead of the setting even when that's wired too.
  const over = socketsOf(zone.behaviour).find((sk) => sk.over === id && zone.graph?.plugs[sk.id] && plugged(zone, sk.id));
  return over ? over.id : zone.graph?.plugs[id] && plugged(zone, id) ? id : null;
}

/** One setting. */
function ParamControl({ p, zone, now, loopSeconds, narrow }: { p: ParamDef; zone: Zone; now: Zone; loopSeconds: number; narrow: boolean }) {
  const setParam = useStore((s) => s.setParam);
  const def = getBehaviour(zone.behaviour);
  const v = param(now.params, def, p.id);
  // A node plays it: its name instead of the slider.
  const node = playedBy(zone, p.id);
  if (node) return <PlugRow zone={zone} socket={node} label={p.label} />;
  const key = keyable(p) ? <KeyButton p={p} zone={zone} /> : undefined;
  const parallax = zone.behaviour === "clouds" && p.id === "pace" ? compiledZones(useStore.getState(), useStore.getState().labelsVersion).get(zone.id)?.parallax : null;
  const set = (x: number) => setParam(zone.id, p.id, x);
  // Beside a long name, or in the narrower panel, there's only room for the time itself.
  const read = (x: number) => (p.format === "cycles" && (narrow || p.label.length > 7) ? formatValue(p, x, loopSeconds).replace("every ", "") : formatValue(p, x, loopSeconds));
  if (p.kind === "clip") return <ClipControl p={p} zone={zone} />;
  if (p.kind === "angle") {
    return (
      <IconChoice label={p.label} hint={p.hint} value={Math.round(wrap(v)) % 360} onChange={set} adornment={key}
        options={[180, 90, 0, 270].map((a) => ({ value: a, label: angleText(a), icon: arrowIcon(a) }))}
        readout={<ValueText label={p.label} value={v} min={p.min} max={p.max} step={p.step} defaultValue={p.default} snap={snapAngle} format={angleText} onChange={set} />} />
    );
  }
  if (p.kind === "select") {
    const options = p.options!.filter((o) => !o.showIf || paramVisible({ ...p, showIf: o.showIf }, atMost(zone).params, def));
    // (Some names start with the arrow their icon now shows.)
    return <IconChoice label={p.label} hint={p.hint} value={v} defaultValue={p.default} onChange={set} options={options.map((o) => ({ value: o.value, label: o.label.replace(/^[←→↻↺]\s*/, ""), icon: optionIcon(def.id, p.id, o.value) }))} />;
  }

  return (
    <Slider
      small
      label={p.label}
      value={v}
      min={p.min}
      max={p.max}
      step={p.step}
      mid={p.mid}
      defaultValue={p.default}
      hint={p.hint}
      adornment={key}
      // What the front layer really scrolls at: whole tiles a loop.
      format={(x) => (parallax && x === v ? `${Math.round(realPace(parallax, x, param(now.params, def, "depth"), loopSeconds, param(now.params, def, "order") === 1) * 10) / 10}` : read(x))}
      onChange={set}
    />
  );
}

/** Zones this one could be stacked on: ones that move pixels, not already part of its stack. */
function stackTargets(zones: Zone[], zone: Zone) {
  const below = belowOf(zones, zone.id);
  const block = stackBlock(zones, zone.id);
  return canRide(zone) ? zones.filter((z) => CARRIERS.has(z.behaviour) && !block.has(z.id) && z.id !== below).reverse() : [];
}

/** Stacked on another zone: which one, and taking it off again. Stacking on one is in the ⋯ menu. */
function StackedOn({ zone }: { zone: Zone }) {
  const zones = useStore((st) => st.zones);
  const stackZone = useStore((st) => st.stackZone);
  const below = zones.find((z) => z.id === belowOf(zones, zone.id));
  if (!below) return null;
  return (
    <div className="flex h-10 items-center gap-2 border-t border-edge px-5 text-mini">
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
  if (!below) {
    return (
      <div className="flex min-h-[26px] items-center justify-between gap-2 text-mini">
        <HintLabel label="Clip to" hint="Drag this zone onto a Snow, Rain, Falling leaves, Particles or Stars zone in the Zones list to light only what it draws." oneLine />
        <span className="truncate text-muted">Nothing below</span>
      </div>
    );
  }
  return (
    <IconChoice label="Clip to" hint={p.hint} value={on ? 1 : 0} defaultValue={0}
      options={[{ value: 0, label: "Off", icon: optionIcon(zone.behaviour, "clip", 0) }, { value: 1, label: below.name, icon: optionIcon(zone.behaviour, "clip", 1) }]}
      onChange={(x) => {
        clipZone(zone.id, x === 1 ? below.id : null);
        // Clipped, Shine has no outline to run around.
        if (x === 1 && zone.behaviour === "shine" && param(zone.params, getBehaviour("shine"), "mode") === 1) setParam(zone.id, "mode", 0);
      }}
    />
  );
}

/** Stars: how many were found in the art. */
function StarsPanel({ zone, labelsVersion }: { zone: Zone; labelsVersion: number }) {
  const s = useStore.getState();
  const def = getBehaviour("stars");
  const source = param(zone.params, def, "source");
  const fromArt = source === 0;
  useCompileTick((t) => t.tick);
  const count = stateOf(compiledZones(s, labelsVersion).get(zone.id), "stars")?.count ?? 0;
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
      ) : null}
    </>
  );
}

/** Rain and snow: how many drawn ones were found. */
function PrecipPanel({ zone, labelsVersion }: { zone: Zone; labelsVersion: number }) {
  const s = useStore.getState();
  const rain = zone.behaviour === "rain";
  const def = getBehaviour(zone.behaviour);
  const source = param(zone.params, def, "source");
  const count = stateOf(compiledZones(s, labelsVersion).get(zone.id), rain ? "rain" : "snow")?.count ?? 0;
  const what = rain ? "drop" : "flake";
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
  return null;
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

