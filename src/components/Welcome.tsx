import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { CloseIcon, GitHubIcon, HeartIcon, PlayIcon } from "../ui/icons";
import { Button, cn } from "../ui/primitives";
import { KOFI } from "./DonateBanner";
import { Filmstrip, firstDemo } from "./Gallery";
import { restartTour } from "./Onboarding";
import { GUIDE_PATH, Guide, GuideHeader, openGuide } from "./Guide";
import { Starfield } from "./Starfield";
import { LegalLinks } from "./LegalLinks";
import logo from "../assets/logo.png";
import { DesktopDownload } from "./DesktopDownload";
import { count } from "../stats";
import { DesktopUpdate } from "./DesktopUpdate";
import "./landing.css";

const stillMotion = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The drop field's folder, drawn in pixels: 12×12, shown at 2× so every pixel stays square. */
export const FOLDER = [
  "............",
  ".####.......",
  ".#..#######.",
  ".#........#.",
  ".##########.",
  ".#........#.",
  ".#........#.",
  ".#........#.",
  ".#........#.",
  ".#........#.",
  ".##########.",
  "............",
];

interface Entry {
  intro?: boolean;
  onFile?: (file: File) => void;
  onDemo?: (project: string) => void | Promise<void>;
  onTutorial?: (file: File) => void;
}

export function Welcome(props: Entry) {
  const scroller = useRef<HTMLDivElement>(null);
  const [guide, setGuide] = useState(() => location.pathname === GUIDE_PATH);
  const homeScroll = useRef(0);

  // Keep the landing mounted so Back restores the same reel and scroll.
  useEffect(() => {
    const sync = () => {
      const next = location.pathname === GUIDE_PATH;
      if (next) homeScroll.current = scroller.current?.scrollTop ?? 0;
      setGuide(next);
    };
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      if (location.pathname === GUIDE_PATH) history.replaceState(history.state, "", "/");
    };
  }, []);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = guide ? 0 : homeScroll.current;
  }, [guide]);

  return (
    <div className="relative h-full overflow-hidden bg-void">
      {guide && <Starfield className="pointer-events-none absolute inset-0" />}
      <div id="top" ref={scroller} className="relative h-full overflow-auto">
        <div hidden={guide} className="lp lp-reel">
          <div className="lp-cover">
            <TopBar />
            <main className="lp-hero">
              <div className="lp-copy">
                {!guide && <Starfield className="lp-stars" />}
                <h1>Make it <em>loop.</em></h1>
                <p className="lp-description">Animate your pixel art right in the browser. Export looping GIFs and sprite sheets for free.</p>
                <Actions {...props} />
              </div>
              <Filmstrip onDemo={props.onDemo} />
            </main>
            <div className="lp-base">
              <LegalLinks dim />
            </div>
          </div>
        </div>
        {guide && (
          <>
            <GuideHeader onHome={() => history.back()} />
            <Guide />
            <footer data-quiet className="flex justify-center px-8 pt-4 pb-6">
              <LegalLinks dim className="justify-center" />
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

function TopBar() {
  return (
    <header className="lp-header">
      <img src={logo} alt="Pixel Shader" className="pixelated shrink-0" style={{ width: "auto", height: 22 }} />
      <nav aria-label="Main">
        <a href={GUIDE_PATH} onClick={openGuide}>Guide</a>
        <a className="lp-wide" href="/pixel-shader.aseprite-extension" download onClick={() => count("extension")}>Aseprite extension</a>
        <a href="https://discord.gg/ZeVKxtqd8v" target="_blank" rel="noopener noreferrer">Discord</a>
        <DesktopUpdate />
        <a className="lp-support" href={KOFI} target="_blank" rel="noopener noreferrer" aria-label="Support me on Ko-fi">
          <HeartIcon /> <span className="lp-wide">Support</span>
        </a>
      </nav>
    </header>
  );
}

function Actions({ onFile, onDemo }: Entry) {
  const toast = useStore((s) => s.toast);
  // Errors from before the landing opened aren't this visit's.
  const [seen, setSeen] = useState(() => useStore.getState().toast?.id);
  // The demo opens with the tour from the top.
  const demo = async () => {
    await onDemo?.(firstDemo);
    if (useStore.getState().image) restartTour();
  };
  if (!onFile) return (
    <>
      <div className="lp-actions">
        <SendLink />
        <SourceLink />
      </div>
      <p className="lp-hint">Open on a computer or tablet to edit.</p>
    </>
  );
  return (
    <>
      <div className="lp-actions">
        <DesktopDownload />
        {onDemo && <Button className="lp-secondary" onClick={demo}><PlayIcon /> Open demo</Button>}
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

function SourceLink() {
  return (
    <a className="lp-secondary lp-source" href="https://github.com/emiltracht/pixel-shader" target="_blank" rel="noopener noreferrer">
      <GitHubIcon /> Steal our code
    </a>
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
      <div role="status" className="min-w-0 border border-current p-2 text-left text-base">
        <div className="text-base">Copy this link</div>
        <div className="mt-1 font-mono text-small text-fg select-all break-all">{url}</div>
      </div>
    );
  return (
    <Button onClick={send} className="lp-primary" variant="solid">
      <span aria-live="polite">{copied ? "Link copied" : "Send link to my computer"}</span>
    </Button>
  );
}


/** The landing page's big heading (also drawn into the link preview: scripts/og-image.mjs). */
export function Headline({ play, split = false }: { play: boolean; /** Left-aligned in its column, beside the scenes. */ split?: boolean }) {
  return (
    <Typed
      className={cn(
        "mt-6 text-balance font-display text-[40px] leading-none font-normal text-fg sm:text-[64px]",
        split ? "text-center lg:text-[64px] lg:col-start-1 lg:row-start-2 lg:mt-0 lg:text-left" : "text-center lg:-mx-28 lg:text-[80px]",
      )}
      parts={[
        // The line break (phones wrap it themselves): beside the scenes, "animate" starts the second line.
        ...(split
          ? ([["The easiest way to ", ""], ["", "sm:block"], ["animate your ", ""]] as [string, string][])
          : ([["The easiest way to animate ", ""], ["", "sm:block"], ["your ", ""]] as [string, string][])),
        ["pixel art", "text-accent"],
      ]}
      delay={460}
      play={play}
      hole={split}
    />
  );
}

/**
 * A heading that types itself out once; its cursor blinks a few times, then goes.
 * Untyped letters are already laid out, just transparent, so nothing shifts.
 */
function Typed({ parts, delay, play, className, hole = false }: { parts: [string, string?][]; delay: number; play: boolean; className?: string; /** Stars quiet around it (see Starfield). */ hole?: boolean }) {
  const total = parts.reduce((n, [t]) => n + t.length, 0);
  // With reduced motion, or on a phone where it wraps every word, the heading is simply there.
  const [still] = useState(() => stillMotion || (typeof matchMedia !== "undefined" && matchMedia("(max-width: 639px)").matches));
  const [n, setN] = useState(play && !still ? 0 : total);
  useEffect(() => {
    if (!play || still) return;
    let i = 0;
    let timer = 0;
    // Slightly uneven keystrokes read as typed rather than animated.
    const tick = () => {
      setN(++i);
      if (i < total) timer = window.setTimeout(tick, 22 + Math.random() * 30);
    };
    timer = window.setTimeout(tick, delay);
    return () => window.clearTimeout(timer);
  }, [total, delay, play]);

  // Zero-width anchor, so the cursor never pushes the letters after it.
  const caret = (
    <span className="relative">
      <span className="animate-caret absolute top-[0.14em] left-[0.1em] h-[0.72em] w-[0.3em] bg-accent" />
    </span>
  );
  // The cursor sits in the part being typed (or the last one once done). The
  // untyped rest stays inside the same part so line breaks never move.
  let at = 0;
  const out = parts.map(([t, cls], i) => {
    const k = Math.min(t.length, Math.max(0, n - at));
    const here = n < total ? n >= at && n < at + t.length : i === parts.length - 1;
    at += t.length;
    return (
      <span key={i} className={cls}>
        {t.slice(0, k)}
        {here && caret}
        <span className="text-transparent">{t.slice(k)}</span>
      </span>
    );
  });

  return (
    <h1 data-avoid data-quiet="0.3" data-hole={hole || undefined} aria-label={parts.map(([t]) => t).join("")} className={className}>
      <span aria-hidden>{out}</span>
    </h1>
  );
}
