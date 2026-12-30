// The desktop app: the web app, built into ./web (build.mjs), served from
// app://pixel-shader/, and the Aseprite relay on this computer (relay.mjs).
// Nothing in it needs the internet; a packaged build checks for updates.
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell, utilityProcess } from "electron";
import updater from "electron-updater";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { replaceAppImage, stagedFor } from "./appimage.mjs";
import { asepriteFolder, installedExtension, keepSetting, shippedExtension, updateExtension } from "./extension.mjs";
import { recentFiles } from "./recent.mjs";
import { PORT, startRelay } from "./relay.mjs";
import { offerOnMac } from "./updates.mjs";

const ORIGIN = "app://pixel-shader";
const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "web");
/** The object finder's model files (models.mjs). */
const MODELS = app.isPackaged ? join(process.resourcesPath, "models") : join(HERE, "models");
const RELEASES = "https://github.com/emiltracht/pixel-shader/releases/latest";
/**
 * The installed AppImage, when running from one. The app swaps updates in itself (appimage.mjs):
 * electron-updater deletes the AppImage before it moves the download in, so a failed move leaves no app.
 */
const APPIMAGE = process.env.APPIMAGE;
/** The app reads images from the clipboard (Layers), copies exports to it, and goes fullscreen. */
const PERMITTED = new Set(["clipboard-read", "clipboard-sanitized-write", "fullscreen"]);
/**
 * Where the extension finds the key to seal its handoff with (link.lua reads
 * the same path): Electron's userData for "Pixel Shader", spelled out so a
 * dev run (electron .) or a test profile (--user-data-dir) writes it there too.
 */
const TOKEN_FILE = join(app.getPath("appData"), "Pixel Shader", "aseprite-link");
/** Where the extension starts the app from when it isn't running: the .app on macOS, the AppImage or .exe elsewhere. */
const LAUNCH_FILE = join(app.getPath("appData"), "Pixel Shader", "aseprite-app");

/** Aseprite's folder, for updating the extension in it. Packaged only: a dev run leaves the person's own alone. */
export const aseprite = { folder: app.isPackaged ? asepriteFolder(app.getPath("appData")) : null };

const ours = (url) => url === ORIGIN || url.startsWith(`${ORIGIN}/`);
/** The editor itself, rather than one of the app's other pages (guide, legal pages). */
const editorRoot = (url) => ours(url) && /^app:\/\/pixel-shader\/(index\.html)?([?#]|$)/.test(url);
/** Links to websites open in the browser. */
const openOutside = (url) =>
  /^(https?|mailto):/i.test(url) && shell.openExternal(url).catch((err) => console.warn("Opening a link:", err));

// A real origin (module workers, fetch, storage that lasts), unlike file://.
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

/** Editor windows, each with the Aseprite session it's linked to (null: none yet). */
const editors = new Map();
/** Every link the extension handed over, by session id, most recent last. */
const links = new Map();
/** The relay on this computer, once it listens. */
let relay = null;

export function openEditor(link, show = true) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: "Pixel Shader",
    icon: join(HERE, "icons/linux/512x512.png"),
    backgroundColor: "#090b0c",
    // macOS: no title bar; the window's buttons sit in the editor's 48px header, left of the logo.
    ...(process.platform === "darwin" && { titleBarStyle: "hidden", trafficLightPosition: { x: 20, y: 17 } }),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(HERE, "preload.cjs") },
  });
  editors.set(win, link ? link.slice(0, 32) : null);
  win.on("closed", () => {
    editors.delete(win);
    menus.delete(win);
    setMenu();
  });
  win.on("close", (e) => onClose(win, e));
  const fullscreen = () => win.webContents.send("fullscreen", win.isFullScreen());
  win.on("enter-full-screen", fullscreen);
  win.on("leave-full-screen", fullscreen);
  win.webContents.on("did-finish-load", fullscreen);
  win.webContents.once("did-finish-load", () => loaded.add(win.webContents));
  // Chromium makes Ctrl+Shift+V paste-and-match-style, which drops the image: paste it as a layer as macOS's menu does.
  if (process.platform !== "darwin") win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown" || !input.control || !input.shift || input.alt || input.meta || input.key.toLowerCase() !== "v") return;
    e.preventDefault();
    pasteAsLayer(win.webContents).catch((err) => console.warn("Paste as layer:", err));
  });
  // A session Aseprite hands over quietly (the app restarted while it stayed open) doesn't take the focus.
  win.once("ready-to-show", () => (show ? bringForward(win) : win.showInactive()));
  win.loadURL(`${ORIGIN}/${link ? `#aseprite=${link}` : ""}`);
  return win;
}

function bringForward(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (process.platform === "darwin") app.focus({ steal: true });
}

/** The window last handed a link, or any editor; a new one when none is open. */
function showEditor() {
  const recent = [...links.keys()].reverse().map((sid) => windowOf(sid)).find(Boolean);
  const win = recent ?? editors.keys().next().value;
  if (win) bringForward(win);
  else openEditor(null);
}

const windowOf = (sid) => [...editors].find(([, s]) => s === sid)?.[0];

/**
 * The extension handed over its session (relay.mjs checked it). Its sprite opens in a tab of the
 * window that's open, which leaves the session it had (its tab stays); a window only opens when
 * there's none. The app's hashchange handler takes the link, and the same link again keeps its
 * connection.
 */
async function onOpen(link, show) {
  const sid = link.slice(0, 32);
  const seen = links.has(sid);
  links.delete(sid);
  links.set(sid, link);
  let win = windowOf(sid);
  if (!win) {
    // Its window was closed, or went on to another session: only Show app in Aseprite brings it back.
    if (seen && !show) return;
    win = windowOf(null) ?? editors.keys().next().value;
    if (!win) return void openEditor(link, show);
    // A quiet handoff doesn't take the window from a session Aseprite still has open.
    if (!show && relay?.hasAseprite(editors.get(win))) return;
    editors.set(win, sid);
  }
  if (show) bringForward(win);
  const contents = win.webContents;
  const crashed = contents.isCrashed();
  if (crashed) contents.reload();
  // Setting the hash (below) counts as loading for a moment too, for a link that comes right after
  // another: that one stops, but never finishes a load.
  if (crashed || contents.isLoading()) await new Promise((res) => contents.once(crashed ? "did-finish-load" : "did-stop-loading", res).once("destroyed", res));
  if (contents.isDestroyed()) return; // closed while it loaded
  // Asked for in Aseprite (show): its tab comes to the front too.
  await contents.executeJavaScript(`location.hash = ${JSON.stringify(`aseprite=${link}${show ? "&show=1" : ""}`)}`);
}

/** Windows that may close now (their editor said so), and the question each is being asked. */
const mayClose = new WeakSet();
const asking = new Map();
/** Restarting into an update: it keeps every tab (autosave brings them back). */
let updating = false;
/** Quitting: the windows close one at a time, so each knows which tabs the others still hold. */
let quitting = null;
let closes = 0;

/**
 * Whether a window may close, the way documents close in an art app: its editor asks about each
 * tab with unsaved edits (Save, Cancel, Don't Save), then lets go of its tabs, so they don't open
 * again next time. One with no editor loaded (or crashed) just closes.
 */
function askClose(win) {
  if (!live(win)) return Promise.resolve(true);
  if (!asking.has(win)) asking.set(win, new Promise((res) => {
    const contents = win.webContents;
    const id = ++closes;
    const answer = (ev, of, ok) => ev.sender === contents && of === id && done(ok === true);
    const gone = () => done(true);
    const done = (ok) => {
      ipcMain.off("close-answer", answer);
      contents.off("destroyed", gone);
      contents.off("render-process-gone", gone);
      asking.delete(win);
      res(ok);
    };
    ipcMain.on("close-answer", answer);
    contents.once("destroyed", gone);
    contents.once("render-process-gone", gone);
    // Tabs another window has open too: they stay, with it.
    const shared = [...menus].flatMap(([w, st]) => (w !== win && editors.has(w) && Array.isArray(st.tabs) ? st.tabs : []));
    contents.send("close", id, shared);
  }));
  return asking.get(win);
}

/** Closes a window that its editor allowed to, once it's gone. */
function closeNow(win) {
  mayClose.add(win);
  const closed = new Promise((res) => win.once("closed", res));
  win.close();
  return closed;
}

function onClose(win, e) {
  if (updating || mayClose.has(win) || !live(win)) return;
  e.preventDefault();
  if (!quitting) askClose(win).then((ok) => ok && !win.isDestroyed() && closeNow(win));
}

/** Quitting asks each editor window in turn; Cancel in one stops it, and the rest stay open. */
function onQuit(e) {
  if (updating) return;
  if (quitting) return e.preventDefault();
  const ask = [...editors.keys()].filter((win) => live(win) && !mayClose.has(win));
  if (!ask.length) return;
  e.preventDefault();
  quitting = (async () => {
    for (const win of ask) {
      if (win.isDestroyed()) continue;
      if (!(await askClose(win))) return false;
      if (!win.isDestroyed()) await closeNow(win);
    }
    return true;
  })().then((ok) => {
    quitting = null;
    if (ok) app.quit();
  });
}

/** Each editor window's menu bar state (src/menu.ts). */
const menus = new Map();

/**
 * macOS: the menu bar, for the focused editor. Keys it shows still reach the editor first (it
 * handles them and the item doesn't fire); a click sends the item to the editor. Elsewhere there's
 * no menu: Electron's default takes keys the editor uses (Alt, Alt+W, Ctrl+W).
 */
function setMenu() {
  if (process.platform !== "darwin") return Menu.setApplicationMenu(null);
  const focused = BrowserWindow.getFocusedWindow();
  const win = editors.has(focused) ? focused : null;
  const st = (win && menus.get(win)) ?? { keys: {} };
  // From no window (macOS keeps running) or the guide's, New Tab and Open… bring an editor forward.
  const send = (id) => (_item, w) => (editors.has(w) ? w.webContents.send("menu", id) : showEditor());
  /** An editor action: its key as the editor has it, and whether it applies now. */
  const act = (id, label, enabled = true, extra = {}) =>
    ({ label, click: send(id), accelerator: st.keys[id], enabled: win ? enabled : id === "tab.new" || id === "open", ...extra });
  const check = (id, label, checked) => act(id, label, st.doc, { type: "checkbox", checked: !!checked });
  const recent = recentList().slice(0, 10).map((f) => ({
    label: f.name,
    sublabel: f.folder,
    click: async (_item, w) => {
      const file = w && editors.has(w) ? await recentRead(f.path) : undefined;
      if (file !== undefined && !w.isDestroyed()) w.webContents.send("menu", "recent", file);
    },
    enabled: !!win,
  }));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "appMenu", submenu: [
      { role: "about" }, { type: "separator" },
      act("settings", "Settings…"), { type: "separator" },
      { role: "services" }, { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" },
      { role: "quit" },
    ] },
    { label: "File", submenu: [
      // ⌘T and ⌘W, as tabs go on a Mac, unless the editor binds them to something of its own.
      act("tab.new", "New Tab", true, { accelerator: st.keys["tab.new"] ?? "Cmd+T" }),
      // The dialog opens here: a page can't open its file picker without a click or key of its own.
      act("open", "Open…", true, { click: (_item, w) => openFromMenu(w).catch((err) => console.warn("Open:", err)) }),
      { label: "Open Recent", submenu: recent.length ? recent : [{ label: "No Recent Files", enabled: false }] },
      { type: "separator" },
      act("save", "Save", st.doc),
      act("save.as", "Save As…", st.doc, { accelerator: "Cmd+Shift+S" }),
      { type: "separator" },
      act("export", "Export…", st.doc),
      act("aseprite.export", "Export to Aseprite", st.aseprite),
      { type: "separator" },
      act("tab.close", "Close Tab", true, { accelerator: win ? (st.keys["tab.close"] ?? "Cmd+W") : undefined }),
      // ⌘W closes a window that has no tabs (the guide).
      { role: "close", label: "Close Window", accelerator: focused && !win ? "Cmd+W" : "Cmd+Shift+W" },
    ] },
    { label: "Edit", submenu: [
      // Always on: in a text field they're the field's own, and macOS sends ⌘Z there through this menu.
      act("undo", "Undo", true, { accelerator: st.keys.undo ?? "Cmd+Z" }),
      act("redo", "Redo", true, { accelerator: st.keys.redo ?? "Cmd+Shift+Z" }),
      { type: "separator" },
      { role: "cut" }, { role: "copy" }, { role: "paste" },
      // ⌘⇧V pastes an image as a new layer. A plain paste: pasteAndMatchStyle's paste event
      // carries text only, not the image.
      { label: "Paste as Layer", accelerator: "Cmd+Shift+V", click: (_item, w) => w && editors.has(w) && pasteAsLayer(w.webContents) },
      { role: "selectAll" },
      act("deselect", "Deselect", st.doc),
    ] },
    { label: "Zone", submenu: [
      act("zone.add", "Add Zone…", st.doc),
      act("zone.solo", "Solo Selected", st.doc),
      act("zone.delete", "Delete Zone", st.doc),
      { type: "separator" },
      act("layer.group", "Group Selected Layers", st.doc),
    ] },
    { label: "View", submenu: [
      act("zoom.in", "Zoom In", st.doc),
      act("zoom.out", "Zoom Out", st.doc),
      act("fit", "Fit to Window", st.doc),
      { type: "separator" },
      check("view.masks", "Show Masks", st.masks),
      check("view.pieces", "Show Pieces", st.pieces),
      check("view.panels", "Show Panels", st.panels),
      { type: "separator" },
      { role: "togglefullscreen" },
    ] },
    { label: "Playback", submenu: [
      act("play", st.playing ? "Pause" : "Play", st.doc),
      act("frame.prev", "Previous Frame", st.doc),
      act("frame.next", "Next Frame", st.doc),
    ] },
    { role: "windowMenu" },
    { role: "help", submenu: [
      act("guide", "Pixel Shader Guide"),
      act("help", "Keyboard Shortcuts"),
      act("tour", "Take the Tour", st.doc),
    ] },
  ]));
}

/** Tells the editor the next paste is a layer (App.tsx), then pastes: the menu's click doesn't reach the page as a keydown. */
export async function pasteAsLayer(contents) {
  await contents.executeJavaScript(`dispatchEvent(new Event("paste-as-layer"))`);
  contents.paste();
}

/** Editors whose page loaded once: until then there's nothing in memory to save. */
const loaded = new WeakSet();

let flushes = 0;
/** A window with an editor in memory: open, not crashed, its page loaded once. */
const live = (win) => !win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isCrashed() && loaded.has(win.webContents);
/**
 * One pass: every editor saves what autosave hasn't yet (preload.cjs, App.tsx). "clean" once all
 * of them have, none was edited since its save began (until the pass ends) and no other editor
 * loaded meanwhile; "edited" if one was edited or loaded; "failed" if one couldn't save (it says
 * so); "busy" if one didn't answer in 10 s. A window that's closed, crashed or still on its first
 * load has nothing to save. Replies carry the pass's id, so a late one from an earlier pass doesn't count.
 */
function flushEditors() {
  const id = ++flushes;
  let edited = false;
  const onEdited = (_e, of) => of === id && (edited = true);
  ipcMain.on("edited", onEdited);
  const asked = [...editors.keys()].filter(live);
  return Promise.all(asked.map((win) => new Promise((res) => {
    const contents = win.webContents;
    const done = (e, of, ok, clean) => e.sender === contents && of === id && finish(ok !== true ? "failed" : clean === true ? "clean" : "edited");
    const finish = (result) => {
      clearTimeout(timer);
      ipcMain.off("flushed", done);
      contents.off("destroyed", gone);
      contents.off("render-process-gone", gone);
      res(result);
    };
    const gone = () => finish("clean"); // closed meanwhile (it saved on its own) or crashed (nothing left)
    const timer = setTimeout(() => finish("busy"), 10_000);
    ipcMain.on("flushed", done);
    contents.once("destroyed", gone);
    contents.once("render-process-gone", gone);
    contents.send("flush", id);
  }))).then((all) => {
    ipcMain.off("edited", onEdited);
    // An editor that opened or loaded during the pass wasn't asked: the next pass asks it.
    if ([...editors.keys()].some((win) => live(win) && !asked.includes(win))) edited = true;
    return ["failed", "busy", "edited"].find((r) => all.includes(r)) ?? (edited ? "edited" : "clean");
  });
}

/** Restart to update is running: another click meanwhile does nothing. */
let installing = false;
/**
 * Flushes until a pass finds every editor saved and untouched (a few passes at most: edits that
 * keep coming stop it), then installs. If it gives up, the window clicked (`from`) says so,
 * unless a save failed: that window says so already.
 */
async function installUpdate(from) {
  if (installing) return;
  installing = true;
  try {
    for (let pass = 0; pass < 5; pass++) {
      const result = await flushEditors();
      if (result === "clean") return install(from);
      if (result === "failed") return;
      if (result === "busy") break;
    }
    if (!from.isDestroyed()) from.send("update-failed", "busy");
  } finally {
    installing = false;
  }
}

/**
 * Quits into the update. If it can't (say the AppImage's folder isn't writable), the window
 * clicked says so and every editor offers Download update instead.
 */
function install(from) {
  const { autoUpdater } = updater;
  let failure = existsSync(downloaded) ? null : new Error(`the downloaded update is gone (${downloaded})`);
  // electron-updater reports a failed install as an "error" event, not by throwing.
  const onError = (err) => (failure = err);
  // Restarting into the update keeps every tab: the editors saved them, and they open again.
  updating = true;
  if (!failure && APPIMAGE) {
    try {
      replaceAppImage(APPIMAGE, downloaded);
      swapped = true;
      // Once this one has quit, so the new one isn't turned away by the single-instance lock; with the
      // same arguments (say --no-sandbox, which some distributions need for AppImages).
      process.env.APPIMAGE_SILENT_INSTALL = "true";
      // Run with --appimage-extract-and-run (no FUSE): the runtime drops the flag, so the new one extracts too.
      if (basename(process.env.APPDIR ?? "").startsWith("appimage_extracted_")) process.env.APPIMAGE_EXTRACT_AND_RUN = "1";
      app.relaunch({ execPath: APPIMAGE, args: process.argv.slice(1) });
      return app.quit();
    } catch (err) {
      failure = err;
    }
  } else if (!failure) {
    autoUpdater.on("error", onError);
    try {
      autoUpdater.quitAndInstall();
    } catch (err) {
      failure = err;
    } finally {
      autoUpdater.off("error", onError);
    }
  }
  if (!failure) return;
  updating = false;
  console.warn("Installing the update:", failure);
  // Not again on quit, and not offered again when the next check finds the same download.
  autoUpdater.autoInstallOnAppQuit = false;
  setUpdate({ version: update.version, download: true });
  if (!from.isDestroyed()) from.send("update-failed", "install");
}

/** A newer version: { version, ready } once downloaded, { version, download } on macOS. Shown in the editor's header and start screen. */
let update = null;
/** Where the update was downloaded to. */
let downloaded = "";
/** The AppImage is the update already: nothing more to install on quit. */
let swapped = false;
export function setUpdate(state, file = downloaded) {
  update = state;
  downloaded = file;
  for (const win of editors.keys()) win.webContents.send("update", update);
}

/** When this build was made (build.mjs writes it), or 0 if unknown. */
function builtAt() {
  try {
    return Date.parse(JSON.parse(readFileSync(join(WEB, "build.json"), "utf8")).builtAt) || 0;
  } catch {
    return 0;
  }
}

/** Packaged builds only: the one request the app makes off this computer. Offline is normal, so failures stay quiet. */
function watchForUpdates() {
  const { autoUpdater } = updater;
  // shortcut: macOS only links to the download, as in-place updates need a signed app; update in place once it's signed and notarized.
  const mac = process.platform === "darwin";
  autoUpdater.logger = null;
  autoUpdater.autoDownload = !mac;
  autoUpdater.autoInstallOnAppQuit = !APPIMAGE;
  let warned = false;
  autoUpdater.on("error", (err) => warned || ((warned = true), console.warn("Checking for updates:", String(err.message).split("\n")[0].trim())));
  // A nightly patch waits until this build is a week old (updates.mjs); the 4-hourly checks ask again.
  if (mac) autoUpdater.on("update-available", ({ version }) =>
    offerOnMac(app.getVersion(), version, builtAt()) && setUpdate({ version, download: true }));
  // A version that failed to install stays on Download update.
  autoUpdater.on("update-downloaded", ({ version, downloadedFile }) =>
    (update?.download && update.version === version) || setUpdate({ version, ready: true }, downloadedFile));
  // Install on quit only with the download still there.
  app.on("before-quit", () => existsSync(downloaded) || (autoUpdater.autoInstallOnAppQuit = false));
  // A version that failed to install isn't ready any more; a failure here leaves the app as it was.
  if (APPIMAGE) app.on("quit", (_e, code) => {
    if (code !== 0 || !update?.ready || swapped) return;
    try {
      replaceAppImage(APPIMAGE, downloaded);
    } catch (err) {
      console.warn("Installing the update:", err);
    }
  });
  const check = () => autoUpdater.checkForUpdates().then((r) => r?.downloadPromise?.catch(() => {})).catch(() => {});
  check();
  setInterval(check, 4 * 60 * 60 * 1000);
}

/** The recent files, for Open Recent (set once the app is ready). */
let recentList = () => [];
let recentRead = async () => null;
let recentAdd = async () => false;
/** Updates the Aseprite extension, asking the first time (set once the app is ready). */
let keepExtension = async () => {};

/** File › Open…: the files picked go on the recent list, and to the editor to open. */
async function openFromMenu(w) {
  if (!editors.has(w)) return showEditor();
  const { canceled, filePaths } = await dialog.showOpenDialog(w, {
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Images, Aseprite files and projects", extensions: ["png", "gif", "webp", "jpg", "jpeg", "bmp", "ase", "aseprite", "json"] }],
  });
  if (canceled) return;
  const files = [];
  for (const path of filePaths) {
    const file = (await recentAdd(path)) ? await recentRead(path) : null;
    if (file) files.push(file);
  }
  if (files.length && !w.isDestroyed()) w.webContents.send("menu", "files", files);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("before-quit", onQuit);
  app.on("second-instance", showEditor);
  // One an update that stopped partway left (a crash or power cut mid-copy).
  if (APPIMAGE) {
    try {
      rmSync(stagedFor(APPIMAGE), { force: true });
    } catch {} // a folder the app can't write to has none
  }
  app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());

  app.on("web-contents-created", (_e, contents) => {
    const fromEditor = () => editors.has(BrowserWindow.fromWebContents(contents));
    // The app's own pages (guide, legal pages) may open in a window; websites go to the browser.
    // There's one editor window: a link to it shows the one that's open.
    contents.setWindowOpenHandler(({ url }) => {
      if (editorRoot(url)) showEditor();
      else if (ours(url)) return { action: "allow" };
      else openOutside(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (e, url) => {
      if (ours(url) && (fromEditor() || !editorRoot(url))) return;
      e.preventDefault();
      if (ours(url)) showEditor();
      else openOutside(url);
    });
  });

  // From the editor's preload (preload.cjs).
  const fromApp = (e) => ours(e.senderFrame?.url ?? "");
  ipcMain.on("update-state", (e) => fromApp(e) && update && e.sender.send("update", update));
  ipcMain.on("update", (e) => {
    // The AppImage is the update already: a second click mustn't copy and relaunch it again.
    if (!fromApp(e) || !update || swapped) return;
    if (update.download) openOutside(RELEASES);
    // The last edit first: autosave waits a moment after each change.
    else installUpdate(e.sender).catch((err) => console.warn("Restart to update:", err));
  });

  // The start screen's recent files (recent.mjs), the same in every window.
  const recent = recentFiles(join(app.getPath("userData"), "recent-files.json"));
  recentList = recent.list;
  recentAdd = (path) => recent.add(path);
  recentRead = async (path) => {
    const file = await recent.read(path);
    sendRecent();
    return file;
  };
  const sendRecent = () => {
    for (const win of editors.keys()) win.webContents.send("recent", recent.list());
    setMenu();
  };
  ipcMain.on("recent", (e) => fromApp(e) && e.sender.send("recent", recent.list()));
  ipcMain.on("recent-add", async (e, path) => fromApp(e) && (await recent.add(path)) && sendRecent());
  ipcMain.on("recent-remove", (e, path) => {
    if (!fromApp(e)) return;
    recent.remove(path);
    sendRecent();
  });
  ipcMain.handle("recent-open", (e, path) => (fromApp(e) ? recentRead(path) : null));

  // The object finder: each window that uses it gets a model process of its own (aiModel.mjs), until it lets go.
  const models = new Map();
  const watched = new WeakSet();
  const stopModel = (wc) => {
    models.get(wc)?.proc.kill();
    models.delete(wc);
  };
  const modelFor = (wc) => {
    let m = models.get(wc);
    if (m) return m;
    const proc = utilityProcess.fork(join(HERE, "aiModel.mjs"), [MODELS], { serviceName: "Pixel Shader object finder" });
    m = { proc, calls: new Map(), next: 0 };
    const own = m;
    proc.on("message", ({ id, value, error }) => {
      const call = own.calls.get(id);
      own.calls.delete(id);
      if (error === undefined) call?.resolve(value);
      else call?.reject(new Error(error));
    });
    proc.on("exit", () => {
      if (models.get(wc) === own) models.delete(wc);
      for (const call of own.calls.values()) call.reject(new Error("the model stopped"));
      own.calls.clear();
    });
    if (!watched.has(wc)) {
      watched.add(wc);
      wc.once("destroyed", () => stopModel(wc));
    }
    models.set(wc, m);
    return m;
  };
  const isKey = (k) => typeof k === "string" && k.length < 64;
  const validModelCall = (msg) =>
    msg?.type === "encode"
      ? isKey(msg.key) && Number.isInteger(msg.w) && Number.isInteger(msg.h) && msg.w > 0 && msg.h > 0 && msg.w <= 1024 && msg.h <= 1024 &&
        msg.rgb instanceof Uint8Array && msg.rgb.length === msg.w * msg.h * 3
      : msg?.type === "decode" && isKey(msg.key) && Number.isFinite(msg.x) && Number.isFinite(msg.y);
  ipcMain.handle("ai", (e, msg) => {
    if (!fromApp(e) || !validModelCall(msg)) throw new Error("not a model call");
    const m = modelFor(e.sender);
    const id = ++m.next;
    return new Promise((resolve, reject) => {
      m.calls.set(id, { resolve, reject });
      m.proc.postMessage({ ...msg, id });
    });
  });
  ipcMain.on("ai-release", (e) => fromApp(e) && stopModel(e.sender));

  // Closing a tab with unsaved edits, the way a Mac app asks.
  ipcMain.handle("ask-save", async (e, name, aseprite) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!fromApp(e) || !win) return "cancel";
    // In front, so the question isn't a sheet on a window behind another (quitting asks each in turn).
    bringForward(win);
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      message: `Do you want to save the changes you made to “${String(name)}”?`,
      detail: aseprite ? "Your changes will be lost if you don't export them to Aseprite." : "Your changes will be lost if you don't save them.",
      buttons: [aseprite ? "Export to Aseprite" : "Save…", "Cancel", "Don't Save"],
      defaultId: 0,
      cancelId: 1,
    });
    return ["save", "cancel", "discard"][response];
  });
  // The Aseprite extension (extension.mjs), kept up to date once the person said so.
  const keep = keepSetting(join(app.getPath("userData"), "aseprite-extension.json"));
  const shipped = () => shippedExtension(join(WEB, "extension.json"));
  /** What an update did, until an editor has said so. */
  let news = null;
  const updateNow = () => {
    try {
      return aseprite.folder ? updateExtension(aseprite.folder, shipped()) : "none";
    } catch (err) {
      console.warn("Aseprite extension:", err);
      return "failed";
    }
  };
  const tell = (what) => {
    if (what !== "updated" && what !== "failed") return;
    news = what;
    for (const win of editors.keys()) win.webContents.send("extension-news");
  };
  /** Asks once, when there's an older copy to update; after that, it's the switch in Settings. */
  keepExtension = async (win) => {
    try {
      if (keep.get() === null && aseprite.folder) {
        const { version } = shipped(), have = installedExtension(aseprite.folder, shipped());
        if (!have?.old) return;
        await new Promise((res) => (win.isVisible() ? res() : win.once("show", res).once("closed", res)));
        // Closing the window or quitting answers it too (with Not Now): that isn't the person's answer.
        const leaving = () => win.isDestroyed() || mayClose.has(win) || !!quitting || keep.get() !== null;
        if (leaving()) return;
        const { response } = await dialog.showMessageBox(win, {
          type: "question",
          message: "Keep the Aseprite extension up to date?",
          detail: `Pixel Shader can replace the one in Aseprite with each new version. You have ${have.version}; the new one is ${version}.`,
          buttons: ["Keep Up to Date", "Not Now"],
          defaultId: 0,
          cancelId: 1,
        });
        if (leaving()) return;
        keep.set(response === 0);
      }
      if (keep.get()) tell(updateNow());
    } catch (err) {
      console.warn("Aseprite extension:", err);
    }
  };
  const extensionState = () => {
    if (!aseprite.folder) return null;
    try {
      const { version } = shipped(), have = installedExtension(aseprite.folder, shipped());
      return { shipped: version, installed: have?.ours ? have.version : null, keep: keep.get() === true };
    } catch (err) {
      console.warn("Aseprite extension:", err);
      return null;
    }
  };
  ipcMain.handle("extension", (e) => (fromApp(e) ? extensionState() : null));
  ipcMain.handle("extension-keep", (e, value) => {
    if (!fromApp(e)) return null;
    keep.set(value === true);
    if (value === true) tell(updateNow());
    return extensionState();
  });
  ipcMain.handle("extension-update", async (e) => {
    if (!fromApp(e)) return "failed";
    const done = updateNow();
    if (done === "updated" || done === "current") return done;
    // Not there, not one to replace, or its folder can't be written: Aseprite installs it.
    try {
      const file = join(app.getPath("userData"), "pixel-shader.aseprite-extension");
      const bytes = readFileSync(join(WEB, "pixel-shader.aseprite-extension"));
      // Not again while Aseprite may be reading it, after a second click.
      if (!existsSync(file) || !bytes.equals(readFileSync(file))) await writeFile(file, bytes);
      const failed = await shell.openPath(file);
      if (failed) throw new Error(failed);
      return "opened";
    } catch (err) {
      console.warn("Aseprite extension:", err);
      return "failed";
    }
  });
  ipcMain.handle("extension-news", (e) => {
    if (!fromApp(e)) return null;
    const what = news;
    news = null;
    return what;
  });
  /** Project files saved this run: Save writes to one of these again without asking; any other path asks. */
  const savedPaths = new Set();
  ipcMain.handle("save-file", async (e, path, name, bytes) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!fromApp(e) || !win || !(bytes instanceof Uint8Array)) return null;
    if (!savedPaths.has(path)) {
      const picked = await dialog.showSaveDialog(win, {
        defaultPath: join(app.getPath("documents"), basename(String(name))),
        filters: [{ name: "Pixel Shader project", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePath) return null;
      path = picked.filePath;
    }
    await writeFile(path, bytes);
    savedPaths.add(path);
    if (await recent.add(path)) sendRecent();
    return path;
  });
  ipcMain.on("menu-state", (e, state) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!fromApp(e) || !editors.has(win) || typeof state !== "object" || !state) return;
    menus.set(win, state);
    // The dot in the close button: a tab has unsaved edits.
    if (process.platform === "darwin") win.setDocumentEdited(state.edited === true);
    if (BrowserWindow.getFocusedWindow() === win) setMenu();
  });

  app.whenReady().then(() => {
    setMenu();
    // Every window, the guide's too: the menu bar follows the focused one.
    app.on("browser-window-focus", setMenu);
    // Packaged only: a dev run's electron binary wouldn't start this app.
    if (app.isPackaged) {
      watchForUpdates();
      const exe = process.platform === "darwin" ? resolve(process.execPath, "../../..") : (process.env.APPIMAGE ?? process.execPath);
      try {
        mkdirSync(dirname(LAUNCH_FILE), { recursive: true });
        writeFileSync(LAUNCH_FILE, exe);
      } catch (err) {
        console.warn("Aseprite link:", err);
      }
    }
    protocol.handle("app", (req) => {
      const { host, pathname } = new URL(req.url);
      let path;
      try {
        path = decodeURIComponent(pathname);
      } catch {
        return new Response("Bad request", { status: 400 });
      }
      const file = resolve(WEB, `.${path}`, pathname.endsWith("/") ? "index.html" : "");
      if (host !== "pixel-shader" || !file.startsWith(WEB + sep)) return new Response("Not found", { status: 404 });
      return net.fetch(pathToFileURL(file).href);
    });
    session.defaultSession.setPermissionRequestHandler((_c, permission, done, { requestingUrl }) =>
      done(PERMITTED.has(permission) && ours(requestingUrl)));
    session.defaultSession.setPermissionCheckHandler((_c, permission, origin) => PERMITTED.has(permission) && ours(origin));
    keepExtension(openEditor(null));
    const token = randomBytes(32);
    // macOS keeps the app running with no window: bring back the latest session Aseprite still has open.
    app.on("activate", () => {
      if (editors.size) return;
      const live = [...links].reverse().find(([sid]) => relay?.hasAseprite(sid));
      openEditor(live?.[1] ?? null);
    });

    const handOver = (link, show) => onOpen(link, show).catch((err) => console.warn("Aseprite link:", err));
    startRelay({ appOrigin: ORIGIN, token, onOpen: handOver })
      .then((server) => {
        relay = server;
        // Only now, so the extension never seals its link for a relay that isn't this app's.
        rmSync(TOKEN_FILE, { force: true });
        mkdirSync(dirname(TOKEN_FILE), { recursive: true });
        writeFileSync(TOKEN_FILE, token, { mode: 0o600, flag: "wx" });
        app.on("will-quit", () => rmSync(TOKEN_FILE, { force: true }));
      })
      .catch((err) => {
        const listening = relay;
        relay?.close(); // listening, but the extension can't find it (the token couldn't be written)
        relay = null;
        try {
          rmSync(TOKEN_FILE, { force: true }); // one a crash left would send the extension to whatever has the port
        } catch {
          /* the dialog still says what failed */
        }
        dialog.showMessageBox({
          type: "warning",
          message: "The link with Aseprite isn't available",
          detail: listening
            ? `Couldn't write ${TOKEN_FILE} (${err.code ?? err.message}). Pixel Shader works without the link; fix that folder's permissions and restart Pixel Shader to animate straight from Aseprite.`
            : err.code === "EADDRINUSE"
              ? `Another program is using port ${PORT} on this computer. Pixel Shader works without the link; close that program and restart Pixel Shader to animate straight from Aseprite.`
              : String(err),
        });
      });
  });
}
