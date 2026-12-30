#!/usr/bin/env node
// A dev server of this worktree for the owner to open, and a safe way to stop it.
//
//   npm run dev:tailnet [-- --port N]   serve this worktree, print the URL to send
//   npm run dev:stop [-- --port N]      stop the servers started from this worktree
//   npm run dev:list                    every server started this way, in any worktree
//
// On a machine whose `tailscale serve` publishes test slots (the Pi: ports
// 3299–3303 as https://<host>:10001–10005) it takes the first free slot and
// prints its tailnet URL. Elsewhere (the Mac) it uses a free local port from
// 5200. Each server runs detached in its own process group and is stopped by
// its PID: `pkill -f "vite …"` would match the calling shell too.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { LOCAL_PORTS, tailnetSlots } from "./dev-slots.mjs";

const root = process.cwd();
const stateDir = (dir) => join(dir, "node_modules", ".cache", "dev-server");
const [command = "start", ...rest] = process.argv.slice(2);
const portArg = rest.includes("--port") ? Number(rest[rest.indexOf("--port") + 1]) : null;

const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The servers started from one worktree, dropping records of ones that have gone. */
function servers(dir) {
  const d = stateDir(dir);
  if (!existsSync(d)) return [];
  const out = [];
  for (const f of readdirSync(d).filter((f) => f.endsWith(".json"))) {
    try {
      const s = JSON.parse(readFileSync(join(d, f), "utf8"));
      if (alive(s.pid)) out.push(s);
      else rmSync(join(d, f), { force: true });
    } catch {
      rmSync(join(d, f), { force: true });
    }
  }
  return out.sort((a, b) => a.port - b.port);
}

function tailnetStatus() {
  for (const bin of ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    const r = spawnSync(bin, ["serve", "status", "--json"], { encoding: "utf8", timeout: 4000 });
    if (r.status === 0) {
      try {
        return JSON.parse(r.stdout);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Free when nothing answers on it over IPv4 or IPv6 and we can bind it where Vite will. */
async function free(port) {
  const answers = (host) =>
    new Promise((res) => {
      const s = connect({ port, host });
      s.once("connect", () => (s.destroy(), res(true)));
      s.once("error", () => res(false));
      s.setTimeout(500, () => (s.destroy(), res(false)));
    });
  if ((await answers("127.0.0.1")) || (await answers("::1"))) return false;
  return new Promise((res) => {
    const s = createServer();
    s.once("error", () => res(false));
    s.listen(port, "127.0.0.1", () => s.close(() => res(true)));
  });
}

function show(s) {
  const lines = [`${s.branch}  ${s.url}`];
  if (s.url !== s.local) lines.push(`  on this machine: ${s.local}`);
  lines.push(`  ${s.root}`, `  pid ${s.pid}, log ${join(stateDir(s.root), `${s.port}.log`)}`);
  return lines.join("\n");
}

async function start() {
  const running = servers(root).filter((s) => portArg == null || s.port === portArg);
  if (running.length) {
    console.log(`Already running from this worktree:\n${running.map(show).join("\n")}\nStop it with: npm run dev:stop`);
    return;
  }
  const slots = tailnetSlots(tailnetStatus());
  const candidates = slots.length
    ? slots
    : LOCAL_PORTS.map((port) => ({ port, url: `http://127.0.0.1:${port}` }));
  let pick = null;
  for (const c of candidates.filter((c) => portArg == null || c.port === portArg)) {
    if (await free(c.port)) {
      pick = c;
      break;
    }
  }
  if (!pick && portArg != null && !slots.length && (await free(portArg))) pick = { port: portArg, url: `http://127.0.0.1:${portArg}` };
  if (!pick) {
    const taken = slots.length ? `every tailnet slot (${slots.map((s) => s.port).join(", ")}) is taken` : `port ${portArg} is taken`;
    console.error(`No free port: ${taken}. npm run dev:list shows the servers started this way; stop one you started.`);
    process.exit(1);
  }

  const vite = join(root, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(vite)) {
    console.error("Vite isn't installed in this worktree: run npm ci first.");
    process.exit(1);
  }
  mkdirSync(stateDir(root), { recursive: true });
  const logFile = join(stateDir(root), `${pick.port}.log`);
  const log = openSync(logFile, "w");
  const child = spawn(process.execPath, [vite, "--port", String(pick.port), "--strictPort"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  let exited = null;
  child.once("exit", (code) => (exited = code ?? "signal"));
  child.unref();

  const local = `http://127.0.0.1:${pick.port}`;
  for (let i = 0; i < 240; i++) {
    if (exited !== null) break;
    try {
      if ((await fetch(local + "/")).ok) break;
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  if (exited !== null || !alive(child.pid)) {
    console.error(`Vite stopped before it served (exit ${exited}). Its log:\n${readFileSync(logFile, "utf8").split("\n").slice(-20).join("\n")}`);
    process.exit(1);
  }
  // The first visit compiles the app; on the Pi that's slow enough to time out a preview.
  await fetch(`${local}/src/editor.tsx`).catch(() => {});

  const head = git("rev-parse", "--abbrev-ref", "HEAD");
  const branch = head === "HEAD" ? `detached at ${git("rev-parse", "--short", "HEAD")}` : head;
  const s = { pid: child.pid, port: pick.port, url: pick.url, local, root, branch, started: new Date().toISOString() };
  writeFileSync(join(stateDir(root), `${pick.port}.json`), JSON.stringify(s, null, 2));
  console.log(show(s));
  if (branch === "main") console.log("  This is main. To show a branch, run this in its worktree.");
  console.log("Stop it with: npm run dev:stop");
}

async function stop() {
  const list = servers(root).filter((s) => portArg == null || s.port === portArg);
  if (!list.length) {
    console.log(portArg == null ? "No server started from this worktree is running." : `No server of this worktree on port ${portArg}.`);
    return;
  }
  for (const s of list) {
    const signal = (sig) => {
      try {
        process.kill(-s.pid, sig); // its whole process group
      } catch {
        try {
          process.kill(s.pid, sig);
        } catch {
          // already gone
        }
      }
    };
    signal("SIGTERM");
    for (let i = 0; i < 50 && alive(s.pid); i++) await sleep(100);
    if (alive(s.pid)) signal("SIGKILL");
    rmSync(join(stateDir(root), `${s.port}.json`), { force: true });
    rmSync(join(stateDir(root), `${s.port}.log`), { force: true });
    console.log(`Stopped ${s.branch} on ${s.url}`);
  }
}

function list() {
  const trees = git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice(9));
  const all = trees.flatMap(servers);
  console.log(all.length ? all.map(show).join("\n") : "No servers started with npm run dev:tailnet are running.");
}

if (command === "start") await start();
else if (command === "stop") await stop();
else if (command === "list") list();
else {
  console.error(`Unknown command ${command}: use start, stop or list.`);
  process.exit(1);
}
