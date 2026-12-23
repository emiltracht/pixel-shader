import { useBridge } from "../bridge/session";
import { useStore } from "../store";
import { DownloadIcon } from "../ui/icons";
import { Button, Tip } from "../ui/primitives";
import { AsepriteExport } from "./AsepriteLink";
import { SupportButton } from "./DonateBanner";
import { RailExport } from "./Rails";

/** The inspector's foot: Export across it, the one action the editor is for, with a small Support heart beside it. */
export function ExportBar({ folded = false }: { folded?: boolean }) {
  const onAsepriteTab = useStore((s) => s.activeTab) === useBridge((b) => b.tabId);
  if (folded)
    return (
      <div className="flex h-[57px] shrink-0 items-center justify-center border-t border-edge">
        <RailExport />
      </div>
    );
  return (
    <div className="flex h-[57px] shrink-0 items-center gap-2 border-t border-edge px-5">
      <SupportButton compact side="top" />
      <AsepriteExport />
      {/* Beside Export to Aseprite the bar has no room for both labels: Export shrinks to its icon. */}
      <span data-tour="export" className={onAsepriteTab ? "inline-flex" : "inline-flex flex-1"}>
        <Tip label="Export GIF, sprite sheet or frames" action="export" side="top" className="flex w-full">
          <Button
            className={onAsepriteTab ? "w-8 px-0" : "w-full"}
            variant={onAsepriteTab ? "subtle" : "solid"}
            onClick={() => useStore.getState().set({ exportOpen: true })}
          >
            <DownloadIcon size={14} /> <span className={onAsepriteTab ? "sr-only" : undefined}>Export</span>
          </Button>
        </Tip>
      </span>
    </div>
  );
}
