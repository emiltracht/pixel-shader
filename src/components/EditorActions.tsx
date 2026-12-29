import { useState } from "react";
import { useStore } from "../store";
import { CloseIcon, PlayIcon } from "../ui/icons";
import { Button } from "../ui/primitives";
import { DesktopDownload } from "./DesktopDownload";
import { firstDemo } from "./Gallery";
import { restartTour } from "./Onboarding";
import { SourceLink } from "./Welcome";

/** The landing page's buttons where the editor can open; phones have their own (see Welcome). */
export function EditorActions({ onDemo }: { onDemo: (project: string) => void | Promise<void> }) {
  const toast = useStore((s) => s.toast);
  // Errors from before the landing opened aren't this visit's.
  const [seen, setSeen] = useState(() => useStore.getState().toast?.id);
  // The demo opens with the tour from the top.
  const demo = async () => {
    await onDemo(firstDemo);
    if (useStore.getState().image) restartTour();
  };
  return (
    <>
      <div className="lp-actions">
        <DesktopDownload />
        <Button className="lp-secondary" onClick={demo}><PlayIcon /> Open demo</Button>
        <SourceLink />
      </div>
      <p className="lp-hint">Drop it here or paste</p>
      {toast?.error && toast.id !== seen && (
        <div role="alert" className="lp-error">{toast.text}
          <button type="button" aria-label="Dismiss error" onClick={() => setSeen(toast.id)}><CloseIcon /></button>
        </div>
      )}
    </>
  );
}
