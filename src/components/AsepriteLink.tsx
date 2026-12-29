import { getExtension, exportToAseprite, useBridge } from "../bridge/session";
import { useStore } from "../store";
import { Button, Tip, cn } from "../ui/primitives";

const STATUS = {
  connecting: { dot: "bg-muted", text: "Connecting to Aseprite…" },
  waiting: { dot: "bg-warn", text: "Waiting for Aseprite. Keep its Pixel Shader window open." },
  connected: { dot: "bg-accent", text: "Connected to Aseprite (end-to-end encrypted)" },
  offline: { dot: "bg-danger", text: "Connection lost, reconnecting…" },
  error: { dot: "bg-danger", text: "" },
} as const;

/** Header status while the app was opened from Aseprite; click to go to its tab. */
export function AsepriteLink() {
  const b = useBridge();
  const activeTab = useStore((s) => s.activeTab);
  if (!b.active) return null;
  const st = STATUS[b.status];
  const here = b.tabId !== null && b.tabId === activeTab;
  const tip = b.status === "error" ? (b.error ?? "Something went wrong") : st.text;

  return (
    <>
    <Tip label={tip} side="bottom" className="min-w-0">
      <button
        type="button"
        className={cn(
          "inline-flex h-8 min-w-0 items-center gap-2 border border-transparent px-2 text-small text-muted transition-colors",
          b.tabId && !here && "hover:border-edge-strong hover:text-fg",
        )}
        onClick={() => b.tabId && !here && useStore.getState().switchTab(b.tabId)}
      >
        <span className={cn("size-1.5 shrink-0", st.dot, b.status === "connecting" && "animate-pulse")} />
        <span className="truncate">{b.spriteName ? `Aseprite: ${b.spriteName}` : "Aseprite"}</span>
      </button>
    </Tip>
    {b.outdated && (
      <Tip label={`Your extension is ${b.outdated}; the new one is ${__EXTENSION_VERSION__}.${window.pixelShaderDesktop ? "" : " Download it and double-click it: Aseprite installs it over the old one. Then run Pixel Shader in Browser or App."}`} side="bottom">
        <button
          type="button"
          onClick={getExtension}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 border border-warn/60 px-2 text-mini text-warn transition-colors hover:border-warn"
        >
          Update extension
        </button>
      </Tip>
    )}
    </>
  );
}

/**
 * In place of the welcome page while the sprite from Aseprite hasn't come:
 * says what's happening, and what to do if nothing does.
 */
export function AsepriteWaiting() {
  const b = useBridge();
  const text = b.status === "error" ? (b.error ?? "Something went wrong") : b.status === "connected" ? "Waiting for the art from Aseprite…" : STATUS[b.status].text;
  return (
    <div className="flex h-full items-center justify-center px-8">
      <div className="max-w-[420px] text-center">
        <div className="inline-flex items-center gap-2 text-base font-medium text-fg">
          <span className={cn("size-1.5 shrink-0", STATUS[b.status].dot, b.status !== "error" && "animate-pulse")} />
          {text}
        </div>
        {b.status !== "error" && (
          <p className="mt-3 text-small text-muted">
            Nothing after a few seconds? In Aseprite's Pixel Shader window, click Send art again. If that window is gone, run
            Edit &gt; FX &gt; Pixel Shader in Browser or App.
          </p>
        )}
      </div>
    </div>
  );
}

/** Next to Export, on the tab that came from Aseprite: send the result back. */
export function AsepriteExport() {
  const b = useBridge();
  const activeTab = useStore((s) => s.activeTab);
  if (!b.active || b.tabId === null || b.tabId !== activeTab) return null;
  return (
    <Tip label="Write the animation into the Aseprite file: each animated layer plays right above your own, which stays untouched" side="top" className="flex min-w-0 flex-1">
      <Button className="w-full" variant="primary" disabled={b.busy || b.status !== "connected"} onClick={exportToAseprite}>
        {b.busy ? "Sending…" : "Export to Aseprite"}
      </Button>
    </Tip>
  );
}
