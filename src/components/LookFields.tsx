import { useEffect, useMemo, useRef, useState } from "react";
import { BLEND_MODES, type BlendMode } from "../engine/blend";
import type { Stamp, Zone } from "../engine/types";
import { packedToHex } from "../engine/util";
import { pixelsToCanvas } from "../io";
import { recentColours, rememberColour } from "../recentColours";
import { useStore } from "../store";
import { ChevronIcon, CloseIcon, PickerIcon } from "../ui/icons";
import { Button, HintLabel, Popover, Slider, Tip, cn } from "../ui/primitives";
import { colourSlots, shapeSetting, withColour, withoutColour, withoutShape, type ColourSlot } from "../zoneUI";

/** The art's own colours on every layer, most used first, packed. */
export function usePalette() {
  const image = useStore((s) => s.image);
  const others = useStore((s) => s.others);
  return useMemo(() => {
    // Every layer's colours: the scene's palette, not just the selected layer's.
    const n = new Map<number, number>();
    for (const img of [image, ...Object.values(others).map((o) => o.image)]) {
      if (!img) continue;
      const d = img.data;
      for (let i = 0; i < d.length; i++) if (d[i] >>> 24 > 127) n.set(d[i] | 0xff000000, (n.get(d[i] | 0xff000000) ?? 0) + 1);
    }
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  }, [image, others]);
}

/** Every colour the zone draws in, as it's set. */
export function ColourRows({ zone }: { zone: Zone }) {
  return colourSlots(zone).map((slot) => <ColourField key={slot.id} zone={zone} slot={slot} />);
}

/** One of a zone's colours: click it for the art's palette, or take it from the art with the eyedropper. */
export function ColourField({ zone, slot }: { zone: Zone; slot: ColourSlot }) {
  const picking = useStore((s) => s.tool === "picker" && s.pickMode === "colour" && s.pickingFor === zone.id && s.pickSlot === slot.id);
  // The colour under the eyedropper shows here too.
  const tried = useStore((s) => (picking && s.pickPreview?.of === s.zones ? s.pickPreview.hex : null));
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const field = useRef<HTMLButtonElement>(null);
  const hex = tried ?? slot.hex;
  const s = useStore.getState();
  const set = (to: string, drag = false) => s.updateZone(zone.id, withColour(zone, slot.id, to), drag ? `color:${zone.id}:${slot.id}` : null);
  const extra = slot.id !== "main";
  return (
    <div className="grid min-h-7 grid-cols-[var(--label,76px)_minmax(0,1fr)] items-center gap-x-2.5">
      <HintLabel label={slot.label} />
      <div className="flex min-w-0">
        <div className="flex min-w-0 flex-1">
          <button
            ref={field}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={!!at}
            aria-label={`${slot.label}: ${slot.set ? hex : hex ? `${hex}, worked out` : "none picked"}`}
            onClick={() => {
              const r = field.current!.getBoundingClientRect();
              setAt(at ? null : { x: r.left, y: r.bottom + 4 });
            }}
            className={cn("flex h-7 min-w-0 flex-1 items-center gap-2 border pr-2 pl-1 text-left", at ? "border-faint" : "border-edge-strong hover:border-faint")}
          >
            <span className={cn("size-[18px] shrink-0 ring-1 ring-edge-strong ring-inset", !hex && "checker")} style={hex ? { background: hex } : undefined} />
            <span className={cn("truncate font-mono text-mini", slot.set || tried ? "text-soft" : "text-faint")}>{slot.set || tried ? hex : /^c\d$/.test(slot.id) ? "Add" : "Auto"}</span>
          </button>
          <Popover label={`${slot.label} colour`} open={!!at} at={at ?? undefined} onClose={() => setAt(null)} className="w-[212px] p-2.5">
            {at && <Swatches hex={slot.hex} onChange={set} onDone={() => setAt(null)} />}
          </Popover>
        </div>
        {extra && slot.set && (
          <button type="button" aria-label={`Clear ${slot.label}`} title="Clear" onClick={() => s.updateZone(zone.id, withoutColour(zone, slot.id), null)} className="inline-flex h-7 w-6 shrink-0 items-center justify-center border border-l-0 border-edge-strong text-muted hover:text-fg">
            <CloseIcon size={9} />
          </button>
        )}
        <Tip label="Pick from the art" action={extra ? undefined : "tool.picker"} side="top">
          <button
            type="button"
            onClick={() => (picking ? s.stopPick() : s.startPick(zone.id, "colour", slot.id))}
            className={cn("inline-flex size-7 shrink-0 items-center justify-center border transition-colors", picking ? "border-accent/50 bg-accent/8 text-accent" : "border-l-0 border-edge-strong text-muted hover:text-fg")}
            aria-label={`Eyedropper for ${slot.label}`}
            aria-pressed={picking}
          >
            <PickerIcon size={14} />
          </button>
        </Tip>
      </div>
    </div>
  );
}

/** The most colours of the art's palette offered at once. */
const SHOWN = 80;

/** The art's colours, those picked lately, and any other. */
function Swatches({ hex, onChange, onDone }: { hex: string; onChange: (hex: string, drag?: boolean) => void; onDone: () => void }) {
  const palette = usePalette();
  const [recents] = useState(recentColours);
  const [draft, setDraft] = useState(hex);
  useEffect(() => setDraft(hex), [hex]);
  // One set with the system's picker or typed is remembered once it's settled on.
  const last = useRef({ now: hex, was: hex });
  last.current.now = hex;
  useEffect(() => () => {
    const { now, was } = last.current;
    if (now && now !== was) rememberColour(now);
  }, []);
  const row = (colours: string[]) => (
    <div className="grid grid-cols-10 gap-px">
      {colours.map((c) => (
        <button
          key={c}
          type="button"
          title={c}
          aria-label={`Use ${c}`}
          onClick={() => onChange(c)}
          onDoubleClick={onDone}
          className={cn("aspect-square ring-1 ring-inset hover:ring-white", hex.toLowerCase() === c ? "ring-2 ring-white" : "ring-edge-strong")}
          style={{ background: c }}
        />
      ))}
    </div>
  );
  const typed = (v: string) => {
    setDraft(v);
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    // Three digits could still be the start of six.
    if (m && m[1].length === 6) onChange(`#${m[1].toLowerCase()}`, true);
  };
  const settle = () => {
    const m = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(draft.trim());
    if (m) onChange(`#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase());
    else setDraft(hex);
  };
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-1.5">
        <label className="relative size-7 shrink-0 overflow-hidden border border-edge-strong hover:border-faint" style={{ background: hex || undefined }} title="Any colour">
          <input type="color" value={hex || "#ffffff"} onChange={(e) => onChange(e.target.value, true)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Any colour" />
        </label>
        <input
          data-first
          aria-label="Hex"
          placeholder="#"
          spellCheck={false}
          value={draft}
          onFocus={(e) => e.target.select()}
          onChange={(e) => typed(e.target.value)}
          onBlur={settle}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              settle();
              onDone();
            }
          }}
          className="h-7 min-w-0 flex-1 border border-edge-strong bg-void px-2 font-mono text-mini text-fg outline-none focus:border-accent/70"
        />
      </div>
      {palette.length > 0 && <div className="max-h-40 overflow-y-auto scrollbar-slim">{row(palette.slice(0, SHOWN).map(packedToHex))}</div>}
      {recents.length > 0 && (
        <div className="border-t border-edge pt-2.5" aria-label="Picked lately">{row(recents)}</div>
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

/** Shapes picked from the art: click one in the art to add it, one here to drop it. */
export function ShapePicker({ zone }: { zone: Zone }) {
  const picking = useStore((s) => s.tool === "picker" && s.pickMode === "stamp" && s.pickingFor === zone.id);
  const s = useStore.getState();
  const stamps = zone.stamps ?? [];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {stamps.map((st, i) => {
        const k = Math.max(1, Math.floor(26 / Math.max(st.w, st.h)));
        return (
          <button
            key={i}
            type="button"
            title="Remove this shape"
            aria-label="Remove this shape"
            onClick={() => s.updateZone(zone.id, withoutShape(zone, i), null)}
            className="flex size-8 items-center justify-center overflow-hidden border border-edge-strong hover:border-danger"
          >
            <img src={stampUrl(st)} alt="" className="pixelated" style={{ width: st.w * k, height: st.h * k }} />
          </button>
        );
      })}
      <Button
        variant={picking ? "primary" : undefined}
        title={`Click ${shapeSetting(zone)?.what ?? "a small shape"} in the art, on any layer`}
        onClick={() => (picking ? s.stopPick() : s.startPick(zone.id, "stamp"))}
        className="h-8 px-2.5 text-mini"
      >
        <PickerIcon size={13} /> {picking ? "Done" : stamps.length ? "Pick another" : "Pick from the art"}
      </Button>
    </div>
  );
}

export function BlendSelect({ name, value, onChange }: { name: string; value: BlendMode | undefined; onChange: (b: BlendMode) => void }) {
  return (
    <span className="relative flex min-w-0 flex-1 items-center text-fg">
      <select
        aria-label={`Blend mode of ${name}`}
        value={value ?? "normal"}
        onChange={(e) => onChange(e.target.value as BlendMode)}
        className="h-7 w-full min-w-0 cursor-pointer appearance-none border border-edge-strong bg-void pr-6 pl-2 text-mini text-inherit outline-none hover:border-faint focus-visible:border-accent/70"
      >
        {BLEND_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
      <span aria-hidden className="pointer-events-none absolute right-1.5 flex text-muted"><ChevronIcon /></span>
    </span>
  );
}

/** How strongly an effect shows, and how it mixes with what's below. */
export function MixRows({ zone }: { zone: Zone }) {
  const s = useStore.getState();
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(8.4em,1fr))] items-end gap-x-5 gap-y-2 text-mini">
      <Slider
        small
        label="Opacity"
        value={Math.round(((zone.opacity ?? 255) / 255) * 100)}
        min={0}
        max={100}
        step={1}
        defaultValue={100}
        format={(v) => `${v}%`}
        onChange={(v) => s.updateZone(zone.id, { opacity: v >= 100 ? undefined : Math.round(v * 2.55) }, `zone:${zone.id}:props:opacity`)}
      />
      <Tip label="How it mixes with what's below" side="top" className="w-full min-w-0">
        <BlendSelect name={zone.name} value={zone.blend} onChange={(blend) => s.updateZone(zone.id, { blend: blend === "normal" ? undefined : blend })} />
      </Tip>
    </div>
  );
}
