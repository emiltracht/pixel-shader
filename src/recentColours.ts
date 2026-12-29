/** Colours picked lately, newest first, remembered across zones and visits. */
const KEY = "pixel-shader:recent-colours";
const MOST = 8;

export function recentColours(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list.filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/.test(c)).slice(0, MOST) : [];
  } catch {
    return [];
  }
}

export function rememberColour(hex: string) {
  const c = hex.toLowerCase();
  try {
    localStorage.setItem(KEY, JSON.stringify([c, ...recentColours().filter((o) => o !== c)].slice(0, MOST)));
  } catch {}
}
