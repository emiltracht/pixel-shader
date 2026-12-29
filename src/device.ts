/**
 * Which devices get the editor: anything with a mouse or trackpad, and touch
 * tablets (one finger paints, two pan and pinch-zoom). Phones are touch only
 * and too small for the canvas and its panels even folded, so they get the
 * landing page, gallery and guide. index.html preloads one or the other by
 * the same query (vite.config.ts), so the two never disagree.
 */
export const EDITOR_DEVICE = "(any-pointer: fine), (min-device-width: 600px) and (min-device-height: 600px)";
/** The opposite. A browser too old to read it only misses the preload. */
export const PHONE_DEVICE = "not ((any-pointer: fine) or ((min-device-width: 600px) and (min-device-height: 600px)))";

const matches = (query: string, otherwise: boolean) => (typeof matchMedia === "undefined" ? otherwise : matchMedia(query).matches);

export const phoneOnly = !matches(EDITOR_DEVICE, true);

/** No mouse, trackpad or pen: phones and tablets. A tablet with a mouse attached reports a fine pointer. */
export const touchOnly = !matches("(any-pointer: fine)", true);
