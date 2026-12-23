import { useBridge } from "./bridge/session";
import { bindings, usePrefs, type ActionId } from "./shortcuts";
import { unsaved, useSaved } from "./saved";
import { useStore } from "./store";

/** The actions in the desktop app's menu bar whose keys it shows. */
const SHOWN: ActionId[] = [
  "tab.new", "open", "save", "export", "tab.close", "undo", "redo", "deselect", "zone.add", "zone.solo", "zone.delete", "layer.group",
  "zoom.in", "zoom.out", "fit", "view.panels", "view.masks", "view.pieces", "play", "frame.prev", "frame.next", "help", "settings",
];

/** What this window's menu bar shows (desktop/main.mjs builds it): what applies now, and the keys to show. */
export type MenuState = {
  doc: boolean;
  undo: boolean;
  redo: boolean;
  masks: boolean;
  pieces: boolean;
  panels: boolean;
  playing: boolean;
  /** The open tab came from Aseprite and can be written back. */
  aseprite: boolean;
  /** A tab has edits that aren't saved: macOS marks the window's close button. */
  edited: boolean;
  /**
   * Each action's first binding with ⌘ (Ctrl elsewhere), as an Electron accelerator. Keys without
   * one aren't shown: a menu's plain-key shortcut would also fire while typing in a text field.
   */
  keys: Partial<Record<ActionId, string>>;
  /** This window's tabs: one another window has open too isn't asked about or let go of when this one closes. */
  tabs: string[];
};

/** Each shown action's first binding with Mod, as an accelerator ("Mod+Shift+Z" is "CmdOrCtrl+Shift+Z"). */
function menuKeys() {
  const keys: MenuState["keys"] = {};
  for (const id of SHOWN) {
    const k = bindings(id).find((x) => x.startsWith("Mod+"))?.slice(4);
    if (k) keys[id] = `CmdOrCtrl+${k.endsWith("+") ? `${k.slice(0, -1)}Plus` : k.replace(/(^|\+)Arrow(?=(Left|Right|Up|Down)$)/, "$1")}`;
  }
  return keys;
}

function menuState(keys: MenuState["keys"]): MenuState {
  const s = useStore.getState();
  const b = useBridge.getState();
  return {
    doc: !!s.image,
    undo: s.past.length > 0,
    redo: s.future.length > 0,
    masks: s.showMasks,
    pieces: s.showPieces,
    panels: !s.panelsHidden,
    playing: s.playing,
    aseprite: !!s.image && b.tabId === s.activeTab && b.status === "connected",
    edited: s.tabs.some((t) => unsaved(t.id)),
    keys,
    tabs: s.tabs.map((t) => t.id),
  };
}

/** Keeps the desktop app's menu bar in step with this window. Returns a stop. */
export function syncMenu(send: (state: MenuState) => void) {
  let last = "";
  let keys = menuKeys();
  // Every store change (each frame while it plays): cheap, and sent only when the menu changes.
  const update = () => {
    const state = menuState(keys);
    const json = JSON.stringify(state);
    if (json === last) return;
    last = json;
    send(state);
  };
  update();
  const stops = [useStore.subscribe(update), useBridge.subscribe(update), usePrefs.subscribe(() => ((keys = menuKeys()), update())), useSaved.subscribe(update)];
  return () => stops.forEach((stop) => stop());
}
