// Packs aseprite/pixel-shader into public/pixel-shader.aseprite-extension (a
// zip), with the app and relay addresses of this build baked into config.lua,
// so the copy downloaded from the site works without any setup. The engine of
// the window inside Aseprite is compiled from src/native/index.ts on the way.
// All the Lua goes into one file, plugin.lua: a copy is always one version,
// also when it's replaced while Aseprite runs.
import JSZip from "jszip";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileLua } from "./lua/compile.mjs";
import { decode } from "./png.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "aseprite/pixel-shader");
const icons = join(root, "src/assets/mode-icons");

/** The drawn mode icons as Lua: Aseprite asks the user before a script may
 * open a picture file, even its own, so they can't ship as PNGs. */
function iconsLua() {
  const rows = [];
  for (const f of readdirSync(icons).sort()) {
    if (!f.endsWith(".png")) continue;
    const { w, h, px } = decode(readFileSync(join(icons, f)));
    rows.push(`  ${f.slice(0, -4)} = { w = ${w}, h = ${h}, rgba = "${Buffer.from(px).toString("hex")}" },`);
  }
  return `return {\n${rows.join("\n")}\n}\n`;
}

/** Every file of the extension but config.lua, by its path in it: the same from a checkout with Windows line endings. `engine`: compiled already, or it's done here. */
export function extensionFiles(engine = compileLua("src/native/index.ts").code) {
  const files = new Map();
  const set = (f, text) => files.set(f, Buffer.from(text.replaceAll("\r\n", "\n")));
  for (const f of readdirSync(src).sort()) if (f !== "config.lua") set(f, readFileSync(join(src, f), "utf8"));
  set("engine.lua", engine);
  set("icons.lua", iconsLua());
  return files;
}

/** Text as a Lua string that reads as it is. */
function luaText(s) {
  if (s.includes("\r")) throw new Error("a carriage return would change in a Lua string");
  let level = "=";
  while (s.includes(`]${level}]`)) level += "=";
  return `[${level}[\n${s}]${level}]`;
}

/** The extension as it ships, by path: plugin.lua with every other Lua file in it, the package and the license. */
export function packedFiles(config, files = extensionFiles()) {
  const text = (f) => Buffer.from(files.get(f)).toString("utf8");
  const lua = [...files.keys()].filter((f) => f.endsWith(".lua") && f !== "plugin.lua").sort();
  const { version } = JSON.parse(text("package.json"));
  const rows = [...lua.map((f) => [f, text(f)]), ["config.lua", config]].map(([f, s]) => `  [${JSON.stringify(f)}] = ${luaText(s)},\n`);
  const packed = new Map([["plugin.lua", Buffer.from(`-- Pixel Shader for Aseprite ${version}\nlocal PACKED = {\n${rows.join("")}}\n\n${text("plugin.lua")}`)]]);
  for (const [f, data] of files) if (!f.endsWith(".lua")) packed.set(f, data);
  return packed;
}

export async function buildExtension(outPath, envOverrides = {}, { compression = "DEFLATE", engine } = {}) {
  // .env files the way Vite reads them (only the two keys used here).
  const overrides = { ...process.env, ...envOverrides };
  const env = { ...overrides };
  for (const f of [".env", ".env.production", ".env.local", ".env.production.local"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split("\n")) {
      const m = line.match(/^\s*(VITE_RELAY_URL|VITE_APP_URL)\s*=\s*"?([^"\n]*)"?\s*$/);
      if (m && !overrides[m[1]]) env[m[1]] = m[2].trim();
    }
  }
  // Production always opens the public site. (Vercel's production URL can be
  // its *.vercel.app domain rather than the custom one, so it is never used.)
  const SITE = "https://pixel-shader.com";
  const appUrl = env.VERCEL_ENV === "production" ? SITE : env.VITE_APP_URL || SITE;
  const relayUrl = env.VITE_RELAY_URL || "";
  /** The desktop app's relay (PORT in desktop/relay.mjs; its npm test checks they agree). */
  const desktopRelay = "http://127.0.0.1:47321";
  const version = JSON.parse(readFileSync(join(src, "package.json"), "utf8")).version;
  const lua = (s) => JSON.stringify(s); // a JSON string is a valid Lua string here

  const zip = new JSZip();
  const config = `return {\n  appUrl = ${lua(appUrl)},\n  relayUrl = ${lua(relayUrl)},\n  desktopRelay = ${lua(desktopRelay)},\n  version = ${lua(version)},\n}\n`;
  for (const [f, data] of packedFiles(config, extensionFiles(engine))) zip.file(f, data);
  const out = outPath || join(root, "public/pixel-shader.aseprite-extension");
  const zipBytes = await zip.generateAsync({ type: "nodebuffer", compression });
  writeFileSync(out, zipBytes);
  return { version, out, appUrl, relayUrl, bytes: zipBytes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version, out, appUrl, relayUrl } = await buildExtension(process.argv[2]);
  console.log(`extension ${version}: ${out} (app ${appUrl}, relay ${relayUrl || "not set"})`);
}
