// npm run e2e (in desktop/, after npm run build; with no display, on Linux:
// xvfb-run -a npm run e2e). The real app, with a fresh profile; this script
// plays Aseprite over the local relay: it hands over a link sealed with the
// app's token, gets the app's sealed hello, sends a sprite, sees it open in
// the app, exports it back; a second session opens in a tab of the same window,
// and Show app brings the first one's tab back; closing its window in Aseprite closes
// the sprite's tab, or the window with nothing else in it; (other windows here are opened by
// e2e-app.mjs: the app itself keeps to one);
// closing a window asks about each unsaved tab (Cancel keeps it open, Save
// writes the project file) and lets go of its tabs; a
// handoff without the token is ignored; a downloaded update shows a button,
// on the start screen too, that saves the last edit and installs it (the tab
// just left too, an edit made while another window is slow to answer, and one
// in a window that opened meanwhile; not when a save fails or a window doesn't
// answer, whatever a late reply says, and then the window clicked says so;
// two clicks install once; an install that fails says so and offers Download
// update); the menu's Paste as Layer and Ctrl+Shift+V add a
// layer; a session's window opened again (as after a restart) takes up its
// restored tab, and not once that tab was closed, and so do two sessions whose
// windows each saved the tab list without the other's tab; such a tab handed to
// a window with an empty tab in front opens next to the saved tabs (which stay
// saved), and the same link twice while the tab loads takes it up. Every request the
// app's pages make must stay on this computer: that's the offline check.
// It runs in parts, one after another, each in an app of its own with a fresh profile and the
// first sprite open: "link" (the extension's updates, sprites, tabs and windows), "closing" (from Aseprite), "updates"
// (pasting, Restart to update), "windows" (Restart to update with several windows), "busy" (a window that doesn't answer) and "tabs" (saved tabs, quitting).
//   PART=link                 only that part. Each app needs the relay's port to itself: CI runs
//                             the parts side by side in network namespaces (.github/workflows/ci.yml)
//   SHOT=/path/to/window.png  also saves a screenshot of the window
//   START_SHOT=/path/to.png   and one of the start screen with the update button
//   APP=/path/to/executable   runs a packaged build instead (electron-builder --linux dir)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import electron from "electron";
import { build } from "esbuild";
import WebSocket from "ws";
import { PORT } from "./relay.mjs";

const here = dirname(fileURLToPath(import.meta.url));
assert.ok(existsSync(join(here, "web/index.html")), "build the app first: npm run build");
const PARTS = ["link", "closing", "updates", "windows", "busy", "tabs"];
// A packaged build plays only the first: the others need e2e-app.mjs.
const part = process.env.APP ? "link" : process.env.PART;
assert.ok(!part || PARTS.includes(part), `PART is one of ${PARTS.join(", ")}`);
if (!part) {
  for (const PART of PARTS) {
    console.log(`── ${PART}`);
    const { status } = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: "inherit", env: { ...process.env, PART } });
    if (status !== 0) process.exit(status ?? 1);
  }
  process.exit(0);
}
const tmp = mkdtempSync(join(tmpdir(), "ps-e2e-"));
const step = (what) => console.log(`ok   ${performance.now().toFixed(0).padStart(5)} ms  ${what}`);
const until = async (what, f, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const v = await f();
    if (v) return v;
  }
  throw new Error(`timed out: ${what}`);
};

// The app's own wire format and sprite conversion, bundled for Node.
await build({
  stdin: {
    contents: `export * from "./src/bridge/wire"; export { chacha20poly1305 } from "@noble/ciphers/chacha.js"; export { spriteToDoc, docToProject } from "./src/bridge/convert"; export { defaultParams } from "./src/engine/behaviours";`,
    resolveDir: join(here, ".."),
    loader: "ts",
  },
  bundle: true, platform: "node", format: "esm", outfile: join(tmp, "bridge.mjs"), logLevel: "warning",
});
const B = await import(pathToFileURL(join(tmp, "bridge.mjs")).href);

// An older extension in an Aseprite of its own, as the app finds it at launch: in the first part, once is enough.
const withExtension = part === "link" && !process.env.APP;
const extensionDir = join(tmp, "config/aseprite/extensions/pixel-shader");
const shippedExtension = JSON.parse(readFileSync(join(here, "web/extension.json"), "utf8"));
const inAseprite = (f) => readFileSync(join(extensionDir, f), "utf8");
const older = { "package.json": shippedExtension.files["package.json"].replace(`"version": "${shippedExtension.version}"`, '"version": "0.0.1"'),
  "plugin.lua": shippedExtension.files["plugin.lua"].slice(-2000) + "-- old", "config.lua": `return { appUrl = "${shippedExtension.files["plugin.lua"].match(/appUrl = "([^"]*)"/)[1]}" }`, "__pref.lua": "mine" };
if (withExtension) {
  mkdirSync(extensionDir, { recursive: true });
  for (const [f, text] of Object.entries(older)) writeFileSync(join(extensionDir, f), text);
}

// ---- the app (writing its token for the extension under $XDG_CONFIG_HOME)
const profile = join(tmp, "profile");
const tokenFile = join(tmp, "config/Pixel Shader/aseprite-link");
// Reduced motion: without a graphics card, drawing what moves for decoration takes the processor from the rest.
const args = [`--user-data-dir=${profile}`, "--remote-debugging-port=0", "--force-prefers-reduced-motion"];
const start = (env) => spawn(process.env.APP ?? electron, process.env.APP ? args : [join(here, "e2e-app.mjs"), ...args],
  { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, XDG_CONFIG_HOME: join(tmp, "config"), ...env } });
/** The person's answer to whether the app keeps the extension up to date. */
const answered = join(profile, "aseprite-extension.json");
if (withExtension) {
  const first = start({ E2E_ANSWER: "hold" });
  first.stderr.resume();
  const gone = new Promise((res) => first.once("exit", res));
  await new Promise((res, rej) => {
    createInterface({ input: first.stdout }).on("line", (line) => line.startsWith("asked Keep the Aseprite extension") && res());
    gone.then(() => rej(new Error("the app quit before it asked about the extension")));
    setTimeout(() => rej(new Error("timed out: the question about the extension")), 30_000).unref();
  });
  await new Promise((r) => setTimeout(r, 1500)); // its page has loaded
  first.stdin.write("quit\n");
  await gone;
  assert.ok(!existsSync(answered), "quitting counted as an answer");
  assert.equal(inAseprite("plugin.lua"), older["plugin.lua"]);
  rmSync(join(profile, "DevToolsActivePort"), { force: true }); // the next run writes its own
  step("quitting while the question about the extension is up isn't an answer: it's asked again");
}
const app = start();
const requests = [];
let stderr = "";
let installed = false;
let installs = 0;
let pasted = 0;
let crashes = 0;
let saves = 0;
const opened = [];
const asked = [];
createInterface({ input: app.stdout }).on("line", (line) => {
  if (line.startsWith("asked ")) asked.push(line.slice(6));
  if (line === "quitAndInstall") (installed = true), installs++;
  if (line.startsWith("openExternal ")) opened.push(line.slice(13));
  if (line.startsWith("openPath ")) opened.push(line.slice(9));
  if (line === "pasted") pasted++;
  if (line === "crashed") crashes++;
  if (line === "saved") saves++;
  const m = line.match(/^request (\S+) (\S+)$/);
  if (m) requests.push({ type: m[1], url: m[2] });
});
app.stderr.on("data", (d) => (stderr += d));
const quit = (code) => {
  if (code) console.error(`the app's stderr:\n${stderr}`);
  app.kill();
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", quit);

const devtools = await until("devtools port", () => existsSync(join(profile, "DevToolsActivePort")) && readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
/** The app's windows. A request that gets no answer (seen in CI, where it took fetch's own five minutes) is sent again. */
const pages = async () => {
  let list;
  for (let tries = 4; !list; tries--) {
    list = await fetch(`http://127.0.0.1:${devtools}/json/list`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch((err) => {
      if (tries === 1 || err.name !== "TimeoutError") throw err;
    });
  }
  return list.filter((t) => t.type === "page" && t.url.startsWith("app://pixel-shader/"));
};

/** Chrome DevTools Protocol on one of the app's pages. */
async function attach(target) {
  const cdp = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => cdp.once("open", res).once("error", rej));
  let lastId = 0;
  const pending = new Map();
  cdp.on("message", (d) => {
    const m = JSON.parse(String(d));
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  const call = (method, params = {}) => new Promise((res, rej) => {
    const id = ++lastId;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    cdp.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => (await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
  return { cdp, call, evaluate, id: target.id };
}
const firstWindow = await attach(await until("the app's page", async () => (await pages())[0]));
const { cdp, call, evaluate, id: firstPage } = firstWindow;
/** The window the screenshot shows. */
let live = firstWindow;
const pageText = () => evaluate("document.body?.innerText ?? ''");

await until("the app to start", async () => (await evaluate("document.readyState")) === "complete" && (await pageText()).length > 0);
const token = await until("the token for the extension", () => existsSync(tokenFile) && readFileSync(tokenFile));
assert.equal(token.length, 32);
assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
step("the app wrote the extension's token (32 bytes, only for this user)");

if (withExtension) {
  await until("the question about the extension", () => asked.includes("Keep the Aseprite extension up to date?"));
  await until("Not Now to be remembered", () => existsSync(answered) && readFileSync(answered, "utf8") === '{"keep":false}');
  assert.equal(inAseprite("plugin.lua"), older["plugin.lua"], "Not Now updated it all the same");
  assert.deepEqual(await evaluate("pixelShaderDesktop.extension()"), { shipped: shippedExtension.version, installed: "0.0.1", keep: false });
  assert.deepEqual(await evaluate("pixelShaderDesktop.keepExtension(true)"), { shipped: shippedExtension.version, installed: shippedExtension.version, keep: true });
  for (const f of ["plugin.lua", "package.json", "LICENSE"]) assert.equal(inAseprite(f), shippedExtension.files[f], f);
  assert.equal(inAseprite("__pref.lua"), "mine");
  await until("the editor to say so", async () => (await pageText()).includes("The Aseprite extension is up to date. Restart Aseprite"));
  rmSync(extensionDir, { recursive: true });
  assert.equal(await evaluate("pixelShaderDesktop.updateExtension()"), "opened");
  await until("Aseprite to be handed the extension", () => opened.some((p) => p.endsWith("pixel-shader.aseprite-extension")));
  assert.ok(!existsSync(extensionDir), "it put back an extension that was removed");
  opened.length = asked.length = 0;
  step("an older extension in Aseprite: asked about once, updated when wanted, and never put back after it was removed");
}

// A downloaded update: main.mjs sends it to the editors (e2e-app.mjs plays the updater).
const restart = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Restart to update")`;
if (!process.env.APP) {
  app.stdin.write("update\n");
  await until("the update button on the start screen", () => evaluate(`!!${restart}`));
  if (process.env.START_SHOT) {
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    writeFileSync(process.env.START_SHOT, Buffer.from(data, "base64"));
  }
  step("a downloaded update shows Restart to update on the start screen");
}

// ---- Aseprite's part
/** One Aseprite session: its socket on the app's relay, and what it got. */
async function aseprite() {
  const sid = randomBytes(16).toString("hex");
  const key = new Uint8Array(randomBytes(32));
  const s = { sid, link: `${sid}.${Buffer.from(key).toString("base64url")}`, received: [], sent: [], peers: null };
  const channel = new B.Channel(key, B.FROM_ASEPRITE, B.FROM_APP);
  // Listening from the start: the relay's first peers message can arrive with the upgrade itself.
  const onMessage = (d, binary) => {
    if (!binary) return void (String(d).startsWith("{") && (s.peers = JSON.parse(String(d))));
    const whole = channel.open(new Uint8Array(d));
    if (whole) s.received.push(B.decodeMessage(whole));
  };
  s.ws = await until("the relay", () => new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/s/${sid}?role=aseprite`);
    ws.on("message", onMessage).once("open", () => res(ws)).once("error", () => res(null));
  }));
  // Sealed the way the extension seals (wire.lua): its nonces count up from 1,
  // and the app refuses one that doesn't.
  let counter = 0;
  let nextId = 1;
  s.send = (header, blobs = []) => {
    const message = B.encodeMessage(header, blobs);
    assert.ok(message.length <= 192 * 1024, "small enough for one chunk"); // shortcut: one chunk; chunk it like wire.lua if the test sprite grows
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setUint32(0, B.FROM_ASEPRITE, true);
    new DataView(nonce.buffer).setBigUint64(4, BigInt(++counter), true);
    const plain = new Uint8Array(12 + message.length);
    const head = new DataView(plain.buffer);
    head.setUint32(0, nextId++, true); // message id; chunk 0 of 1
    head.setUint32(8, 1, true);
    plain.set(message, 12);
    s.sent.push(Buffer.concat([nonce, B.chacha20poly1305(key, nonce).encrypt(plain)]));
    s.ws.send(s.sent.at(-1));
  };
  /** The extension's handoff, sealed with the app's token (or another key). */
  s.handOver = (show, sealWith = token) => {
    const [packet] = new B.Channel(new Uint8Array(sealWith), B.FROM_ASEPRITE, B.FROM_APP).seal(B.encodeMessage({ t: "open", link: s.link, show }));
    s.ws.send(JSON.stringify({ t: "open", sealed: Buffer.from(packet).toString("base64url") }));
  };
  /** The first message `t` from the app, or the first after `from` messages. */
  s.message = (t, from = 0) => until(`the app's ${t}`, () => s.received.slice(from).find((m) => m.header.t === t));
  return s;
}
const ase = await aseprite();
if (part === "link") {
  // Without the token: the link in plain text, or sealed with another key.
  ase.ws.send(JSON.stringify({ t: "open", link: ase.link, show: true }));
  ase.handOver(true, randomBytes(32));
  await new Promise((r) => setTimeout(r, 1500));
  const after = { peers: ase.peers, received: ase.received.length, pages: (await pages()).map((p) => p.url) };
  assert.ok(after.peers?.web === false && after.received === 0 && after.pages.length === 1, `a handoff without the token was taken: ${JSON.stringify(after)}`);
  step("a handoff without the app's token is ignored");
}

ase.handOver(true);
const hello = await ase.message("hello");
assert.equal(hello.header.needSprite, true);
assert.equal(ase.peers?.web, true);
step("the app took the link sealed with its token and said hello, sealed with the session key");
const { send, message } = ase;

// The tree of scripts/test-bridge.ts, with a Leaves zone saved on it.
const rgba = (w, h, f) => {
  const d = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = f(x, y);
  return new Uint8Array(d.buffer);
};
const canopy = rgba(12, 8, (x, y) => (x === 0 || y === 0 || x === 11 || y === 7 || x === 6 ? 0xff1e3c14 : 0xff3c8c3c));
const sky = rgba(24, 16, () => 0xffe6aa78);
const sprite = (project) => ({
  t: "sprite", name: "e2e-tree", w: 24, h: 16, project, extension: "dev", fxLayers: true,
  layers: [
    { uid: "aa", name: "Sky", group: false, parent: null, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 0, y: 0, w: 24, h: 16, pixels: 0 },
    { uid: "bb", name: "Tree", group: false, parent: "cc", visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 4, y: 4, w: 12, h: 8, pixels: 1 },
    { uid: "cc", name: "Group", group: true, parent: null, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 0, y: 0 },
  ],
});
/** The sprite message, under a name the editor's steps don't reuse. */
const spriteMessage = sprite;
const first = B.spriteToDoc(sprite(null), [sky, canopy]);
for (let y = 4; y < 12; y++) for (let x = 4; x < 16; x++) first.doc.labels[y * 24 + x] = 1;
first.doc.zones = [{ id: 1, name: "Leaves", behaviour: "leaves", visible: true, seed: 3, params: B.defaultParams("leaves"), color: "#ffffff" }];
send(sprite(B.docToProject(first.doc, first.cels)), [sky, canopy]);
await until("the sprite to open", async () => (await pageText()).includes("Opened e2e-tree from Aseprite"));
step("the sprite opened in the app");

const clicked = await until("Export to Aseprite", () => evaluate(`(() => {
  const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Export to Aseprite" && !b.disabled);
  b?.click();
  return !!b;
})()`));
assert.ok(clicked);
const result = await message("result");
assert.ok(result.header.layers.length > 0 && result.blobs.length > 0, "the result has animated layers");
step(`Export to Aseprite sent a sealed result (${result.header.layers.length} layer(s), ${result.blobs.length} blob(s))`);
// The answer shows in a toast for a moment: watch for it rather than poll.
await evaluate(`new MutationObserver((_, o) => {
  if (document.body.textContent.includes("Added by e2e")) (window.confirmed = true), o.disconnect();
}).observe(document.body, { subtree: true, childList: true, characterData: true })`);
// Another sprite opens while Aseprite is still writing this one: it waits for the answer.
const second = part === "link" ? await aseprite() : null;
if (second) {
  second.handOver(true);
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!second.received.length && ase.peers.web, "another session took over during an export");
}
send({ t: "applied", id: result.header.id, ok: true, message: "Added by e2e" });
await until("the app to confirm", () => evaluate("window.confirmed === true"));
step(`the app showed Aseprite's answer${second ? ", and a sprite opened meanwhile waited for it" : ""}`);

const tabIdsNow = () => evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.dataset.tab)`);
const frontTab = () => evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').dataset.tab`);
/** Closes tab `id`, which has nothing unsaved. */
const closeTab = async (id) => {
  await evaluate(`document.querySelector('[role="tab"][data-tab="${id}"] button[aria-label^="Close"]').click()`);
  await until("the tab to close", async () => !(await tabIdsNow()).includes(id));
};

if (part === "link") {
  // A second Aseprite session: a tab of the same window, no question, and the first one's tab stays.
  assert.equal((await second.message("hello")).header.needSprite, true);
  second.send({ ...sprite(null), name: "e2e-second" }, [sky, canopy]);
  await until("the second sprite to open", async () => (await pageText()).includes("Opened e2e-second from Aseprite"));
  assert.deepEqual((await pages()).map((p) => p.id), [firstPage], "a second window opened");
  const [treeTab, secondTab, ...more] = await tabIdsNow();
  assert.ok(treeTab && secondTab && !more.length, "one tab for each sprite");
  assert.equal(await frontTab(), secondTab);
  // A quiet re-handoff (Aseprite reconnected) of the first session changes nothing.
  const heardFirst = ase.received.length;
  ase.handOver(false);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(ase.received.length, heardFirst, "a quiet handoff took the window");
  assert.equal(await frontTab(), secondTab);
  step("a second session opened in a new tab of the same window; the first kept its tab");

  // Show app for the first: its tab again, not another copy.
  ase.handOver(true);
  assert.equal((await ase.message("hello", heardFirst)).header.needSprite, false, "asked for the first sprite again");
  await until("the first sprite's tab", async () => (await frontTab()) === treeTab);
  // Show app while its link is healthy, with another tab in front.
  await evaluate(`document.querySelector('[role="tab"][data-tab="${secondTab}"]').click()`);
  await until("the second sprite's tab", async () => (await frontTab()) === secondTab);
  ase.handOver(true);
  await until("the first sprite's tab", async () => (await frontTab()) === treeTab);
  assert.deepEqual(await tabIdsNow(), [treeTab, secondTab]);
  assert.equal((await pages()).length, 1);
  step("Show app brings a session's own tab to the front");
  await evaluate(`document.querySelector('[role="tab"][data-tab="${secondTab}"] button[aria-label^="Close"]').click()`);
  await until("the second sprite's tab to close", async () => (await tabIdsNow()).length === 1);
  second.ws.close();

  // Two sprites at once: the second waits until the first is here. Each comes over its own
  // connection, so either can be first.
  const both = [await aseprite(), await aseprite()];
  for (const s of both) s.handOver(true);
  const oneOf = await until("a hello to one of them", () => both.find((s) => s.received.some((m) => m.header.t === "hello")));
  const twoOf = both.find((s) => s !== oneOf);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(twoOf.received.length, 0, "the second took over before the first one's sprite came");
  oneOf.send({ ...sprite(null), name: "e2e-one-of" }, [sky, canopy]);
  await twoOf.message("hello");
  twoOf.send({ ...sprite(null), name: "e2e-two-of" }, [sky, canopy]);
  await until("both sprites", async () => (await tabIdsNow()).length === 3);
  assert.equal((await pages()).length, 1);
  step("two sprites opened at once each get a tab");
  // Show app once its tab was closed: the sprite comes again.
  const twoTab = await frontTab();
  await closeTab(twoTab);
  const heardTwo = twoOf.received.length;
  twoOf.handOver(true);
  assert.equal((await twoOf.message("hello", heardTwo)).header.needSprite, true);
  twoOf.send({ ...sprite(null), name: "e2e-two-of" }, [sky, canopy]);
  await until("the sprite again", async () => (await tabIdsNow()).length === 3);
  step("Show app after closing a session's tab opens its sprite again");
  for (const id of (await tabIdsNow()).filter((t) => t !== treeTab)) await closeTab(id);
  oneOf.ws.close();
  twoOf.ws.close();
}

/** Another editor window, with a session's link or none (e2e-app.mjs). */
const openWindow = async (link = "") => {
  const known = new Set((await pages()).map((p) => p.id));
  app.stdin.write(`window ${link}\n`);
  const win = await attach(await until("another window", async () => (await pages()).find((p) => !known.has(p.id))));
  // Its first, blank page is "complete" too.
  await until("it to load", () => win.evaluate(`location.protocol === "app:" && document.readyState === "complete" && document.body.innerText.length > 0`));
  return win;
};
/** Saves page `id`'s edits now, rather than wait for autosave. */
const saveNow = async (id) => {
  const n = saves;
  app.stdin.write(`save ${id}\n`);
  await until("the edits to be saved", () => saves > n);
};

if (part === "link" && !process.env.APP) {
  // Closing a window closes its art, as in any art app: a tab with unsaved edits asks first.
  // Cancel keeps the window; Save writes the project file, then it closes and autosave lets go
  // of its tabs. The sprite as it came from Aseprite has nothing to save, and a tab the first
  // window has open too (this one restored it from the same autosave) stays, with that window.
  const closer = await aseprite();
  const win = await openWindow(closer.link);
  await closer.message("hello");
  closer.send({ ...sprite(null), name: "e2e-close" }, [sky, canopy]);
  await until("e2e-close to open", async () => (await win.evaluate("document.body.innerText")).includes("Opened e2e-close from Aseprite"));
  const act = async (line, done) => {
    app.stdin.write(`${line}\n`);
    await until(line, done);
  };
  const n = pasted;
  const count = `document.querySelectorAll('[role="tab"]').length`;
  const before = await win.evaluate(count);
  await act(`paste ${win.id}`, () => pasted > n);
  await until("the pasted image's tab", async () => (await win.evaluate(count)) === before + 1);
  await act(`paste-as-layer ${win.id}`, () => pasted > n + 1);
  await until("the pasted layer", () => win.evaluate(`/\\bPasted\\b/.test(document.body.innerText)`));
  const tabIdsIn = (ev) => ev(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.dataset.tab)`);
  const firstTabs = await tabIdsIn(evaluate);
  const closeTabs = await tabIdsIn(win.evaluate);
  const own = closeTabs.filter((id) => !firstTabs.includes(id));
  assert.ok(own.length === 2 && closeTabs.length > 2, `the window's tabs: ${closeTabs}, the first window's: ${firstTabs}`);
  app.stdin.write("answer 1\n");
  await act(`close-asks ${win.id}`, () => asked.length === 1);
  assert.match(asked[0], /^Do you want to save the changes you made to “/);
  await new Promise((r) => setTimeout(r, 500));
  assert.ok((await pages()).some((p) => p.id === win.id), "closed although Cancel was picked");
  const file = join(tmp, "e2e-close.pxshader.json");
  app.stdin.write(`save-to ${file}\nanswer 0\n`);
  await act(`close-asks ${win.id}`, async () => !(await pages()).some((p) => p.id === win.id));
  assert.equal(asked.length, 2, `asked about a tab with nothing to save, or the first window's: ${asked}`);
  assert.ok(JSON.parse(readFileSync(file, "utf8")).layers, "the saved project file");
  const kept = await evaluate(`new Promise((res) => (indexedDB.open("pixel-shader-rework").onsuccess = (e) => {
    const docs = e.target.result.transaction("docs").objectStore("docs");
    const got = ${JSON.stringify(closeTabs)}.map((id) => docs.get("tab:" + id));
    let n = got.length;
    for (const g of got) g.onsuccess = () => --n || res(${JSON.stringify(closeTabs)}.filter((_, i) => got[i].result));
  }))`);
  assert.deepEqual(kept, closeTabs.filter((id) => !own.includes(id)), "autosave kept the closed window's own tabs, or let go of the first window's");
  win.cdp.close();
  closer.ws.close();
  step("closing a window asks about unsaved tabs (Cancel keeps it), saves to a file, and its tabs don't come back");

  // Closing an unsaved tab, and another sprite opens while the question is up: Save saves that tab.
  {
    const n = asked.length;
    const p = pasted;
    app.stdin.write(`paste ${firstPage}\n`);
    await until("the pasted image's tab", async () => pasted > p && (await tabIdsNow()).length === 2);
    const mine = await frontTab();
    app.stdin.write(`paste-as-layer ${firstPage}\n`);
    await until("the pasted layer", () => evaluate(`/\\bPasted\\b/.test(document.body.innerText)`));
    const file = join(tmp, "e2e-question.pxshader.json");
    app.stdin.write(`save-to ${file}\nanswer hold\n`);
    await evaluate(`document.querySelector('[role="tab"][data-tab="${mine}"] button[aria-label^="Close"]').click()`);
    await until("the question", () => asked.length > n);
    const other = await aseprite();
    other.handOver(true);
    await other.message("hello");
    other.send({ ...spriteMessage(null), name: "e2e-meanwhile" }, [sky, canopy]);
    await until("the other sprite in front", async () => (await tabIdsNow()).length === 3 && (await frontTab()) !== mine);
    const theirs = await frontTab();
    app.stdin.write("answer 0\n");
    await until("the tab to close", async () => !(await tabIdsNow()).includes(mine));
    assert.match(readFileSync(file, "utf8"), /"Pasted"/, "saved the tab that opened in front");
    await closeTab(theirs);
    other.ws.close();
    step("Save on a tab being closed saves that tab, not a sprite that opened during the question");
  }
}

if (part !== "link") {
  // Pasting in the first window, as the clipboard and the macOS menu do (e2e-app.mjs).
  const paste = async (what, target = firstPage) => {
    const n = pasted;
    app.stdin.write(`${what} ${target}\n`);
    await until(what, () => pasted > n);
  };
  const tabs = () => evaluate(`document.querySelectorAll('[role="tab"]').length`);
  const layerRows = () => evaluate(`document.body.innerText.match(/\\bPasted\\b/g)?.length ?? 0`);
  const cmdShiftV = `dispatchEvent(new KeyboardEvent("keydown", { key: "V", metaKey: true, ctrlKey: true, shiftKey: true }))`;
  const before = await tabs();
  /** What IndexedDB holds: the tab list, and the number of layers of tab `id`. */
  const stored = (id, ev = evaluate) => until("the saved tabs", () => ev(`new Promise((res) => {
    setTimeout(() => res(null), 2000);
    const open = indexedDB.open("pixel-shader-rework");
    open.onerror = () => res(null);
    open.onsuccess = () => {
      const docs = open.result.transaction("docs").objectStore("docs");
      const index = docs.get("tabs");
      const tab = docs.get(${JSON.stringify(`tab:${id}`)});
      tab.onsuccess = () => res({ tabs: index.result?.order.length, active: index.result?.active, layers: tab.result?.layers.order.length });
    };
  })`).catch(() => null));
  /** After the stub's reload: the editor with its update button, and its tabs restored. Never the page from before it. */
  const reloaded = (ev = evaluate, tabs = before + 1) =>
    until("the reloaded editor", () => ev(`!window.seen && !!${restart} && (${!tabs} || document.querySelectorAll('[role="tab"]').length === ${tabs}) && (window.seen = true)`));
  const tab = (id) => `document.querySelector('[role="tab"][data-tab="${id}"]')`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // The first window's tabs, once an image was pasted into one of its own, and a second window.
  let tabIds, active, sprite, stuck;
  const pastedTabs = async () => {
    tabIds = await tabIdsNow();
    active = await frontTab();
    sprite = tabIds.find((id) => id !== active);
  };

  if (part === "updates") {
    // ⌘⇧V, then text: the next image paste is a plain one again, so it opens in a new tab.
    await evaluate(cmdShiftV);
    await paste("paste-text");
    await paste("paste");
    await until("the pasted image's tab", async () => (await tabs()) === before + 1);
    assert.equal(await layerRows(), 0);
    step("after ⌘⇧V and a text paste, an image paste opens a new tab");
    // ⌘⇧V on macOS: the keydown, then the menu item's handler. One layer.
    await evaluate(cmdShiftV);
    await paste("paste-as-layer");
    await until("the pasted layer", async () => (await layerRows()) === 1);
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(await layerRows(), 1, "pasted once");
    assert.equal(await tabs(), before + 1);
    step("⌘⇧V pastes once, as a layer");

    // Paste as Layer from the menu, and Restart to update the moment the layer shows:
    // the edit is in IndexedDB when the update installs (the stub reloads, which drops
    // what autosave was still waiting to save).
    await pastedTabs();
    await evaluate(`new MutationObserver((_, o) => {
      if ((document.body.innerText.match(/\\bPasted\\b/g)?.length ?? 0) < 2) return;
      o.disconnect();
      ${restart}.click();
    }).observe(document.body, { subtree: true, childList: true, characterData: true })`);
    await paste("paste-as-layer");
    await until("the update to install", () => installed);
    const { tabs: savedTabs, layers } = await stored(active);
    assert.deepEqual({ tabs: savedTabs, layers }, { tabs: before + 1, layers: 3 }, "the pasted tab: its picture and two pasted layers");
    step("Paste as Layer from the menu adds a layer; Restart to update saves it before installing");

    await reloaded();
    /** Once `n` pasted layers show: switch to tab `to` and Restart to update at once. */
    const leaveAndRestart = (n, to) => evaluate(`new MutationObserver((_, o) => {
      if ((document.body.innerText.match(/\\bPasted\\b/g)?.length ?? 0) < ${n}) return;
      o.disconnect();
      ${tab(to)}.click();
      ${restart}.click();
    }).observe(document.body, { subtree: true, childList: true, characterData: true })`);

    // Ctrl+Shift+V on Windows and Linux: the keys themselves (main.mjs turns them into Paste as Layer).
    installed = false;
    await paste("ctrl-shift-v");
    await until("the layer from Ctrl+Shift+V", async () => (await layerRows()) === 3);
    await sleep(1000);
    assert.equal(await layerRows(), 3, "pasted once");
    step("Ctrl+Shift+V pastes once, as a layer");

    // An edit, a switch to another tab, and Restart to update at once: the tab we left is saved.
    await leaveAndRestart(4, sprite);
    await paste("paste-as-layer");
    await until("the update to install", () => installed);
    assert.deepEqual(await stored(active), { tabs: before + 1, active: sprite, layers: 5 }, "the tab we left, with its new layers");
    step("Restart to update right after a tab switch saves the tab left");

    // The tab we leave can't be saved (a full disk, say): no restart, and the app says so.
    await reloaded();
    installed = false;
    const spriteLayers = (await stored(sprite)).layers;
    await evaluate(`(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (key === ${JSON.stringify(`tab:${sprite}`)}) throw new DOMException("Simulated full disk", "QuotaExceededError");
        return put.call(this, value, key);
      };
      window.unbreak = () => (IDBObjectStore.prototype.put = put);
    })()`);
    await leaveAndRestart(1, active);
    await paste("paste-as-layer");
    await until("the autosave warning", async () => (await pageText()).includes("Autosave failed (Simulated full disk)"));
    await sleep(1500);
    assert.equal(installed, false, "installed although a tab wasn't saved");
    assert.ok(!(await pageText()).includes("Couldn't restart to update"), "said busy as well as that the save failed");
    await evaluate(`unbreak(); ${restart}.click()`);
    await until("the update to install", () => installed);
    assert.equal((await stored(sprite)).layers, spriteLayers + 1);
    step("a tab that can't be saved stops Restart to update; once it saves, the update installs");

    // The session's window closed and handed to the crashed one, which loads again (as after the app
    // restarts, nothing of it in sessionStorage): the reconnect takes up the restored tab, with its
    // unexported layer, and old packets stay refused.
    await reloaded();
    const second = await openWindow();
    second.cdp.close();
    const crashed = crashes;
    app.stdin.write(`crash ${second.id}\n`);
    await until("the crash", () => crashes > crashed);
    app.stdin.write(`close ${firstPage}\n`);
    await until("the window to close", async () => !(await pages()).some((p) => p.id === firstPage));
    const heard = ase.received.length;
    ase.handOver(true);
    assert.equal((await message("hello", heard)).header.needSprite, false, "asked for the sprite again");
    assert.equal((await pages()).length, 1, "a window opened next to the crashed one");
    const again = await attach((await pages())[0]);
    live = again;
    await reloaded(again.evaluate);
    assert.deepEqual(await again.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.dataset.tab)`), tabIds, "the restored tabs, no new one");
    await again.evaluate(`window.imported = false; new MutationObserver(() => {
      if (document.body.innerText.includes("e2e-tree from Aseprite")) window.imported = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true })`);
    ase.ws.send(ase.sent[0]); // the first sprite, replayed
    await sleep(1500);
    assert.equal(await again.evaluate("window.imported"), false, "a replayed sprite was taken");
    await again.evaluate(`${tab(sprite)}.click()`);
    await until("Export to Aseprite", () => again.evaluate(`(() => {
      const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Export to Aseprite" && !b.disabled);
      b?.click();
      return !!b;
    })()`));
    const exported = await message("result", heard);
    assert.ok(exported.header.layers.length > 0 && exported.header.id !== result.header.id);
    send({ t: "applied", id: exported.header.id, ok: true, message: "Added again by e2e" });
    await until("the app to confirm", async () => (await again.evaluate("document.body.innerText")).includes("Added again by e2e"));
    step("a session's window opened again takes up its restored tab: no replays, Export to Aseprite works");

    // Its tab closed (the last one, so it's emptied) and another image opened there: the session
    // opened again doesn't take that image up as its sprite, it asks Aseprite for the sprite.
    // Each asks first (they hold unsaved edits): Don't Save.
    app.stdin.write("answer 2\n");
    for (const id of [active, sprite]) {
      await again.evaluate(`${tab(id)}.querySelector('button[aria-label^="Close"]').click()`);
      await until("the tab to close", () => again.evaluate(`!${tab(id)}`));
    }
    await paste("paste", again.id);
    await until("the pasted image", async () => (await again.evaluate(`!!document.querySelector('[role="tab"] img')`)));
    const pastedTab = await again.evaluate(`document.querySelector('[role="tab"]').dataset.tab`);
    await until("the pasted image saved", async () => (await stored(pastedTab, again.evaluate))?.layers === 1);
    const third = await openWindow(); // the last one closing quits the app on Windows and Linux
    app.stdin.write(`close ${again.id}\n`);
    await until("the window to close", async () => !(await pages()).some((p) => p.id === again.id));
    const heardAgain = ase.received.length;
    ase.handOver(true);
    assert.equal((await message("hello", heardAgain)).header.needSprite, true, "took up the image opened in its closed tab");
    assert.deepEqual((await pages()).map((p) => p.id), [third.id]);
    live = third;
    await reloaded(third.evaluate, 1);
    assert.deepEqual(await third.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.dataset.tab)`), [pastedTab]);
    step("once its tab is closed, a session opened again asks Aseprite for the sprite, not the image opened there since");

    // An install that fails (electron-updater's own, with nothing downloaded): the window says so,
    // and the button opens the release page instead.
    const download = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Download update")`;
    installed = false;
    app.stdin.write("install-fails\n");
    await sleep(500);
    await third.evaluate(`${restart}.click()`);
    await until("the install failure said", async () => (await third.evaluate("document.body.innerText")).includes("Couldn't install the update. Download it instead."));
    await until("Download update", () => third.evaluate(`!!${download} && !${restart}`));
    assert.equal(installed, false);
    await third.evaluate(`${download}.click()`);
    await until("the release page", () => opened.length);
    assert.deepEqual(opened, ["https://github.com/emiltracht/pixel-shader/releases/latest"]);
    step("an install that fails says so, and the button becomes Download update, which opens the release page");

    // A download deleted since (a cleaned-up cache): no install at all, which would remove the AppImage and put nothing back.
    opened.length = 0;
    app.stdin.write("update-gone\n");
    await until("Restart to update", () => third.evaluate(`!!${restart}`));
    await third.evaluate(`${restart}.click()`);
    await until("Download update", () => third.evaluate(`!!${download} && !${restart}`));
    assert.equal(installed, false, "installed although the download was gone");
    step("an update whose download is gone isn't installed: the button becomes Download update");
  }

  if (part === "windows") {
    await paste("paste");
    await until("the pasted image's tab", async () => (await tabs()) === before + 1);
    await pastedTabs();
    await saveNow(firstPage);
    // Two clicks at once: one flush, one install.
    await reloaded();
    stuck = await openWindow();
    await reloaded(stuck.evaluate, 0); // its own tabs
    installed = false;
    const once = installs;
    await evaluate(`${restart}.click(); ${restart}.click()`);
    await until("the update to install", () => installed);
    await sleep(1500);
    assert.equal(installs, once + 1, "two clicks, two installs");
    step("two clicks on Restart to update install once");

    // An edit here while the other window is slow to answer (paused in the debugger): saved before installing.
    await reloaded();
    await reloaded(stuck.evaluate, 0);
    installed = false;
    const activeLayers = (await stored(active)).layers;
    const rows = await layerRows();
    await stuck.call("Debugger.enable");
    await stuck.call("Debugger.pause");
    await evaluate(`${restart}.click()`);
    await sleep(1000);
    await paste("paste-as-layer");
    await until("the pasted layer", async () => (await layerRows()) === rows + 1);
    await stuck.call("Debugger.resume").catch(() => {});
    await stuck.call("Debugger.disable");
    await until("the update to install", () => installed);
    assert.equal((await stored(active)).layers, activeLayers + 1, "the edit made while the other window was slow");
    step("an edit made while another window is slow to answer is saved before the update installs");

    // While the other window is slow, another window opens (with the saved tabs) and gets
    // an edit: that window wasn't asked to save, so the update waits for it.
    await reloaded();
    await reloaded(stuck.evaluate, 0);
    installed = false;
    const lateLayers = (await stored(active)).layers;
    await stuck.call("Debugger.enable");
    await stuck.call("Debugger.pause");
    await evaluate(`${restart}.click()`);
    const late = await aseprite();
    const lateWindow = await openWindow(late.link);
    await late.message("hello");
    await reloaded(lateWindow.evaluate);
    const pastedRows = `document.body.innerText.match(/\\bPasted\\b/g)?.length ?? 0`;
    const lateRows = await lateWindow.evaluate(pastedRows);
    await paste("paste-as-layer", lateWindow.id);
    await until("the pasted layer", async () => (await lateWindow.evaluate(pastedRows)) === lateRows + 1);
    await stuck.call("Debugger.resume").catch(() => {});
    await stuck.call("Debugger.disable");
    await until("the update to install", () => installed);
    assert.equal((await stored(active)).layers, lateLayers + 1, "the edit in the window that opened during Restart to update");
    lateWindow.cdp.close();
    app.stdin.write(`close ${lateWindow.id}\n`);
    await until("the window to close", async () => !(await pages()).some((p) => p.id === lateWindow.id));
    late.ws.close();
    step("an edit in a window that opened while another was slow to answer is saved before the update installs");
    stuck.cdp.close();
  }

  if (part === "busy") {
    await paste("paste");
    await until("the pasted image's tab", async () => (await tabs()) === before + 1);
    await pastedTabs();
    await until("the pasted image saved", async () => (await stored(active))?.layers === 1);
    stuck = await openWindow();
    await reloaded(stuck.evaluate, 0);
    // An attempt that works, for the late reply below to come from.
    await evaluate(`${restart}.click()`);
    await until("the update to install", () => installed);

    // A window that doesn't answer: no restart, whatever an earlier attempt's late reply says,
    // and not once it answers late either. A crashed one has nothing to save.
    await reloaded();
    await reloaded(stuck.evaluate, 0);
    installed = false;
    app.stdin.write("answer-within 2000\n"); // not 10 s, to not sit through it
    const hang = stuck.call("Runtime.evaluate", { expression: "for (const end = Date.now() + 4000; Date.now() < end;);" }).catch(() => {});
    await sleep(500);
    await evaluate(`window.busy = false; new MutationObserver((_, o) => {
      if (document.body.innerText.includes("Couldn't restart to update: a window is still busy")) (window.busy = true), o.disconnect();
    }).observe(document.body, { subtree: true, childList: true, characterData: true }); ${restart}.click()`);
    await sleep(500);
    app.stdin.write(`stale ${stuck.id}\n`);
    await sleep(1500);
    assert.equal(installed, false, "an earlier attempt's reply counted");
    await hang;
    await sleep(1500);
    assert.equal(installed, false, "installed although a window didn't answer in time");
    assert.equal(await evaluate("window.busy"), true, "giving up said nothing");
    stuck.cdp.close();
    app.stdin.write(`crash ${stuck.id}\n`);
    await sleep(1000);
    await evaluate(`${restart}.click()`);
    await until("the update to install", () => installed, 15_000);
    step("Restart to update gives up on a window that doesn't answer in time and says so, and skips a crashed one");
  }

  if (part === "tabs") {
    // Two sessions, each with an unexported edit in a window of its own. The windows share one tab
    // list, and the one that saves last leaves out the other's tab; opened again, as after a
    // restart, each session still takes up its own edited tab.
    const linked = [];
    for (const name of ["e2e-one", "e2e-two"]) {
      const s = await aseprite();
      const win = await openWindow(s.link);
      assert.equal((await s.message("hello")).header.needSprite, true);
      s.send({ ...spriteMessage(null), name }, [sky, canopy]);
      await until(`${name} to open`, async () => (await win.evaluate("document.body.innerText")).includes(`Opened ${name} from Aseprite`));
      const id = await win.evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').dataset.tab`);
      await saveNow(win.id);
      linked.push({ s, win, id, layers: await until(`${name} saved`, async () => (await stored(id, win.evaluate))?.layers) });
    }
    // The second window saves first, the first last.
    for (const { win, id, layers } of [...linked].reverse()) {
      await paste("paste-as-layer", win.id);
      await until("the pasted layer", () => win.evaluate(`/\\bPasted\\b/.test(document.body.innerText)`));
      await saveNow(win.id);
      await until("the pasted layer saved", async () => (await stored(id, win.evaluate))?.layers === layers + 1);
    }
    const order = await linked[0].win.evaluate(`new Promise((res) => (indexedDB.open("pixel-shader-rework").onsuccess = (e) => {
      const index = e.target.result.transaction("docs").objectStore("docs").get("tabs");
      index.onsuccess = () => res(index.result.order);
    }))`);
    assert.ok(order.includes(linked[0].id) && !order.includes(linked[1].id), `the tab list has the second session's tab: ${order}`);
    for (const { win } of linked) {
      app.stdin.write(`close ${win.id}\n`);
      await until("the window to close", async () => !(await pages()).some((p) => p.id === win.id));
    }
    for (const l of linked.reverse()) {
      const { s, id } = l;
      const heard = s.received.length;
      const win = await openWindow(s.link);
      assert.equal((await s.message("hello", heard)).header.needSprite, false, "asked Aseprite for the sprite: its edited tab is lost");
      live = l.win = win;
      await until("its tab", () => win.evaluate(`!!${tab(id)}`));
      await win.evaluate(`${tab(id)}.click()`);
      await until("its tab with its pasted layer", () => win.evaluate(`${tab(id)}.ariaSelected === "true" && /\\bPasted\\b/.test(document.body.innerText)`));
    }
    step("two sessions whose windows each saved the tab list without the other's tab take up their own edited tabs when opened again");

    // A third session's saved tab, missing from both windows' tab lists. main.mjs hands a link to a
    // window by setting its hash; these steps do the same.
    const x = await aseprite();
    const winX = await openWindow(x.link);
    await x.message("hello");
    x.send({ ...spriteMessage(null), name: "e2e-x" }, [sky, canopy]);
    await until("e2e-x to open", async () => (await winX.evaluate("document.body.innerText")).includes("Opened e2e-x from Aseprite"));
    const xTab = await winX.evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').dataset.tab`);
    await saveNow(winX.id);
    await until("e2e-x saved", async () => (await stored(xTab, winX.evaluate))?.layers);
    winX.cdp.close();
    app.stdin.write(`close ${winX.id}\n`);
    await until("the window to close", async () => !(await pages()).some((p) => p.id === winX.id));
    const tabIdsOf = (win) => win.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.dataset.tab)`);
    const handTo = (win, s) => win.evaluate(`location.hash = ${JSON.stringify(`aseprite=${s.link}`)}`);

    // A window with a saved tab and a new empty one in front gets that session: it opens next to
    // them, and the saved tab stays, in the window and in IndexedDB.
    const [w1, w2] = linked.map((l) => l.win);
    const kept = linked[0].id;
    const w1Before = (await tabIdsOf(w1)).length;
    await w1.evaluate(`document.querySelector('button[aria-label="New tab"]').click()`);
    await until("the new empty tab", async () => (await tabIdsOf(w1)).length === w1Before + 1);
    let heardX = x.received.length;
    await handTo(w1, x);
    assert.equal((await x.message("hello", heardX)).header.needSprite, false, "asked Aseprite for the sprite");
    await sleep(1000);
    const w1Tabs = await tabIdsOf(w1);
    assert.ok(w1Tabs.includes(kept) && w1Tabs.includes(xTab), `the window's tabs: ${w1Tabs}`);
    assert.ok((await stored(kept, w1.evaluate))?.layers, "the saved tab's autosave was deleted");
    step("a session handed to a window with an empty tab in front opens next to its saved tabs, which stay saved");

    // The same link twice, the second while the first still reads the tab (IndexedDB held busy by
    // a write here): the session takes up its saved tab, and never asks Aseprite for the sprite.
    heardX = x.received.length;
    await w2.evaluate(`indexedDB.open("pixel-shader-rework").onsuccess = (e) => {
      const docs = e.target.result.transaction("docs", "readwrite").objectStore("docs");
      const end = Date.now() + 1500;
      (function hold() { docs.get("tabs").onsuccess = () => Date.now() < end && hold(); })();
    }`);
    await handTo(w2, x);
    await sleep(300);
    await handTo(w2, x);
    await x.message("hello", heardX);
    await sleep(1500);
    const hellos = x.received.slice(heardX).filter((m) => m.header.t === "hello");
    assert.ok(hellos.every((m) => m.header.needSprite === false), "asked Aseprite for the sprite: its saved tab is lost");
    await until("its tab", async () => (await tabIdsOf(w2)).includes(xTab));
    step("the same link again while its tab still loads takes up the saved tab");
    x.ws.close();

    // For quitting (below): the window it asks first has an unsaved edit.
    await paste("paste-as-layer");
    await until("the pasted layer", async () => (await layerRows()) > 0);
  }
}

// Closing its window in Aseprite closes the sprite here (the extension asks about what that would
// lose: link-test.lua): only its tab while other art is open, the whole window when there's none.
if (part === "closing") {
  const win = await openWindow();
  const openHere = async (name, message = sprite(B.docToProject(first.doc, first.cels)), art = [sky, canopy]) => {
    const s = await aseprite();
    await win.evaluate(`location.hash = "aseprite=${s.link}"`);
    await s.message("hello");
    s.send({ ...message, name }, art);
    await until(`${name} to open`, async () => (await win.evaluate("document.body.innerText")).includes(`Opened ${name} from Aseprite`));
    return s;
  };
  const tabs = () => win.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.dataset.tab)`);
  const front = () => win.evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').dataset.tab`);
  const open = async () => (await pages()).some((p) => p.id === win.id);
  /** What Aseprite last heard closing would lose. */
  const risk = (s) => {
    const { edited, layers } = s.received.filter((m) => m.header.t === "edited").at(-1)?.header ?? {};
    return `${edited ? "edits" : ""}${layers ? "+layers" : ""}`;
  };
  const risks = (s, want) => until(`Aseprite to hear "${want}"`, () => risk(s) === want);
  /** An edit: the document's name. */
  const edit = async (name) => {
    await win.evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
    await until("the name field", () => win.evaluate(`!!document.querySelector('[role="tab"] input')`));
    await win.evaluate(`(() => { const i = document.querySelector('[role="tab"] input'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); })()`);
    await until("the edit", async () => (await win.evaluate("document.querySelector('[role=\"tab\"][aria-selected=\"true\"]').innerText")).includes(name));
  };
  const count = (s, t) => s.received.filter((m) => m.header.t === t).length;
  /** Asks to close, which it doesn't: something would be lost. */
  const kept = async (s, message, why) => {
    const n = count(s, "kept");
    s.send({ t: "close", ...message });
    await until(`an answer (${why})`, () => count(s, "kept") > n || count(s, "closed"));
    assert.ok(count(s, "kept") > n && (await open()) && s.peers?.web, `closed although ${why}`);
  };
  const written = async (s, id) => {
    s.send({ t: "export", id });
    await until("the export", () => s.received.some((m) => m.header.t === "result" && m.header.id === id));
    s.send({ t: "applied", id, ok: true, message: `Added ${id}` });
  };

  // Other art open (the start tab gets a sprite of its own): only the tab goes.
  const stays = await openHere("e2e-stays");
  const staysTab = await front();
  // A sprite saved by a newer version isn't opened: exporting it would lose what this one doesn't know.
  {
    const tabsBefore = await tabs();
    const s = await aseprite();
    await win.evaluate(`location.hash = "aseprite=${s.link}"`);
    await s.message("hello");
    const project = B.docToProject(first.doc, first.cels).replace('"behaviour":"leaves"', '"behaviour":"fromthefuture"');
    s.send({ ...sprite(project), name: "e2e-newer" }, [sky, canopy]);
    await until("the app to refuse it", async () => (await win.evaluate("document.body.innerText")).includes("animated with a newer version of Pixel Shader. Update the app to change it."));
    assert.deepEqual(await tabs(), tabsBefore, "it opened all the same");
    // One it knows opens as usual, and can be exported.
    const known = { ...sprite(B.docToProject(first.doc, first.cels)), name: "e2e-newer" };
    const opened = (what) => until(what, async () => (await win.evaluate("document.body.innerText")).includes(`${what} e2e-newer from Aseprite`));
    s.send(known, [sky, canopy]);
    await opened("Opened");
    await written(s, "known");
    // Sent again with a newer animation while its tab is open: that isn't exported over.
    s.send({ ...sprite(project), name: "e2e-newer" }, [sky, canopy]);
    await new Promise((r) => setTimeout(r, 500));
    s.send({ t: "export", id: "over" });
    await until("the export to be refused", () => s.received.some((m) => m.header.t === "unsent" && m.header.id === "over"));
    s.send(known, [sky, canopy]);
    await opened("Updated");
    await written(s, "again");
    // Refused, then opened again by a version that may know it: the tab from before doesn't take its place.
    const again = async (what) => {
      const after = await tabs();
      assert.ok(after.length === before.length + 1 && before.every((t) => after.includes(t)), what);
    };
    const reload = async (change) => {
      await saveNow(win.id);
      const hellos = count(s, "hello");
      before = await tabs();
      await win.evaluate(`(() => { const k = "pixel-shader:aseprite", v = JSON.parse(sessionStorage.getItem(k)); sessionStorage.setItem(k, JSON.stringify({ ...v, ...${JSON.stringify(change)} })); })()`);
      await win.call("Page.reload");
      await until("the link after a reload", () => count(s, "hello") > hellos);
      assert.equal(s.received.filter((m) => m.header.t === "hello").at(-1).header.needSprite, true, "the sprite isn't asked for");
    };
    let before;
    s.send({ ...sprite(project), name: "e2e-newer" }, [sky, canopy]);
    await new Promise((r) => setTimeout(r, 500));
    await reload({});
    s.send({ ...known, n: 7 }, [sky, canopy]);
    await opened("Opened");
    await again("a refused animation opened in the tab from before");
    await written(s, "after an update");
    assert.equal(s.received.filter((m) => m.header.t === "result").at(-1).header.n, 7, "the export doesn't say which sprite it's from");
    // A tab a newer app kept may be damaged: it's left alone, and the sprite opens in one of its own.
    await reload({ by: "9999.0.0" });
    s.send(known, [sky, canopy]);
    await opened("Opened");
    await again("the sprite took over a newer app's tab");
    await written(s, "fresh tab");
    s.ws.close();
    step("a sprite animated with a newer version isn't opened or exported over, and says to update the app");
  }
  const drops = await openHere("e2e-drops");
  const dropsTab = await front();
  assert.notEqual(dropsTab, staysTab);
  assert.equal(risk(drops), "", "a sprite just opened counts as edited");
  await edit("renamed");
  await risks(drops, "edits");
  await kept(drops, {}, "it has edits nobody was asked about");
  drops.send({ t: "asking" });
  await new Promise((r) => setTimeout(r, 300));
  await edit("renamed again");
  await kept(drops, { discard: true }, "it was edited after the question");
  drops.send({ t: "asking" });
  drops.send({ t: "close", discard: true });
  await until("its tab to close", async () => !(await tabs()).includes(dropsTab));
  assert.ok((await tabs()).includes(staysTab) && (await open()), "more than the sprite's tab closed");
  await until("the link to end", () => count(drops, "closed") === 1 && drops.peers?.web === false);
  stays.ws.close();
  drops.ws.close();
  step("closed in Aseprite with other art open: only the sprite's tab closes, without the changes that were asked about, never newer ones");

  // On its own: exported first, then the window goes. A still picture with no animation, so
  // nothing but the link remembers across a reload that it was edited.
  app.stdin.write("answer 2\n"); // tabs autosave brought back ask
  const still = sprite(null);
  const s = await openHere("e2e-last", { ...still, layers: [still.layers[0]] }, [sky]);
  const mine = await front();
  for (const id of (await tabs()).filter((t) => t !== mine)) {
    await win.evaluate(`document.querySelector('[role="tab"][data-tab="${id}"] button[aria-label^="Close"]').click()`);
    await until("the tab to close", async () => !(await tabs()).includes(id));
  }
  await win.evaluate(`document.querySelector('[role="tab"][data-tab="${mine}"]').click()`);
  const reload = async () => {
    await saveNow(win.id);
    const n = count(s, "hello");
    await win.call("Page.reload");
    await until("the link after a reload", () => count(s, "hello") > n);
    assert.equal(s.received.filter((m) => m.header.t === "hello").at(-1).header.needSprite, false);
  };
  await edit("edited");
  await risks(s, "edits");
  await reload();
  assert.equal(risk(s), "edits", "a reload forgot that the sprite doesn't have the edits");
  await kept(s, {}, "it was edited before a reload");
  await written(s, "one");
  await risks(s, "");
  await reload();
  assert.equal(risk(s), "", "a reload forgot that the sprite has the edits");

  // A layer added here isn't in the sprite after an export either. (A paste of its own, not the clipboard's.)
  await win.evaluate(`(async () => {
    const c = new OffscreenCanvas(4, 4);
    c.getContext("2d").fillRect(0, 0, 4, 4);
    const data = new DataTransfer();
    data.items.add(new File([await c.convertToBlob()], "layer.png", { type: "image/png" }));
    window.dispatchEvent(new Event("paste-as-layer"));
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data }));
  })()`);
  await risks(s, "edits+layers");
  await written(s, "two");
  await risks(s, "+layers");
  await kept(s, {}, "it has a layer the sprite doesn't");
  const n = asked.length;
  s.send({ t: "asking" });
  s.send({ t: "close", discard: true });
  await until("the window to close", async () => !(await open()));
  assert.equal(asked.length, n, `asked again: ${asked.slice(n)}`);
  win.cdp.close();
  s.ws.close();
  step("closed in Aseprite with nothing else open: a reload and an export keep track of what the sprite has, then the window closes");
}

if (process.env.SHOT) {
  const { data } = await live.call("Page.captureScreenshot", { format: "png" });
  writeFileSync(process.env.SHOT, Buffer.from(data, "base64"));
  step(`screenshot: ${process.env.SHOT}`);
}

// ---- offline: nothing but the app's own files (app://, read by main.mjs from
// web/) and the relay on this computer. (A packaged build has no request log.)
if (process.env.APP) {
  assert.equal(readFileSync(join(tmp, "config/Pixel Shader/aseprite-app"), "utf8"), process.env.APP);
  step("packaged build: it wrote where the extension starts it from");
  cdp.close();
  ase.ws.close();
  process.exit(0);
}
const web = pathToFileURL(join(here, "web")).href + "/";
const local = (url) => url.startsWith(web) || /^(app:\/\/pixel-shader\/|wss?:\/\/127\.0\.0\.1:47321\/|data:|blob:)/.test(url);
const away = requests.filter((r) => !local(r.url));
const where = (url) => (url.startsWith(web) ? "file://…/desktop/web" : url.replace(/^(\w+:\/\/[^/]+).*/, "$1"));
console.log(`     ${requests.length} requests: ${[...new Set(requests.map((r) => where(r.url)))].join(", ")}`);
assert.deepEqual(away, [], "requests that left the computer");
assert.ok(requests.some((r) => r.url.startsWith("app://pixel-shader/")) && requests.some((r) => r.url.startsWith(`ws://127.0.0.1:${PORT}/s/${ase.sid}?role=web`)),
  "the log saw the app's files and its link");
step("every request stayed on this computer");

if (part === "tabs") {
  // Quitting asks one window at a time (each window's unsaved tabs, in turn): Cancel stops the
  // quit with every window open; Don't Save lets it quit.
  const exited = new Promise((res) => app.once("exit", res));
  const windows = (await pages()).length;
  const askedBefore = asked.length;
  app.stdin.write("answer 1\nquit\n");
  await until("the question", () => asked.length > askedBefore);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(asked.length, askedBefore + 1, `asked in several windows at once: ${asked.slice(askedBefore)}`);
  assert.equal((await pages()).length, windows, "a window closed although Cancel was picked");
  app.stdin.write("answer 2\nquit\n");
  await Promise.race([exited, new Promise((_, rej) => setTimeout(() => rej(new Error("the app didn't quit")), 30_000))]);
  step(`quitting asks one window at a time: Cancel keeps all ${windows} open, Don't Save quits`);
}
cdp.close();
ase.ws.close();
process.exit(0);
