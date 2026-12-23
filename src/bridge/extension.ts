/**
 * Which Aseprite extension is on the other end. The built extension carries
 * its package.json version and sends it with the sprite; when it's older
 * than the one this app ships, the app asks for an update (a newer app may
 * send things an older extension can't write).
 */

/** Where the site serves the extension. */
export const EXTENSION_URL = "/pixel-shader.aseprite-extension";

/** Extensions before version reporting send nothing: they're this one. */
const UNREPORTED = "0.1.0";

const parts = (v: string) => v.split(".").map((p) => parseInt(p, 10) || 0);

/** a < b, comparing dotted version numbers part by part. */
function older(a: string, b: string) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

/**
 * The version the extension reported, when it's older than `current` (the
 * one this app ships), else null. A copy run from the repository ("dev") is
 * never out of date.
 */
export function outdatedExtension(reported: unknown, current: string): string | null {
  if (reported === "dev") return null;
  const have = typeof reported === "string" && /^\d+(\.\d+)*$/.test(reported) ? reported : UNREPORTED;
  return older(have, current) ? have : null;
}
