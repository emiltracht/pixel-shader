// Keeps the Aseprite extension up to date: the app ships the newest one (build.mjs puts it in
// web/extension.json) and writes it over an older copy that's installed already. It never installs
// one that isn't there, never goes back a version, and leaves alone what isn't the published
// extension in a plain folder: a link, a copy from the repository, another build. The settings
// Aseprite keeps next to it (__pref.lua) aren't touched.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = /^\d+\.\d+\.\d+$/;
/** What's written, in this order: package.json has the version, so one that stopped partway is done again. */
const FILES = ["plugin.lua", "LICENSE", "package.json"];
/** A file on its way in. */
const STAGED = ".pixel-shader-new";
/** There while an app writes the files, so two (with a profile each) never do at once. */
const LOCK = "pixel-shader.lock";
/** After this long, it's one a crash left. */
const LEFT = 60_000;

const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] < y[i];
};
/** The website a build of the extension opens: the published ones share it. */
const site = (lua) => lua.match(/appUrl = "([^"]*)"/)?.[1];

/** Aseprite's folder for its user, from Electron's appData. */
export const asepriteFolder = (appData, platform = process.platform) => join(appData, platform === "linux" ? "aseprite" : "Aseprite");

/** The extension in web/extension.json: { version, files: { name: text } }. */
export function shippedExtension(file) {
  const { version, files } = JSON.parse(readFileSync(file, "utf8"));
  if (!VERSION.test(version) || FILES.some((f) => typeof files?.[f] !== "string") || JSON.parse(files["package.json"]).version !== version) throw new Error("the extension in this app is damaged");
  return { version, files };
}

/**
 * The copy in Aseprite's folder: its version, and whether the app may replace it. Null when there's
 * none.
 */
export function installedExtension(folder, shipped) {
  const dir = join(folder, "extensions", "pixel-shader");
  let info;
  try {
    info = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
  const plain = (path, kind) => {
    const s = lstatSync(path, { throwIfNoEntry: false });
    return !!s && (kind === "folder" ? s.isDirectory() : s.isFile());
  };
  const read = (f) => (plain(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
  const version = typeof info?.version === "string" && VERSION.test(info.version) ? info.version : null;
  const ours = !!version && info.name === "pixel-shader" && info.publisher === "emilpixels" &&
    [folder, join(folder, "extensions"), dir].every((d) => plain(d, "folder")) && ["package.json", "plugin.lua"].every((f) => plain(join(dir, f))) &&
    // Up to 0.9.8 the address was in a file of its own.
    (site(read("plugin.lua")) ?? site(read("config.lua"))) === site(shipped.files["plugin.lua"]);
  return { dir, version, ours, old: ours && older(version, shipped.version) };
}

/** Writes a file in full next to `path`, then renames it over: Aseprite reads the old one or the new one. */
function replace(path, text) {
  const staged = path + STAGED;
  try {
    const fd = openSync(staged, "w", 0o644);
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(staged, path);
  } catch (err) {
    rmSync(staged, { force: true });
    throw err;
  }
}

/**
 * Replaces an older copy: "updated", or "current" when the one there is this version or newer.
 * "none" when there's nothing it may replace. Throws when it couldn't be written, or another app is
 * at it.
 */
export function updateExtension(folder, shipped) {
  const state = () => {
    const have = installedExtension(folder, shipped);
    return !have?.ours ? "none" : have.old ? have.dir : "current";
  };
  const dir = state();
  if (dir === "none" || dir === "current") return dir;
  const lock = join(dir, LOCK);
  const left = statSync(lock, { throwIfNoEntry: false });
  if (left && Date.now() - left.mtimeMs > LEFT) rmSync(lock, { force: true });
  closeSync(openSync(lock, "wx"));
  try {
    const now = state(); // another app may just have done it
    if (now !== dir) return now;
    // The other Lua files of an older copy stay: Aseprite reads some only when a window opens, so one
    // that's running keeps working. The new plugin.lua has its own in it.
    for (const f of FILES) replace(join(dir, f), shipped.files[f]);
  } finally {
    rmSync(lock, { force: true });
  }
  return "updated";
}

/** Whether the person wants that, kept in `file`: null until they were asked. */
export function keepSetting(file) {
  let keep = null;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")).keep;
    if (typeof saved === "boolean") keep = saved;
  } catch {
    /* not asked yet */
  }
  return {
    get: () => keep,
    set(value) {
      keep = value;
      try {
        writeFileSync(file, JSON.stringify({ keep }));
      } catch (err) {
        console.warn("Aseprite extension:", err);
      }
    },
  };
}
