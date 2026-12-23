// The labels the stats keep, shared by the app (src/stats.ts) and the worker,
// so both cut a referrer the same way and the worker knows every mode.

/** Every mode (BehaviourId in src/engine/types.ts); scripts/test-stats.ts fails when one is missing. */
export const MODES = ["leaves", "grass", "hanging", "wind", "breathe", "bob", "water", "clouds", "flicker", "fire", "smoke", "shimmer", "shine", "sparkle", "glow", "light", "relight", "wander", "emit", "lightning", "shadows", "caustics", "rays", "letters", "cycle", "boil", "particles", "falling", "rain", "snow", "drip", "stars", "wave", "stretch", "rotate", "lean", "pulse", "turn", "bounce", "dissolve"];

/** How long the app stayed open, in rough steps. */
export const SESSIONS = ["under-1m", "1-5m", "5-15m", "15-60m", "over-1h"] as const;
export const sessionBucket = (ms: number) => SESSIONS[[60e3, 300e3, 900e3, 3600e3].filter((t) => ms >= t).length];

const DOMAIN = /^(?=.{1,64}$)([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;

/**
 * The site a visit came from, as the stats keep it: its domain without
 * subdomains, which can name an account (name.itch.io → itch.io,
 * news.bbc.co.uk → bbc.co.uk); "" for none; "other" for an IP address or
 * anything else that isn't a domain name.
 */
export function fromSite(host: string) {
  if (!host) return "";
  const site = /(?:^|\.)([a-z0-9-]+\.(?:(?:co|com|org|net|ac|gov|edu)\.[a-z]{2}|[a-z][a-z0-9-]*))$/.exec(host.toLowerCase())?.[1] ?? host;
  return DOMAIN.test(site) ? site : "other";
}
