// Packs aseprite/pixel-shader into public/pixel-shader.aseprite-extension (a
// zip), with the app and relay addresses of this build baked into config.lua,
// so the copy downloaded from the site works without any setup.
import JSZip from "jszip";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "aseprite/pixel-shader");

export async function buildExtension(outPath, envOverrides = {}, { compression = "DEFLATE" } = {}) {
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
  for (const f of readdirSync(src)) {
    if (f === "config.lua") continue;
    zip.file(f, readFileSync(join(src, f)));
  }
  zip.file("config.lua", `-- Built ${new Date().toISOString().slice(0, 10)}.\nreturn {\n  appUrl = ${lua(appUrl)},\n  relayUrl = ${lua(relayUrl)},\n  desktopRelay = ${lua(desktopRelay)},\n  version = ${lua(version)},\n}\n`);
  const out = outPath || join(root, "public/pixel-shader.aseprite-extension");
  const zipBytes = await zip.generateAsync({ type: "nodebuffer", compression });
  writeFileSync(out, zipBytes);
  return { version, out, appUrl, relayUrl, bytes: zipBytes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version, out, appUrl, relayUrl } = await buildExtension(process.argv[2]);
  console.log(`extension ${version}: ${out} (app ${appUrl}, relay ${relayUrl || "not set"})`);
}
