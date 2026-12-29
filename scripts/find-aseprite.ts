import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Aseprite's program, where it's usually installed (or $ASEPRITE), to run Lua in it headless. */
export const findAseprite = () => [
  process.env.ASEPRITE, join(homedir(), ".local/bin/aseprite"), "/usr/local/bin/aseprite", "/usr/bin/aseprite",
  join(homedir(), "Library/Application Support/Steam/steamapps/common/Aseprite/Aseprite.app/Contents/MacOS/aseprite"),
  "/Applications/Aseprite.app/Contents/MacOS/aseprite", "C:/Program Files/Aseprite/Aseprite.exe",
].find((p) => p && existsSync(p));

/** How long Aseprite may take to get to its script, and to quit after it. */
const START = 15_000, QUIT = 3_000;

/**
 * Runs a Lua script in it, headless, and answers what it printed. On a Mac one of several
 * started at the same moment sometimes gets stuck in AppKit's launch: before its script, for
 * good (it's stopped and started again), or after it, for ten minutes (it's stopped, and how
 * the script went counts).
 */
export async function runAseprite(bin: string, script: string): Promise<string> {
  const started = `${script}.started`, ended = `${script}.ended`, wrapper = `${script}.run.lua`;
  writeFileSync(wrapper, `io.open(${JSON.stringify(started)}, "wb"):close()
local ok, err = pcall(dofile, ${JSON.stringify(script)})
local f = io.open(${JSON.stringify(ended)}, "wb")
f:write(ok and "ok" or "failed")
f:close()
if not ok then error(err, 0) end
`);
  for (let tries = 1; ; tries++) {
    rmSync(started, { force: true });
    rmSync(ended, { force: true });
    const { code, out } = await new Promise<{ code: number | null; out: string }>((done, fail) => {
      const child = spawn(bin, ["-b", "--script", wrapper], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "", quit: ReturnType<typeof setTimeout> | undefined;
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const stuck = setTimeout(() => existsSync(started) || child.kill("SIGKILL"), START);
      const look = setInterval(() => { if (existsSync(ended)) quit ??= setTimeout(() => child.kill("SIGKILL"), QUIT); }, 500);
      child.on("error", fail).on("close", (code) => {
        clearTimeout(stuck);
        clearInterval(look);
        clearTimeout(quit);
        done({ code, out });
      });
    });
    if (existsSync(started) || code === 0) {
      // Stopped after its script: that one's result, not the stop, says how it went.
      if (code === 0 || (code === null && existsSync(ended) && readFileSync(ended, "utf8") === "ok")) return out;
      throw new Error(`Aseprite stopped (${code}):\n${out}`);
    }
    if (tries === 3) throw new Error(`Aseprite didn't start its script in ${START / 1000} s, three times:\n${out}`);
  }
}
