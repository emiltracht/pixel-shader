// After `npm run dist` (in CI, before a release is uploaded): the packaged app starts.
// It passes once the relay inside it answers on 127.0.0.1, which takes main.mjs loading
// from the app's asar past its fuses and integrity check. A build that can't start
// would reach everyone on Windows and Linux as an automatic update.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PORT } from "./relay.mjs";

const dist = join(dirname(fileURLToPath(import.meta.url)), "dist");
const { name, productName } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

function packaged() {
  if (process.platform === "darwin") {
    const dir = readdirSync(dist).find((d) => d.startsWith("mac"));
    return dir && join(dist, dir, `${productName}.app`, "Contents", "MacOS", productName);
  }
  if (process.platform === "win32") return join(dist, "win-unpacked", `${productName}.exe`);
  return join(dist, "linux-unpacked", name);
}

/** The relay's answer to a plain request (426: it wants a WebSocket), or null when nothing listens. */
const answer = () =>
  new Promise((res) => {
    const req = request({ host: "127.0.0.1", port: PORT, timeout: 2000 }, (r) => (r.resume(), res(r.statusCode)));
    req.on("error", () => res(null)).on("timeout", () => req.destroy());
    req.end();
  });

const exe = packaged();
if (!exe || !existsSync(exe)) throw new Error(`No packaged app in ${dist} (looked for ${exe})`);
// Something else on the port would pass this for the app.
if ((await answer()) !== null) throw new Error(`Port ${PORT} is taken already: can't tell the app's relay from it`);

const profile = mkdtempSync(join(tmpdir(), "pixel-shader-smoke-"));
const args = [`--user-data-dir=${profile}`, ...(process.platform === "linux" ? ["--no-sandbox"] : [])];
const app = spawn(exe, args, { stdio: ["ignore", "inherit", "inherit"] });
let exited = null;
app.on("exit", (code, signal) => (exited = signal ?? code));

const stop = () => {
  if (exited !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(app.pid), "/t", "/f"]);
  else app.kill("SIGKILL");
};

let status = null;
for (let i = 0; i < 60 && exited === null && status === null; i++) {
  await new Promise((res) => setTimeout(res, 1000));
  status = await answer();
}
stop();
if (status !== 426) {
  throw new Error(exited !== null ? `The packaged app quit (${exited}) before its relay answered` : `The packaged app's relay didn't answer in 60 s (got ${status})`);
}
console.log(`The packaged app started: its relay answered on ${PORT}.`);
process.exit(0);
