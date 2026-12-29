import { useRef, useState } from "react";
import { create } from "zustand";
import { kindColor } from "../ui/kind";
import { getBehaviour, param, paramVisible, type ParamDef } from "../engine/behaviours";
import { EASES, SAME_KEY, keyTimes, keyable, trackValue, wrap01, zoneAt, zoneTracks } from "../engine/keys";
import { frameCount, type BehaviourId, type Ease, type Key, type Zone } from "../engine/types";
import { playhead, useStore } from "../store";
import { Hint, IconButton, Segmented, Tip, cn, iconUnit } from "../ui/primitives";
import { ChevronIcon, TrashIcon } from "../ui/icons";
import { atMost } from "../zoneUI";

/**
 * Keyframes in the UI (the engine side is engine/keys.ts).
 *
 * Nothing shows until a setting is keyed: the ◆ next to a slider appears on
 * hover. Once keyed, the ◆ stays (filled on a key, hollow between keys), the
 * timeline marks the zone's keys, and the Keys drawer above it has a lane per
 * keyed setting to move keys, change their ease or delete them. Positions
 * (the Relight lamp) are also drawn as a path on the canvas.
 */

/** Layers whose zones are folded away, and zones twirled open to their keys ("layer:zone"). */
export const useFolds = create<{ layers: Set<string>; zones: Set<string> }>(() => ({ layers: new Set(), zones: new Set() }));
export const flip = (set: Set<string>, key: string, on?: boolean) => {
  const next = new Set(set);
  if (on ?? !next.has(key)) next.add(key);
  else next.delete(key);
  return next;
};
/** Opens (or closes) a zone's keyframes; without a layer, a zone on the active layer. */
export function expandZone(id: number, on = true, layer = useStore.getState().activeLayer) {
  useFolds.setState((f) => ({ zones: flip(f.zones, `${layer}:${id}`, on) }));
}

/** Settings that are a position on the canvas, keyed as a pair. */
export const POSITIONS: Partial<Record<BehaviourId, { x: string; y: string }>> = {
  relight: { x: "lightX", y: "lightY" },
  smoke: { x: "srcX", y: "srcY" },
  particles: { x: "srcX", y: "srcY" },
};

export const near = (a: number, b: number) => Math.abs(wrap01(a - b + 0.5) - 0.5) < SAME_KEY;

/** A crisp pixel diamond. */
export function Diamond({ size = 9, filled, color }: { size?: number; filled: boolean; color: string }) {
  // A pixel diamond at the app's icon pixel size: a 1-pixel outline, filled in when it's a key here.
  const u = iconUnit(size, 7);
  return (
    <svg width={7 * u} height={7 * u} viewBox="0 0 7 7" aria-hidden shapeRendering="crispEdges" className="shrink-0">
      <path d="M3 0h1v1h1v1h1v1h1v1h-1v1h-1v1h-1v1h-1v-1h-1v-1h-1v-1h-1v-1h1v-1h1v-1h1z" fill={color} />
      {!filled && <path d="M3 2h1v1h1v1h-1v1h-1v-1h-1v-1h1z" fill="var(--color-void)" />}
    </svg>
  );
}

/** The zone as it plays at the playhead, for showing keyed values. */
export function useZoneNow(zone: Zone) {
  const keyed = Object.keys(zoneTracks(zone)).length > 0;
  const t = useStore((s) => (keyed ? playhead(s) : 0));
  return keyed ? zoneAt(zone, t) : zone;
}

/**
 * The ◆ beside a setting: key it at the playhead, or take the key there
 * away. Keyed, arrows step to the previous and next key.
 */
export function KeyButton({ p, zone }: { p: ParamDef; zone: Zone }) {
  const keys = zoneTracks(zone)[p.id];
  // Only whether there's a key at the playhead: the button doesn't re-render every frame.
  const here = useStore((s) => !!keys?.some((k) => near(k.t, playhead(s))));
  const n = useStore((s) => frameCount(s.settings));
  const toggleKey = useStore((s) => s.toggleKey);
  const color = kindColor(zone);
  const go = (d: 1 | -1) => {
    if (!keys) return;
    const t = playhead(useStore.getState());
    const times = keys.map((k) => k.t);
    const next = d > 0 ? (times.find((k) => k > t + SAME_KEY) ?? times[0]) : ([...times].reverse().find((k) => k < t - SAME_KEY) ?? times[times.length - 1]);
    const s = useStore.getState();
    s.setPlaying(false);
    s.setFrame(Math.round(next * n));
  };
  const label = !keys ? "Keyframe: animate this setting over the loop" : here ? "Remove the key at this frame" : "Add a key at this frame";
  return (
    // Until it's keyed: only when its setting is pointed at or reached with the keyboard, over the end of its name,
    // so nothing moves aside for it. (A finger can't point: there it stays.)
    <span className={cn("flex items-center", !keys && "relative w-0 self-stretch pointer-coarse:w-4")}>
    <span className={cn("flex items-center", !keys && "absolute top-1/2 right-0 -translate-y-1/2 bg-surface px-1 opacity-0 group-focus-within/slider:opacity-100 group-hover/slider:opacity-100 pointer-coarse:px-0 pointer-coarse:opacity-100")}>
      {keys && (
        <button type="button" aria-label="Previous key" onClick={() => go(-1)} className="flex h-4 w-3 items-center justify-center text-muted hover:text-fg relative before:absolute before:-inset-x-1.5 before:-inset-y-1 before:content-['']"><span className="inline-flex rotate-90"><ChevronIcon /></span></button>
      )}
      <Tip label={label} side="top">
        <button
          type="button"
          aria-label={label}
          aria-pressed={here}
          onClick={() => {
            const first = !Object.keys(zoneTracks(zone)).length;
            toggleKey(zone.id, p.id);
            // The zone's track opens in the timeline, showing the new lane.
            if (first) expandZone(zone.id);
          }}
          className="flex size-4 items-center justify-center hover:brightness-150 relative before:absolute before:-inset-1 before:content-['']"
        >
          <Diamond filled={here} color={keys ? color : "var(--color-soft)"} />
        </button>
      </Tip>
      {keys && (
        <button type="button" aria-label="Next key" onClick={() => go(1)} className="flex h-4 w-3 items-center justify-center text-muted hover:text-fg relative before:absolute before:-inset-x-1.5 before:-inset-y-1 before:content-['']"><span className="inline-flex -rotate-90"><ChevronIcon /></span></button>
      )}
    </span>
    </span>
  );
}

/** The selected zone's keys as small marks on the frame bar. */
export function KeySummary() {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  if (!zone) return null;
  const times = keyTimes(zone);
  if (!times.length) return null;
  const color = kindColor(zone);
  return (
    <>
      {times.map((t) => (
        <span key={t} className="pointer-events-none absolute bottom-1.5 -translate-x-1/2" style={{ left: `${t * 100}%` }}>
          <Diamond size={7} filled color={color} />
        </span>
      ))}
    </>
  );
}

/** The footer button that opens the Keys drawer, once the zone has keys. */
export function KeysToggle() {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const open = useStore((s) => s.keysOpen);
  if (!zone) return null;
  const count = Object.keys(zoneTracks(zone)).length;
  return (
    <Tip label={open ? "Hide the keys" : count ? "Show the keys: move them, ease them" : "Keyframes: make a setting change over the loop"} side="top">
      <button
        type="button"
        onClick={() => useStore.getState().set({ keysOpen: !open })}
        className={cn(
          "flex h-8 items-center gap-1.5 border px-2 font-mono text-mini whitespace-nowrap transition-colors",
          open ? "border-edge-strong text-fg" : "border-transparent text-soft hover:border-edge-strong hover:text-fg",
        )}
      >
        <Diamond size={8} filled={count > 0} color={count ? kindColor(zone) : "var(--color-muted)"} /> <span className="max-[1100px]:sr-only">{count ? `${count} setting${count === 1 ? "" : "s"} keyed` : "Keys"}</span>
      </button>
    </Tip>
  );
}

const LANE = 30;

/** A small number box: typed, then committed on Enter or leaving it, clamped to its range. */
export function NumberField({ value, min, max, step = 1, label, onCommit }: { value: number; min: number; max: number; step?: number; label: string; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = parseFloat(draft);
    setDraft(null);
    if (!Number.isFinite(v)) return;
    const q = Math.round((Math.min(max, Math.max(min, v)) - min) / step) * step + min;
    onCommit(Number(q.toFixed(4)));
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(null);
      }}
      className="h-7 w-12 border border-edge-strong bg-void px-1.5 text-right font-mono text-mini text-fg tabular-nums outline-none focus:border-accent/70"
    />
  );
}

/**
 * The Keys drawer, over the timeline: a lane per keyed setting, lined up
 * with the frame bar (`left`/`width` in px within the footer). Click a key to
 * go to it, drag to move it (it snaps to frames), Delete removes it; the
 * selected key's ease is set in the header.
 */
export function KeyLanes({ left, width }: { left: number; width: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const open = useStore((s) => s.keysOpen);
  const frame = useStore((s) => s.frame);
  const n = useStore((s) => frameCount(s.settings));
  const editKeys = useStore((s) => s.editKeys);
  const toggleKey = useStore((s) => s.toggleKey);
  const [sel, setSel] = useState<{ id: string; t: number } | null>(null);
  const drag = useRef<{ id: string; t: number; x: number; moved: boolean } | null>(null);
  if (!open || !zone) return null;
  const tracks = zoneTracks(zone);
  const ids = Object.keys(tracks);
  const def = getBehaviour(zone.behaviour);
  // Nothing keyed yet: key a setting from here, or with the ◆ beside it in the inspector.
  if (!ids.length) {
    const can = def.params.filter((p) => keyable(p) && paramVisible(p, atMost(zone).params, def));
    return (
      <div className="absolute inset-x-0 bottom-full z-20 flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-edge bg-surface/95 py-2 pr-3 backdrop-blur-sm" style={{ paddingLeft: left }}>
        <span className="mr-1 text-small text-soft">Key a setting at frame {frame + 1}:</span>
        {can.slice(0, 8).map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => toggleKey(zone.id, p.id)}
            className="inline-flex h-7 items-center gap-1.5 border border-edge-strong px-2 text-mini text-soft transition-colors hover:border-faint hover:text-fg"
          >
            <Diamond size={8} filled={false} color="var(--color-soft)" /> {p.label}
          </button>
        ))}
        <span className="text-mini text-muted">or use the ◆ beside any setting</span>
      </div>
    );
  }
  const color = kindColor(zone);
  const selKey = sel && tracks[sel.id]?.find((k) => near(k.t, sel.t));
  const selParam = sel ? def.params.find((q) => q.id === sel.id) : undefined;
  const goTo = (t: number) => {
    const s = useStore.getState();
    s.setPlaying(false);
    s.setFrame(Math.round(t * n));
  };
  const remove = () => {
    if (!sel) return;
    editKeys(zone.id, sel.id, (keys) => keys.filter((k) => !near(k.t, sel.t)));
    setSel(null);
  };

  return (
    <div
      className="absolute inset-x-0 bottom-full z-20 border-t border-edge bg-surface/95 backdrop-blur-sm outline-none"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.key === "Delete" || e.key === "Backspace") && selKey) {
          e.preventDefault();
          e.stopPropagation();
          remove();
        }
      }}
    >
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 border-b border-edge py-1 pr-3" style={{ paddingLeft: left }}>
        <span className="text-mini text-soft">Keys</span>
        <Hint text="Click a key to go to it and set how it eases toward the next one; drag it to another frame (or focus it and use ← →); Delete removes it. The loop closes itself: after the last key the value eases back into the first, so the loop stays seamless." />
        <span className="flex-1" />
        {selKey ? (
          <>
            {/* Exact numbers for the selected key: its frame and its value. */}
            <label className="flex items-center gap-1.5 text-mini text-muted">
              Frame
              <NumberField
                value={Math.round(selKey.t * n) + 1}
                min={1}
                max={n}
                label="Key frame"
                onCommit={(f) => {
                  const to = (f - 1) / n;
                  const keys = tracks[sel!.id];
                  if (near(to, selKey.t) || keys.some((o) => near(o.t, to))) return;
                  editKeys(zone.id, sel!.id, (list) => list.map((o) => (near(o.t, selKey.t) ? { ...o, t: to } : o)));
                  setSel({ id: sel!.id, t: to });
                  goTo(to);
                }}
              />
            </label>
            {selParam && (
              <label className="flex items-center gap-1.5 text-mini text-muted">
                {selParam.label}
                <NumberField
                  value={Math.round(selKey.v * 100) / 100}
                  min={selParam.min}
                  max={selParam.max}
                  step={selParam.step}
                  label={`${selParam.label} at this key`}
                  onCommit={(v) => editKeys(zone.id, sel!.id, (list) => list.map((o) => (near(o.t, selKey.t) ? { ...o, v } : o)))}
                />
              </label>
            )}
            <span className="text-mini text-muted">eases</span>
            <div className="w-[240px] shrink-0">
              <Segmented<Ease> label="Easing"
                value={selKey.ease ?? "smooth"}
                options={EASES.map((e) => ({ value: e.id, label: e.label }))}
                onChange={(v) => editKeys(zone.id, sel!.id, (keys) => keys.map((k) => (near(k.t, sel!.t) ? { ...k, ease: v === "smooth" ? undefined : v } : k)))}
              />
            </div>
            <IconButton label="Delete this key (Del)" tone="danger" onClick={remove}>
              <TrashIcon />
            </IconButton>
          </>
        ) : (
          <span className="truncate text-mini text-faint">Click a key to ease it, drag to move it</span>
        )}
      </div>
      {ids.map((id) => {
        const p = def.params.find((q) => q.id === id)!;
        const keys = tracks[id];
        const lo = Math.min(p.min, ...keys.map((k) => k.v)), hi = Math.max(p.max, ...keys.map((k) => k.v));
        // The value over the loop, as a thin curve behind the keys.
        const curve = Array.from({ length: 97 }, (_, i) => {
          const t = i / 96;
          const v = trackValue(keys, t);
          return `${t * width},${LANE - 5 - ((v - lo) / (hi - lo || 1)) * (LANE - 10)}`;
        }).join(" ");
        return (
          <div key={id} className="relative border-b border-edge/60" style={{ height: LANE }}>
            <svg className="pointer-events-none absolute top-0" style={{ left, width, height: LANE }}>
              <polyline points={curve} fill="none" stroke={color} strokeOpacity={0.35} strokeWidth={1} />
            </svg>
            <span className="pointer-events-none absolute top-0 bottom-0 w-px bg-accent/50" style={{ left: left + ((frame + 0.5) / n) * width }} />
            <div className="absolute top-0 flex h-full items-center gap-1.5 pl-3" style={{ left: left + width }}>
              <span className="truncate text-mini text-soft">{p.label}</span>
              <button
                type="button"
                className="ml-auto px-1 text-mini text-faint hover:text-danger"
                aria-label={`Stop keying ${p.label}`}
                title={`Stop keying ${p.label}`}
                onClick={() => editKeys(zone.id, id, () => [])}
              >
                ✕
              </button>
            </div>
            {keys.map((k, i) => {
              const isSel = sel?.id === id && near(sel.t, k.t);
              return (
                // By position, not time: a key moved with the arrows keeps its focus.
                <button
                  key={i}
                  type="button"
                  aria-label={`${p.label} key at frame ${Math.round(k.t * n) + 1}`}
                  aria-pressed={isSel}
                  className="absolute top-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center"
                  style={{ left: left + k.t * width }}
                  // From the keyboard: Enter selects the key and goes to it, the arrows move it a frame.
                  onClick={(e) => {
                    if (e.detail !== 0) return;
                    setSel({ id, t: k.t });
                    goTo(k.t);
                  }}
                  onKeyDown={(e) => {
                    const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                    if (!d) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const to = ((((Math.round(k.t * n) + d) % n) + n) % n) / n;
                    if (keys.some((o) => near(o.t, to))) return;
                    editKeys(zone.id, id, (list) => list.map((o) => (near(o.t, k.t) ? { ...o, t: to } : o)), `keymove:${zone.id}:${id}`);
                    setSel({ id, t: to });
                    goTo(to);
                  }}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = { id, t: k.t, x: e.clientX, moved: false };
                    setSel({ id, t: k.t });
                    (e.currentTarget.closest("[tabindex]") as HTMLElement | null)?.focus();
                  }}
                  onPointerMove={(e) => {
                    const d = drag.current;
                    if (!d) return;
                    const f = Math.round(d.t * n + ((e.clientX - d.x) / width) * n);
                    const to = (((f % n) + n) % n) / n;
                    if (near(to, d.t) || tracks[d.id].some((o) => near(o.t, to))) return;
                    const from = d.t;
                    editKeys(zone.id, d.id, (list) => list.map((o) => (near(o.t, from) ? { ...o, t: to } : o)), `keymove:${zone.id}:${d.id}`);
                    d.x += ((Math.round(to * n) - Math.round(from * n)) / n) * width;
                    d.t = to;
                    d.moved = true;
                    setSel({ id: d.id, t: to });
                  }}
                  onPointerUp={() => {
                    const d = drag.current;
                    drag.current = null;
                    if (d) goTo(d.t);
                  }}
                >
                  <span className={cn(isSel && "outline outline-1 outline-offset-1 outline-fg")}>
                    <Diamond size={10} filled color={color} />
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The path a keyed position takes over the loop, on the canvas: a line
 * through it, a point per key (drag to move that key), and a handle where it
 * is now: the lamp marker (LampGuide), dragged to key it at this frame.
 */
export function PathGuide({ zoom }: { zoom: number }) {
  const zone = useStore((s) => s.zones.find((z) => z.id === s.selectedZoneId));
  const image = useStore((s) => s.image);
  const pos = zone && POSITIONS[zone.behaviour];
  const tracks = zone ? zoneTracks(zone) : {};
  const keyed = !!pos && !!(tracks[pos.x] || tracks[pos.y]);
  // Nothing to draw unless a position is keyed: no re-render every frame then.
  const t = useStore((s) => (keyed ? playhead(s) : 0));
  const n = useStore((s) => frameCount(s.settings));
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  if (!zone || !pos || !image) return null;
  const def = getBehaviour(zone.behaviour);
  if (!keyed) return null;
  const value = (id: string, at: number) => (tracks[id] ? trackValue(tracks[id], at) : param(zone.params, def, id));
  // Stored value (0..1 across the image) ↔ screen.
  const toScreen = (vx: number, vy: number): [number, number] => [(vx * (image.w - 1) + 0.5) * zoom, (vy * (image.h - 1) + 0.5) * zoom];
  const fromScreen = (sx: number, sy: number): [number, number] => {
    const at = (v: number, size: number) => Math.round(Math.min(1, Math.max(0, (v / zoom - 0.5) / Math.max(1, size - 1))) * 100) / 100;
    return [at(sx, image.w), at(sy, image.h)];
  };
  const color = kindColor(zone);
  const times = [...new Set([...(tracks[pos.x] ?? []), ...(tracks[pos.y] ?? [])].map((k: Key) => k.t))].sort((a, b) => a - b);
  const line = Array.from({ length: Math.max(24, n * 2) + 1 }, (_, i) => toScreen(value(pos.x, i / Math.max(24, n * 2)), value(pos.y, i / Math.max(24, n * 2))).join(",")).join(" ");

  // Grabbing a key point moves the playhead there first, so the drag keys at the playhead.
  const put = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const [vx, vy] = fromScreen(e.clientX - r.left, e.clientY - r.top);
    putPosition(zone, vx, vy, `pos:${zone.id}:${drag}`);
  };
  const grab = (which: number) => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDrag(which);
    const s = useStore.getState();
    s.setPlaying(false);
    s.setFrame(Math.round(which * n));
  };
  const move = (e: React.PointerEvent) => {
    if (drag !== null) put(e);
  };

  return (
    <svg ref={svgRef} className="pointer-events-none absolute inset-0 size-full overflow-visible">
      <polyline points={line} fill="none" stroke="black" strokeOpacity={0.45} strokeWidth={3} strokeLinejoin="round" />
          <polyline points={line} fill="none" stroke={color} strokeOpacity={0.9} strokeWidth={1.25} strokeDasharray="3 3" strokeLinejoin="round" />
          {times.map((k) => {
            const [x, y] = toScreen(value(pos.x, k), value(pos.y, k));
            const here = near(k, t);
            return (
              <g key={k} className="pointer-events-auto cursor-grab active:cursor-grabbing" onPointerDown={grab(k)} onPointerMove={move} onPointerUp={() => setDrag(null)}>
                <title>{`Key at frame ${Math.round(k * n) + 1}: drag to move this point`}</title>
                <circle cx={x} cy={y} r={9} fill="transparent" />
                <rect x={x - 4} y={y - 4} width={8} height={8} transform={`rotate(45 ${x} ${y})`} fill={here ? color : "black"} stroke={color} strokeWidth={1.5} />
              </g>
            );
          })}

    </svg>
  );
}

/** Store a position the user dragged: keyed, at the playhead; otherwise as the setting. */
export function putPosition(zone: Zone, vx: number, vy: number, tag: string) {
  const pos = POSITIONS[zone.behaviour]!;
  const s = useStore.getState();
  const tracks = zoneTracks(zone);
  if (tracks[pos.x] || tracks[pos.y]) {
    const t = playhead(s);
    s.setKey(zone.id, pos.x, t, vx, tag);
    s.setKey(zone.id, pos.y, t, vy, tag);
  } else {
    s.updateZone(zone.id, { params: { ...zone.params, [pos.x]: vx, [pos.y]: vy } }, tag);
  }
}
