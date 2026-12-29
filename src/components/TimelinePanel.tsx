import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { create } from "zustand";
import { createPortal } from "react-dom";
import { kindColor } from "../ui/kind";
import { drawAhead, previewFrame, renderComposite, useCompileTick } from "../runtime";
import {
  CARRIERS, CLIP_BASES, CLIPPABLE, canRide, clipBase, getBehaviour, isClipped, isWholeLayer, param, paramVisible, stackBases, stackDepths,
} from "../engine/behaviours";
import { BLEND_MODES, type BlendMode } from "../engine/blend";
import { EASES, keyTimes, keyable, trackValue, zoneAt, zoneTracks } from "../engine/keys";
import { frameCount, type Ease, type Key, type PixelImage, type Zone } from "../engine/types";
import { depthOf, indexLayers, isGroup, isShown, opacityOf, subtree, type LayerInfo } from "../layers";
import { pixelsToCanvas } from "../io";
import { usePrefs } from "../shortcuts";
import { hoverZone, isOverlay, playhead, takesZone, unhoverList, stackBlock, useStore, zoneCounts } from "../store";
import { ModeIcon } from "../ui/ModeIcon";
import {
  ChevronIcon, CloseIcon, EyeIcon, EyeOffIcon, FolderIcon, FramesIcon, MergeIcon, PauseIcon, PlayIcon, PlusIcon, SoloIcon, StepBackIcon, StepFwdIcon, TrashIcon, NodesIcon } from "../ui/icons";
import { Button, IconButton, Popover, Segmented, Slider, Tip, cn, useSize } from "../ui/primitives";
import { DownloadIcon } from "../ui/icons";
import { Diamond, KeyButton, NumberField, expandZone, flip, near, useFolds } from "./Keyframes";
import { LoopTiming, frameLabels } from "./StageChrome";
import { LayerMenu, LayerRowMenu, useLayerGrouping } from "./LayersPanel";
import { BehaviourPicker, focusStage } from "./ZonesPanel";

/**
 * The timeline under the stage, laid out like Aseprite's: a row per layer,
 * top of the stack first, against one frame grid. A layer holds its zones as
 * rows of their own (each zone's clip spans the loop, every zone plays all of
 * it, with its motion drawn inside like a waveform), and a zone twirls open
 * to its keyframes: a lane per keyed setting, then one more row to key
 * another. So the whole scene reads top to bottom: what's in it, what moves,
 * and what changes over the loop.
 */

/** Fingers get taller rows (and the row's actions only on the row they're on). */
const COARSE = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
/** The row heights. Layers and zones match Aseprite's cel rows; lanes are a step smaller. */
const ROW_H = COARSE ? 40 : 28;
/** Room left and right of the frames on the ruler and every track. */
const TRACK_PAD = 12;
const LAYER_H = COARSE ? 38 : 26;
const LANE_H = COARSE ? 36 : 24;
/** The head column: names, eyes and twirls, as wide as the frame header in Aseprite. */
const HEAD = "var(--tl-head)";
const INDENT = 12;

const thumbs = new WeakMap<PixelImage, string>();
function thumb(img: PixelImage) {
  let url = thumbs.get(img);
  if (!url) {
    url = pixelsToCanvas(img.data, img.w, img.h).toDataURL();
    thumbs.set(img, url);
  }
  return url;
}

/** The settings a zone can key, in the order the inspector shows them. */
function keyableParams(zone: Zone) {
  const def = getBehaviour(zone.behaviour);
  return def.params.filter((p) => keyable(p) && paramVisible(p, zone.params, def));
}

type ZoneInfo = { zone: Zone; base?: Zone; below?: Zone; indent: number; index: number };
type Row =
  | { kind: "layer"; l: LayerInfo; depth: number; zones: Zone[]; folded: boolean; canHold: boolean }
  | { kind: "zone"; l: LayerInfo; depth: number; active: boolean; z: ZoneInfo; /** How many zones its layer has. */ count: number; open: boolean }
  | { kind: "lane"; l: LayerInfo; depth: number; active: boolean; zone: Zone; id: string }
  | { kind: "addkey"; l: LayerInfo; depth: number; active: boolean; zone: Zone };

/** The tree as shown: layers top first, each followed by its zones front first, and their lanes. */
function useRows() {
  const layers = useStore((s) => s.layers);
  const active = useStore((s) => s.activeLayer);
  const zones = useStore((s) => s.zones);
  const others = useStore((s) => s.others);
  const folds = useFolds();
  return useMemo(() => {
    const by = indexLayers(layers);
    const rows: Row[] = [];
    for (const l of [...layers].reverse()) {
      let hidden = false;
      for (let p = l.parent ? by.get(l.parent) : undefined; p; p = p.parent ? by.get(p.parent) : undefined) hidden = hidden || !!p.collapsed;
      if (hidden) continue;
      const depth = depthOf(by, l);
      // A group holds zones only when it's animated as one layer.
      const canHold = !isGroup(l) || !!l.merged;
      const list = !canHold ? [] : l.id === active ? zones : (others[l.id]?.zones ?? []);
      const folded = folds.layers.has(l.id);
      rows.push({ kind: "layer", l, depth, zones: list, folded, canHold });
      if (folded || !list.length) continue;
      const stacked = stackBases(list);
      const depths = stackDepths(list, stacked);
      const info = list.map((zone, i): ZoneInfo => {
        const base = clipBase(list, i);
        return { zone, base, below: stacked[i], indent: depths[i] + (base ? 1 : 0), index: list.length - 1 - i };
      });
      for (const z of info.reverse()) {
        const key = `${l.id}:${z.zone.id}`;
        const open = folds.zones.has(key);
        const isActive = l.id === active;
        rows.push({ kind: "zone", l, depth, active: isActive, z, count: list.length, open });
        if (!open) continue;
        for (const id of Object.keys(zoneTracks(z.zone))) rows.push({ kind: "lane", l, depth, active: isActive, zone: z.zone, id });
        const keyed = zoneTracks(z.zone);
        if (isActive && keyableParams(z.zone).some((p) => !keyed[p.id])) rows.push({ kind: "addkey", l, depth, active: isActive, zone: z.zone });
      }
    }
    return rows;
  }, [layers, active, zones, others, folds]);
}

/**
 * How much each zone of the active layer moves on each frame, 0–1 against
 * its own busiest frame: every frame is rendered once, off the playback loop
 * in small idle slices, and the pixels that differ from the original are
 * counted per zone. It's drawn inside each clip, like an audio waveform.
 */
function useMotion(n: number) {
  const zones = useStore((s) => s.zones);
  const lv = useStore((s) => s.labelsVersion);
  const settings = useStore((s) => s.settings);
  const image = useStore((s) => s.image);
  const layers = useStore((s) => s.layers);
  const tick = useCompileTick((t) => t.tick);
  const [motion, setMotion] = useState<Record<number, Float32Array>>({});
  useEffect(() => {
    if (!image || !zones.length) return;
    let cancelled = false;
    let timer = 0;
    const start = () => {
      const doc = useStore.getState();
      const N = image.w * image.h;
      const base = new Uint32Array(N);
      renderComposite(doc, doc.labelsVersion, 0, base, { original: true });
      const out = new Uint32Array(N);
      const acc: Record<number, Float32Array> = {};
      for (const z of doc.zones) acc[z.id] = new Float32Array(n);
      const fx = Object.entries(doc.fx)
        .map(([id, m]) => [Number(id), m] as const)
        .filter(([id]) => acc[id]);
      let f = 0;
      // The render workers draw the loop from the start meanwhile.
      drawAhead(doc, doc.labelsVersion, n - 1, n, N);
      const step = () => {
        if (cancelled) return;
        const t0 = performance.now();
        while (f < n && performance.now() - t0 < 6) {
          // A frame the workers are bringing: come back for it.
          if (!previewFrame(doc, doc.labelsVersion, f, n, out, { wait: true })) break;
          for (let i = 0; i < N; i++) {
            if (out[i] === base[i]) continue;
            const z = doc.labels[i];
            if (z && acc[z]) acc[z][f]++;
            for (const [id, m] of fx) if (m[i] === id && id !== z) acc[id][f]++;
          }
          f++;
        }
        if (f < n) {
          timer = window.setTimeout(step, 16);
          return;
        }
        for (const a of Object.values(acc)) {
          let max = 0;
          for (let i = 0; i < n; i++) max = Math.max(max, a[i]);
          if (max > 0) for (let i = 0; i < n; i++) a[i] /= max;
        }
        setMotion(acc);
      };
      step();
    };
    // After edits settle, so dragging a slider doesn't measure every step.
    timer = window.setTimeout(start, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [zones, lv, settings, image, layers, tick, n]);
  return motion;
}

/** Selects a zone, bringing its layer up first. */
export function pickZone(layer: string, id: number) {
  const s = useStore.getState();
  if (s.activeLayer !== layer) s.selectLayer(layer);
  useStore.getState().selectZone(id);
}

/** Selects a layer itself: the inspector shows the layer and the scene. */
function pickLayer(l: LayerInfo) {
  const s = useStore.getState();
  if (isGroup(l) && !l.merged) return s.updateLayer(l.id, { collapsed: !l.collapsed });
  s.selectLayer(l.id);
  useStore.getState().selectZone(null);
}

/** Where a dragged layer would land: `at` is the layer row the line is drawn above. */
interface LayerDrop {
  at: number;
  parent: string | null;
  above: string | null;
  depth: number;
}

/**
 * Where a dragged zone would land. `at` counts rows from the front: a line is
 * drawn above that one. `layer`: on another layer, at its front when `at` is
 * null (dropped on the layer's own row). `refused`: a layer that can't take it.
 */
type ZoneDrop = { at: number } | { clip: number } | { stack: number } | { layer: string; at: number | null } | { refused: string };

export function TimelinePanel() {
  useEffect(() => () => unhoverList("timeline"), []);
  const full = useStore((s) => s.panelsHidden);
  const n = useStore((s) => frameCount(s.settings));
  const layers = useStore((s) => s.layers);
  const activeLayer = useStore((s) => s.activeLayer);
  const zones = useStore((s) => s.zones);
  const selected = useStore((s) => s.selectedZoneId);
  const solo = useStore((s) => s.solo);
  const labelsVersion = useStore((s) => s.labelsVersion);
  const art = useStore((s) => s.art);
  const rows = useRows();
  const motion = useMotion(n);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const counts = useMemo(() => zoneCounts(useStore.getState()), [labelsVersion, zones.length]);
  const [ruler, { w: width }] = useSize<HTMLDivElement>();
  // The rows' scrollbar takes width the header doesn't have: the header leaves the same room.
  const scroller = useRef<HTMLDivElement>(null);
  const [gutter, setGutter] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return setGutter(0);
    const measure = () => setGutter(el.offsetWidth - el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [full]);
  const st = useStore.getState();
  const by = useMemo(() => indexLayers(layers), [layers]);
  const leafCount = layers.filter((l) => !isGroup(l)).length;
  const grouping = useLayerGrouping();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  // Layer properties (double-click a layer, as in Aseprite): opened under its row.
  const [props, setProps] = useState<{ id: string; x: number; y: number } | null>(null);
  // A zone's right-click menu: key its settings at the playhead.
  const [zoneMenu, setZoneMenu] = useState<{ layer: string; zone: number; x: number; y: number } | null>(null);
  const [zoneOpts, setZoneOpts] = useState<{ layer: string; zone: number; x: number; y: number } | null>(null);
  // An effect's properties (double-click it), like a layer's: opened under its row.
  const [zoneProps, setZoneProps] = useState<{ layer: string; zone: number; x: number; y: number } | null>(null);
  const openProps = (id: string) => {
    const r = document.querySelector(`[data-layer-row="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    setProps({ id, x: Math.round((r?.left ?? 16) + 40), y: Math.round(r?.top ?? window.innerHeight / 2) - 4 });
  };
  // A new group is named right away.
  useEffect(() => {
    if (!grouping.renameNext) return;
    openProps(grouping.renameNext);
    grouping.takeRename();
  }, [grouping.renameNext]); // eslint-disable-line react-hooks/exhaustive-deps

  // Whichever way the layer was chosen (here, ⌘-click on the art), its row comes into view.
  useEffect(() => {
    document.querySelector(`[data-layer-row="${CSS.escape(activeLayer)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeLayer]);
  useEffect(() => {
    if (selected === null) return;
    document.querySelector(`[data-zone-row="${selected}"][data-active]`)?.scrollIntoView({ block: "nearest" });
  }, [selected, activeLayer]);

  // ---- dragging layers and zones ---------------------------------------
  const [drag, setDrag] = useState<{ layer: string } | { zone: number } | null>(null);
  const [layerDrop, setLayerDrop] = useState<LayerDrop | null>(null);
  const [zoneDrop, setZoneDrop] = useState<ZoneDrop | null>(null);
  // Without stacking, a zone dropped onto another isn't stacked on it.
  const stacking = usePrefs((p) => p.stacking);
  const layerRows = rows.filter((r): r is Extract<Row, { kind: "layer" }> => r.kind === "layer");
  // The active layer's zones, front first, as their rows are shown.
  const ordered = [...zones].reverse();
  const bases = new Map<number, Zone>();
  const below = new Map<number, Zone>();
  {
    const stacked = stackBases(zones);
    zones.forEach((z, i) => {
      const b = clipBase(zones, i);
      if (b) bases.set(z.id, b);
      if (stacked[i]) below.set(z.id, stacked[i]!);
    });
  }
  const dragged = drag && "zone" in drag ? zones.find((z) => z.id === drag.zone) : undefined;
  const clipTarget = (z: Zone) => {
    if (!dragged || !CLIPPABLE.has(dragged.behaviour) || z.id === dragged.id) return null;
    const base = CLIP_BASES.has(z.behaviour) ? z : bases.get(z.id);
    return base && base.id !== bases.get(dragged.id)?.id ? base : null;
  };
  const stackTarget = (z: Zone) => {
    if (!stacking || !dragged || !canRide(dragged) || !CARRIERS.has(z.behaviour) || below.get(dragged.id)?.id === z.id) return null;
    return stackBlock(zones, dragged.id).has(z.id) ? null : z;
  };
  const dropForLayer = (at: number, clientX: number, left: number, moving: Set<string>): LayerDrop => {
    let a: (typeof layerRows)[number] | undefined, b: (typeof layerRows)[number] | undefined;
    for (let i = at - 1; i >= 0 && !a; i--) if (!moving.has(layerRows[i].l.id)) a = layerRows[i];
    for (let i = at; i < layerRows.length && !b; i++) if (!moving.has(layerRows[i].l.id)) b = layerRows[i];
    // Under the last row of a group the drop joins that group at its bottom,
    // unless the pointer is out at the left: then it lands after the group.
    if (a && a.depth > (b?.depth ?? 0) && clientX >= left + 28 + (a.depth - 1) * INDENT) {
      return { at, parent: a.l.parent ?? null, above: null, depth: a.depth };
    }
    return { at, parent: b?.l.parent ?? null, above: b?.l.id ?? null, depth: b?.depth ?? 0 };
  };
  const endDrag = () => {
    setDrag(null);
    setLayerDrop(null);
    setZoneDrop(null);
  };
  const finishDrop = () => {
    if (drag && "layer" in drag && layerDrop) st.moveLayer(drag.layer, layerDrop.parent, layerDrop.above);
    if (drag && "zone" in drag && zoneDrop) {
      const id = drag.zone;
      if ("clip" in zoneDrop) st.clipZone(id, zoneDrop.clip);
      else if ("stack" in zoneDrop) st.stackZone(id, zoneDrop.stack);
      else if ("layer" in zoneDrop) {
        const { layer, at } = zoneDrop;
        st.moveZoneToLayer(id, layer, (useStore.getState().others[layer]?.zones.length ?? 0) - (at ?? 0));
        // It lands in view, on a folded layer too.
        useFolds.setState((f) => ({ layers: flip(f.layers, layer, false) }));
      } else if ("at" in zoneDrop) {
        // A zone takes the effects clipped to it and the zones stacked on it along (they sit right above it).
        const moving = stackBlock(zones, id);
        const before = ordered.slice(0, zoneDrop.at).filter((z) => !moving.has(z.id)).map((z) => z.id);
        const after = ordered.slice(zoneDrop.at).filter((z) => !moving.has(z.id)).map((z) => z.id);
        const group = ordered.filter((z) => moving.has(z.id)).map((z) => z.id);
        st.setZoneOrder([...before, ...group, ...after].reverse());
      }
    }
    endDrag();
  };
  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if ("layer" in drag) {
      const els = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-layer-row]")];
      let at = els.length;
      for (let i = 0; i < els.length; i++) {
        const r = els[i].getBoundingClientRect();
        if (e.clientY < r.top + r.height / 2) { at = i; break; }
      }
      setLayerDrop(dropForLayer(at, e.clientX, e.currentTarget.getBoundingClientRect().left, subtree(layers, drag.layer)));
      return;
    }
    // Over a zone's row, before or after it; over the middle of one on its own
    // layer it can clip to or ride on, onto it. On another layer's row, to
    // that layer. Elsewhere, no drop.
    const row = (e.target as Element).closest?.("[data-layer-of]");
    const over = row?.getAttribute("data-layer-of");
    if (over !== activeLayer) {
      const to = layerRows.find((r) => r.l.id === over);
      if (!to?.canHold || !takesZone(st, drag.zone, to.l.id)) {
        e.dataTransfer.dropEffect = "none";
        return setZoneDrop(to?.canHold ? { refused: to.l.name } : null);
      }
      if (row!.hasAttribute("data-layer-row")) return setZoneDrop({ layer: to.l.id, at: null });
      const theirs = [...e.currentTarget.querySelectorAll<HTMLElement>(`[data-zone-row][data-layer-of="${CSS.escape(to.l.id)}"]`)];
      const i = theirs.findIndex((el) => {
        const r = el.getBoundingClientRect();
        return e.clientY < r.top + r.height / 2;
      });
      return setZoneDrop({ layer: to.l.id, at: i < 0 ? theirs.length : i });
    }
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-zone-row][data-active]")];
    let next: typeof zoneDrop = { at: els.length };
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      const middle = e.clientY >= r.top + r.height / 4 && e.clientY < r.bottom - r.height / 4;
      const clip = clipTarget(ordered[i]);
      if (clip && middle) { next = { clip: clip.id }; break; }
      const carrier = stackTarget(ordered[i]);
      if (carrier && middle) { next = { stack: carrier.id }; break; }
      if (e.clientY < r.top + r.height / 2) { next = { at: i }; break; }
    }
    setZoneDrop(next);
  };

  const grid = frameGrid(n, width);
  const scrubFrom = (e: React.PointerEvent | MouseEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const f = frameGrid(n, r.width).at(e.clientX - r.left);
    if (f >= 0 && f < n) {
      useStore.getState().setPlaying(false);
      useStore.getState().setFrame(f);
    }
  };
  /** Press in a track to select its row and go to that frame; drag to scrub, as on the ruler. */
  const scrubHandlers = (select: () => void) => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      select();
      scrubFrom(e, e.currentTarget);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) scrubFrom(e, e.currentTarget);
    },
  });
  const menuLayer = rowMenu ? layers.find((l) => l.id === rowMenu.id) : undefined;

  return (
    <section
      aria-label="Timeline"
      data-tour="timeline"
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      // Inset from the window's edge, so the rows and ruler don't run into it.
      className={cn("relative row-start-5 flex min-h-0 min-w-0 flex-col pl-3 [--tl-head:248px] xl:[--tl-head:264px] pointer-coarse:[--tl-head:300px]", full ? "col-span-full pr-3" : "col-[stage]")}
    >
      {/* Top: playback and the loop's timing over the heads, the frame ruler over the tracks. */}
      {/* As wide as the rows below (less their scrollbar), so the ruler lines up with every track. */}
      <div className="grid h-9 shrink-0 grid-cols-[var(--tl-head)_1px_minmax(0,1fr)] border-b border-edge" style={{ paddingRight: gutter }}>
        <div className="flex min-w-0 items-center px-1.5">
          <Transport />
          <span className="flex-1" />
          <div className="flex shrink-0 items-center gap-1">
            <LoopTiming compact />
            {!full && <LayerMenu />}
          </div>
        </div>
        <span className="bg-edge" />
        <div className="flex min-w-0 items-stretch">
          <Ruler bar={ruler} width={width} />
          {full && (
            <div className="flex shrink-0 items-center px-2">
              <Button variant="solid" className="h-7 px-2.5 text-mini" onClick={() => useStore.getState().set({ exportOpen: true })}>
                <DownloadIcon size={14} /> Export
              </Button>
            </div>
          )}
        </div>
      </div>

      {!full && (
        <div
          ref={scroller}
          className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto scrollbar-slim [scrollbar-gutter:stable]"
          onDragOver={onDragOver}
          onDrop={(e) => {
            if (!drag) return;
            e.preventDefault();
            e.stopPropagation();
            finishDrop();
          }}
        >
          <div className="relative min-h-full">
          <ul aria-label="Layers and zones">
            {rows.map((r) => {
              const h = r.kind === "layer" ? LAYER_H : r.kind === "zone" ? ROW_H : LANE_H;
              // Zones sit one step in from their layer's twirl, lanes one more.
              const pad = 52 + r.depth * INDENT;
              if (r.kind === "layer") {
                const { l } = r;
                const li = layerRows.indexOf(r);
                const isActive = l.id === activeLayer;
                const group = isGroup(l);
                const img = group && !l.merged ? null : isActive ? st.image : st.others[l.id]?.image;
                const shown = isShown(by, l);
                const picked = grouping.picked.includes(l.id);
                const inside = group ? subtree(layers, l.id) : null;
                const layersInside = inside ? layers.filter((x) => inside.has(x.id) && !isGroup(x)).length : 0;
                const deletable = leafCount > (group ? layersInside : 1);
                const what = group ? "group" : "layer";
                const keys = r.folded ? [...new Set(r.zones.flatMap((z) => keyTimes(z)))] : [];
                const dropOn = drag && zoneDrop && "layer" in zoneDrop && zoneDrop.layer === l.id && zoneDrop.at === null;
                const dropLine = drag && "layer" in drag && layerDrop && (layerDrop.at === li || (layerDrop.at === layerRows.length && li === layerRows.length - 1));
                return (
                  <li
                    key={`l:${l.id}`}
                    data-layer-row={l.id}
                    data-layer-of={l.id}
                    className={cn(
                      "relative grid grid-cols-[var(--tl-head)_1px_minmax(0,1fr)]",
                      drag && "layer" in drag && subtree(layers, drag.layer).has(l.id) && "opacity-40",
                    )}
                    style={{ height: h }}
                  >
                    {dropLine && (
                      <span
                        className={cn("pointer-events-none absolute right-0 z-10 h-px bg-accent", layerDrop!.at === li ? "-top-px" : "-bottom-px")}
                        style={{ left: 40 + layerDrop!.depth * INDENT }}
                      />
                    )}
                    <div
                      role="button"
                      tabIndex={0}
                      aria-current={isActive || undefined}
                      aria-expanded={group && !l.merged ? !l.collapsed : r.zones.length ? !r.folded : undefined}
                      aria-haspopup="menu"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("application/x-pixel-shader-layer", l.id);
                        setDrag({ layer: l.id });
                      }}
                      onDragEnd={endDrag}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey) return grouping.pick(e, l, layerRows.map((x) => x.l.id));
                        grouping.clear(l.id);
                        pickLayer(l);
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickLayer(l); }
                        if (e.key === "F2") { e.preventDefault(); openProps(l.id); }
                        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                          e.preventDefault();
                          const rc = e.currentTarget.getBoundingClientRect();
                          setRowMenu({ id: l.id, x: rc.left + 24, y: rc.bottom });
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setRowMenu({ id: l.id, x: e.clientX, y: e.clientY });
                      }}
                      className={cn(
                        "group relative flex min-w-0 items-center gap-1.5 pr-1.5 transition-colors outline-none focus-visible:bg-elevated",
                        isActive && selected === null ? "bg-elevated" : picked ? "bg-elevated/80" : "hover:bg-elevated/60",
                        // The layer you're on is marked at the edge; with one of its zones selected, the zone carries the mark.
                        ((isActive && selected === null) || picked) && "shadow-[inset_2px_0_0_var(--color-accent)]",
                        // A zone dragged over it lands on this layer.
                        dropOn && "bg-accent/12 outline outline-accent -outline-offset-1",
                      )}
                      style={{ paddingLeft: 4 }}
                    >
                      <button
                        type="button"
                        aria-label={l.visible ? `Hide ${what} ${l.name}` : `Show ${what} ${l.name}`}
                        title={l.visible ? `Hide ${what}` : `Show ${what}`}
                        className={cn("inline-flex size-6 shrink-0 items-center justify-center", l.visible ? "text-faint hover:text-fg" : "text-muted", l.visible && !shown && "opacity-40")}
                        onClick={(e) => {
                          e.stopPropagation();
                          st.updateLayer(l.id, { visible: !l.visible });
                        }}
                      >
                        {l.visible ? <EyeIcon size={12} /> : <EyeOffIcon size={12} />}
                      </button>
                      <span className="shrink-0" style={{ width: r.depth * INDENT }} />
                      {/* The twirl: a group's contents, or a layer's zones. */}
                      {(group && !l.merged) || r.zones.length ? (
                        <button
                          type="button"
                          aria-label={group && !l.merged ? (l.collapsed ? "Expand group" : "Collapse group") : r.folded ? `Show the zones on ${l.name}` : `Fold the zones on ${l.name}`}
                          title={group && !l.merged ? (l.collapsed ? "Expand group" : "Collapse group") : r.folded ? "Show its zones" : "Fold its zones"}
                          className="-mx-1 inline-flex size-5 shrink-0 items-center justify-center text-faint hover:text-fg"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (group && !l.merged) st.updateLayer(l.id, { collapsed: !l.collapsed });
                            else useFolds.setState((f) => ({ layers: flip(f.layers, l.id) }));
                          }}
                        >
                          <span className={cn("inline-flex transition-transform", (group && !l.merged ? l.collapsed : r.folded) && "-rotate-90")}><ChevronIcon size={10} /></span>
                        </button>
                      ) : (
                        <span className="-mx-1 w-5 shrink-0" />
                      )}
                      {group && !l.merged ? (
                        <span className={cn("flex size-[18px] shrink-0 items-center justify-center text-muted", !shown && "opacity-40")}><FolderIcon size={13} /></span>
                      ) : (
                        <span className={cn("checker flex size-[18px] shrink-0 items-center justify-center overflow-hidden", !shown && "opacity-40")}>
                          {img && <img src={thumb(img)} alt="" className="pixelated max-h-[18px] max-w-[18px]" />}
                        </span>
                      )}
                      <span
                        className={cn("min-w-0 flex-1 truncate text-mini", isActive ? "text-fg" : "text-soft", group && "font-medium", !shown && "opacity-50")}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          openProps(l.id);
                        }}
                        title="Double-click for the layer's properties"
                      >
                        {l.name}
                      </span>
                      {art?.cels[l.id] && (
                        <span className={cn("inline-flex shrink-0 text-warn", !shown && "opacity-50")} title="Animated by hand: effects only" aria-label="Animated by hand">
                          <FramesIcon />
                        </span>
                      )}
                      {(!group || l.merged) && (l.blend ?? "normal") !== "normal" && (
                        <span className={cn("shrink-0 text-micro text-faint", !shown && "opacity-50")} title="Blend mode">
                          {BLEND_MODES.find((b) => b.id === l.blend)?.label}
                        </span>
                      )}
                      {group && (
                        <button
                          type="button"
                          aria-label={`Animate ${l.name} as one layer`}
                          aria-pressed={!!l.merged}
                          title={l.merged ? "Animated as one layer. Click to animate the layers inside on their own again" : "Animate this group as one layer: its zones run over its animated layers"}
                          className={cn(
                            "size-6 shrink-0 items-center justify-center",
                            l.merged ? "inline-flex text-accent" : "hidden text-faint hover:text-fg group-hover:inline-flex group-focus-within:inline-flex",
                            // On touch, a row's actions show on the row you're on, so rows stay calm and targets don't crowd.
                            !l.merged && isActive && "pointer-coarse:inline-flex",
                          )}
                          onClick={(e) => {
                            e.stopPropagation();
                            grouping.toggleMerged(l);
                          }}
                        >
                          <MergeIcon size={12} />
                        </button>
                      )}
                      {deletable && (
                        <button
                          type="button"
                          aria-label={`Delete ${what} ${l.name}`}
                          title={`Delete ${what}`}
                          className={cn("hidden size-6 shrink-0 items-center justify-center text-faint hover:text-danger group-hover:inline-flex group-focus-within:inline-flex", isActive && "pointer-coarse:inline-flex")}
                          onClick={(e) => {
                            e.stopPropagation();
                            const zoneCount = r.zones.length;
                            const ask = group
                              ? `Delete group “${l.name}” and the ${layersInside} layer${layersInside === 1 ? "" : "s"} in it? This can't be undone.`
                              : zoneCount > 0 ? `Delete layer “${l.name}” and its ${zoneCount} zone${zoneCount === 1 ? "" : "s"}? This can't be undone.` : "";
                            if (ask && !window.confirm(ask)) return;
                            st.deleteLayer(l.id);
                          }}
                        >
                          <TrashIcon size={12} />
                        </button>
                      )}
                      {/* Add a zone to this layer: always there on the layer you're on, on hover elsewhere. */}
                      {r.canHold && (
                        <Tip label={`Add a zone to ${l.name}`} action={isActive ? "zone.add" : undefined} side="top">
                          <button
                            type="button"
                            data-tour={isActive ? "add-zone" : undefined}
                            aria-label={`Add a zone to ${l.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              const s = useStore.getState();
                              if (!isActive) s.selectLayer(l.id);
                              useStore.getState().set({ pickerOpen: true });
                            }}
                            className={cn(
                              "h-5 shrink-0 items-center gap-0.5 border px-1 text-micro font-medium transition-colors",
                              isActive ? "inline-flex border-edge-strong text-soft hover:border-faint hover:text-fg" : "hidden border-edge-strong text-muted hover:text-fg group-hover:inline-flex group-focus-within:inline-flex",
                            )}
                          >
                            <PlusIcon size={10} /> Zone
                          </button>
                        </Tip>
                      )}
                    </div>
                    <span className="bg-edge" />
                    {/* The layer's own track holds nothing but the frames (its art is the same on all of them); folded, its zones' keys. */}
                    <div className="relative cursor-pointer" {...scrubHandlers(() => (!isGroup(l) || l.merged) && pickLayer(l))}>
                      {width > 0 && (
                        <>
                          {keys.map((t) => (
                            <span key={t} aria-hidden className="absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2" style={{ left: grid.key(t) }}>
                              <Diamond size={7} filled color="var(--color-soft)" />
                            </span>
                          ))}
                        </>
                      )}
                    </div>
                  </li>
                );
              }

              const zone = r.kind === "zone" ? r.z.zone : r.zone;
              const color = kindColor(zone);
              const on = r.active && zone.id === selected;
              const key = `${r.l.id}:${zone.id}`;
              const muted = !zone.visible || (r.active && solo !== null && solo !== zone.id);

              if (r.kind === "zone") {
                const { base, below: under, indent, index } = r.z;
                const empty = r.active && !isWholeLayer(zone) && !(counts[zone.id] > 0);
                const target = drag && "zone" in drag && zoneDrop && (("clip" in zoneDrop && (zone.id === zoneDrop.clip || bases.get(zone.id)?.id === zoneDrop.clip)) || ("stack" in zoneDrop && zone.id === zoneDrop.stack));
                // The line a dragged zone would land on, over or (the last row) under this one.
                const dropAt = drag && zoneDrop && "at" in zoneDrop && ("layer" in zoneDrop ? zoneDrop.layer === r.l.id : r.active) ? zoneDrop.at : null;
                const line = dropAt === index ? "top-0" : dropAt === index + 1 && index === r.count - 1 ? "bottom-0" : null;
                return (
                  <li
                    key={`z:${key}`}
                    data-zone-row={zone.id}
                    data-layer-of={r.l.id}
                    data-active={r.active || undefined}
                    // Pointed at, it's outlined on the art.
                    onPointerEnter={() => hoverZone(r.l.id, zone.id, true, "timeline")}
                    onPointerLeave={() => hoverZone(r.l.id, zone.id, false, "timeline")}
                    // Right-click on the clip: key a setting there; on the name: clip, stack, order and the rest.
                    onContextMenu={(e) => {
                      e.preventDefault();
                      pickZone(r.l.id, zone.id);
                      const track = (e.target as Element).closest("[data-track]");
                      const s = useStore.getState();
                      s.setPlaying(false);
                      // On the clip: keys, at the frame under the pointer. On the name: what the zone is and where it sits.
                      if (!track) return setZoneOpts({ layer: r.l.id, zone: zone.id, x: e.clientX, y: e.clientY });
                      const rc = track.getBoundingClientRect();
                      s.setFrame(frameGrid(n, rc.width).at(e.clientX - rc.left));
                      setZoneMenu({ layer: r.l.id, zone: zone.id, x: e.clientX, y: e.clientY });
                    }}
                    className={cn(
                      "relative grid grid-cols-[var(--tl-head)_1px_minmax(0,1fr)] transition-opacity",
                      drag && "zone" in drag && drag.zone === zone.id && r.active && "opacity-40",
                    )}
                    style={{ height: h }}
                  >
                    {line && <span className={cn("pointer-events-none absolute right-0 z-10 h-px bg-accent", line)} style={{ left: pad }} />}
                    <ZoneHead
                      zone={zone} layer={r.l.id} active={r.active} on={on} muted={muted} color={color} open={r.open} empty={empty}
                      pad={pad + indent * INDENT} nested={!!(base || under)} index={index} target={!!target}
                      drag={renaming !== key ? {
                        draggable: true,
                        onDragStart: (e: React.DragEvent) => {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("application/x-pixel-shader-zone", String(zone.id));
                          // One on another layer comes up first: what's dragged is a zone of the active layer.
                          pickZone(r.l.id, zone.id);
                          setDrag({ zone: zone.id });
                        },
                        onDragEnd: endDrag,
                      } : {}}
                      caption={base ? `Clipped to ${base.name}` : under ? `On ${under.name}` : isClipped(zone) ? "Nothing to clip to" : undefined}
                      renaming={renaming === key} setRenaming={(v) => setRenaming(v ? key : null)}
                      onProps={isOverlay(zone.behaviour) ? (row) => {
                        const rc = row.getBoundingClientRect();
                        setZoneProps({ layer: r.l.id, zone: zone.id, x: Math.round(rc.left + 40), y: Math.round(rc.top) - 4 });
                      } : undefined}
                    />
                    <span className="bg-edge" />
                    <div
                      data-track
                      className={cn("relative cursor-pointer", on && "bg-elevated/40")}
                      {...scrubHandlers(() => pickZone(r.l.id, zone.id))}
                    >
                      {width > 0 && (
                        <>
                          <Clip zone={zone} width={width} n={n} on={on} muted={muted} color={color} empty={empty} motion={r.active ? motion[zone.id] : undefined} showKeys={!r.open} />
                        </>
                      )}
                    </div>
                  </li>
                );
              }

              return (
                <li
                  key={`${r.kind}:${key}:${r.kind === "lane" ? r.id : ""}`}
                  data-layer-of={r.l.id}
                  className="relative grid grid-cols-[var(--tl-head)_1px_minmax(0,1fr)] transition-opacity"
                  style={{ height: h }}
                  // A zone on another layer: the first click brings its layer up, then it edits like the rest
                  // (the store edits the active layer's zones, so nothing here may act before that).
                  onPointerDownCapture={(e) => {
                    if (r.active) return;
                    e.stopPropagation();
                    e.preventDefault();
                    pickZone(r.l.id, zone.id);
                  }}
                  onClickCapture={(e) => {
                    if (r.active) return;
                    e.stopPropagation();
                    e.preventDefault();
                  }}
                >
                  <div className={cn("flex min-w-0 items-center", on && "bg-elevated/50")}>
                    {r.kind === "lane" ? <LaneHead zone={zone} id={r.id} pad={pad + 20} /> : <AddKey zone={zone} pad={pad + 20} />}
                  </div>
                  <span className="bg-edge" />
                  <div
                    className="relative"
                    // Double-click a lane to key it there, at the value it has then.
                    onDoubleClick={(e) => {
                      if (r.kind !== "lane" || (e.target as Element).closest("button")) return;
                      const rc = e.currentTarget.getBoundingClientRect();
                      const f = frameGrid(n, rc.width).at(e.clientX - rc.left);
                      const keys = zoneTracks(zone)[r.id];
                      if (!keys) return;
                      const s = useStore.getState();
                      s.setPlaying(false);
                      s.setFrame(f);
                      s.setKey(zone.id, r.id, f / n, trackValue(keys, f / n));
                    }}
                  >
                    {width > 0 && (
                      <>
                        {r.kind === "lane" && <Lane zone={zone} id={r.id} width={width} n={n} color={color} />}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {/* The rest of the panel: the head column carries on to the bottom. */}
          <div aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-edge" style={{ left: HEAD }} />
          {/* The playhead, once, down every track (keys stay on top of it). */}
          {width > 0 && (
            <Playhead x={grid.x} />
          )}
          </div>
        </div>
      )}
      {drag && "zone" in drag && zoneDrop && ("clip" in zoneDrop || "stack" in zoneDrop || "refused" in zoneDrop) && (
        <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 border border-edge-strong bg-void px-3 py-1.5 text-mini text-soft shadow-float">
          {"refused" in zoneDrop
            ? `“${zoneDrop.refused}” is animated by hand: it takes effects only`
            : "clip" in zoneDrop
            ? `Drop to clip ${dragged?.name ?? ""} to ${zones.find((z) => z.id === zoneDrop.clip)?.name ?? ""}: it only lights what that zone draws`
            : `Drop to stack ${dragged?.name ?? ""} on ${zones.find((z) => z.id === zoneDrop.stack)?.name ?? ""}: it moves along`}
        </div>
      )}
      <LayerRowMenu
        layer={menuLayer}
        at={rowMenu ?? undefined}
        onClose={() => setRowMenu(null)}
        onRename={openProps}
        grouping={grouping}
      />
      <ZoneKeyMenu at={zoneMenu} onClose={() => setZoneMenu(null)} />
      <ZoneMenu at={zoneOpts} onClose={() => setZoneOpts(null)} onRename={(layer, id) => setRenaming(`${layer}:${id}`)} />
      <LayerProps layer={props ? layers.find((l) => l.id === props.id) : undefined} at={props ?? undefined} onClose={() => setProps(null)} />
      <ZoneProps at={zoneProps} onClose={() => setZoneProps(null)} />
      <ZonePicker />
      <KeyEditor />
    </section>
  );
}

/**
 * Right-click on a zone's name: what it sits on and the ways to change that,
 * like a layer's menu in Photoshop or Aseprite. A light can be clipped to a
 * zone of snow, rain, leaves…: it only lights what that zone draws. Any zone
 * can be stacked on a moving one: it plays on top and moves along.
 */
function ZoneMenu({ at, onClose, onRename }: { at: { layer: string; zone: number; x: number; y: number } | null; onClose: () => void; onRename: (layer: string, id: number) => void }) {
  const zones = useStore((s) => s.zones);
  const active = useStore((s) => s.activeLayer);
  const st = useStore.getState();
  const zone = at && active === at.layer ? zones.find((z) => z.id === at.zone) : undefined;
  const i = zone ? zones.indexOf(zone) : -1;
  const base = zone ? clipBase(zones, i) : undefined;
  const under = zone ? stackBases(zones)[i] : undefined;
  const block = zone ? stackBlock(zones, zone.id) : new Set<number>();
  // Front first, as the timeline lists them.
  const others = [...zones].reverse().filter((z) => zone && z.id !== zone.id);
  const clipTo = zone && CLIPPABLE.has(zone.behaviour) ? others.filter((z) => CLIP_BASES.has(z.behaviour)) : [];
  const stacking = usePrefs((p) => p.stacking);
  const stackOn = stacking && zone && canRide(zone) ? others.filter((z) => CARRIERS.has(z.behaviour) && !block.has(z.id)) : [];
  const act = (fn: () => void) => () => {
    fn();
    onClose();
  };
  const Item = ({ children, on, danger, onClick, disabled }: { children: React.ReactNode; on?: boolean; danger?: boolean; onClick: () => void; disabled?: boolean }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn("flex h-7 w-full items-center gap-2 px-2 text-left text-mini hover:bg-elevated disabled:pointer-events-none disabled:opacity-40", danger ? "text-danger" : "text-fg")}
    >
      <span className="w-3 shrink-0 text-accent">{on ? "✓" : ""}</span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">{children}</span>
    </button>
  );
  const Head = ({ children }: { children: React.ReactNode }) => <div className="px-2 pt-2 pb-1 text-micro text-muted">{children}</div>;
  const Sep = () => <div className="my-1 h-px bg-edge" />;
  const named = (z: Zone) => (
    <>
      <span className="flex shrink-0" style={{ color: kindColor(z) }}><ModeIcon id={z.behaviour} size={11} /></span>
      <span className="truncate">{z.name}</span>
    </>
  );
  return (
    <div>
      <Popover label="Zone menu" open={!!zone} at={at ?? undefined} onClose={onClose} className="max-h-[70vh] w-56 overflow-y-auto p-1 scrollbar-slim">
        {zone && (
          <>
            <div className="truncate px-2 pt-1 pb-1 text-mini text-soft">
              {base ? `Clipped to ${base.name}` : under ? `Stacked on ${under.name}` : zone.name}
            </div>
            <Sep />
            {clipTo.length > 0 && (
              <>
                <Head>Clip to: only light what it draws</Head>
                {clipTo.map((z) => (
                  <Item key={z.id} on={base?.id === z.id} onClick={act(() => st.clipZone(zone.id, base?.id === z.id ? null : z.id))}>{named(z)}</Item>
                ))}
                {base && <Item onClick={act(() => st.clipZone(zone.id, null))}>Release clip</Item>}
                <Sep />
              </>
            )}
            {(stackOn.length > 0 || under) && (
              <>
                {stackOn.length > 0 && <Head>Stack on: play on top, move along</Head>}
                {stackOn.map((z) => (
                  <Item key={z.id} on={under?.id === z.id} onClick={act(() => st.stackZone(zone.id, under?.id === z.id ? null : z.id))}>{named(z)}</Item>
                ))}
                {under && <Item onClick={act(() => st.stackZone(zone.id, null))}>Take off the stack</Item>}
                <Sep />
              </>
            )}
            <Item disabled={i >= zones.length - 1} onClick={act(() => st.moveZone(zone.id, 1))}>Bring forward</Item>
            <Item disabled={i <= 0} onClick={act(() => st.moveZone(zone.id, -1))}>Send backward</Item>
            <Sep />
            <Item onClick={act(() => onRename(at!.layer, zone.id))}>Rename</Item>
            <Item onClick={act(() => st.duplicateZone(zone.id))}>Duplicate</Item>
            <Item danger onClick={act(() => st.deleteZone(zone.id))}>Delete</Item>
          </>
        )}
      </Popover>
    </div>
  );
}

/** Right-click on a zone: each setting it can key, marked when it has a key at this frame; a click keys it or takes the key away. */
function ZoneKeyMenu({ at, onClose }: { at: { layer: string; zone: number; x: number; y: number } | null; onClose: () => void }) {
  const zone = useStore((s) => (at && s.activeLayer === at.layer ? s.zones.find((z) => z.id === at.zone) : undefined));
  const frame = useStore((s) => s.frame);
  const t = useStore((s) => playhead(s));
  const toggleKey = useStore((s) => s.toggleKey);
  const params = zone ? keyableParams(zone) : [];
  const tracks = zone ? zoneTracks(zone) : {};
  return (
    <div>
      <Popover label="Key a setting" open={!!zone && params.length > 0} at={at ?? undefined} onClose={onClose} className="w-56 p-1">
        {zone && (
          <>
            <div className="px-2 pt-1 pb-1.5 text-micro text-muted">Key at frame {frame + 1}</div>
            {params.map((p) => {
              const keys = tracks[p.id];
              const here = !!keys?.some((k) => near(k.t, t));
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    toggleKey(zone.id, p.id);
                    expandZone(zone.id, true, at!.layer);
                    onClose();
                  }}
                  className="flex h-7 w-full items-center gap-2 px-2 text-left text-mini text-fg hover:bg-elevated"
                >
                  <Diamond size={8} filled={here} color={keys ? kindColor(zone) : "var(--color-soft)"} />
                  <span className="flex-1 truncate">{p.label}</span>
                  {here && <span className="text-micro text-muted">Remove</span>}
                </button>
              );
            })}
          </>
        )}
      </Popover>
    </div>
  );
}

/** A layer's properties, as in Aseprite: name, blend mode and opacity. */
function LayerProps({ layer, at, onClose }: { layer: LayerInfo | undefined; at: { x: number; y: number } | undefined; onClose: () => void }) {
  const update = useStore((s) => s.updateLayer);
  return (
    <Props
      what={layer ? (isGroup(layer) ? "Group" : "Layer") : ""} at={layer && at} onClose={onClose}
      name={layer?.name ?? ""} blend={layer?.blend} opacity={layer ? opacityOf(layer) : 255} mixes={!!layer && (!isGroup(layer) || !!layer.merged)}
      set={(patch) => layer && update(layer.id, patch)}
    />
  );
}

/** An effect's properties (double-click it), as a layer's: name, blend mode, opacity. */
function ZoneProps({ at, onClose }: { at: { layer: string; zone: number; x: number; y: number } | null; onClose: () => void }) {
  const zones = useStore((s) => s.zones);
  const active = useStore((s) => s.activeLayer);
  const zone = at && active === at.layer ? zones.find((z) => z.id === at.zone && isOverlay(z.behaviour)) : undefined;
  return (
    <Props
      what="Effect" at={zone && at ? at : undefined} onClose={onClose}
      name={zone?.name ?? ""} blend={zone?.blend} opacity={zone?.opacity ?? 255} mixes
      set={(patch) => zone && useStore.getState().updateZone(zone.id, patch, `zone:${zone.id}:props:${Object.keys(patch).join(",")}`)}
    />
  );
}

/** Name, and (`mixes`) blend mode and opacity, in a popover at `at` (closed without it). */
function Props({ what, at, onClose, name, blend, opacity, mixes, set }: {
  what: string; at: { x: number; y: number } | undefined; onClose: () => void;
  name: string; blend: BlendMode | undefined; opacity: number; mixes: boolean;
  set: (patch: { name?: string; blend?: BlendMode; opacity?: number }) => void;
}) {
  return (
    <div>
      <Popover label={`${what} properties`} open={!!at} at={at} onClose={onClose} className="w-72 -translate-y-full p-3">
        {at && (
          <form
            className="space-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              onClose();
            }}
          >
            <div className="text-small font-semibold text-fg">{what} properties</div>
            <label className="flex items-center gap-3 text-mini text-soft">
              <span className="w-12 shrink-0">Name</span>
              <input
                autoFocus
                defaultValue={name}
                onFocus={(e) => e.target.select()}
                onChange={(e) => e.target.value.trim() && set({ name: e.target.value.trim() })}
                className="h-7 min-w-0 flex-1 border border-edge-strong bg-void px-2 text-mini text-fg outline-none focus:border-accent/70"
              />
            </label>
            {mixes && (
              <>
                <label className="flex items-center gap-3 text-mini text-soft">
                  <span className="w-12 shrink-0">Mode</span>
                  <span className="relative flex min-w-0 flex-1 items-center text-fg">
                    <select
                      aria-label={`Blend mode of ${name}`}
                      value={blend ?? "normal"}
                      onChange={(e) => set({ blend: e.target.value as BlendMode })}
                      className="h-7 w-full min-w-0 cursor-pointer appearance-none border border-edge-strong bg-void pr-6 pl-2 text-mini text-inherit outline-none hover:border-faint focus-visible:border-accent/70"
                    >
                      {BLEND_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </select>
                    <span aria-hidden className="pointer-events-none absolute right-1.5 flex text-muted"><ChevronIcon /></span>
                  </span>
                </label>
                <div>
                  <div>
                    <Slider
                      inline
                      label="Opacity"
                      value={Math.round((opacity / 255) * 100)}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={100}
                      format={(v) => `${v}%`}
                      onChange={(v) => set({ opacity: v >= 100 ? undefined : Math.round(v * 2.55) })}
                    />
                  </div>
                </div>
              </>
            )}
          </form>
        )}
      </Popover>
    </div>
  );
}

/**
 * The modes for a new zone, in a popover that opens up from the layer's
 * + Zone button (or, with the rows folded away, over the timeline).
 */
function ZonePicker() {
  const open = useStore((s) => s.pickerOpen);
  const activeLayer = useStore((s) => s.activeLayer);
  const addZone = useStore((s) => s.addZone);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return setAt(null);
    const r = document.querySelector('[data-tour="add-zone"]')?.getBoundingClientRect();
    setAt(r && r.height ? { x: Math.round(r.left), y: Math.round(r.top) - 8 } : { x: 16, y: window.innerHeight - 48 });
  }, [open, activeLayer]);
  // In a box of its own, so a click anywhere else (the rest of the timeline too) closes it.
  return (
    <div>
      <Popover label="New zone" open={open && !!at} at={at ?? undefined} onClose={() => useStore.getState().set({ pickerOpen: false })} className="-translate-y-full">
        <BehaviourPicker
          onPick={(b, preset) => {
            addZone(b, preset);
            focusStage();
          }}
        />
      </Popover>
    </div>
  );
}

/** Play, step, and where in the loop the playhead is. */
function Transport() {
  const playing = useStore((s) => s.playing);
  const setPlaying = useStore((s) => s.setPlaying);
  const stepFrame = useStore((s) => s.stepFrame);
  const frame = useStore((s) => s.frame);
  const n = useStore((s) => frameCount(s.settings));
  return (
    <div className="flex shrink-0 items-center">
      <div className="flex items-center gap-px">
        <IconButton label={playing ? "Pause" : "Play"} action="play" side="top" onClick={() => setPlaying(!playing)} className="size-7! text-fg">
          {playing ? <PauseIcon /> : <PlayIcon />}
        </IconButton>
        <IconButton label="Previous frame" action="frame.prev" side="top" onClick={() => stepFrame(-1)} className="size-7!">
          <StepBackIcon size={14} />
        </IconButton>
        <IconButton label="Next frame" action="frame.next" side="top" onClick={() => stepFrame(1)} className="size-7!">
          <StepFwdIcon size={14} />
        </IconButton>
      </div>
      <span className="ml-2 font-mono text-mini text-muted tabular-nums">
        <span className="text-fg">{String(frame + 1).padStart(String(n).length, "0")}</span>/{n}
      </span>
    </div>
  );
}

/** The playhead line on its own, so playing doesn't re-render the whole panel every frame. */
function Playhead({ x }: { x: (f: number) => number }) {
  const frame = useStore((s) => s.frame);
  return <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-accent" style={{ left: `calc(${HEAD} + 1px + ${x(frame)}px)` }} />;
}

/** A frame number's width in the ruler (10px mono digits). */
const labelW = (i: number) => String(i + 1).length * 6;

/**
 * The one coordinate system the ruler, the rows, the keys and the playhead share:
 * frame f sits on the whole pixel column x(f): the first on the track's left edge, the last on its right.
 * Landmarks (tall ticks, row lines) on frame 1, every `line`th frame and the last;
 * numbers every `step`th, so they have room.
 */
function frameGrid(n: number, width: number) {
  const cell = width / Math.max(1, n);
  const major = n <= 60 ? 5 : n <= 160 ? 10 : 20;
  let step = major;
  for (const k of [1, 2, 4, 5, 10, 20, 50]) if ((step = major * k) * cell >= 28) break;
  const line = major * cell >= 6 ? major : step;
  // Frame 1 at the start of every clip, the last frame at its end, inset from the panel's edges.
  const span = Math.max(1, width - 1 - 2 * TRACK_PAD) / Math.max(1, n - 1);
  const x = (f: number) => TRACK_PAD + Math.round(f * span);
  // The +0.5 centres an odd-width pixel diamond (translated -50%) on the column at x().
  const key = (t: number) => x(t * n) + 0.5;
  const isLandmark = (i: number) => i === 0 || i === n - 1 || (i + 1) % line === 0;
  /** The frame nearest a point `px` along the track. */
  const at = (px: number) => Math.min(n - 1, Math.max(0, Math.round((px - TRACK_PAD) / span)));
  return { cell, step, line, x, key, isLandmark, span, at };
}

/** The frame header: a tick per frame, numbers under the landmarks, the playhead; drag to scrub. */
function Ruler({ bar, width }: { bar: React.RefObject<HTMLDivElement | null>; width: number }) {
  const frame = useStore((s) => s.frame);
  const n = useStore((s) => frameCount(s.settings));
  const settings = useStore((s) => s.settings);
  const scrubbing = useRef(false);
  const scrubTo = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    useStore.getState().setFrame(frameGrid(n, r.width).at(clientX - r.left));
  };
  const { cell, step, x, isLandmark } = frameGrid(n, width);
  const labels = step * cell >= 24 ? frameLabels(n, step) : [];
  // A number stays inside the ruler at the ends.
  const at = (i: number) => Math.min(width - labelW(i) / 2, Math.max(labelW(i) / 2, x(i) + 0.5));
  return (
    <div
      ref={bar}
      className="relative h-full min-w-0 flex-1 cursor-pointer"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        scrubbing.current = true;
        useStore.getState().setPlaying(false);
        scrubTo(e.clientX);
      }}
      onPointerMove={(e) => scrubbing.current && scrubTo(e.clientX)}
      onPointerUp={() => (scrubbing.current = false)}
      onKeyDown={(e) => {
        const to = { ArrowLeft: frame - 1, ArrowDown: frame - 1, ArrowRight: frame + 1, ArrowUp: frame + 1, Home: 0, End: n - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        useStore.getState().setPlaying(false);
        useStore.getState().setFrame((to + n) % n);
      }}
      tabIndex={0}
      role="slider"
      aria-label="Frame"
      aria-valuemin={0}
      aria-valuenow={frame}
      aria-valuemax={n - 1}
      aria-valuetext={`Frame ${frame + 1} of ${n}`}
    >
      {width > 0 && (
        <>
          {Array.from({ length: n }, (_, i) => {
            const big = isLandmark(i);
            if (!big && cell < 3) return null;
            return <span key={i} aria-hidden className={cn("pointer-events-none absolute top-0 w-px", big ? "h-2.5 bg-faint" : "h-1.5 bg-edge-strong")} style={{ left: x(i) }} />;
          })}
          {labels.map((i) => (
            <span
              key={`n${i}`}
              aria-hidden
              className="pointer-events-none absolute top-3.5 -translate-x-1/2 font-mono text-micro leading-none text-muted tabular-nums"
              style={{ left: at(i) }}
            >
              {i + 1}
            </span>
          ))}
          {/* Down over the header's bottom edge, so it runs on into the rows' playhead without a gap. */}
          <span aria-hidden className="pointer-events-none absolute top-0 -bottom-px w-px bg-accent" style={{ left: x(frame) }} />
        </>
      )}
      {settings.clip && (
        <Tip label="Only the pixels selected in Aseprite animate; the rest stays as drawn. Click to animate everything" side="top">
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => useStore.getState().setSettings({ clip: undefined })}
            className="absolute top-1/2 right-1 inline-flex h-6 -translate-y-1/2 items-center gap-1.5 border border-warn/60 bg-void px-1.5 text-mini whitespace-nowrap text-warn transition-colors hover:border-warn"
          >
            Selection only
            <CloseIcon size={10} />
          </button>
        </Tip>
      )}
    </div>
  );
}

/** A zone's head: twirl to its keys, icon, name, then pause and solo. */
function ZoneHead({ zone, layer, active, on, muted, color, open, empty, pad, nested, index, target, caption, renaming, setRenaming, onProps, drag }: {
  zone: Zone; layer: string; active: boolean; on: boolean; muted: boolean; color: string; open: boolean; empty: boolean; pad: number;
  nested: boolean; index: number; target: boolean; caption?: string; renaming: boolean; setRenaming: (v: boolean) => void;
  /** Effects: double-click opens their properties (name, blend, opacity) under the row; zones that move pieces rename in place. */
  onProps?: (row: HTMLElement) => void;
  drag: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
}) {
  const solo = useStore((s) => s.solo);
  const keyed = keyTimes(zone).length > 0;
  const pick = () => pickZone(layer, zone.id);
  const isSolo = active && solo === zone.id;
  return (
    <div
      className={cn(
        "group relative flex min-w-0 items-center gap-1.5 pr-1.5 transition-colors",
        on ? "bg-elevated" : "hover:bg-elevated/60",
        target && "bg-accent/12 outline outline-accent -outline-offset-1",
      )}
      style={{ paddingLeft: pad }}
      {...drag}
    >
      {/* Pause sits in the eye column, under the layer's eye, as in After Effects. */}
      {active && (
        <button
          type="button"
          aria-label={zone.visible ? `Pause ${zone.name}` : `Animate ${zone.name}`}
          title={zone.visible ? "Pause this zone" : "Animate this zone"}
          aria-pressed={!zone.visible}
          onClick={() => useStore.getState().updateZone(zone.id, { visible: !zone.visible })}
          className={cn("absolute top-1/2 left-1 size-6 -translate-y-1/2 items-center justify-center", zone.visible ? cn("hidden text-faint group-hover:inline-flex group-focus-within:inline-flex hover:text-fg", on && "pointer-coarse:inline-flex") : "inline-flex text-warn")}
        >
          {zone.visible ? <EyeIcon size={12} /> : <EyeOffIcon size={12} />}
        </button>
      )}
      {/* The selected zone is marked in its colour, flush with the column's edge. */}
      {on && <span className="absolute inset-y-0 left-0 w-0.5" style={{ background: color }} />}
      {/* Clipped or stacked: an arrow down to the zone it sits on (listed below it), like a clipping mask. */}
      {nested && (
        <span aria-hidden className="absolute top-0 text-faint" style={{ left: pad - 13 }}>
          <svg width="10" height={ROW_H} viewBox={`0 0 10 ${ROW_H}`} shapeRendering="crispEdges" fill="currentColor">
            <rect x="2" y="14" width="7" height="1" />
            <rect x="2" y="14" width="1" height={ROW_H - 17} />
            <rect x="0" y={ROW_H - 4} width="5" height="1" />
            <rect x="1" y={ROW_H - 3} width="3" height="1" />
            <rect x="2" y={ROW_H - 2} width="1" height="1" />
          </svg>
        </span>
      )}
      <button
        type="button"
        onClick={() => {
          if (!active) pick();
          expandZone(zone.id, !open, layer);
        }}
        aria-expanded={open}
        aria-label={open ? `Close ${zone.name}'s keyframes` : `Show ${zone.name}'s keyframes`}
        title={open ? "Close keyframes" : "Keyframes: change this zone's settings over the loop"}
        className="relative -ml-1 inline-flex size-5 shrink-0 items-center justify-center text-faint before:absolute before:-inset-1 before:content-[''] hover:text-fg pointer-coarse:before:-inset-2.5"
      >
        <span className={cn("inline-flex transition-transform", !open && "-rotate-90")}><ChevronIcon size={10} /></span>
      </button>
      {renaming ? (
        <input
          autoFocus
          defaultValue={zone.name}
          onFocus={(e) => e.target.select()}
          className="min-w-0 flex-1 bg-void px-1 text-mini text-fg outline outline-accent"
          onBlur={(e) => {
            useStore.getState().updateZone(zone.id, { name: e.target.value.trim() || zone.name });
            setRenaming(false);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={pick}
          onDoubleClick={(e) => {
            if (!active) return;
            if (onProps) onProps(e.currentTarget);
            else setRenaming(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "F2" && active) {
              e.preventDefault();
              setRenaming(true);
            }
          }}
          aria-pressed={on}
          aria-label={`${zone.name}, ${getBehaviour(zone.behaviour).label}${empty ? ", not painted yet" : ""}${!zone.visible ? ", paused" : ""}${isSolo ? ", soloed" : ""}`}
          title={caption ?? (index < 9 && active ? `${zone.name}: press ${index + 1} to select, double-click ${onProps ? "for its properties" : "to rename"}` : zone.name)}
          className={cn("flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-mini transition-colors", on ? "text-fg" : "text-soft hover:text-fg", muted && "opacity-50")}
        >
          <span className="flex shrink-0" style={{ color }}><ModeIcon id={zone.behaviour} size={12} /></span>
          <span className="truncate">{zone.name}</span>
          {(zone.blend ?? "normal") !== "normal" && (
            <span className="shrink-0 text-micro text-faint" title="Blend mode">{BLEND_MODES.find((b) => b.id === zone.blend)?.label}</span>
          )}
          {empty && <span className="shrink-0 font-mono text-micro text-warn" title="Not painted yet">!</span>}
          {keyed && !open && <span aria-label="has keyframes" className="shrink-0"><Diamond size={7} filled color={color} /></span>}
          {zone.graph && Object.keys(zone.graph.plugs).length > 0 && (
            <span aria-label="played by nodes" title="Parts of its motion are played by nodes" className="shrink-0 text-accent"><NodesIcon size={9} /></span>
          )}
        </button>
      )}
      {active && (
        <button
          type="button"
          aria-label={isSolo ? `Stop soloing ${zone.name}` : `Solo ${zone.name}`}
          title={isSolo ? "Stop soloing" : "Solo: preview only this zone"}
          aria-pressed={isSolo}
          onClick={() => useStore.getState().set({ solo: isSolo ? null : zone.id })}
          className={cn("size-6 shrink-0 items-center justify-center", isSolo ? "inline-flex text-accent" : cn("hidden text-faint group-hover:inline-flex group-focus-within:inline-flex hover:text-fg", on && "pointer-coarse:inline-flex"))}
        >
          <SoloIcon size={12} />
        </button>
      )}
    </div>
  );
}

/**
 * A zone's clip: a block across the loop in its colour, with how much it
 * moves on each frame drawn inside, and its keys while it's twirled shut.
 */
function Clip({ zone, width, n, on, muted, color, empty, motion, showKeys }: {
  zone: Zone; width: number; n: number; on: boolean; muted: boolean; color: string; empty: boolean; motion?: Float32Array; showKeys: boolean;
}) {
  if (empty)
    return (
      <span className="absolute inset-y-1 flex items-center border border-dashed border-edge-strong px-2 text-mini leading-none text-warn" style={{ left: TRACK_PAD, width: width - 2 * TRACK_PAD }}>
        Not painted yet
      </span>
    );
  const H = ROW_H - 8;
  const grid = frameGrid(n, width);
  // The clip spans the frames exactly (its border included); inside it, positions count from its left edge.
  const w = width - 2 * TRACK_PAD;
  const wave = motion
    ? `M0 ${H} ` + Array.from(motion, (v, f) => `L${grid.x(f) - TRACK_PAD} ${H - 2 - v * (H - 5)}`).join(" ") + ` L${w} ${H} Z`
    : "";
  return (
    <span
      className={cn("absolute inset-y-1 overflow-hidden border transition-opacity", muted && "opacity-40")}
      style={{ left: TRACK_PAD, width: w, borderColor: `${color}${on ? "dd" : "99"}`, background: `${color}${on ? "3d" : "26"}` }}
    >
      {/* Its name, like a tag on Aseprite's timeline, so the bar reads without the head column. */}
      <span aria-hidden className={cn("pointer-events-none absolute top-1/2 left-2 z-[1] max-w-[calc(100%-16px)] -translate-y-1/2 truncate text-micro leading-none font-medium", on ? "text-fg" : "text-soft")}>
        {zone.name}
      </span>
      {wave && (
        <svg aria-hidden className="absolute inset-0" width={w} height={H} viewBox={`0 0 ${w} ${H}`} preserveAspectRatio="none">
          <path d={wave} fill={color} fillOpacity={on ? 0.42 : 0.26} />
        </svg>
      )}
      {showKeys &&
        keyTimes(zone).map((t) => (
          <span key={t} aria-hidden className="absolute top-1/2 z-[1] -translate-x-1/2 -translate-y-1/2" style={{ left: grid.key(t) - TRACK_PAD - 1 /* inside the clip's border */ }}>
            <Diamond size={8} filled color={color} />
          </span>
        ))}
    </span>
  );
}

/** A lane's head: the setting, its value at the playhead, its ◆ and the way to stop keying it. */
function LaneHead({ zone, id, pad }: { zone: Zone; id: string; pad: number }) {
  const def = getBehaviour(zone.behaviour);
  const p = def.params.find((q) => q.id === id);
  const t = useStore((s) => playhead(s));
  const editKeys = useStore((s) => s.editKeys);
  if (!p) return null;
  const v = param(zoneAt(zone, t).params, def, id);
  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1.5" style={{ paddingLeft: pad }}>
      <span className="truncate text-mini text-soft">{p.label}</span>
      <span className="ml-auto font-mono text-micro text-muted tabular-nums">{Math.round(v * 100) / 100}</span>
      <KeyButton p={p} zone={zone} />
      <button
        type="button"
        aria-label={`Stop keying ${p.label}`}
        title={`Stop keying ${p.label}`}
        onClick={() => editKeys(zone.id, id, () => [])}
        className="inline-flex size-5 items-center justify-center text-faint hover:text-danger"
      >
        <CloseIcon size={10} />
      </button>
    </div>
  );
}

/** The last row of an open zone: key another of its settings at the playhead. */
function AddKey({ zone, pad }: { zone: Zone; pad: number }) {
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null);
  const keyed = zoneTracks(zone);
  const can = keyableParams(zone).filter((p) => !keyed[p.id]);
  const toggleKey = useStore((s) => s.toggleKey);
  const frame = useStore((s) => s.frame);
  if (!can.length) return null;
  return (
    <div className="relative flex h-full items-center" style={{ paddingLeft: pad }}>
      <button
        type="button"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // Hold the frame, so the key lands where the menu says.
          if (!open) useStore.getState().setPlaying(false);
          setOpen((o) => (o ? null : { x: Math.round(r.left), y: Math.round(r.top) - 4 }));
        }}
        aria-expanded={!!open}
        className="inline-flex h-5 items-center gap-1 px-1 text-mini whitespace-nowrap text-muted transition-colors hover:text-fg"
      >
        <Diamond size={8} filled={false} color="currentColor" /> Key a setting
      </button>
      <Popover label="Key a setting" open={!!open} at={open ?? undefined} onClose={() => setOpen(null)} className="w-56 -translate-y-full p-1">
        <div className="px-2 pt-1 pb-1.5 text-micro text-muted">Key at frame {frame + 1}</div>
        {can.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => {
              toggleKey(zone.id, p.id);
              setOpen(null);
            }}
            className="flex h-7 w-full items-center gap-2 px-2 text-left text-mini text-fg hover:bg-elevated"
          >
            <Diamond size={8} filled={false} color="var(--color-soft)" /> {p.label}
          </button>
        ))}
      </Popover>
    </div>
  );
}

/** The key being edited: its zone, setting and time, and where to show its editor. */
const useKeySel = create<{ sel: { zone: number; id: string; t: number; x: number; y: number } | null }>(() => ({ sel: null }));

/** One keyed setting across the loop: its curve, and keys to click, drag or nudge. */
function Lane({ zone, id, width, n, color }: { zone: Zone; id: string; width: number; n: number; color: string }) {
  const editKeys = useStore((s) => s.editKeys);
  const sel = useKeySel((k) => k.sel);
  const drag = useRef<{ t: number; x: number } | null>(null);
  const def = getBehaviour(zone.behaviour);
  const p = def.params.find((q) => q.id === id);
  const keys = zoneTracks(zone)[id];
  if (!p || !keys) return null;
  // Scaled to the keys themselves (a small change still shows), with a floor so a flat track sits mid-lane.
  let lo = Math.min(...keys.map((k) => k.v));
  let hi = Math.max(...keys.map((k) => k.v));
  const span = Math.max((p.max - p.min) * 0.1, 1e-6);
  if (hi - lo < span) {
    const mid = (lo + hi) / 2;
    lo = mid - span / 2;
    hi = mid + span / 2;
  }
  // From the first frame to the last, through the keys.
  const grid = frameGrid(n, width);
  const curve = Array.from({ length: 97 }, (_, i) => {
    const t = ((i / 96) * (n - 1)) / n;
    return `${TRACK_PAD + (i / 96) * (width - 1 - 2 * TRACK_PAD)},${LANE_H - 4 - ((trackValue(keys, t) - lo) / (hi - lo || 1)) * (LANE_H - 8)}`;
  }).join(" ");
  const goTo = (t: number) => {
    const s = useStore.getState();
    s.setPlaying(false);
    s.setFrame(Math.round(t * n));
  };
  const select = (t: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    useKeySel.setState({ sel: { zone: zone.id, id, t, x: r.left + r.width / 2, y: r.top } });
  };
  const move = (from: number, to: number) => {
    editKeys(zone.id, id, (list) => list.map((o) => (near(o.t, from) ? { ...o, t: to } : o)), `keymove:${zone.id}:${id}`);
  };
  return (
    <>
      <svg aria-hidden className="pointer-events-none absolute inset-0 size-full">
        <polyline points={curve} fill="none" stroke={color} strokeOpacity={0.45} strokeWidth={1} />
      </svg>
      {keys.map((k, i) => {
        const isSel = sel?.zone === zone.id && sel.id === id && near(sel.t, k.t);
        return (
          <button
            key={i}
            type="button"
            aria-label={`${p.label} key at frame ${Math.round(k.t * n) + 1}`}
            aria-pressed={isSel}
            className="absolute top-1/2 z-[1] flex size-6 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center"
            style={{ left: grid.key(k.t) }}
            onClick={(e) => {
              select(k.t, e.currentTarget);
              goTo(k.t);
            }}
            onKeyDown={(e) => {
              if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                e.stopPropagation();
                editKeys(zone.id, id, (list) => list.filter((o) => !near(o.t, k.t)));
                useKeySel.setState({ sel: null });
                return;
              }
              const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
              if (!d) return;
              e.preventDefault();
              e.stopPropagation();
              const to = ((((Math.round(k.t * n) + d) % n) + n) % n) / n;
              if (keys.some((o) => near(o.t, to))) return;
              move(k.t, to);
              goTo(to);
            }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { t: k.t, x: e.clientX };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d) return;
              const f = Math.round(d.t * n + (e.clientX - d.x) / grid.span);
              const to = (((f % n) + n) % n) / n;
              if (near(to, d.t) || keys.some((o) => near(o.t, to))) return;
              move(d.t, to);
              d.x += (Math.round(to * n) - Math.round(d.t * n)) * grid.span;
              d.t = to;
              goTo(to);
            }}
            onPointerUp={() => (drag.current = null)}
          >
            <span className={cn(isSel && "outline outline-1 outline-offset-1 outline-fg")}>
              <Diamond size={10} filled color={color} />
            </span>
          </button>
        );
      })}
    </>
  );
}

/** The selected key's frame, value and ease, in a small box above it. */
function KeyEditor() {
  const sel = useKeySel((k) => k.sel);
  const zone = useStore((s) => s.zones.find((z) => z.id === sel?.zone));
  const n = useStore((s) => frameCount(s.settings));
  const editKeys = useStore((s) => s.editKeys);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!sel || !box.current) return setPos(null);
    const w = box.current.offsetWidth;
    const h = box.current.offsetHeight;
    setPos({ x: Math.round(Math.min(window.innerWidth - w - 8, Math.max(8, sel.x - w / 2))), y: Math.round(sel.y - h - 8) });
  }, [sel]);
  // Opened from the keyboard, focus goes to its first field; Escape gives it back to the key.
  const opener = useRef<HTMLElement | null>(null);
  const opened = !!sel;
  useEffect(() => {
    if (!opened) return;
    const from = document.activeElement as HTMLElement | null;
    opener.current = from;
    if (from?.matches(":focus-visible")) requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("input, button")?.focus());
  }, [opened]);
  useEffect(() => {
    if (!sel) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node) && !(e.target as Element).closest?.("[aria-label*=' key at frame']")) {
        if (e instanceof KeyboardEvent && box.current?.contains(document.activeElement)) opener.current?.focus();
        useKeySel.setState({ sel: null });
      }
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close);
    };
  }, [sel]);
  const keys = zone && sel ? zoneTracks(zone)[sel.id] : undefined;
  const key = sel && keys?.find((k) => near(k.t, sel.t));
  if (!sel || !zone || !key) return null;
  const p = getBehaviour(zone.behaviour).params.find((q) => q.id === sel.id)!;
  const set = (fn: (k: Key) => Key) => editKeys(zone.id, sel.id, (list) => list.map((o) => (near(o.t, sel.t) ? fn(o) : o)));
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={`${p.label} key`}
      className="fixed z-[80] flex items-center gap-2 border border-edge-strong bg-void p-1.5 pl-2.5 shadow-float animate-pop"
      style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? "visible" : "hidden" }}
    >
      <label className="flex items-center gap-1.5 text-mini text-muted">
        Frame
        <NumberField
          value={Math.round(key.t * n) + 1}
          min={1}
          max={n}
          label="Key frame"
          onCommit={(f) => {
            const to = (f - 1) / n;
            if (near(to, key.t) || keys!.some((o) => near(o.t, to))) return;
            set((o) => ({ ...o, t: to }));
            useKeySel.setState({ sel: { ...sel, t: to } });
            useStore.getState().setFrame(f - 1);
          }}
        />
      </label>
      <label className="flex items-center gap-1.5 text-mini text-muted">
        {p.label}
        <NumberField value={Math.round(key.v * 100) / 100} min={p.min} max={p.max} step={p.step} label={`${p.label} at this key`} onCommit={(v) => set((o) => ({ ...o, v }))} />
      </label>
      <div className="w-[220px]">
        <Segmented<Ease> label="Ease toward the next key" size="sm"
          value={key.ease ?? "smooth"}
          options={EASES.map((e) => ({ value: e.id, label: e.label }))}
          onChange={(v) => set((o) => ({ ...o, ease: v === "smooth" ? undefined : v }))}
        />
      </div>
      <button
        type="button"
        aria-label="Delete this key"
        title="Delete this key (Del)"
        onClick={() => {
          editKeys(zone.id, sel.id, (list) => list.filter((o) => !near(o.t, sel.t)));
          useKeySel.setState({ sel: null });
        }}
        className="inline-flex size-7 items-center justify-center text-muted hover:text-danger"
      >
        <TrashIcon size={12} />
      </button>
    </div>,
    document.body,
  );
}

