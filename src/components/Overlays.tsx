import { useEffect, useState } from "react";
import { useStore } from "../store";
import { fpsText, useArtNotice } from "../artFrames";
import { AlertIcon, CloseIcon } from "../ui/icons";
import { Button, Kbd, cn } from "../ui/primitives";
import { ACTION_GROUPS, FIXED, inColumns, keyParts, usePrefs } from "../shortcuts";
import { Dialog } from "../ui/grid";

export function Toast() {
  const toast = useStore((s) => s.toast);
  const landing = useStore((s) => !s.image);
  const [visible, setVisible] = useState<typeof toast>(null);
  // One with a button stays long enough to reach it, and while the pointer or
  // focus is on it. An error stays until it's dismissed.
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (!toast) return;
    setVisible(toast);
    setHover(false);
  }, [toast]);
  useEffect(() => {
    if (!visible || hover || visible.error) return;
    const t = window.setTimeout(() => setVisible(null), visible.action ? 8000 : 2600);
    return () => window.clearTimeout(t);
  }, [visible, hover]);
  // With nothing open, the drop field shows an error itself.
  if (!visible || (visible.error && landing)) return null;
  const { action, error } = visible;
  return (
    <div
      key={visible.id}
      role={error ? "alert" : "status"}
      className={cn(
        "fixed bottom-20 left-1/2 z-[60] flex max-w-[560px] items-center gap-3 border bg-void px-3 py-2 text-small text-fg shadow-float animate-toast",
        error ? "border-danger/60" : "border-edge-strong",
        !action && !error && "pointer-events-none",
      )}
      style={{ transform: "translateX(-50%)" }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
    >
      {error && (
        <span className="shrink-0 text-danger">
          <AlertIcon size={14} />
        </span>
      )}
      <span>{visible.text}</span>
      {error && (
        <button type="button" aria-label="Dismiss" className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center text-muted hover:text-fg" onClick={() => setVisible(null)}>
          <CloseIcon size={13} />
        </button>
      )}
      {action && (
        <>
          <Button
            variant="primary"
            className="h-7 shrink-0 px-2.5 text-mini"
            onClick={() => {
              action.run();
              setVisible(null);
            }}
          >
            {action.label}
          </Button>
          <button type="button" aria-label="Dismiss" className="shrink-0 text-faint hover:text-fg" onClick={() => setVisible(null)}>
            <CloseIcon size={13} />
          </button>
        </>
      )}
    </div>
  );
}

/** Every shortcut as [group, [keycaps, label][]], following the user's bindings. */
export function useShortcutList(): [string, [string[], string][]][] {
  const custom = usePrefs((p) => p.custom);
  return ACTION_GROUPS.map(([group, actions]) => [
    group,
    [
      ...actions.map((a): [string[], string] => {
        const k = (custom[a.id] ?? a.keys)[0];
        return [k ? keyParts(k) : ["—"], a.label];
      }),
      ...(FIXED[group] ?? []).map(([k, label]): [string[], string] => [k.split("  ").flatMap(keyParts), label]),
    ],
  ]);
}

export function HelpDialog() {
  const open = useStore((s) => s.helpOpen);
  const set = useStore((s) => s.set);
  const list = useShortcutList();
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && set({ helpOpen: false });
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, set]);
  if (!open) return null;
  return (
    <Dialog width={640} label="Keyboard shortcuts" onClose={() => set({ helpOpen: false })}>
      <DialogHead title="Keyboard shortcuts" onClose={() => set({ helpOpen: false })} />
      <div className="grid grid-cols-2 items-start gap-x-8 p-5">
        {inColumns(list).map((column, c) => (
          <div key={c} className="grid gap-y-4">
            {column.map(([group, items]) => (
              <div key={group}>
                <div className="mb-2 text-mini font-medium text-muted">{group}</div>
                <ul className="space-y-1">
                  {items.map(([k, label]) => (
                    <li key={label} className="flex items-center justify-between text-mini text-soft">
                      {label}
                      <span className="flex gap-1">
                        {k.map((part, i) => (
                          <Kbd key={i}>{part}</Kbd>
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
      <div className="flex items-center justify-between gap-4 border-t border-edge px-5 py-3 text-mini text-muted">
        Defaults follow Aseprite.
        <Button variant="ghost" className="h-7 px-2.5 text-mini" onClick={() => set({ helpOpen: false, settingsOpen: true })}>
          Change shortcuts
        </Button>
      </div>
    </Dialog>
  );
}

/** The restricted-mode notice (see useArtNotice). */
export function ArtNotice() {
  const open = useArtNotice((n) => n.open);
  const art = useStore((s) => s.art);
  const layers = useStore((s) => s.layers);
  const name = useStore((s) => s.imageName);
  const close = () => useArtNotice.setState({ open: false });
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  if (!open || !art) return null;
  const drawn = layers.filter((l) => art.cels[l.id]).map((l) => `“${l.name}”`);
  const f = art.frames;
  return (
    <Dialog width={480} label="Animated by hand" onClose={close}>
      <DialogHead title="Animated by hand: restricted mode" sub={`${name}: ${f} frames at ${fpsText(1000 / art.ms)} fps`} onClose={close} />
      <div className="space-y-3 p-5 text-small text-soft">
        <p>This file is animated frame by frame, so Pixel Shader keeps your frames exactly as you drew them and adds to them:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>The loop plays your animation a whole number of times: {f}, {f * 2}, {f * 3}… frames, at the speed you drew it.</li>
          <li>
            {drawn.length === 1 ? "The layer that changes from frame to frame" : "Layers that change from frame to frame"} ({drawn.join(", ")}) {drawn.length === 1 ? "takes" : "take"} effects
            only: light, glow, shine, sparkle, particles, palette cycling. Motion modes that move pixels are off for {drawn.length === 1 ? "it" : "them"}.
          </li>
          <li>Layers that hold still animate as usual.</li>
          <li>Exports add the effects on layers of their own. Your drawn frames aren't changed.</li>
        </ul>
      </div>
      <div className="flex justify-end border-t border-edge px-5 py-3">
        <Button variant="primary" className="h-8 px-3" onClick={close}>Got it</Button>
      </div>
    </Dialog>
  );
}

/** A dialog's title row: the title, an optional line under it, and a square close button. */
export function DialogHead({ title, sub, onClose, closeDisabled }: { title: string; sub?: string; onClose: () => void; /** While a job runs: shown, but plainly off. */ closeDisabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-edge py-3 pr-3 pl-5">
      <div>
        <div className="text-base font-semibold text-fg">{title}</div>
        {sub && <div className="text-mini text-muted">{sub}</div>}
      </div>
      <button
        type="button"
        className="inline-flex size-8 shrink-0 items-center justify-center border border-transparent text-muted transition-colors hover:border-edge-strong hover:text-fg disabled:opacity-35 disabled:hover:border-transparent"
        onClick={onClose}
        disabled={closeDisabled}
        aria-label="Close"
      >
        <CloseIcon />
      </button>
    </div>
  );
}
