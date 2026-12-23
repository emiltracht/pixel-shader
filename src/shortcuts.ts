import { create } from "zustand";

/**
 * Every remappable keyboard shortcut, with defaults taken from Aseprite where
 * it has the same command (B pencil, M rectangle, Q lasso, W wand, Enter
 * play, Space held to pan…). A binding is written "Mod+Shift+Z": Mod is ⌘ on
 * a Mac and Ctrl elsewhere, letters and digits go by key position so macOS
 * Option characters don't get in the way.
 */
export type ActionId =
  | "tool.view" | "tool.brush" | "tool.eraser" | "tool.wand" | "tool.rect" | "tool.lasso" | "tool.pieces" | "tool.hand" | "tool.picker"
  | "pan.hold" | "brush.smaller" | "brush.bigger"
  | "play" | "frame.prev" | "frame.next" | "compare.hold" | "fit" | "zoom.in" | "zoom.out"
  | "view.panels" | "zone.add" | "zone.solo" | "view.masks" | "view.pieces" | "zone.delete" | "deselect"
  | "layer.group"
  | "tab.new" | "tab.close"
  | "undo" | "redo" | "open" | "save" | "export" | "help" | "settings";

export type Action = { id: ActionId; label: string; keys: string[]; /** Acts while held, ends on release. */ hold?: boolean };

export const ACTION_GROUPS: [string, Action[]][] = [
  ["Tools", [
    { id: "tool.view", label: "Select / preview", keys: ["V"] },
    { id: "tool.brush", label: "Paint zone", keys: ["B"] },
    { id: "tool.eraser", label: "Erase", keys: ["E"] },
    { id: "tool.wand", label: "Magic wand", keys: ["W"] },
    { id: "tool.rect", label: "Rectangle", keys: ["M"] },
    { id: "tool.lasso", label: "Lasso", keys: ["Q"] },
    { id: "tool.pieces", label: "Mark pieces", keys: ["K"] },
    { id: "tool.hand", label: "Pan", keys: ["H"] },
    { id: "tool.picker", label: "Eyedropper", keys: ["I"] },
    { id: "pan.hold", label: "Hold to pan", keys: ["Space"], hold: true },
    { id: "brush.smaller", label: "Smaller brush", keys: ["["] },
    { id: "brush.bigger", label: "Bigger brush", keys: ["]"] },
  ]],
  ["Playback", [
    { id: "play", label: "Play / pause", keys: ["Enter"] },
    { id: "frame.prev", label: "Previous frame", keys: [","] },
    { id: "frame.next", label: "Next frame", keys: ["."] },
    { id: "compare.hold", label: "Hold: compare with original", keys: ["\\"], hold: true },
    { id: "fit", label: "Fit to screen", keys: ["F"] },
    { id: "view.panels", label: "Hide or show panels", keys: ["Shift+F"] },
    { id: "zoom.in", label: "Zoom in", keys: ["+", "="] },
    { id: "zoom.out", label: "Zoom out", keys: ["-"] },
  ]],
  ["Zones", [
    { id: "zone.add", label: "Add zone", keys: ["N"] },
    { id: "zone.solo", label: "Solo selected", keys: ["S"] },
    { id: "view.masks", label: "Show masks", keys: ["O"] },
    { id: "view.pieces", label: "Show pieces", keys: ["P"] },
    { id: "zone.delete", label: "Delete zone", keys: ["Delete", "Backspace"] },
    { id: "deselect", label: "Deselect", keys: ["Escape", "Mod+D"] },
  ]],
  ["Layers", [
    { id: "layer.group", label: "Group selected layers", keys: ["Mod+G"] },
  ]],
  ["Tabs", [
    { id: "tab.new", label: "New tab", keys: ["Alt+N"] },
    { id: "tab.close", label: "Close tab", keys: ["Alt+W"] },
  ]],
  ["File", [
    { id: "undo", label: "Undo", keys: ["Mod+Z"] },
    { id: "redo", label: "Redo", keys: ["Mod+Shift+Z", "Mod+Y"] },
    { id: "open", label: "Open", keys: ["Mod+O"] },
    { id: "save", label: "Save project", keys: ["Mod+S"] },
    { id: "export", label: "Export", keys: ["Mod+E"] },
    { id: "help", label: "Shortcut list", keys: ["?"] },
    { id: "settings", label: "Settings", keys: ["Mod+K"] },
  ]],
];

export const ACTIONS: Action[] = ACTION_GROUPS.flatMap(([, a]) => a);

/**
 * The two columns of the shortcut lists. Each stacks its groups on its own, so
 * a short group doesn't leave a gap beside a long one.
 */
const COLUMNS = [["Tools", "Zones"], ["Playback", "Layers", "Tabs", "File"]];

export function inColumns<T extends [string, unknown]>(groups: T[]): T[][] {
  return COLUMNS.map((names) => names.flatMap((n) => groups.filter(([g]) => g === n)));
}
const DEFAULTS = Object.fromEntries(ACTIONS.map((a) => [a.id, a.keys])) as Record<ActionId, string[]>;

/** Shortcuts that can't be remapped, shown alongside the others. */
export const FIXED: Record<string, [string, string][]> = {
  Tools: [["Ctrl  Scroll", "Brush size"], ["Alt", "Erase while painting"]],
  Zones: [["1–9", "Select zone"]],
  Layers: [["Mod  Click", "Select more layers"], ["Shift  Click", "Select a run of layers"]],
  Tabs: [["Alt  1–9", "Switch tab"]],
  File: [["Mod  V", "Paste image"], ["Mod  Shift  V", "Paste as new layer"]],
};

const STORAGE = "pixel-shader:prefs";

type Prefs = {
  /** Only the actions changed from their defaults. */
  custom: Partial<Record<ActionId, string[]>>;
  /**
   * Tint the zones, like brush strokes (the default). Off, they're drawn as
   * outlines, the selected one with marching ants like Aseprite.
   */
  fillZones: boolean;
} & View;

/** How the editor looks and handles, from Settings. */
export type View = {
  /** What shows through transparent pixels of the art. */
  backdrop: "checker" | "dark" | "light";
  /** A one-pixel grid over the art from 8× zoom up. */
  pixelGrid: boolean;
  /** The faint drifting stars behind the art. */
  starDust: boolean;
  /** Marching ants around the selected zone with the select tool (painting keeps its own marks). */
  selectionAnts: boolean;
  /** Hover tooltips on buttons (labels for screen readers stay). */
  tooltips: boolean;
  /** What a mouse wheel does on the canvas. Trackpads always pan, and pinch zooms. */
  wheel: "zoom" | "pan";
  /** Which side of the canvas the inspector sits on. */
  panelSide: "right" | "left";
  /** Where the tools sit on the canvas: down its left or right edge (Aseprite: right), or in a row across the top centre. */
  toolsSide: "left" | "right" | "centre";
  /**
   * Moving zones painted over each other: off (the default), each keeps its
   * pixels and their motions add up, the lower one carrying the higher. On,
   * as before: painting takes the pixels, and a zone is stacked on another
   * to ride it.
   */
  stacking: boolean;
};
export const VIEW_DEFAULTS: View = {
  backdrop: "checker", pixelGrid: false, starDust: false, selectionAnts: true, tooltips: true, wheel: "zoom",
  panelSide: "right", toolsSide: "left", stacking: false,
};

function load(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(STORAGE) || "{}");
    const view = Object.fromEntries(Object.entries(VIEW_DEFAULTS).map(([k, v]) => [k, typeof p[k] === typeof v ? p[k] : v])) as View;
    return { custom: p.custom ?? {}, fillZones: p.fillZones ?? true, ...view };
  } catch {
    return { custom: {}, fillZones: true, ...VIEW_DEFAULTS };
  }
}

type PrefsState = Prefs & {
  bind: (id: ActionId, key: string) => void;
  reset: (id?: ActionId) => void;
  setFillZones: (v: boolean) => void;
  setView: <K extends keyof View>(key: K, value: View[K]) => void;
};

export const usePrefs = create<PrefsState>((set, get) => {
  const save = () => {
    const { custom, fillZones } = get();
    const view = Object.fromEntries(Object.keys(VIEW_DEFAULTS).map((k) => [k, get()[k as keyof View]]));
    try {
      localStorage.setItem(STORAGE, JSON.stringify({ custom, fillZones, ...view }));
    } catch {
      // Private window or blocked storage: the settings last until reload.
    }
  };
  return {
    ...load(),
    // A key goes to one action only: binding it takes it from wherever it was.
    bind: (id, key) => {
      const custom = { ...get().custom };
      for (const a of ACTIONS) {
        const keys = keysOf(a.id, custom);
        if (a.id !== id && keys.includes(key)) custom[a.id] = keys.filter((k) => k !== key);
      }
      custom[id] = [key];
      for (const a of ACTIONS) if (sameKeys(custom[a.id], DEFAULTS[a.id])) delete custom[a.id];
      set({ custom });
      save();
    },
    reset: (id) => {
      if (!id) set({ custom: {} });
      else {
        const custom = { ...get().custom };
        delete custom[id];
        // Take the restored keys back from any action that was given them.
        for (const k of DEFAULTS[id]) {
          for (const a of ACTIONS) {
            if (a.id === id) continue;
            const keys = keysOf(a.id, custom);
            if (keys.includes(k)) custom[a.id] = keys.filter((x) => x !== k);
          }
        }
        set({ custom });
      }
      save();
    },
    setFillZones: (fillZones) => {
      set({ fillZones });
      save();
    },
    setView: (key, value) => {
      set({ [key]: value } as Partial<View>);
      save();
    },
  };
});

function sameKeys(a: string[] | undefined, b: string[]) {
  return !!a && a.length === b.length && a.every((k, i) => k === b[i]);
}

function keysOf(id: ActionId, custom: Prefs["custom"]) {
  return custom[id] ?? DEFAULTS[id];
}

export function isCustom(id: ActionId, custom: Prefs["custom"]) {
  return !!custom[id];
}

/** The keys bound to an action right now. */
export function bindings(id: ActionId) {
  return keysOf(id, usePrefs.getState().custom);
}

export function useBindings(id: ActionId) {
  return usePrefs((s) => keysOf(id, s.custom));
}

/** The first key bound to an action, as a tooltip label ("⌘⇧Z"), or undefined when unbound. */
export function useKeyLabel(id?: ActionId) {
  return usePrefs((s) => {
    const k = id && keysOf(id, s.custom)[0];
    return k ? keyLabel(k) : undefined;
  });
}

/** The key part of an event, without modifiers ("Z", "Space", "["), or null for a lone modifier. */
export function baseKey(e: KeyboardEvent) {
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
  if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead", "Unidentified"].includes(e.key)) return null;
  if (e.key === " ") return "Space";
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

/** The binding an event would match, e.g. "Mod+Shift+Z". */
export function eventBinding(e: KeyboardEvent) {
  const key = baseKey(e);
  if (!key) return null;
  // "?" and "+" are typed with Shift; the character already says so.
  const symbol = key.length === 1 && !/[A-Z0-9]/.test(key);
  return [e.metaKey || e.ctrlKey ? "Mod" : "", e.altKey ? "Alt" : "", e.shiftKey && !symbol ? "Shift" : "", key].filter(Boolean).join("+");
}

/** Which action an event triggers, if any. */
export function actionFor(e: KeyboardEvent): Action | null {
  const b = eventBinding(e);
  if (!b) return null;
  const { custom } = usePrefs.getState();
  return ACTIONS.find((a) => keysOf(a.id, custom).includes(b)) ?? null;
}

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const NAMES: Record<string, string> = {
  Mod: isMac ? "⌘" : "Ctrl",
  Shift: isMac ? "⇧" : "Shift",
  Alt: isMac ? "⌥" : "Alt",
  Escape: "Esc",
  Delete: "Del",
  Backspace: "⌫",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  "-": "−",
};

/** A binding as the keycaps to draw, e.g. ["⌘", "⇧", "Z"]. */
export function keyParts(binding: string) {
  // Split on the "+" between parts, keeping a "+" key itself.
  const parts = binding === "+" ? ["+"] : binding.endsWith("++") ? [...binding.slice(0, -2).split("+"), "+"] : binding.split("+");
  return parts.map((p) => NAMES[p] ?? p);
}

/** A binding as one short label for tooltips: "⌘⇧Z" on a Mac, "Ctrl+Shift+Z" elsewhere. */
export function keyLabel(binding: string) {
  const parts = keyParts(binding);
  return isMac ? parts.join("") : parts.join("+");
}
