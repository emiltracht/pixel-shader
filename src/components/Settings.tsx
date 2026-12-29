import { useEffect, useState } from "react";
import { useStore } from "../store";
import { ACTION_GROUPS, ACTIONS, FIXED, bindings, inColumns, eventBinding, isCustom, keyLabel, keyParts, usePrefs, type Action, type ActionId } from "../shortcuts";
import { Button, Kbd, Segmented, Switch, Tip, cn } from "../ui/primitives";
import { useShallow } from "zustand/react/shallow";
import { KeyCaps } from "../ui/keys";
import { Dialog } from "../ui/grid";
import { DialogHead } from "./Overlays";
import { restartTour } from "./Onboarding";
import { BUILT_IN, addTheme, parseTheme, removeTheme, setFont, setTheme, themeJson, useFont, useTheme, type Theme } from "../theme";
import { download } from "../io";
import { getExtension } from "../bridge/session";
import { CloseIcon, ResetIcon } from "../ui/icons";

/** Keys the browser keeps for itself, or that paste and copy. */
const RESERVED = ["Mod+W", "Mod+T", "Mod+N", "Mod+Q", "Mod+Shift+N", "Mod+Shift+T", "Mod+C", "Mod+V", "Mod+X", "Mod+Shift+V"];

type Page = "appearance" | "editor" | "shortcuts";
const PAGES: { id: Page; label: string }[] = [
  { id: "appearance", label: "Appearance" },
  { id: "editor", label: "Editor" },
  { id: "shortcuts", label: "Shortcuts" },
];

export function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen);
  const set = useStore((s) => s.set);
  const fill = usePrefs((p) => p.fillZones);
  const setFill = usePrefs((p) => p.setFillZones);
  const custom = usePrefs((p) => p.custom);
  const view = usePrefs(useShallow((p) => ({
    backdrop: p.backdrop, pixelGrid: p.pixelGrid, starDust: p.starDust, selectionAnts: p.selectionAnts, tooltips: p.tooltips, wheel: p.wheel,
    panelSide: p.panelSide, toolsSide: p.toolsSide, stacking: p.stacking,
  })));
  const setView = usePrefs((p) => p.setView);
  const font = useFont((f) => f.font);
  const [recording, setRecording] = useState<ActionId | null>(null);
  const [page, setPage] = useState<Page>("appearance");

  useEffect(() => {
    if (!open) return setRecording(null);
    const k = (e: KeyboardEvent) => e.key === "Escape" && set({ settingsOpen: false });
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, set]);

  // While recording, the next key press is the new shortcut and nothing else
  // sees it. Esc cancels.
  useEffect(() => {
    if (!recording) return;
    const k = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) return setRecording(null);
      const b = eventBinding(e);
      if (!b) return; // a modifier on its own: wait for the key
      const s = useStore.getState();
      if (RESERVED.includes(b)) return s.notify(`${keyLabel(b)} belongs to the ${window.pixelShaderDesktop ? "system" : "browser"} or the clipboard`);
      const taken = ACTIONS.find((a) => a.id !== recording && bindings(a.id).includes(b));
      usePrefs.getState().bind(recording, b);
      setRecording(null);
      if (taken) s.notify(`${keyLabel(b)} moved here from “${taken.label}”`);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [recording]);

  if (!open) return null;
  const close = () => set({ settingsOpen: false });
  return (
    <Dialog width={820} label="Settings" onClose={close}>
      <DialogHead title="Settings" onClose={close} />
      {/* A sidebar of pages, as in VS Code's or Figma's settings. */}
      <div className="flex h-[min(460px,calc(100vh-160px))] min-h-0">
        <nav aria-label="Settings pages" className="w-44 shrink-0 border-r border-edge py-2">
          {PAGES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPage(p.id)}
              aria-current={page === p.id ? "page" : undefined}
              className={cn(
                "flex h-8 w-full items-center px-5 text-left text-small transition-colors",
                page === p.id ? "bg-elevated text-fg shadow-[inset_2px_0_0_var(--color-accent)]" : "text-muted hover:text-fg",
              )}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-slim [&>*:last-child]:border-b-0">
            {page === "appearance" && (
              <>
                <ThemeSection />
                <div className="border-b border-edge px-5 py-4">
                  <Heading>Text</Heading>
                  <Option title="Font" body="Smooth is easier to read, for example with dyslexia.">
                    <Segmented size="sm" label="Font" value={font} onChange={setFont}
                      options={[{ value: "pixel", label: "Pixel" }, { value: "smooth", label: "Smooth" }]} />
                  </Option>
                </div>
                <div className="border-b border-edge px-5 py-4">
                  <Heading>Layout</Heading>
                  <div className="grid gap-4">
                    <Option title="Inspector" body="Which side of the canvas the zone settings sit on.">
                      <Segmented size="sm" label="Inspector" value={view.panelSide} onChange={(v) => setView("panelSide", v)}
                        options={[{ value: "left", label: "Left" }, { value: "right", label: "Right" }]} />
                    </Option>
                    <Option title="Tools" body="Down the canvas's left or right edge (Aseprite keeps them on the right), or in a row across its top.">
                      <Segmented size="sm" label="Tools" value={view.toolsSide} onChange={(v) => setView("toolsSide", v)}
                        options={[{ value: "left", label: "Left" }, { value: "centre", label: "Centre" }, { value: "right", label: "Right" }]} />
                    </Option>
                  </div>
                </div>
                <div className="border-b border-edge px-5 py-4">
                  <Heading>Canvas</Heading>
                  <div className="grid gap-4">
                    <Option title="Behind the art" body="What shows through transparent pixels.">
                      <Segmented size="sm" label="Behind the art" value={view.backdrop} onChange={(v) => setView("backdrop", v)}
                        options={[{ value: "checker", label: "Checker" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
                    </Option>
                    <Option title="Pixel grid" body="A faint line around every pixel from 4× zoom.">
                      <Switch checked={view.pixelGrid} onChange={(v) => setView("pixelGrid", v)} label="Pixel grid" />
                    </Option>
                    <Option title="Star dust" body="The faint stars around the art.">
                      <Switch checked={view.starDust} onChange={(v) => setView("starDust", v)} label="Star dust" />
                    </Option>
                  </div>
                </div>
              </>
            )}
            {page === "editor" && (
              <>
      <ExtensionSection />
      <div className="border-b border-edge px-5 py-4">
        <Heading>Selection</Heading>
        <label className="flex cursor-pointer items-center justify-between gap-6">
          <span>
            <span className="block text-small text-fg">Fill the zones</span>
            <span className="block text-mini text-muted">Zones show as coloured fills, like brush strokes. Turn off for Aseprite-style outlines with marching ants around the selection.</span>
          </span>
          <Switch checked={fill} onChange={setFill} label="Fill the zones" />
        </label>
        <div className="mt-4">
          <Option title="Outline while tuning" body="Marching ants around the selected zone with the select tool. Turn off to watch the animation unmarked while you tune it.">
            <Switch checked={view.selectionAnts} onChange={(v) => setView("selectionAnts", v)} label="Outline while tuning" />
          </Option>
        </div>
      </div>
      <div className="border-b border-edge px-5 py-4">
        <Heading>Zones</Heading>
        <Option title="Stacking" body="Off: zones painted over each other keep their pixels and both motions play, the lower zone carrying the higher. On: painting takes the other zone's pixels, and a zone rides another only when stacked on it.">
          <Switch checked={view.stacking} onChange={(v) => setView("stacking", v)} label="Stacking" />
        </Option>
      </div>
      <div className="border-b border-edge px-5 py-4">
        <Heading>Navigation</Heading>
        <Option title="Mouse wheel" body="Zoom towards the pointer, or scroll the canvas (Shift for sideways). Trackpads always scroll; pinch or Ctrl zooms.">
          <Segmented size="sm" label="Mouse wheel" value={view.wheel} onChange={(v) => setView("wheel", v)}
            options={[{ value: "zoom", label: "Zoom" }, { value: "pan", label: "Scroll" }]} />
        </Option>
      </div>
      <div className="border-b border-edge px-5 py-4">
        <Heading>Help</Heading>
        <Option title="Tooltips" body="Names and shortcuts when you hover a button. Keyboard focus still shows them.">
          <Switch checked={view.tooltips} onChange={(v) => setView("tooltips", v)} label="Tooltips" />
        </Option>
      </div>
      <div className="border-b border-edge px-5 py-4">
        <Heading>Intro</Heading>
        <div className="flex items-center justify-between gap-6">
          <span>
            <span className="block text-small text-fg">Tutorial</span>
            <span className="block text-mini text-muted">Where the panels are, then add a zone, paint it, tune it, export.</span>
          </span>
          <Button
            variant="subtle"
            className="h-7 shrink-0 px-2.5 text-mini"
            onClick={() => {
              close();
              restartTour();
            }}
          >
            Show again
          </Button>
        </div>
      </div>
              </>
            )}
            {page === "shortcuts" && (
      <div className="grid items-start gap-x-8 gap-y-5 px-5 py-4 sm:grid-cols-2">
        {inColumns(ACTION_GROUPS).map((column, c) => (
          <div key={c} className="grid gap-y-5">
            {column.map(([group, actions]) => (
              <div key={group}>
                <Heading>{group}</Heading>
                <ul className="space-y-0.5">
                  {actions.map((a) => (
                    <Row
                      key={a.id}
                      action={a}
                      keys={custom[a.id] ?? a.keys}
                      changed={isCustom(a.id, custom)}
                      recording={recording === a.id}
                      onRecord={() => setRecording(recording === a.id ? null : a.id)}
                    />
                  ))}
                  {(FIXED[group] ?? []).map(([k, label]) => (
                    <li key={label} className="flex h-7 items-center justify-between gap-3 text-mini text-faint">
                      {label}
                      <span className="flex gap-1 pr-7">
                        {k.split("  ").flatMap(keyParts).map((p, i) => (
                          <Kbd key={i}>{p}</Kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ))}
      </div>
            )}
          </div>
          {page === "shortcuts" && (
      <div className="flex items-center justify-between gap-4 border-t border-edge px-5 py-3 text-mini text-muted">
        Click a shortcut, then press the new key. Defaults follow Aseprite.
        <Button variant="ghost" className="h-7 px-2.5 text-mini" disabled={!Object.keys(custom).length} onClick={() => usePrefs.getState().reset()}>
          Reset all
        </Button>
      </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** One setting: what it is on the left, its control on the right. */
/** The desktop app updates the extension in Aseprite with itself (desktop/extension.mjs). */
function ExtensionSection() {
  const desktop = window.pixelShaderDesktop;
  const [state, setState] = useState<ExtensionState | null>(null);
  useEffect(() => void desktop?.extension().then(setState), [desktop]);
  if (!desktop || !state) return null;
  return (
    <div className="border-b border-edge px-5 py-4">
      <Heading>Aseprite</Heading>
      {state.installed ? (
        <Option title="Keep the extension up to date" body={`Version ${state.installed} is installed.`}>
          <Switch checked={state.keep} onChange={(v) => void desktop.keepExtension(v).then(setState)} label="Keep the extension up to date" />
        </Option>
      ) : (
        <Option title="Extension" body="Animate from inside Aseprite.">
          <Button variant="subtle" className="h-7 shrink-0 px-2.5 text-mini" onClick={getExtension}>Install in Aseprite</Button>
        </Option>
      )}
    </div>
  );
}

function Option({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6">
      <span>
        <span className="block text-small text-fg">{title}</span>
        <span className="block text-mini text-muted">{body}</span>
      </span>
      <span className="shrink-0">{children}</span>
    </div>
  );
}

function Heading({ children }: { children: string }) {
  return <div className="mb-2 text-mini font-medium text-muted">{children}</div>;
}

function Row({ action, keys, changed, recording, onRecord }: { action: Action; keys: string[]; changed: boolean; recording: boolean; onRecord: () => void }) {
  return (
    <li className="flex h-7 items-center justify-between gap-3 text-mini text-soft">
      <span className={cn(changed && "text-fg")}>{action.label}</span>
      <span className="flex items-center gap-1">
        <button
          type="button"
          onClick={onRecord}
          aria-label={`Change the shortcut for ${action.label}`}
          className={cn(
            "flex h-6 min-w-12 items-center justify-end gap-1 border px-1 transition-colors",
            recording ? "border-accent/60 bg-accent/12 text-accent" : "border-transparent hover:border-edge-strong",
          )}
        >
          {recording ? (
            <span className="px-1 text-micro">Press a key…</span>
          ) : keys.length ? (
            keys.map((k, i) => (
              <span key={k} className="flex items-center gap-1">
                {i > 0 && <span className="text-faint">/</span>}
                <KeyCaps binding={k} />
              </span>
            ))
          ) : (
            <span className="px-1 text-micro text-faint">None</span>
          )}
        </button>
        {changed ? (
          <Tip label="Back to the default" side="left">
            <button
              type="button"
              onClick={() => usePrefs.getState().reset(action.id)}
              aria-label={`Reset the shortcut for ${action.label}`}
              className="inline-flex size-6 items-center justify-center border border-transparent text-muted transition-colors hover:border-edge-strong hover:text-fg"
            >
              <ResetIcon />
            </button>
          </Tip>
        ) : (
          <span className="size-6" />
        )}
      </span>
    </li>
  );
}

/**
 * Themes, as in VS Code: pick one, or bring a JSON file someone shared
 * (Import, or paste it), and pass yours on with Copy or Download.
 */
function ThemeSection() {
  const current = useTheme((t) => t.current);
  const custom = useTheme((t) => t.custom);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const take = (text: string) => {
    try {
      addTheme(parseTheme(text));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const swatch = (t: Theme, removable: boolean) => {
    const on = t.name === current.name;
    const c = { ...BUILT_IN[0].colors, ...t.colors };
    return (
      <div key={t.name} className="relative">
        <button
          type="button"
          onClick={() => setTheme(t)}
          aria-pressed={on}
          className={cn("flex w-full flex-col gap-2 border p-2 text-left transition-colors", on ? "border-accent" : "border-edge hover:border-faint")}
        >
          {/* The theme in miniature: its surfaces, text and accent. */}
          <span aria-hidden className="flex h-9 w-full overflow-hidden border border-black/40" style={{ background: c.void }}>
            <span className="w-1/4" style={{ background: c.panel }} />
            <span className="flex flex-1 flex-col justify-center gap-1 px-2">
              <span className="h-1 w-3/4" style={{ background: c.fg }} />
              <span className="h-1 w-1/2" style={{ background: c.muted }} />
            </span>
            <span className="m-1.5 w-4" style={{ background: c.accent }} />
          </span>
          <span className={cn("truncate text-mini", on ? "text-accent" : "text-fg")}>{t.name}</span>
        </button>
        {removable && (
          <button type="button" onClick={() => removeTheme(t.name)} aria-label={`Remove ${t.name}`} title="Remove" className="absolute top-1 right-1 inline-flex size-5 items-center justify-center bg-void/80 text-faint hover:text-danger">
            <CloseIcon size={10} />
          </button>
        )}
      </div>
    );
  };
  return (
    <div className="px-5 py-4">
      <Heading>Theme</Heading>
      <div className="grid grid-cols-4 gap-2">
        {BUILT_IN.map((t) => swatch(t, false))}
        {custom.map((t) => swatch(t, true))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="inline-flex h-7 cursor-pointer items-center border border-edge-strong px-2.5 text-mini font-medium text-soft transition-colors hover:border-faint hover:text-fg">
          Import theme…
          <input
            type="file"
            accept=".json,application/json"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) take(await f.text());
              e.target.value = "";
            }}
          />
        </label>
        <Button
          variant="subtle"
          className="h-7 px-2.5 text-mini"
          onClick={async () => {
            try {
              take(await navigator.clipboard.readText());
            } catch {
              setError("The clipboard can't be read here: import the file instead");
            }
          }}
        >
          Paste theme
        </Button>
        <span className="flex-1" />
        <Button
          className="h-7 px-2.5 text-mini"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(themeJson(current));
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            } catch {
              setError("The clipboard isn't available: download the file instead");
            }
          }}
        >
          {copied ? "Copied" : `Copy “${current.name}” as JSON`}
        </Button>
        <Button
          className="h-7 px-2.5 text-mini"
          onClick={() => download(new Blob([themeJson(current)], { type: "application/json" }), `${current.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pxtheme.json`)}
        >
          Download
        </Button>
      </div>
      {error && <p role="alert" className="mt-2 border-l-2 border-danger bg-danger/10 px-2 py-1 text-mini text-[#ffc0c0]">{error}</p>}
    </div>
  );
}
