// For e2e.mjs: the real app (main.mjs), printing every request its pages make.
// Lines on stdin play the rest: "update" hands the editors a downloaded update,
// as the updater does ("update <file>": downloaded to that file; "update-gone": one whose download was deleted since), and installing it prints "quitAndInstall" and reloads
// every window, the way quitting would drop what wasn't saved; after
// "install-fails" the next install is electron-updater's own, which fails with
// nothing downloaded (as one into a folder the user can't write to does), and
// opening a website prints "openExternal <url>", and a file "openPath <path>";
// "<paste-as-layer|paste|paste-text|ctrl-shift-v> <devtools target id>" puts an
// image (or text) on the clipboard and pastes it into that page, as the menu's
// Paste as Layer does, a plain paste, or the keys pressed, then prints "pasted";
// "<crash|close> <devtools target id>" crashes that page (and prints
// "crashed" once it's gone) or closes its window without asking, as a crash or a forced quit does
// (autosave keeps its tabs);
// "close-asks <devtools target id>" closes it as the person does, and the
// question it asks prints "asked <message>" and gets the answer "answer <n>"
// gave last (the button's index; after "answer hold", or with E2E_ANSWER=hold, it stays up until the next one or its window closes), and a Save dialog the path "save-to <path>" gave;
// "quit" quits, as ⌘Q does;
// "window <link>" opens another editor window, with that session or none (the app itself keeps to one);
// "save <devtools target id>" saves that page's edits now, not once autosave gets to it, and prints "saved";
// "answer-within <ms>": how long main.mjs waits for a window to save before an update, instead of 10 s;
// "stale <devtools target id>" hands main.mjs a reply from that page to an
// earlier Restart to update, as one that answers late would.
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, shell, utilityProcess, webContents } from "electron";
import updater from "electron-updater";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { aseprite, openEditor, pasteAsLayer, setUpdate } from "./main.mjs";

// Never the person's own Aseprite: a folder of e2e.mjs's.
aseprite.folder = join(process.env.XDG_CONFIG_HOME, "aseprite");

// The object finder's model never answers. Nothing here checks it, and loading it again for every
// window took half of the processor time.
utilityProcess.fork = () => Object.assign(new EventEmitter(), { postMessage() {}, kill() {} });

app.on("session-created", (s) =>
  s.webRequest.onBeforeRequest((d, done) => {
    console.log(`request ${d.resourceType} ${d.url}`);
    done({});
  }));

/** The ids of the last two flushes pages answered (main.mjs): the earlier one is a past attempt's once the next has started. */
let answered = [0, 0];
ipcMain.on("flushed", (_e, id) => id > 0 && id !== answered[1] && (answered = [answered[1], id]));

const { quitAndInstall } = updater.autoUpdater;
let installFails = false;
updater.autoUpdater.quitAndInstall = function () {
  if (installFails) return (installFails = false), quitAndInstall.call(this);
  console.log("quitAndInstall");
  for (const win of BrowserWindow.getAllWindows()) win.webContents.reload();
};
shell.openPath = async (path) => (console.log(`openPath ${path}`), "");
shell.openExternal = async (url) => console.log(`openExternal ${url}`);
let answer = process.env.E2E_ANSWER === "hold" ? NaN : 1;
let held = null;
let saveTo = "";
// As the real one: closing its window cancels it.
dialog.showMessageBox = async (win, { message, cancelId }) => (console.log(`asked ${message}`),
  { response: Number.isNaN(answer) ? await new Promise((res) => (held = res, win.once("closed", () => res(cancelId)))) : answer });
dialog.showSaveDialog = async () => ({ canceled: !saveTo, filePath: saveTo });

/** 24×16, the e2e sprite's size: one opaque red square in the middle. */
const image = () => {
  const bgra = Buffer.alloc(24 * 16 * 4);
  for (let y = 6; y < 10; y++) for (let x = 10; x < 14; x++) bgra.writeUInt32LE(0xffff0000, (y * 24 + x) * 4);
  return nativeImage.createFromBitmap(bgra, { width: 24, height: 16 });
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  const [what, target] = line.split(" ");
  if (what === "update") {
    const file = target ?? join(tmpdir(), "pixel-shader-e2e-update.AppImage");
    if (!target) writeFileSync(file, "");
    return setUpdate({ version: "9.9.9", ready: true }, file);
  }
  if (what === "update-gone") return setUpdate({ version: "9.9.9", ready: true }, join(tmpdir(), "pixel-shader-e2e-gone.AppImage"));
  if (what === "install-fails") return (installFails = true);
  if (what === "answer") {
    answer = Number(target); // "hold": NaN
    if (!Number.isNaN(answer)) held = void held?.(answer);
    return;
  }
  if (what === "answer-within") {
    const later = globalThis.setTimeout;
    globalThis.setTimeout = (f, ms, ...args) => later(f, ms === 10_000 ? Number(target) : ms, ...args);
    return;
  }
  if (what === "save-to") return (saveTo = target);
  if (what === "window") return void openEditor(target || null);
  if (what === "quit") return app.quit();
  const contents = webContents.fromDevToolsTargetId(target);
  if (what === "save") {
    const saved = (e, id) => e.sender === contents && id === -1 && (ipcMain.off("flushed", saved), console.log("saved"));
    ipcMain.on("flushed", saved);
    return contents.send("flush", -1);
  }
  if (what === "crash") {
    contents.once("render-process-gone", () => console.log("crashed"));
    return contents.forcefullyCrashRenderer();
  }
  if (what === "close") return BrowserWindow.fromWebContents(contents).destroy();
  if (what === "close-asks") return BrowserWindow.fromWebContents(contents).close();
  if (what === "stale") return ipcMain.emit("flushed", { sender: contents }, answered[0], true, true);
  // A real paste comes from the focused window; one that opened behind another has no focused frame.
  contents.focus();
  if (what === "paste-text") await clipboard.writeText("not an image");
  else await clipboard.write([new ClipboardItem({ "image/png": new Blob([image().toPNG()], { type: "image/png" }) })]);
  if (what === "paste-as-layer") await pasteAsLayer(contents);
  else if (what === "ctrl-shift-v") {
    for (const type of ["keyDown", "keyUp"]) contents.sendInputEvent({ type, keyCode: "V", modifiers: ["control", "shift"] });
  } else contents.paste();
  console.log("pasted");
});
