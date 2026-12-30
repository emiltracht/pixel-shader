// npm test bundles the suites in one go and runs them side by side: on four
// or more cores the engine checks in two halves next to the bridge and the
// Aseprite export checks, while the stats and unit checks run in this process.
// The engine compiled for the extension is compared with the web app's
// alongside (test-native.ts), and its window is used in Aseprite (test-window.ts),
// in two halves as well. It's compiled once here,
// for every suite that needs it (ENGINE_LUA). Output stays in suite order.
//   SHARDS=1 npm test          one process for each suite
//   npm test -- --quick        while working: loop length and compile keys on
//                              half the modes (see test-engine.ts)
//   npm test -- smoke rain     the per-mode checks for these two only, and no
//                              checks about other modes
// Run plain `npm test` before calling a change done.
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { availableParallelism } from "node:os";

const started = performance.now();
const args = process.argv.slice(2);
const quick = args.includes("--quick");
const only = args.filter((a) => !a.startsWith("--")).join(",");
const focus = { ...(quick ? { QUICK: "1" } : {}), ...(only ? { ONLY: only } : {}) };
const outdir = "scripts/.test-out";
const bundleStarted = performance.now();
rmSync(outdir, { recursive: true, force: true });
await build({
  entryPoints: ["test-engine", "test-bridge", "test-ase-export", "test-stats", "test-unit", "test-native", "test-window"].map((name) => `scripts/${name}.ts`),
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  packages: "external",
  // What Vite fills in (src/bridge/session.ts).
  define: { "import.meta.env.VITE_RELAY_URL": "undefined", __EXTENSION_VERSION__: '"9.9.9"' },
  external: ["./scripts/build-extension.mjs", "./scripts/lua/compile.mjs"],
  outdir,
  outExtension: { ".js": ".mjs" },
  logLevel: "warning",
});
console.log(`bundle: ${(performance.now() - bundleStarted).toFixed(1)} ms`);

const requested = Number(process.env.SHARDS);
const shards = Number.isSafeInteger(requested) && requested > 0 ? requested : availableParallelism() >= 4 ? 2 : 1;
// Comparing the two engines takes longest: in four where there are cores for it (on four, as in CI, that gains nothing).
const compared = !(requested > 0) && availableParallelism() >= 8 ? 4 : shards;
// The engine runs mostly cold code: without the optimising tiers it takes as long and leaves the other cores free.
const engineFlags = ["--no-opt", "--invocation-count-for-maglev=10000", "--invocation-count-for-maglev-osr=400"];
const runChild = (label, script, env = {}, flags = [], args = []) => new Promise((done) => {
  const t0 = performance.now();
  const child = spawn(process.execPath, [...flags, `${outdir}/${script}.mjs`, ...args], { env: { ...process.env, ...env } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  child.on("close", (code, signal) => done({ label, code: code ?? signal, out, seconds: (performance.now() - t0) / 1000 }));
});
const runLocal = async (label, script) => {
  const t0 = performance.now();
  try {
    const { failed, out } = await (await import(`./.test-out/${script}.mjs`)).run();
    return { label, code: failed ? 1 : 0, out, seconds: (performance.now() - t0) / 1000 };
  } catch (error) {
    return { label, code: 1, out: `${error.stack ?? error}\n`, seconds: (performance.now() - t0) / 1000 };
  }
};
const engine = Array.from({ length: shards }, (_, i) => runChild(`engine ${i + 1}/${shards}`, "test-engine", { SHARDS: String(shards), SHARD: String(i), ...focus }, engineFlags));
const aseExport = runChild("ase export", "test-ase-export");
// While those run. The rest need it.
const compiled = await runChild("engine to Lua", "../lua/compile", {}, [], ["src/native/index.ts", `${outdir}/engine.lua`]);
if (compiled.code === 0) process.env.ENGINE_LUA = `${outdir}/engine.lua`;
const native = Array.from({ length: compared }, (_, i) => runChild(`extension engine ${i + 1}/${compared}`, "test-native", { SHARDS: String(compared), SHARD: String(i), ...focus }));
const side = [runChild("bridge", "test-bridge"), aseExport];
const window = Array.from({ length: shards }, (_, i) => runChild(`extension window ${i + 1}/${shards}`, "test-window", { SHARDS: String(shards), SHARD: String(i), ...(quick || only ? { QUICK: "1" } : {}) }));
// The bridge and export checks finish first; these then take the core they free.
await Promise.all(side);
const local = [await runLocal("stats", "test-stats"), await runLocal("unit", "test-unit")];

const failed = [];
for (const pending of [...engine, compiled, ...native, ...side, ...window, ...local]) {
  const { label, code, out, seconds } = await pending;
  console.log(`\n── ${label} (${seconds.toFixed(3)} s) ${"─".repeat(40)}`);
  process.stdout.write(out);
  if (code !== 0) failed.push(`${label} (exit ${code})`);
}
const total = ((performance.now() - started) / 1000).toFixed(1);
const part = quick || only ? ` (part run${quick ? ", --quick" : ""}${only ? `, only ${only}` : ""}: run plain \`npm test\` before you're done)` : "";
console.log(failed.length ? `\nFAILED: ${failed.join(", ")} (${total} s)${part}` : `\nall tests passed (${total} s)${part}`);
process.exit(failed.length ? 1 : 0);
