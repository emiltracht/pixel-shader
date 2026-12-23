import { HeartIcon } from "../ui/icons";
import { Tip } from "../ui/primitives";

export const KOFI = "https://ko-fi.com/emil";

/** The Support button's look, shared by the editor and the landing page: a quiet outline, the heart in full red. */
export const SUPPORT =
  "group inline-flex h-8 shrink-0 items-center justify-center gap-1.5 border border-edge-strong px-2.5 text-small font-medium whitespace-nowrap text-soft transition-colors hover:border-[#ff4d6d]/70 hover:text-fg [&_svg]:text-[#ff4d6d]";

/** The editor's way to ask: a quiet framed button in the header, with the heart in warm red, as on the landing page. */
export function SupportButton({ compact = false, side = "bottom" }: { compact?: boolean; side?: "top" | "bottom" }) {
  return (
    <Tip label={compact ? "Support Pixel Shader: it's free and made by one person. A coffee on Ko-fi keeps it that way" : "Pixel Shader is free and made by one person. A coffee on Ko-fi keeps it that way"} side={side}>
      <a
        href={KOFI}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Support Pixel Shader on Ko-fi"
        className={compact ? `${SUPPORT} w-8 px-0` : SUPPORT}
      >
        <span className="flex"><HeartIcon size={12} /></span>
        {!compact && <span>Support</span>}
      </a>
    </Tip>
  );
}

const VISITS = "pixel-shader:visits";
const SUPPORTED = "pixel-shader:supported";
// Asked on the 3rd visit, then every 10th visit after, until they say they've chipped in.
const FIRST_ASK = 3;
const ASK_EVERY = 10;

/** Counts this browser session as one visit (reloads don't count) and says whether to ask. */
function shouldAsk() {
  try {
    if (localStorage.getItem(SUPPORTED)) return false;
    if (sessionStorage.getItem(VISITS)) return false;
    sessionStorage.setItem(VISITS, "1");
    const n = Number(localStorage.getItem(VISITS) || 0) + 1;
    localStorage.setItem(VISITS, String(n));
    return n >= FIRST_ASK && (n - FIRST_ASK) % ASK_EVERY === 0;
  } catch {
    return false;
  }
}

// Decided once per page load: StrictMode runs effects twice, and the visit
// count must only go up once.
const ASK_THIS_VISIT = shouldAsk();

/**
 * Whether this visit asks for support. Never on a timer: the ask waits for a
 * finished export (see ExportDialog), when the work is done and nothing is interrupted.
 */
export const askThisVisit = () => ASK_THIS_VISIT;

/** Says they've chipped in: no more asks in this browser. */
export function markSupported() {
  try {
    localStorage.setItem(SUPPORTED, String(Date.now()));
  } catch {}
}
