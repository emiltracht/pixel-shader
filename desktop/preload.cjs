// The editor's bridge to main.mjs (sandboxed: only electron's renderer modules).
// window.pixelShaderDesktop exists only in the desktop app; the header shows
// its update button (src/components/DesktopUpdate.tsx).
const { contextBridge, ipcRenderer, webUtils } = require("electron");

/** A call to the object finder's model (main.mjs, aiModel.mjs), failing with the model's own message. */
const model = (msg) =>
  ipcRenderer.invoke("ai", msg).catch((err) => {
    throw new Error(String(err?.message ?? err).replace(/^Error invoking remote method 'ai': (Error: )?/, ""));
  });

contextBridge.exposeInMainWorld("pixelShaderDesktop", {
  /** The object finder's model (src/aiSelect.ts): reads a layer once, then answers clicks on it. Not on Intel Macs: its runtime has no build for them. */
  ai: process.platform === "darwin" && process.arch === "x64" ? undefined : {
    encode: (key, w, h, rgb) => model({ type: "encode", key, w, h, rgb }),
    decode: (key, x, y) => model({ type: "decode", key, x, y }),
    release: () => ipcRenderer.send("ai-release"),
  },
  /** Calls back with { version, ready } or { version, download } once there's a newer version; returns an unsubscribe. */
  onUpdate(callback) {
    const listener = (_e, state) => callback(state);
    ipcRenderer.on("update", listener);
    ipcRenderer.send("update-state");
    return () => ipcRenderer.off("update", listener);
  },
  /** Restarts into the downloaded version, or (macOS) opens the download page. */
  update: () => ipcRenderer.send("update"),
  /** Calls back when Restart to update gave up ("busy": a window didn't answer, or edits kept coming) or the install failed ("install"); returns an unsubscribe. */
  onUpdateFailed(callback) {
    const listener = (_e, why) => callback(why);
    ipcRenderer.on("update-failed", listener);
    return () => ipcRenderer.off("update-failed", listener);
  },
  /** Calls back with the recent files ({ path, name, folder }, most recent first) now and on every change; returns an unsubscribe. */
  onRecent(callback) {
    const listener = (_e, list) => callback(list);
    ipcRenderer.on("recent", listener);
    ipcRenderer.send("recent");
    return () => ipcRenderer.off("recent", listener);
  },
  /** A file the editor opened: on the list if it came from disk (not pasted). */
  remember(file) {
    let path = "";
    try {
      path = webUtils.getPathForFile(file);
    } catch {} // not a File
    if (path) ipcRenderer.send("recent-add", path);
  },
  forget: (path) => ipcRenderer.send("recent-remove", path),
  /** A recent file's name and bytes, or null if it isn't there any more. */
  openRecent: (path) => ipcRenderer.invoke("recent-open", path),
  /** Asked when the window closes (main.mjs): resolves true once it may close. Without one it closes at once. */
  onClose(fn) {
    close = fn;
    return () => close === fn && (close = null);
  },
  /** The Aseprite extension: { shipped, installed, keep } (versions; `installed` null when there's none it can update; `keep`: whether the app updates it). */
  extension: () => ipcRenderer.invoke("extension"),
  keepExtension: (keep) => ipcRenderer.invoke("extension-keep", keep),
  /** Updates it now, or opens it in Aseprite to install: "updated", "current", "opened" or "failed". */
  updateExtension: () => ipcRenderer.invoke("extension-update"),
  /** Calls back with "updated" or "failed" once the app updated it by itself (or tried); returns an unsubscribe. */
  onExtension(callback) {
    const ask = async () => {
      const what = await ipcRenderer.invoke("extension-news");
      if (what) callback(what);
    };
    ipcRenderer.on("extension-news", ask);
    ask();
    return () => ipcRenderer.off("extension-news", ask);
  },
  askSave: (name, aseprite) => ipcRenderer.invoke("ask-save", name, aseprite),
  saveFile: (path, name, bytes) => ipcRenderer.invoke("save-file", path, name, bytes),
  /** The menu bar's state for this window: main.mjs builds the menu bar from it on macOS. */
  setMenu: (state) => ipcRenderer.send("menu-state", state),
  /** Calls back with each menu bar item clicked in this window; returns an unsubscribe. */
  onMenu(callback) {
    const listener = (_e, id, file) => callback(id, file);
    ipcRenderer.on("menu", listener);
    return () => ipcRenderer.off("menu", listener);
  },
  /** The editor's autosave flush, which main.mjs runs in every window before restarting into an update. */
  onFlush(fn) {
    flush = fn;
    return () => flush === fn && (flush = null);
  },
  /** The editor calls it on every edit: one during or after a flush means main.mjs flushes again before installing. */
  edited() {
    if (!last || last.edited) return;
    last.edited = true;
    if (last.answered) ipcRenderer.send("edited", last.id);
  },
});

let close = null;
ipcRenderer.on("close", async (_e, id, shared) => {
  const ok = await Promise.resolve(close ? close(shared) : true).catch((err) => {
    console.warn("Closing:", err);
    return true; // one that broke mustn't keep the window open: autosave still has what it didn't let go of
  });
  ipcRenderer.send("close-answer", id, ok === true);
});

// macOS: the window's buttons sit in the header (main.mjs), which leaves room for them until it goes full screen.
if (process.platform === "darwin") {
  const mark = (full) => (document.documentElement.dataset.titlebar = full ? "full" : "inset");
  window.addEventListener("DOMContentLoaded", () => mark(false));
  ipcRenderer.on("fullscreen", (_e, full) => mark(full));
}

let flush = null;
/** The latest flush main.mjs asked for (by id): whether it answered, and whether an edit came since it began. */
let last = null;
ipcRenderer.on("flush", async (_e, id) => {
  const f = (last = { id, answered: false, edited: false });
  const ok = await Promise.resolve(flush?.()).then(() => true, () => false);
  f.answered = true;
  ipcRenderer.send("flushed", id, ok, !f.edited);
});
