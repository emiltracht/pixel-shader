import { useEffect, useState } from "react";
import { Tip } from "../ui/primitives";

const desktop = window.pixelShaderDesktop;

/** Header button in the desktop app once a newer version is there; nothing on the website. */
export function DesktopUpdate() {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => desktop?.onUpdate(setState), []);
  if (!desktop || !state) return null;
  const ready = "ready" in state;
  return (
    <Tip label={ready ? `Pixel Shader ${state.version} is downloaded. Restart to use it.` : `Pixel Shader ${state.version} is out. Download it and install it over this one.`} side="bottom">
      <button
        type="button"
        onClick={() => desktop.update()}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 border border-accent/60 px-2 text-mini text-accent transition-colors hover:border-accent"
      >
        {ready ? "Restart to update" : "Download update"}
      </button>
    </Tip>
  );
}
