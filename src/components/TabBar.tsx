import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { pixelsToCanvas } from "../io";
import { flatten } from "../runtime";
import { useStore, type Doc } from "../store";
import { CloseIcon, PlusIcon } from "../ui/icons";
import { Tip, cn } from "../ui/primitives";
import { confirmClose } from "../closing";

/** Small pixel thumbnails of the flattened document, made once per layer stack. */
const thumbs = new WeakMap<object, string>();
function thumb(doc: Doc) {
  const img = doc.image!;
  let url = thumbs.get(doc.layers);
  if (!url) {
    url = pixelsToCanvas(flatten(doc), img.w, img.h).toDataURL();
    thumbs.set(doc.layers, url);
  }
  return url;
}

/**
 * Open documents. Each tab keeps its own image, zones, undo history, zoom
 * and playhead. Double-click renames, middle-click or × closes.
 */
export function TabBar() {
  const { tabs, activeTab } = useStore(useShallow((s) => ({ tabs: s.tabs, activeTab: s.activeTab })));
  // Re-render when the active document's name or picture changes.
  useStore((s) => s.imageName);
  useStore((s) => s.image);
  const zonesCount = useStore((s) => s.zones.length);
  const st = useStore.getState();
  const [renaming, setRenaming] = useState<string | null>(null);

  const close = async (id: string) => {
    if (await confirmClose(id)) useStore.getState().closeTab(id);
  };

  return (
    <div className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-none" role="tablist" aria-label="Open documents">
      {tabs.map((tab, i) => {
        const t = st.tabState(tab.id);
        const active = tab.id === activeTab;
        const name = t?.imageName || "Untitled";
        const zones = (active ? zonesCount : (t?.zones.length ?? 0)) +
          Object.values(t?.others ?? {}).reduce((a, d) => a + d.zones.length, 0);
        const nl = t?.layers.filter((l) => l.kind !== "group").length ?? 1;
        const info = t?.image
          ? `${name}, ${t.image.w}×${t.image.h}${nl > 1 ? `, ${nl} layers` : ""}, ${zones} zone${zones === 1 ? "" : "s"}`
          : "Empty tab";
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            // Tabs the standard way: the open one is the tab stop, arrows move between them.
            tabIndex={active ? 0 : -1}
            data-tab={tab.id}
            title={info}
            onClick={() => useStore.getState().switchTab(tab.id)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                return useStore.getState().switchTab(tab.id);
              }
              const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
              const to = d ? tabs[(i + d + tabs.length) % tabs.length] : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : null;
              if (!to) return;
              e.preventDefault();
              e.stopPropagation();
              useStore.getState().switchTab(to.id);
              requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tab="${to.id}"]`)?.focus());
            }}
            onAuxClick={(e) => e.button === 1 && close(tab.id)}
            onDoubleClick={() => active && t?.image && setRenaming(tab.id)}
            className={cn(
              "group relative flex h-8 max-w-[200px] shrink-0 cursor-default items-center gap-2 border pr-1 pl-1.5 text-mini transition-colors",
              active ? "border-edge-strong text-fg" : "border-transparent text-muted hover:border-edge hover:text-soft",
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center overflow-hidden">
              {t?.image ? (
                <img src={thumb(t)} alt="" className="pixelated max-h-5 max-w-5" />
              ) : (
                <PlusIcon size={11} />
              )}
            </span>
            {renaming === tab.id ? (
              <input
                autoFocus
                defaultValue={name}
                onFocus={(e) => e.target.select()}
                className="w-28 bg-void px-1 text-mini text-fg outline outline-accent"
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  useStore.getState().renameDoc(e.target.value);
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
              />
            ) : (
              <span className="truncate">{name}</span>
            )}
            {i < 9 && tabs.length > 1 && <span className="sr-only">Alt {i + 1}</span>}
            <button
              type="button"
              aria-label={`Close ${name}`}
              onClick={(e) => {
                e.stopPropagation();
                close(tab.id);
              }}
              className={cn(
                "relative inline-flex size-5 shrink-0 items-center justify-center text-muted before:absolute before:-inset-1 before:content-[''] hover:text-fg",
                active ? "visible" : "invisible group-hover:visible group-focus-within:visible",
                tabs.length === 1 && !t?.image && "hidden",
              )}
            >
              <CloseIcon size={11} />
            </button>
          </div>
        );
      })}
      <Tip label="New tab" action="tab.new" side="bottom">
        <button
          type="button"
          aria-label="New tab"
          onClick={() => useStore.getState().newTab()}
          className="inline-flex size-8 shrink-0 items-center justify-center border border-transparent text-faint transition-colors hover:border-edge-strong hover:text-fg"
        >
          <PlusIcon size={14} />
        </button>
      </Tip>
    </div>
  );
}
