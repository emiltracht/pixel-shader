import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Aseprite's program, where it's usually installed (or $ASEPRITE), to run Lua in it headless. */
export const findAseprite = () => [
  process.env.ASEPRITE, join(homedir(), ".local/bin/aseprite"), "/usr/local/bin/aseprite", "/usr/bin/aseprite",
  join(homedir(), "Library/Application Support/Steam/steamapps/common/Aseprite/Aseprite.app/Contents/MacOS/aseprite"),
  "/Applications/Aseprite.app/Contents/MacOS/aseprite", "C:/Program Files/Aseprite/Aseprite.exe",
].find((p) => p && existsSync(p));
