// npm run build (in desktop/): the web app for the desktop, into desktop/web.
// Like the root `npm run build`, except the app talks to the relay inside the
// desktop app and counts nothing. The extension it offers for download is
// built with the normal settings, so it still opens the public site when the
// desktop app isn't running.
//   --release  (npm run dist) fails unless that extension has https addresses
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip"; // the root package's
import { MODEL_NOTICE, fetchModels } from "./models.mjs";
import { writeIcons } from "./icons.mjs";
import { PORT } from "./relay.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const run = (args, env = process.env) => execFileSync(process.execPath, args, { cwd: root, stdio: "inherit", env });

run(["scripts/check-legal.mjs"]);
run(["scripts/build-extension.mjs"]);
const zip = await JSZip.loadAsync(readFileSync(join(root, "public/pixel-shader.aseprite-extension")));
const extension = Object.fromEntries(await Promise.all(Object.keys(zip.files).map(async (f) => [f, await zip.file(f).async("string")])));
if (process.argv.includes("--release")) {
  const config = extension["plugin.lua"];
  const relay = config.match(/relayUrl = "([^"]*)"/)?.[1];
  const site = config.match(/appUrl = "([^"]*)"/)?.[1];
  if (!relay?.startsWith("https://") || !site?.startsWith("https://")) {
    console.error(`The extension in a release needs the website and its relay for when the app isn't running (it has "${site ?? ""}" and "${relay ?? ""}"). Set VITE_RELAY_URL (and VITE_APP_URL, if not the public site) in .env at the root, or in the environment.`);
    process.exit(1);
  }
}
run(["scripts/third-party-licenses.mjs"]);
run(["node_modules/vite/bin/vite.js", "build", "--outDir", "desktop/web"], {
  ...process.env,
  VITE_RELAY_URL: `http://127.0.0.1:${PORT}`,
  VITE_STATS_URL: "",
});
// When this build was made: the Mac app offers a patch release once its build is a week old (updates.mjs).
writeFileSync(join(here, "web/build.json"), JSON.stringify({ builtAt: new Date().toISOString() }));
// The extension's files, for updating the copy in Aseprite (extension.mjs).
writeFileSync(join(here, "web/extension.json"), JSON.stringify({ version: JSON.parse(extension["package.json"]).version, files: extension }));
// The app icons, crisp at every size (desktop/icons).
writeIcons();
// The desktop app also ships its own production dependencies (the relay, the updater, the object finder's runtime).
run(["scripts/third-party-licenses.mjs", "desktop", "desktop/web/third-party-licenses.txt"]);
// And the object finder's model, which it downloads once into desktop/models.
await fetchModels(join(here, "models"));
const licences = join(here, "web/third-party-licenses.txt");
writeFileSync(licences, `${readFileSync(licences, "utf8").trimEnd()}\n\n\n${MODEL_NOTICE}\n`);
