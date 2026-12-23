// Anonymous usage counts (stats/README.md): an event name and a short label
// such as a mode or export kind. Never the art, file names, or anything that
// tells visitors apart. Browsers asking not to be tracked send nothing.
import { fromSite, sessionBucket } from "../stats/src/labels";

// `?.`: the test scripts bundle this outside Vite, where import.meta.env is undefined.
const STATS: string = (import.meta.env?.VITE_STATS_URL ?? "").replace(/\/+$/, "");

export function count(e: "visit" | "mode" | "export" | "open" | "aseprite" | "artwork" | "extension" | "session", v = "") {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (!STATS || nav.globalPrivacyControl || nav.doNotTrack === "1") return;
  try {
    nav.sendBeacon(`${STATS}/e`, JSON.stringify({ e, v }));
  } catch {
    // Counting never gets in the way.
  }
}

/** Where a visitor came from, cut to its site before it leaves the browser: "" when typed in or from this site. */
export function referrer() {
  try {
    const site = fromSite(new URL(document.referrer).hostname);
    return site === fromSite(location.hostname) ? "" : site;
  } catch {
    return "";
  }
}

/** Counts this visit, and how long the app stays open. */
export function startCounting() {
  count("visit", referrer());
  // Once, as the page goes away: how long it was open, in rough steps.
  addEventListener("pagehide", () => count("session", sessionBucket(performance.now())), { once: true });
}
