import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { PixelImage } from "../engine/types";
import { isAse, parseAse } from "../ase";
import { baseName, centreOnCanvas, importLayer } from "../io";
import { isGroup, layerMotion, matchArt, type LayerInfo } from "../layers";
import { useStore } from "../store";
import { PlusIcon } from "../ui/icons";
import { Kbd, Popover, Tip, cn } from "../ui/primitives";

/**
 * Add files as layers above the active one. Images must fit the document
 * (smaller ones are centred); an Aseprite file adds all of its layers and groups.
 */
export async function addLayerFiles(files: Blob[]) {
  let added = 0;
  for (const f of files) {
    const s = useStore.getState();
    if (!s.image) return;
    const { w, h } = s.image;
    const name = baseName((f as File).name ?? "") || "Layer";
    try {
      const head = new Uint8Array(await f.slice(0, 6).arrayBuffer());
      if (isAse(head)) {
        const ase = await parseAse(await f.arrayBuffer());
        if (ase.w !== w || ase.h !== h) {
          s.notify(`“${name}” is ${ase.w}×${ase.h}; layers must be ${w}×${h} like the document`);
          continue;
        }
        added += useStore.getState().addLayers(ase.layers);
        continue;
      }
      const raw = await importLayer(f, w, h);
      const img = centreOnCanvas(raw, w, h);
      if (!img) {
        s.notify(`That image is ${raw.w}×${raw.h}, larger than the ${w}×${h} document`);
        continue;
      }
      if (useStore.getState().addLayer(img, name)) {
        added++;
        if (img !== raw) useStore.getState().notify(`${raw.w}×${raw.h} is smaller than the canvas: placed in the centre`);
      }
    } catch (err) {
      s.fail(`Couldn't add that layer: ${(err as Error).message}`);
    }
  }
  return added;
}

/** Add the image on the clipboard as a layer (needs the browser's permission). */
export async function addLayerFromClipboard() {
  const s = useStore.getState();
  if (!s.image) return;
  try {
    if (!navigator.clipboard?.read) throw new Error("this browser can't read images from the clipboard here");
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      await addLayerFiles([new File([blob], "Pasted", { type })]);
      return;
    }
    s.notify("There's no image on the clipboard");
  } catch (err) {
    const denied = (err as Error).name === "NotAllowedError";
    s.fail(denied ? "Clipboard access was blocked. Press ⌘⇧V / Ctrl+Shift+V instead" : `Couldn't paste: ${(err as Error).message}`);
  }
}

/**
 * Swap in an edited version of the art and keep all the zones. With
 * `layerId`, only that layer's picture changes; otherwise an Aseprite file
 * updates every layer it has by name, and an image the selected layer.
 */
export async function replaceArt(file: Blob, layerId?: string) {
  const s = useStore.getState();
  if (!s.image) return;
  const { w, h } = s.image;
  const name = baseName((file as File).name ?? "") || "that file";
  const target = layerId ? s.layers.find((l) => l.id === layerId) : undefined;
  try {
    const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
    let images: Map<string, PixelImage>;
    let note = "";
    if (isAse(head)) {
      const ase = await parseAse(await file.arrayBuffer());
      if (ase.w !== w || ase.h !== h) return s.notify(`“${name}” is ${ase.w}×${ase.h}; the art must stay ${w}×${h} to keep the zones in place`);
      const layers = target ? [target] : s.layers;
      const m = matchArt(layers, ase.layers);
      images = m.images;
      if (target && !images.size) return s.notify(`“${name}” has no layer called “${target.name}”`);
      if (!target && m.missing.length) note = `. Not in the file: ${m.missing.map((n) => `“${n}”`).join(", ")}`;
      if (!target && m.extra.length) note += `. New in the file (add them with +): ${m.extra.map((n) => `“${n}”`).join(", ")}`;
    } else {
      const img = await importLayer(file, w, h);
      if (img.w !== w || img.h !== h) return s.notify(`That image is ${img.w}×${img.h}; the art must stay ${w}×${h} to keep the zones in place`);
      const id = target?.id ?? s.activeLayer;
      images = new Map([[id, img]]);
      if (!target && s.layers.filter((l) => !isGroup(l)).length > 1) {
        note = `. Only “${s.layers.find((l) => l.id === id)?.name}” changed. Use an Aseprite file to update every layer`;
      }
    }
    const n = useStore.getState().replaceImages(images);
    if (!n) return s.notify(`Nothing in “${name}” matched the layers here`);
    useStore.getState().notify(`${target ? `Replaced the picture of “${target.name}”` : `Updated the art of ${n} layer${n === 1 ? "" : "s"}`}. Zones kept${note}`);
  } catch (err) {
    s.fail(`Couldn't replace the art: ${(err as Error).message}`);
  }
}

const mod = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";
const shift = mod === "⌘" ? "⇧" : "Shift";

function MenuItem({ title, sub, onClick }: { title: ReactNode; sub: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="block w-full px-2 py-1.5 text-left hover:bg-elevated">
      <span className="flex items-center gap-1 text-small text-fg">{title}</span>
      <span className="block text-mini leading-snug text-muted">{sub}</span>
    </button>
  );
}


/** Pick a file to replace the art with: one layer's picture, or all of it (null). */
function useReplace() {
  const input = useRef<HTMLInputElement>(null);
  const target = useRef<string | null>(null);
  const el = (
    <input
      ref={input}
      type="file"
      accept="image/*,.ase,.aseprite"
      className="hidden"
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) replaceArt(f, target.current ?? undefined);
        e.target.value = "";
      }}
    />
  );
  return { el, pick: (id: string | null) => ((target.current = id), input.current?.click()) };
}

/**
 * Rows picked with ⌘/Ctrl- or Shift-click, to group them (empty: just the
 * active layer), and the group actions that go with them. ⌘G groups.
 */
export function useLayerGrouping() {
  const layers = useStore((s) => s.layers);
  const activeLayer = useStore((s) => s.activeLayer);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [renameNext, setRenameNext] = useState<string | null>(null);
  const pickedNow = [...picked].filter((id) => layers.some((l) => l.id === id));
  const group = (ids: string[]) => {
    const id = useStore.getState().groupLayers(ids);
    setPicked(new Set());
    if (id) setRenameNext(id);
  };
  const groupRef = useRef(() => {});
  groupRef.current = () => group(pickedNow.length ? pickedNow : [activeLayer]);
  useEffect(() => {
    const on = () => groupRef.current();
    window.addEventListener("pixel-shader:group-layers", on);
    return () => window.removeEventListener("pixel-shader:group-layers", on);
  }, []);
  return {
    picked: pickedNow,
    renameNext,
    takeRename: () => setRenameNext(null),
    group,
    groupPicked: () => groupRef.current(),
    clear: (id: string) => {
      setPicked(new Set());
      anchor.current = id;
    },
    /** ⌘/Ctrl-click adds a row to the pick or takes it out, Shift-click picks the run from the last one; `order` is the rows as shown. */
    pick: (e: MouseEvent, l: LayerInfo, order: string[]) => {
      if (e.shiftKey && anchor.current) {
        const a = order.indexOf(anchor.current), b = order.indexOf(l.id);
        if (a >= 0 && b >= 0) return setPicked(new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1)));
      }
      const next = new Set(pickedNow.length ? pickedNow : [activeLayer]);
      if (next.has(l.id)) next.delete(l.id);
      else next.add(l.id);
      anchor.current = l.id;
      setPicked(next);
    },
    ungroup: (l: LayerInfo) => {
      const s = useStore.getState();
      const zoneCount = l.id === s.activeLayer ? s.zones.length : (s.others[l.id]?.zones.length ?? 0);
      if (zoneCount && !window.confirm(`Ungroup “${l.name}”? Its ${zoneCount} zone${zoneCount === 1 ? "" : "s"} for animating it as one layer will be deleted. This can't be undone.`)) return;
      s.ungroup(l.id);
    },
    toggleMerged: (l: LayerInfo) => {
      const s = useStore.getState();
      const motion = layerMotion(s.layers, (id) => (id === s.activeLayer ? (s.image ? s : undefined) : s.others[id]));
      const on = !l.merged;
      s.updateLayer(l.id, { merged: on });
      if (on) useStore.getState().selectLayer(l.id);
      else if (motion.get(l.id) === "on") s.notify(`The layers in “${l.name}” are animated on their own again. The group's own zones are paused`);
    },
  };
}
export type LayerGrouping = ReturnType<typeof useLayerGrouping>;

/** Add layers (files, clipboard), group, or replace the art: the timeline's layer button. */
export function LayerMenu() {
  const [menu, setMenu] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const replace = useReplace();
  return (
    <div className="relative">
      <Tip label="Add layer" side="top">
        <button
          type="button"
          aria-label="Add layer"
          aria-expanded={menu}
          onClick={() => setMenu((m) => !m)}
          className={cn(
            "inline-flex size-7 items-center justify-center border transition-colors",
            menu ? "border-faint text-fg" : "border-transparent text-muted hover:border-edge-strong hover:text-fg",
          )}
        >
          <PlusIcon size={12} />
        </button>
      </Tip>
      <Popover label="Add a layer" open={menu} onClose={() => setMenu(false)} align="right" className="bottom-full mb-2">
        <div className="w-60 space-y-0.5">
          <MenuItem
            title="From files…"
            sub="Images or an Aseprite file, same size as the document"
            onClick={() => {
              setMenu(false);
              input.current?.click();
            }}
          />
          <MenuItem
            title={<>From clipboard <Kbd>{mod}</Kbd><Kbd>{shift}</Kbd><Kbd>V</Kbd></>}
            sub="E.g. a layer copied in Aseprite. Smaller pictures are centred"
            onClick={() => {
              setMenu(false);
              addLayerFromClipboard();
            }}
          />
          <MenuItem
            title={<>Group selected <Kbd>{mod}</Kbd><Kbd>G</Kbd></>}
            sub={`Put the selected layers in a new group. ${mod}- or Shift-click rows to pick more`}
            onClick={() => {
              setMenu(false);
              window.dispatchEvent(new Event("pixel-shader:group-layers"));
            }}
          />
          <div className="my-1 h-px bg-edge" />
          <MenuItem
            title="Replace art…"
            sub="Load your edited file again: new pictures, same zones. Right-click a layer to replace just that one"
            onClick={() => {
              setMenu(false);
              replace.pick(null);
            }}
          />
        </div>
      </Popover>
      <input
        ref={input}
        type="file"
        accept="image/*,.ase,.aseprite"
        multiple
        className="hidden"
        onChange={(e) => {
          addLayerFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {replace.el}
    </div>
  );
}

/** A layer row's right-click menu. */
export function LayerRowMenu({ layer, at, onClose, onRename, grouping }: {
  layer: LayerInfo | undefined; at: { x: number; y: number } | undefined; onClose: () => void; onRename: (id: string) => void; grouping: LayerGrouping;
}) {
  const replace = useReplace();
  const picked = grouping.picked;
  return (
    <div>
      {replace.el}
      <Popover label="Layer menu" open={!!layer} onClose={onClose} at={at}>
        {layer && (
          <div className="w-56 space-y-0.5">
            {!isGroup(layer) && (
              <MenuItem
                title="Replace image…"
                sub="An edited picture or Aseprite file. The zones stay"
                onClick={() => {
                  onClose();
                  replace.pick(layer.id);
                }}
              />
            )}
            <MenuItem
              title="Replace all art…"
              sub="Update every layer from your edited Aseprite file"
              onClick={() => {
                onClose();
                replace.pick(null);
              }}
            />
            {picked.length > 1 && picked.includes(layer.id) ? (
              <MenuItem
                title={<>Group {picked.length} selected <Kbd>{mod}</Kbd><Kbd>G</Kbd></>}
                sub="Put them in a new group, which you can animate as one layer"
                onClick={() => {
                  onClose();
                  grouping.group(picked);
                }}
              />
            ) : (
              <MenuItem
                title={<>Put in a new group <Kbd>{mod}</Kbd><Kbd>G</Kbd></>}
                sub={`${mod}- or Shift-click rows to group several at once`}
                onClick={() => {
                  onClose();
                  grouping.group([layer.id]);
                }}
              />
            )}
            {isGroup(layer) && (
              <MenuItem
                title="Ungroup"
                sub="What is in the group stays where it is"
                onClick={() => {
                  onClose();
                  grouping.ungroup(layer);
                }}
              />
            )}
            <MenuItem
              title="Rename"
              sub="Or double-click the name"
              onClick={() => {
                onClose();
                onRename(layer.id);
              }}
            />
          </div>
        )}
      </Popover>
    </div>
  );
}
