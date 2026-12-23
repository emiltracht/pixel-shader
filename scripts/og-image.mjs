// Renders the link preview, public/og.png (1200×675, 16:9), from the landing
// page's own components (scripts/og/). Needs a Chromium: Playwright's cached
// headless shell is found on its own, or point CHROME at any Chrome binary.
//
//   npm run og
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "vite";

const W = 1200;
const H = 675;
const out = join(process.cwd(), "public/og.png");

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = join(homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  if (!existsSync(cache)) return null;
  for (const dir of readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse()) {
    for (const sub of readdirSync(join(cache, dir))) {
      const bin = join(cache, dir, sub, "chrome-headless-shell");
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

const chrome = findChrome();
if (!chrome) {
  console.error("No Chromium found: run `npx playwright install chromium-headless-shell` or set CHROME.");
  process.exit(1);
}

const server = await createServer({ server: { port: 0 }, logLevel: "warn" });
await server.listen();
const profile = mkdtempSync(join(tmpdir(), "og-chrome-"));
const browser = spawn(chrome, ["--headless", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], {
  stdio: "ignore",
});

try {
  // Chrome writes the port it picked into the profile.
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    const file = join(profile, "DevToolsActivePort");
    if (existsSync(file)) port = readFileSync(file, "utf8").split("\n")[0];
  }
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `${server.resolvedUrls.local[0]}scripts/og/` });
  // Wait for the heading's font, then let the starfield fill in.
  await send("Runtime.evaluate", {
    expression: `new Promise((r) => setTimeout(r, 500))
      .then(() => document.fonts.load("96px PixelShaderDisplay"))
      .then(() => document.fonts.ready)
      .then(() => new Promise((r) => setTimeout(r, 2500)))`,
    awaitPromise: true,
  });
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(out, Buffer.from(data, "base64"));
  ws.close();
  console.log(`public/og.png  ${W}×${H}  ${(Buffer.from(data, "base64").length / 1024).toFixed(0)} KB`);
} finally {
  browser.kill();
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}
