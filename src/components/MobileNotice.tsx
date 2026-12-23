import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import logo from "../assets/logo.png";
import { LegalLinks } from "./LegalLinks";
import { Starfield } from "./Starfield";
import { useStore } from "../store";

/**
 * Phones and tablets: the editor needs a mouse or trackpad, so touch-only
 * devices get the landing page, gallery and guide, with this notice where the drop
 * field would be, instead of the app. A tablet with a trackpad or mouse
 * attached reports a fine pointer and gets the app.
 */
export const touchOnly =
  typeof matchMedia !== "undefined" && !matchMedia("(any-pointer: fine)").matches;

/**
 * Phones: touch only, and too small for the canvas and its panels even folded.
 * Tablets get the editor (one finger paints, two pan and pinch-zoom).
 */
export const phoneOnly = touchOnly && typeof screen !== "undefined" && Math.min(screen.width, screen.height) < 600;

/** Below this width the editor doesn't fit, mouse or not, even with both panels folded to rails. */
const narrowQuery = typeof matchMedia !== "undefined" ? matchMedia("(max-width: 639px)") : null;
const onNarrow = (cb: () => void) => {
  narrowQuery?.addEventListener("change", cb);
  return () => narrowQuery?.removeEventListener("change", cb);
};

/**
 * On a narrow window the notice covers the app rather than replacing it, so
 * open work is still there when the window gets wider again. What it covers
 * is inert meanwhile, so the keyboard can't reach the editor behind it.
 */
export function NarrowNotice() {
  // The landing page fits any width: only the editor gets covered.
  const landing = useStore((s) => !s.image && s.tabs.length === 1);
  // "Use it anyway" lifts it until the next load.
  const [dismissed, setDismissed] = useState(false);
  const narrow = useSyncExternalStore(onNarrow, () => !!narrowQuery?.matches) && !landing && !dismissed;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!narrow || !el?.parentElement) return;
    const covered = [...el.parentElement.children].filter((c) => c !== el) as HTMLElement[];
    for (const c of covered) c.inert = true;
    return () => {
      for (const c of covered) c.inert = false;
    };
  }, [narrow]);
  if (!narrow) return null;
  return (
    <div ref={box} className="fixed inset-0 z-[1000]">
      <MobileNotice narrow onDismiss={() => setDismissed(true)} />
    </div>
  );
}

/**
 * The notice's words. Phones show them on the landing page, in place of the
 * drop field (see Welcome), where the page's own heading is the h1.
 */
export function DesktopOnly({ narrow = false, Heading = "h1", gallery }: { narrow?: boolean; Heading?: "h1" | "h2"; gallery?: (e: React.MouseEvent) => void }) {
  if (narrow)
    return (
      <>
        <Heading className="text-[24px] leading-tight font-semibold text-fg">Widen the window</Heading>
        <p className="mt-3 text-base text-soft">The editor needs at least 640px for the canvas and its folded panels. Your work is still open behind this.</p>
      </>
    );
  return (
    <>
      <Heading className="text-[24px] leading-tight font-semibold text-fg">Made for bigger screens</Heading>
      <p className="mt-3 text-base text-soft">A phone screen is too small to paint zones on. Open Pixel Shader on a tablet or a computer.</p>
      <div className="mt-6 flex flex-col gap-2">
        <SendLink />
        {gallery && (
          <a href="#gallery" onClick={gallery} className="inline-flex h-11 items-center justify-center border border-edge-strong text-small font-medium text-soft transition-colors hover:text-fg">
            See what it makes
          </a>
        )}
      </div>
    </>
  );
}

/** Sends the address to another device: the share sheet where there is one, else the clipboard. */
function SendLink() {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = location.origin;
  const send = async () => {
    try {
      if (navigator.share) return await navigator.share({ title: "Pixel Shader", url });
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      // Closing the share sheet isn't a failure; anything else shows the address to copy by hand.
      if ((e as Error)?.name !== "AbortError") setFailed(true);
    }
  };
  if (failed)
    return (
      <div role="status" className="border border-edge-strong px-3 py-2.5 text-left">
        <div className="text-mini text-muted">Couldn't send it from here. The address:</div>
        <div className="mt-1 font-mono text-small text-fg select-all break-all">{url}</div>
      </div>
    );
  return (
    <button
      type="button"
      onClick={send}
      className="inline-flex h-11 items-center justify-center border border-accent/60 bg-accent/12 text-small font-medium text-accent transition-colors hover:border-accent hover:bg-accent/20"
    >
      {copied ? "Link copied" : "Send the link to your computer"}
    </button>
  );
}

export function MobileNotice({ narrow = false, onDismiss }: { narrow?: boolean; onDismiss?: () => void }) {
  return (
    <div className="relative h-full overflow-hidden bg-void">
      <Starfield className="pointer-events-none absolute inset-0" />
      <div className="relative flex h-full flex-col overflow-auto">
        <main className="flex flex-1 items-center justify-center px-4 py-12">
          <div data-quiet="0.7" className="w-full max-w-[420px] bg-panel/80 px-6 py-10 text-center">
            <img src={logo} alt="Pixel Shader" className="mx-auto mb-6 pixelated" style={{ width: "auto", height: 25 }} />
            <DesktopOnly narrow={narrow} />
            {onDismiss && (
              <button type="button" onClick={onDismiss} className="mt-6 inline-flex h-11 items-center justify-center border border-edge-strong px-4 text-small font-medium text-soft transition-colors hover:border-faint hover:text-fg">
                Use it anyway
              </button>
            )}
          </div>
        </main>
        <footer data-quiet className="flex justify-center px-4 pt-4 pb-6">
          <LegalLinks dim className="justify-center" />
        </footer>
      </div>
    </div>
  );
}
