// Recently opened files, for the start screen (src/components/EmptyTab.tsx):
// their paths, most recent first, in a JSON file in the app's data folder.
// The editor can only read back files on this list, and only by path.
import { readFileSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, sep } from "node:path";

const MAX = 20;
/** Files the editor opens: anything bigger isn't one of them. */
const MAX_BYTES = 512 * 1024 * 1024;
const OPENS = /\.(png|gif|webp|jpe?g|bmp|ase|aseprite|json)$/i;

export function recentFiles(file) {
  let paths = [];
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(saved)) paths = saved.filter((p) => typeof p === "string" && isAbsolute(p) && OPENS.test(p)).slice(0, MAX);
  } catch {
    /* none yet, or unreadable: start over */
  }
  const save = () => {
    try {
      writeFileSync(file, JSON.stringify(paths));
    } catch (err) {
      console.warn("Recent files:", err);
    }
  };
  const home = homedir();
  const folder = (p) => {
    const d = dirname(p);
    return d === home || d.startsWith(home + sep) ? `~${d.slice(home.length)}` : d;
  };
  const bump = (path) => {
    paths = [path, ...paths.filter((p) => p !== path)].slice(0, MAX);
    save();
  };
  return {
    /** What the start screen lists: name and folder (home as ~). */
    list: () => paths.map((path) => ({ path, name: basename(path), folder: folder(path) })),
    /** A file the editor opened from disk. False if it isn't one it opens. */
    async add(path) {
      if (typeof path !== "string" || !isAbsolute(path) || !OPENS.test(path)) return false;
      if (!(await stat(path).then((s) => s.isFile(), () => false))) return false;
      bump(path);
      return true;
    },
    remove(path) {
      const before = paths.length;
      paths = paths.filter((p) => p !== path);
      if (paths.length !== before) save();
    },
    /** A listed file's bytes, and it moves to the top; null if it isn't listed or isn't there any more (then it's dropped). */
    async read(path) {
      if (!paths.includes(path)) return null;
      try {
        const s = await stat(path);
        if (!s.isFile() || s.size > MAX_BYTES) throw new Error("not a file it opens");
        const bytes = await readFile(path);
        bump(path);
        return { name: basename(path), bytes };
      } catch {
        this.remove(path);
        return null;
      }
    },
  };
}
