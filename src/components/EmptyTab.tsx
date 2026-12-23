import { useEffect, useRef, useState } from "react";
import { useKeyLabel } from "../shortcuts";
import { useStore } from "../store";
import { ArrowRightIcon, CloseIcon } from "../ui/icons";
import { Kbd, PixelIcon, cn } from "../ui/primitives";
import { FOLDER } from "./Welcome";
import { Keys } from "../ui/keys";
import { Starfield } from "./Starfield";

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const desktop = typeof window !== "undefined" ? window.pixelShaderDesktop : undefined;

/**
 * A new tab: the editor's own start screen, not the landing page. Quiet
 * chrome on the editor's ground, one place to drop or open art, and the
 * sample scene for when there's none at hand. The desktop app lists the
 * files opened lately beside them.
 */
export function EmptyTab({ onFile, onDemo }: { onFile: (f: File) => void; onDemo: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const openKey = useKeyLabel("open");
  // A file that wouldn't open says so right here.
  const toast = useStore((s) => s.toast);
  const error = toast?.error ? toast.text : null;
  const browse = () => input.current?.click();
  const [recent, setRecent] = useState<RecentFile[]>([]);
  useEffect(() => desktop?.onRecent(setRecent), []);

  return (
    <div className="relative flex h-full items-center justify-center overflow-auto bg-void px-6 py-10">
      {/* The landing page's starfield, dimmed: the same sky, quieter, behind the start screen. */}
      <Starfield className="pointer-events-none absolute inset-0 opacity-35" />
      <div className={cn("relative grid w-full", desktop ? "max-w-[960px] gap-6 md:grid-cols-[minmax(0,440px)_minmax(0,1fr)]" : "max-w-[440px]")}>
      <div>
        <div
          role="button"
          tabIndex={0}
          onClick={browse}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            browse();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={() => setOver(false) /* the app-wide drop handler opens it */}
          className={cn(
            "group flex cursor-pointer flex-col items-center px-8 py-10 text-center transition-colors drop-glass focus-visible:drop-glass-lit",
            over ? "drop-glass-over" : "shadow-[inset_0_0_0_1px_var(--color-edge)] hover:drop-glass-lit",
          )}
        >
          <span className={cn("flex size-10 items-center justify-center border bg-elevated transition-colors", over ? "border-accent text-accent" : "border-edge-strong text-accent group-hover:border-accent/60")}>
            <PixelIcon grid={FOLDER} size={24} />
          </span>
          <div className="mt-3 text-base font-medium text-fg">{over ? "Drop to open" : "Drop your art here"}</div>
          <div className="mt-1 text-mini text-muted">PNG, GIF, WEBP, .aseprite or a project file</div>
          {error && !over && (
            <div role="alert" className="mt-4 w-full border-l-2 border-danger bg-danger/10 px-3 py-2 text-left text-mini text-[#ffc0c0]">
              {error}
            </div>
          )}
          <input
            ref={input}
            type="file"
            accept="image/*,.json,.ase,.aseprite"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
              e.target.value = "";
            }}
          />
        </div>

        {/* The other ways in, each with its key. */}
        <ul className="mt-4 divide-y divide-edge border border-edge">
          <li>
            <button type="button" onClick={browse} className="flex h-10 w-full items-center justify-between gap-3 px-4 text-left text-small text-soft transition-colors hover:bg-elevated hover:text-fg">
              Open a file…
              {openKey && <span className="flex gap-1"><Keys id="open" /></span>}
            </button>
          </li>
          <li className="flex h-10 items-center justify-between gap-3 px-4 text-small text-soft">
            <span>Paste an image</span>
            <span className="flex gap-1"><Kbd>{isMac ? "⌘" : "Ctrl"}</Kbd><Kbd>V</Kbd></span>
          </li>
          <li>
            <button type="button" onClick={onDemo} className="flex h-10 w-full items-center justify-between gap-3 px-4 text-left text-small text-soft transition-colors hover:bg-elevated hover:text-fg">
              Open the sample scene
              <ArrowRightIcon />
            </button>
          </li>
        </ul>

        {!desktop && <p className="mt-4 text-center text-mini text-muted">Opens in your browser. Nothing is uploaded.</p>}
      </div>
      {desktop && <RecentFiles files={recent} onFile={onFile} />}
      </div>
    </div>
  );
}

const TYPES: Record<string, string> = { png: "image/png", gif: "image/gif", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", bmp: "image/bmp", json: "application/json" };

/** A recent file the desktop app read, as a File to open. */
export const recentFile = (got: { name: string; bytes: Uint8Array<ArrayBuffer> }) =>
  new File([got.bytes], got.name, { type: TYPES[got.name.split(".").pop()!.toLowerCase()] ?? "" });

/** The desktop app's recent files, as tall as the column beside it: a click opens one. */
function RecentFiles({ files, onFile }: { files: RecentFile[]; onFile: (f: File) => void }) {
  const open = async (f: RecentFile) => {
    const got = await desktop!.openRecent(f.path);
    if (!got) return useStore.getState().fail(`${f.name} isn't in ${f.folder} any more`);
    onFile(recentFile(got));
  };
  return (
    <section aria-labelledby="recent-files" className="flex min-h-60 flex-col border border-edge bg-void md:h-0 md:min-h-full">
      <h2 id="recent-files" className="flex h-10 shrink-0 items-center border-b border-edge px-4 text-small font-medium text-fg">
        Recent files
      </h2>
      {files.length ? (
        <ul className="scrollbar-slim min-h-0 flex-1 divide-y divide-edge overflow-auto">
          {files.map((f) => (
            <li key={f.path} className="group relative">
              <button type="button" title={f.path} onClick={() => open(f)} className="flex h-10 w-full items-center gap-3 pr-11 pl-4 text-left transition-colors hover:bg-elevated focus-visible:bg-elevated">
                <span className="max-w-[60%] shrink-0 truncate text-small text-soft transition-colors group-hover:text-fg">{f.name}</span>
                <span className="min-w-0 flex-1 truncate text-mini text-muted">{f.folder}</span>
              </button>
              <button
                type="button"
                aria-label={`Remove ${f.name} from recent files`}
                title="Remove from the list"
                onClick={() => desktop!.forget(f.path)}
                className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center text-muted opacity-0 transition hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
              >
                <CloseIcon size={11} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-mini text-muted">Files you open show up here.</p>
      )}
    </section>
  );
}
