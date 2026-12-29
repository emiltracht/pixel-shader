// Fails when what the extension ships changed since a commit but its version
// didn't go up: the desktop app and Aseprite tell two copies apart by it. The
// engine, the modes and the presets are part of it (scripts/build-extension.mjs).
//
//   npm run check:extension            against origin/main
//   npm run check:extension -- HEAD^1  against another commit
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.argv[2] ?? "origin/main";
const git = (args) => execFileSync("git", args, { cwd: root, maxBuffer: 1 << 30 });
const versionIn = (text) => JSON.parse(text).version;
const PACKAGE = "aseprite/pixel-shader/package.json";
const now = versionIn(readFileSync(join(root, PACKAGE), "utf8"));
const was = versionIn(git(["show", `${base}:${PACKAGE}`]).toString());

/** Negative when `a` is the older version. */
const compare = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

if (compare(now, was) > 0) {
  console.log(`extension ${was} -> ${now}`);
} else if (compare(now, was) < 0) {
  console.error(`The extension's version went down, from ${was} to ${now} (${PACKAGE}).`);
  process.exitCode = 1;
} else {
  // The same version: it has to be the same extension, built the way that commit builds it.
  const dir = mkdtempSync(join(tmpdir(), "ps-version-"));
  try {
    execFileSync("tar", ["-x", "-C", dir], { input: git(["archive", base]) });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const files = async (at) => (await import(pathToFileURL(join(at, "scripts/build-extension.mjs")).href)).extensionFiles();
    const [a, b] = [await files(dir), await files(root)];
    const changed = [...new Set([...a.keys(), ...b.keys()])].filter((f) => !a.has(f) || !b.has(f) || !Buffer.from(a.get(f)).equals(Buffer.from(b.get(f))));
    if (changed.length) {
      console.error(`The extension changed (${changed.join(", ")}) but is still ${now}. Raise "version" in ${PACKAGE}.`);
      process.exitCode = 1;
    } else console.log(`extension ${now}: unchanged`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
