// npm test (in desktop/): the local relay, with real sockets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild"; // the root package's
import { lauxlib, lua, lualib, to_luastring } from "fengari";
import JSZip from "jszip"; // the root package's
import WebSocket from "ws";
import { replaceAppImage } from "./appimage.mjs";
import { buildExtension } from "../scripts/build-extension.mjs";
import { asepriteFolder, installedExtension, keepSetting, shippedExtension, updateExtension } from "./extension.mjs";
import { recentFiles } from "./recent.mjs";
import { offerOnMac, PATCH_WAIT } from "./updates.mjs";
import { PORT, startRelay } from "./relay.mjs";

const root = path(import.meta.dirname, "..");
const APP = "app://pixel-shader";
const SID = "0123456789abcdef0123456789abcdef";
const LINK = `${SID}.${"A".repeat(43)}`;
const TOKEN = randomBytes(32);
const opened = [];
const server = await startRelay({ appOrigin: APP, token: TOKEN, onOpen: (link, show) => opened.push({ link, show }), port: 0 });
const base = `ws://127.0.0.1:${server.address().port}`;
const tmp = mkdtempSync(path(tmpdir(), "ps-desktop-test-"));
test.after(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

// The app's wire format (src/bridge/wire.ts), bundled for Node.
await build({
  entryPoints: [path(root, "src/bridge/wire.ts")],
  bundle: true, platform: "node", format: "esm", outfile: path(tmp, "wire.mjs"), logLevel: "warning",
});
const wire = await import(pathToFileURL(path(tmp, "wire.mjs")).href);
/** The extension's handoff: the header sealed with `key` as Aseprite seals (wire.ts can seal as either side). */
const handoff = (header, key = TOKEN) => {
  const [packet] = new wire.Channel(key, wire.FROM_ASEPRITE, wire.FROM_APP).seal(wire.encodeMessage(header));
  return JSON.stringify({ t: "open", sealed: Buffer.from(packet).toString("base64url") });
};

/** A socket that keeps every text message and how it closed. */
function join(role, origin, sid = SID) {
  const ws = new WebSocket(`${base}/s/${sid}?role=${role}`, origin ? { origin } : {});
  ws.texts = [];
  ws.binaries = [];
  ws.on("message", (d, binary) => (binary ? ws.binaries : ws.texts).push(binary ? d : d.toString()));
  ws.closed = new Promise((res) => ws.on("close", (code) => res(code)));
  ws.ready = new Promise((res, rej) => {
    ws.on("open", res);
    ws.on("unexpected-response", (_req, r) => rej(new Error(String(r.statusCode))));
    ws.on("error", rej);
  });
  return ws;
}
const until = async (f) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(f(), "timed out");
};
const peers = (ws) => ws.texts.filter((t) => t.startsWith("{")).map((t) => JSON.parse(t)).at(-1);

test("peers, forwarding both ways, ping", async () => {
  const ase = join("aseprite");
  await ase.ready;
  await until(() => peers(ase));
  assert.deepEqual(peers(ase), { t: "peers", aseprite: true, web: false });
  const web = join("web", APP);
  await web.ready;
  await until(() => peers(ase)?.web && peers(web));
  assert.deepEqual(peers(web), { t: "peers", aseprite: true, web: true });
  ase.send(Buffer.from([1, 2, 3]));
  web.send(Buffer.from([4, 5]));
  await until(() => web.binaries.length && ase.binaries.length);
  assert.deepEqual([...web.binaries[0]], [1, 2, 3]);
  assert.deepEqual([...ase.binaries[0]], [4, 5]);
  web.send("ping");
  await until(() => web.texts.includes("pong"));
  web.close();
  await until(() => peers(ase)?.web === false);
  ase.close();
});

test("a new socket replaces the old one with 4000", async () => {
  const a = join("web", APP);
  await a.ready;
  const b = join("web", APP);
  await b.ready;
  assert.equal(await a.closed, 4000);
  b.close();
});

test("a message over 1 MB closes the socket", async () => {
  const ws = join("aseprite");
  await ws.ready;
  ws.send(Buffer.alloc((1 << 20) + 1));
  assert.equal(await ws.closed, 1009);
});

test("websites, and anything but the app as web, are refused", async () => {
  await assert.rejects(join("aseprite", "https://example.com").ready, /403/);
  await assert.rejects(join("web", "http://localhost:5173").ready, /403/);
  await assert.rejects(join("web").ready, /403/);
  await assert.rejects(join("web", "ws://127.0.0.1").ready, /403/);
  await assert.rejects(join("aseprite", APP).ready, /403/);
  await assert.rejects(join("aseprite", "null").ready, /403/);
  await assert.rejects(join("aseprite", undefined, "nothex").ready, /404/);
  const viaWs = join("aseprite", "ws://127.0.0.1:47321");
  await viaWs.ready;
  viaWs.close();
});

test("request targets that aren't a session are refused, and the relay keeps running", async () => {
  const port = server.address().port;
  const status = (target) => new Promise((res, rej) => {
    const s = connect(port, "127.0.0.1", () =>
      s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`));
    let got = "";
    s.on("data", (d) => (got += d)).on("close", () => res(got.split(" ")[1])).on("error", rej);
  });
  assert.equal(await status("//[::1"), "400");
  assert.equal(await status(`//other/s/${SID}?role=web`), "404");
  assert.equal(await status("*"), "404");
  const ase = join("aseprite");
  await ase.ready;
  ase.close();
});

test("the open message is taken only from Aseprite, sealed with the token, for its own session, with a valid link", async () => {
  const other = "f".repeat(32);
  const ase = join("aseprite");
  const web = join("web", APP);
  await Promise.all([ase.ready, web.ready]);
  opened.length = 0;
  web.send(handoff({ t: "open", link: LINK, show: true }));
  ase.send(JSON.stringify({ t: "open", link: LINK, show: true })); // not sealed
  ase.send(handoff({ t: "open", link: LINK, show: true }, randomBytes(32))); // another key
  ase.send(JSON.stringify({ t: "open", sealed: "AAAA" }));
  ase.send(handoff({ t: "open", link: `${other}.${"A".repeat(43)}`, show: true }));
  ase.send(handoff({ t: "open", link: `${SID}.short`, show: true }));
  ase.send(handoff({ t: "open", link: `${LINK}&relay=x`, show: true }));
  ase.send("{not json");
  ase.send(handoff({ t: "open", link: LINK, show: "yes" }));
  ase.send(handoff({ t: "open", link: LINK, show: true }));
  await until(() => opened.length >= 2);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(opened, [{ link: LINK, show: false }, { link: LINK, show: true }]);
  assert.ok(server.hasAseprite(SID));
  ase.close();
  web.close();
  await until(() => !server.hasAseprite(SID));
});

/** Runs desktop/link-test.lua (link.lua in a fake Aseprite); returns what it reported. */
function runLinkTest(token, nextToken) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const file = path(import.meta.dirname, "link-test.lua");
  if (lauxlib.luaL_loadbuffer(L, readFileSync(file), null, to_luastring("@link-test.lua")) !== lua.LUA_OK) throw new Error(lua.lua_tojsstring(L, -1));
  lua.lua_createtable(L);
  for (const name of ["wire", "common", "link"]) {
    lua.lua_pushstring(L, readFileSync(path(root, `aseprite/pixel-shader/${name}.lua`)));
    lua.lua_setfield(L, -2, to_luastring(name));
  }
  lua.lua_pushstring(L, token);
  const reports = [];
  lua.lua_pushjsfunction(L, (l) => {
    reports.push([lua.lua_tojsstring(l, 1), lua.lua_tojsstring(l, 2)]);
    return 0;
  });
  // ChaCha20-Poly1305 from Node: fengari's integers are 32-bit, and crypto.lua's Poly1305 needs Aseprite's
  // 64-bit ones. (scripts/test-bridge.ts checks crypto.lua against wire.ts in Aseprite.)
  lua.lua_pushjsfunction(L, (l) => {
    const [key, nonce, plain] = [1, 2, 3].map((i) => lua.lua_tolstring(l, i));
    const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
    lua.lua_pushstring(l, Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
    return 1;
  });
  lua.lua_pushstring(L, nextToken);
  if (lua.lua_pcall(L, 5, 0, 0) !== lua.LUA_OK) throw new Error(lua.lua_tojsstring(L, -1));
  return reports;
}

test("the extension (link.lua): the web flow without the app, a sealed handoff the relay takes with it", async (t) => {
  const reports = runLinkTest(TOKEN, randomBytes(32));
  assert.deepEqual(reports.filter(([kind]) => kind === "fail"), []);
  const handoffs = reports.filter(([kind]) => kind === "handoff").map(([, text]) => text);
  assert.equal(handoffs.length, 3);
  const nonces = handoffs.map((text) => Buffer.from(JSON.parse(text).sealed, "base64url").subarray(0, 12).toString("hex"));
  assert.equal(new Set(nonces).size, 3, "one session's handoffs get different nonces");
  // The fake system's random bytes are all 1s: the session id and key are known.
  const sid = "01".repeat(16);
  const link = `${sid}.${Buffer.alloc(32, 1).toString("base64url")}`;
  const ase = join("aseprite", undefined, sid);
  t.after(() => ase.close());
  await ase.ready;
  opened.length = 0;
  for (const text of handoffs) ase.send(text);
  await until(() => opened.length === 3);
  assert.deepEqual(opened, [{ link, show: true }, { link, show: false }, { link, show: true }]);
  // Sealed with another token, the same messages are ignored.
  let wrong = 0;
  const other = await startRelay({ appOrigin: APP, token: randomBytes(32), onOpen: () => wrong++, port: 0 });
  const stranger = new WebSocket(`ws://127.0.0.1:${other.address().port}/s/${sid}?role=aseprite`);
  t.after(() => (stranger.close(), other.close()));
  await new Promise((r) => stranger.once("open", r));
  for (const text of handoffs) stranger.send(text);
  stranger.send("ping");
  await new Promise((r) => stranger.on("message", (d) => String(d) === "pong" && r())); // after the handoffs
  assert.equal(wrong, 0);
});

test("the extension (link.lua): after the app restarts, the handoff is sealed with its new token", async (t) => {
  const next = randomBytes(32);
  const reports = runLinkTest(TOKEN, next);
  assert.deepEqual(reports.filter(([kind]) => kind === "fail"), []);
  const [rotated] = reports.filter(([kind]) => kind === "rotated").map(([, text]) => text);
  const sid = "01".repeat(16);
  /** What a relay holding `token` takes from the handoff. */
  const take = async (token) => {
    const got = [];
    const relay = await startRelay({ appOrigin: APP, token, onOpen: (link, show) => got.push({ link, show }), port: 0 });
    t.after(() => relay.close());
    const ws = new WebSocket(`ws://127.0.0.1:${relay.address().port}/s/${sid}?role=aseprite`);
    t.after(() => ws.close());
    await new Promise((r) => ws.once("open", r));
    ws.send(rotated);
    ws.send("ping");
    await new Promise((r) => ws.on("message", (d) => String(d) === "pong" && r()));
    return got;
  };
  assert.deepEqual(await take(next), [{ link: `${sid}.${Buffer.alloc(32, 1).toString("base64url")}`, show: false }]);
  assert.deepEqual(await take(TOKEN), []);
});

test("the extension (link.lua): two sessions under one token seal their handoffs with different nonces", () => {
  const nonces = runLinkTest(TOKEN, randomBytes(32)).filter(([kind]) => kind === "session")
    .map(([, text]) => Buffer.from(JSON.parse(text).sealed, "base64url").subarray(0, 12).toString("hex"));
  assert.equal(nonces.length, 2);
  assert.notEqual(nonces[0], nonces[1]);
});

test("the Aseprite extension: only an older published copy is replaced, whole", () => {
  const lua = (version, app = "https://pixel-shader.com") => `-- Pixel Shader ${version}\nappUrl = "${app}"\n`;
  const pkg = (version, more) => JSON.stringify({ name: "pixel-shader", publisher: "emilpixels", version, ...more });
  const shippedFile = path(tmp, "extension.json");
  const ship = (version) => (writeFileSync(shippedFile, JSON.stringify({ version, files: { "plugin.lua": lua(version), "package.json": pkg(version), LICENSE: "MIT" } })), shippedExtension(shippedFile));
  const shipped = ship("0.10.0");
  let n = 0;
  /** An Aseprite folder with these files as its extension. */
  const folder = (files) => {
    const base = path(tmp, `aseprite-${n++}`), dir = path(base, "extensions/pixel-shader");
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of Object.entries(files)) writeFileSync(path(dir, f), text);
    return { base, dir, read: (f) => readFileSync(path(dir, f), "utf8") };
  };
  // As up to 0.9.8 (the address in config.lua), with what Aseprite keeps next to it.
  const old = folder({ "plugin.lua": "old", "config.lua": lua("0.9.8"), "engine.lua": "old engine", "package.json": pkg("0.9.8"), "__pref.lua": "mine", "__info.json": "{}" });
  assert.deepEqual(installedExtension(old.base, shipped), { dir: old.dir, version: "0.9.8", ours: true, old: true });
  assert.equal(updateExtension(old.base, shipped), "updated");
  assert.deepEqual(readdirSync(old.dir).sort(), ["LICENSE", "__info.json", "__pref.lua", "config.lua", "engine.lua", "package.json", "plugin.lua"]);
  assert.equal(old.read("plugin.lua"), lua("0.10.0"));
  assert.equal(JSON.parse(old.read("package.json")).version, "0.10.0");
  assert.equal(old.read("__pref.lua") + old.read("engine.lua"), "mineold engine");
  assert.equal(updateExtension(old.base, shipped), "current");
  assert.equal(updateExtension(old.base, ship("0.9.10")), "current", "it went back a version");
  // Stopped after plugin.lua: done again.
  const half = folder({ "plugin.lua": lua("0.10.0"), "package.json": pkg("0.9.9") });
  assert.equal(updateExtension(half.base, shipped), "updated");
  assert.equal(JSON.parse(half.read("package.json")).version, "0.10.0");
  // Not there, someone else's, from the repository, another build, damaged.
  assert.equal(updateExtension(path(tmp, "no-aseprite"), shipped), "none");
  assert.ok(!existsSync(path(tmp, "no-aseprite")));
  for (const [what, files] of Object.entries({
    publisher: { "plugin.lua": lua("0.9.9"), "package.json": pkg("0.9.9", { publisher: "someone" }) },
    name: { "plugin.lua": lua("0.9.9"), "package.json": pkg("0.9.9", { name: "other" }) },
    repository: { "plugin.lua": "M.load", "config.lua": lua("dev", "http://localhost:5173"), "package.json": pkg("0.9.9") },
    "no address": { "plugin.lua": "?", "package.json": pkg("0.9.9") },
    version: { "plugin.lua": lua("0.9.9"), "package.json": pkg("0.9") },
    damaged: { "plugin.lua": lua("0.9.9"), "package.json": "{" },
  })) {
    const f = folder(files);
    assert.equal(updateExtension(f.base, shipped), "none", what);
    assert.equal(f.read("plugin.lua"), files["plugin.lua"], what);
  }
  if (process.platform !== "win32") {
    // Linked from elsewhere: the folder, or a file in it.
    const real = folder({ "plugin.lua": lua("0.9.9"), "package.json": pkg("0.9.9") });
    const linked = path(tmp, "aseprite-linked");
    mkdirSync(path(linked, "extensions"), { recursive: true });
    symlinkSync(real.dir, path(linked, "extensions/pixel-shader"));
    const file = folder({ "package.json": pkg("0.9.9") });
    symlinkSync(path(real.dir, "plugin.lua"), path(file.dir, "plugin.lua"));
    for (const base of [linked, file.base]) assert.equal(updateExtension(base, shipped), "none");
    assert.equal(real.read("plugin.lua"), lua("0.9.9"));
    // A folder it can't write to: it says so, and the old copy is whole.
    if (process.getuid() !== 0) {
      chmodSync(real.dir, 0o555);
      assert.throws(() => updateExtension(real.base, shipped));
      chmodSync(real.dir, 0o755);
      assert.equal(real.read("plugin.lua") + real.read("package.json"), lua("0.9.9") + pkg("0.9.9"));
    }
  }
  // Another app is writing it: left alone. One a crash left: over.
  const busy = folder({ "plugin.lua": lua("0.9.9"), "package.json": pkg("0.9.9"), "pixel-shader.lock": "", "plugin.lua.pixel-shader-new": "half" });
  assert.throws(() => updateExtension(busy.base, shipped), { code: "EEXIST" });
  assert.equal(busy.read("plugin.lua.pixel-shader-new") + busy.read("plugin.lua"), "half" + lua("0.9.9"));
  const past = new Date(Date.now() - 120_000);
  utimesSync(path(busy.dir, "pixel-shader.lock"), past, past);
  assert.equal(updateExtension(busy.base, shipped), "updated");
  assert.deepEqual(readdirSync(busy.dir).sort(), ["LICENSE", "package.json", "plugin.lua"]);
  writeFileSync(shippedFile, JSON.stringify({ version: "0.10.0", files: { "plugin.lua": "x" } }));
  assert.throws(() => shippedExtension(shippedFile), /damaged/);
  assert.equal(asepriteFolder("/a", "linux"), path("/a", "aseprite"));
  assert.equal(asepriteFolder("/a", "darwin"), path("/a", "Aseprite"));
  // Asked once: the answer lasts.
  const setting = path(tmp, "keep.json");
  assert.equal(keepSetting(setting).get(), null);
  keepSetting(setting).set(false);
  assert.equal(keepSetting(setting).get(), false);
});

test("a taken port is reported", async () => {
  const blocker = createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  await assert.rejects(startRelay({ appOrigin: APP, token: TOKEN, onOpen() {}, port: blocker.address().port }), { code: "EADDRINUSE" });
  blocker.close();
});

test("the extension looks for the app's relay where it listens", async () => {
  const want = `desktopRelay = "http://127.0.0.1:${PORT}"`;
  assert.ok(readFileSync(path(root, "aseprite/pixel-shader/config.lua"), "utf8").includes(want), "config.lua");
  const tmp = mkdtempSync(path(tmpdir(), "ps-ext-"));
  try {
    const out = path(tmp, "x.aseprite-extension");
    await buildExtension(out, {}, { engine: "-- not compiled: only the config is read here" });
    const built = await (await JSZip.loadAsync(readFileSync(out))).file("plugin.lua").async("string");
    assert.ok(built.includes(want), "the config.lua in the built extension");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("an AppImage update replaces the AppImage, executable, and a failed one leaves it as it was", (t) => {
  const dir = path(tmp, "appimage");
  mkdirSync(dir);
  t.after(() => chmodSync(dir, 0o755));
  const app = path(dir, "Pixel-Shader-arm64.AppImage");
  const download = path(tmp, "download.AppImage");
  writeFileSync(app, "old", { mode: 0o755 });
  writeFileSync(download, "new", { mode: 0o644 });
  const intact = () => {
    assert.equal(readFileSync(app, "utf8"), "old");
    assert.deepEqual(readdirSync(dir), ["Pixel-Shader-arm64.AppImage"], "no staged file left");
  };

  assert.throws(() => replaceAppImage(app, path(tmp, "gone.AppImage")), { code: "ENOENT" });
  intact();
  // The copy stops partway, as on a full disk: a file size limit fails the write after the first few KB.
  const big = path(tmp, "big.AppImage");
  writeFileSync(big, Buffer.alloc(1 << 20, 1));
  const code = `import { replaceAppImage } from ${JSON.stringify(pathToFileURL(path(import.meta.dirname, "appimage.mjs")).href)};
    try { replaceAppImage(${JSON.stringify(app)}, ${JSON.stringify(big)}); } catch (err) { console.log(err.code); }`;
  const limited = `trap '' XFSZ; ulimit -f 8; exec "$0" --input-type=module -e "$1"`;
  assert.equal(execFileSync("bash", ["-c", limited, process.execPath, code], { encoding: "utf8" }).trim(), "EFBIG");
  intact();
  // Root writes to a read-only folder anyway.
  if (process.getuid?.() !== 0) {
    chmodSync(dir, 0o555);
    assert.throws(() => replaceAppImage(app, download), { code: "EACCES" });
    chmodSync(dir, 0o755);
    intact();
  }

  replaceAppImage(app, download);
  assert.equal(readFileSync(app, "utf8"), "new");
  assert.equal(statSync(app).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(dir), ["Pixel-Shader-arm64.AppImage"]);
  assert.equal(existsSync(download), false, "the download is removed once it's in");
});

test("recent files: only files it opens, most recent first, read back only when listed, gone ones dropped", async (t) => {
  const dir = mkdtempSync(path(tmpdir(), "recent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const list = path(dir, "recent.json");
  const a = path(dir, "a.png"), b = path(dir, "b.aseprite"), secret = path(dir, "notes.txt");
  for (const f of [a, b, secret]) writeFileSync(f, "x");
  const recent = recentFiles(list);
  assert.equal(await recent.add(secret), false, "not a file the editor opens");
  const cwd = process.cwd();
  process.chdir(dir); // where a.png is
  assert.equal(await recent.add("a.png").finally(() => process.chdir(cwd)), false, "a relative path");
  assert.equal(await recent.add(path(dir, "missing.png")), false);
  assert.equal(await recent.add(a), true);
  assert.equal(await recent.add(b), true);
  await recent.add(a);
  assert.deepEqual(recent.list().map((f) => f.name), ["a.png", "b.aseprite"]);
  assert.equal(await recent.read(secret), null, "only listed files are read");
  const got = await recent.read(b);
  assert.equal(got.name, "b.aseprite");
  assert.equal(Buffer.from(got.bytes).toString(), "x");
  assert.deepEqual(recentFiles(list).list().map((f) => f.name), ["b.aseprite", "a.png"], "kept, and reading one moves it up");
  rmSync(a);
  assert.equal(await recent.read(a), null);
  assert.deepEqual(recent.list().map((f) => f.name), ["b.aseprite"]);
  recent.remove(b);
  assert.deepEqual(recentFiles(list).list(), []);
  writeFileSync(list, "not json");
  assert.deepEqual(recentFiles(list).list(), [], "a damaged list starts over");
});

test("the installers pack every file the app loads", () => {
  const { files } = JSON.parse(readFileSync(path(import.meta.dirname, "package.json"), "utf8")).build;
  const needed = new Set(["main.mjs", "preload.cjs"]);
  for (const file of needed) {
    const src = readFileSync(path(import.meta.dirname, file), "utf8");
    for (const [, dep] of src.matchAll(/(?:from|import\(|require\()\s*"\.\/([^"]+)"/g)) needed.add(dep);
  }
  for (const file of needed) assert.ok(files.includes(file), `${file} isn't in package.json's build.files, so the installers leave it out`);
});

test("the landing page links to the installers by the names the release gives them", () => {
  const { build } = JSON.parse(readFileSync(path(import.meta.dirname, "package.json"), "utf8"));
  const name = (os, arch, ext) => (build[os].artifactName ?? build.artifactName).replace("${arch}", arch).replace("${ext}", ext);
  const page = readFileSync(path(root, "src/components/DesktopDownload.tsx"), "utf8");
  for (const file of [name("mac", "universal", "dmg"), name("win", "x64", "exe"), name("linux", "x86_64", "AppImage")]) {
    assert.ok(!file.includes("${"), `${file}: a name that changes with each release can't be linked to`);
    assert.ok(page.includes(`"${file}"`), `DesktopDownload.tsx doesn't link to ${file}`);
  }
});

test("the Mac app offers a nightly patch once its build is a week old, a new minor version right away", () => {
  const built = Date.parse("2026-12-01T03:00:00Z");
  assert.equal(offerOnMac("0.2.7", "0.2.8", built, built + PATCH_WAIT - 1), false);
  assert.equal(offerOnMac("0.2.7", "0.2.12", built, built + PATCH_WAIT), true);
  assert.equal(offerOnMac("0.2.7", "0.3.0", built, built + 1), true);
  assert.equal(offerOnMac("0.2.7", "1.0.0", built, built + 1), true);
  // A build that doesn't know its date (a dev build) offers it right away.
  assert.equal(offerOnMac("0.2.7", "0.2.8", 0, built), true);
});
