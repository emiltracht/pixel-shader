import { create } from "zustand";

/**
 * Themes, the way VS Code and T3 Code share them: a small JSON file with a
 * name and colours for the app's tokens. Anything a theme leaves out keeps
 * the default, so a theme can change just the accent.
 *
 *   {
 *     "name": "Ember",
 *     "colors": { "accent": "#ff9f43", "void": "#0c0907" }
 *   }
 *
 * The tokens are the CSS colours every component draws with (styles.css,
 * @theme): setting `--color-<token>` on the document restyles the editor and
 * the landing page at once.
 */
export const TOKENS = [
  "void", "surface", "panel", "elevated", "raised", "edge", "edge-strong",
  "fg", "soft", "muted", "faint", "accent", "accent-dim", "accent-ink", "warn", "fx", "preset", "danger",
] as const;
export type Token = (typeof TOKENS)[number];

export interface Theme {
  name: string;
  /** Only dark themes for now: the canvas checkerboard and the art's surroundings assume a dark room. */
  type?: "dark";
  colors: Partial<Record<Token, string>>;
}

export const DEFAULT_THEME: Theme = {
  name: "Pixel Shader",
  type: "dark",
  colors: {
    void: "#090b0c", surface: "#0e1112", panel: "#141a1a", elevated: "#1b2422", raised: "#222d2a",
    edge: "#26322f", "edge-strong": "#56665f", fg: "#e6e9e8", soft: "#b9c4c1", muted: "#8c9d98", faint: "#7f908a",
    accent: "#0fe69e", "accent-dim": "#0aa874", "accent-ink": "#052419", warn: "#ffb547", fx: "#b48cff", preset: "#6aa8ff", danger: "#ff6b6b",
  },
};

export const BUILT_IN: Theme[] = [
  DEFAULT_THEME,
  {
    name: "Midnight",
    type: "dark",
    colors: {
      void: "#080a10", surface: "#0c0f17", panel: "#121726", elevated: "#182036", raised: "#1f2942",
      edge: "#222b40", "edge-strong": "#4d5a7a", fg: "#e4e8f2", soft: "#b6bfd4", muted: "#8a95b0", faint: "#7c87a3",
      accent: "#6aa8ff", "accent-dim": "#3f7fd8", "accent-ink": "#061330", fx: "#d38cff", preset: "#ffd166",
    },
  },
  {
    name: "Ember",
    type: "dark",
    colors: {
      void: "#0c0907", surface: "#110d0a", panel: "#19130f", elevated: "#221a14", raised: "#2b211a",
      edge: "#33281f", "edge-strong": "#6b5848", fg: "#f0e8e2", soft: "#cfc0b4", muted: "#a49283", faint: "#958475",
      accent: "#ff9f43", "accent-dim": "#d77a22", "accent-ink": "#2b1503", fx: "#ff7ab6",
    },
  },
  {
    name: "Graphite",
    type: "dark",
    colors: {
      void: "#0a0a0a", surface: "#0f0f0f", panel: "#161616", elevated: "#1e1e1e", raised: "#262626",
      edge: "#2a2a2a", "edge-strong": "#5c5c5c", fg: "#ececec", soft: "#c2c2c2", muted: "#969696", faint: "#888888",
      accent: "#f2f2f2", "accent-dim": "#bdbdbd", "accent-ink": "#111111", fx: "#c9a7ff",
    },
  },
];

const KEY = "pixel-shader:theme";
const CUSTOM_KEY = "pixel-shader:themes";

const read = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** A theme from a file or the clipboard, checked: a name, and colours that are colours. */
export function parseTheme(text: string): Theme {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("That isn't JSON");
  }
  const t = raw as Partial<Theme>;
  if (!t || typeof t !== "object" || typeof t.name !== "string" || !t.name.trim()) throw new Error("A theme needs a \"name\"");
  if (!t.colors || typeof t.colors !== "object") throw new Error("A theme needs \"colors\"");
  const colors: Theme["colors"] = {};
  for (const [k, v] of Object.entries(t.colors)) {
    if (!(TOKENS as readonly string[]).includes(k)) throw new Error(`"${k}" isn't a colour Pixel Shader has. It has: ${TOKENS.join(", ")}`);
    // Hex only: the editor mixes these with transparency by appending alpha digits.
    if (typeof v !== "string" || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`"${k}": ${JSON.stringify(v)} isn't a colour like #0fe69e`);
    colors[k as Token] = v;
  }
  return { name: t.name.trim().slice(0, 40), type: "dark", colors };
}

/** The theme as a file to share: every token written out, so it's easy to edit. */
export function themeJson(t: Theme) {
  return JSON.stringify({ name: t.name, type: "dark", colors: { ...DEFAULT_THEME.colors, ...t.colors } }, null, 2);
}

export function applyTheme(t: Theme) {
  const root = document.documentElement;
  for (const k of TOKENS) {
    const v = t.colors[k];
    if (v && t !== DEFAULT_THEME) root.style.setProperty(`--color-${k}`, v);
    else root.style.removeProperty(`--color-${k}`);
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t.colors.void ?? DEFAULT_THEME.colors.void!);
}

export const useTheme = create<{ current: Theme; custom: Theme[] }>(() => ({
  current: read<Theme>(KEY, DEFAULT_THEME),
  custom: read<Theme[]>(CUSTOM_KEY, []),
}));

export function setTheme(t: Theme) {
  useTheme.setState({ current: t });
  applyTheme(t);
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
  } catch {}
}

/** Adds (or replaces, by name) a custom theme and switches to it. */
export function addTheme(t: Theme) {
  const custom = [...useTheme.getState().custom.filter((o) => o.name !== t.name), t];
  useTheme.setState({ custom });
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
  } catch {}
  setTheme(t);
}

export function removeTheme(name: string) {
  const custom = useTheme.getState().custom.filter((o) => o.name !== name);
  useTheme.setState({ custom });
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
  } catch {}
  if (useTheme.getState().current.name === name) setTheme(DEFAULT_THEME);
}

/**
 * The UI font: the pixel one, or a smooth one that's easier to read for some
 * people (dyslexia, long sessions). Set on <html> as data-font; styles.css
 * swaps the faces and sizes.
 */
export type UiFont = "pixel" | "smooth";
const FONT_KEY = "pixel-shader:font";
export const useFont = create<{ font: UiFont }>(() => ({ font: read<UiFont>(FONT_KEY, "pixel") === "smooth" ? "smooth" : "pixel" }));

function applyFont(font: UiFont) {
  if (font === "smooth") document.documentElement.dataset.font = "smooth";
  else delete document.documentElement.dataset.font;
}

export function setFont(font: UiFont) {
  useFont.setState({ font });
  applyFont(font);
  try {
    localStorage.setItem(FONT_KEY, JSON.stringify(font));
  } catch {}
}

/** Before the first paint, so a themed page never flashes the default. */
export function startTheme() {
  applyTheme(useTheme.getState().current);
  applyFont(useFont.getState().font);
}

/** What kind of mode a zone is, for its colour and tag: it moves pixels, draws over them, or came from a preset. */
export type ModeKind = "move" | "fx" | "preset";
const KIND_TOKEN: Record<ModeKind, Token> = { move: "accent", fx: "fx", preset: "preset" };
/** The kind's colour in the current theme, as #rrggbb. */
export function kindHex(kind: ModeKind) {
  return useTheme.getState().current.colors[KIND_TOKEN[kind]] ?? DEFAULT_THEME.colors[KIND_TOKEN[kind]]!;
}
