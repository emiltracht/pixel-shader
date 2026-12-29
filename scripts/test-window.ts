// The editor window inside Aseprite, used as a person would, headless: the
// extension as it's packed, with a stand-in for Aseprite's windows
// (scripts/lua/window.lua) that draws them into images. Skipped when Aseprite
// isn't installed.
//
//   SHOTS=dir   keeps pictures of the window there
//   QUICK=1     every fourth mode
//   SHARDS=2 SHARD=0   every second part of window-test.lua only (npm test runs both halves side by side)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeSampleDoc } from "../src/sample";
import { docToAse, writeAse } from "../src/aseWrite";
import { findAseprite, runAseprite } from "./find-aseprite";
import { compiledEngine } from "./test-checks";

export async function run() {
  const bin = findAseprite();
  const data = bin && [join(dirname(bin), "../Resources/data"), join(dirname(bin), "data"), join(dirname(bin), "../share/aseprite/data"), "/usr/share/aseprite/data"].find((d) => existsSync(join(d, "extensions/aseprite-theme/theme.xml")));
  if (!bin || !data) return { failed: false, out: "window: Aseprite not found, not checked\n" };
  const { packedFiles, extensionFiles } = (await import(join(process.cwd(), "scripts/build-extension.mjs"))) as {
    packedFiles: (config: string, files: Map<string, Uint8Array>) => Map<string, Uint8Array>; extensionFiles: (engine?: string) => Map<string, Uint8Array>;
  };
  const dir = mkdtempSync(join(tmpdir(), "ps-window-"));
  try {
    const ext = join(dir, "ext");
    mkdirSync(ext);
    for (const [f, bytes] of packedFiles('return { appUrl = "https://pixel-shader.com", relayUrl = "", version = "0.0.0" }\n', extensionFiles(compiledEngine()))) writeFileSync(join(ext, f), bytes);
    const sample = makeSampleDoc();
    const { w, h, data: px } = sample.image!;
    writeFileSync(join(dir, "exported.aseprite"), await writeAse(docToAse(sample, 1)));
    writeFileSync(join(dir, "scene.bin"), new Uint8Array(px.buffer, px.byteOffset, px.byteLength));
    const q = (s: string) => JSON.stringify(s);
    writeFileSync(join(dir, "run.lua"), `ROOT, EXT, DATA, OUT, SHOTS, QUICK, SHARDS, SHARD, EXPORTED, SCENE = ${q(process.cwd())}, ${q(ext)}, ${q(data)}, ${q(join(dir, "out.txt"))}, ${q(process.env.SHOTS ?? "")}, ${!!process.env.QUICK}, ${Number(process.env.SHARDS ?? 1)}, ${Number(process.env.SHARD ?? 0)}, ${q(join(dir, "exported.aseprite"))}, { ${q(join(dir, "scene.bin"))}, ${w}, ${h} }
dofile(ROOT .. "/scripts/lua/window-test.lua")`);
    let printed = "";
    try {
      printed = await runAseprite(bin, join(dir, "run.lua"));
    } catch (e) {
      printed = String(e);
    }
    const out = existsSync(join(dir, "out.txt")) ? readFileSync(join(dir, "out.txt"), "utf8") : "";
    const done = out.includes("done\n");
    return { failed: !done || /^FAIL/m.test(out), out: out.replace("done\n", "") + (done ? "" : `FAIL window: the script stopped early\n${printed}\n`) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { failed, out } = await run();
  process.stdout.write(out);
  process.exit(failed ? 1 : 0);
}
