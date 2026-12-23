// Benchmark harness for `npm test` (scripts/test.mjs).
// Runs the test command N times, records wall-clock ms, check counts, errors,
// per-section timings reported by scripts/test.mjs, load average and cores.
// Usage:
//   node scripts/bench-tests.mjs [--runs 5] [--baseline-ms 184079] [--json out.json] [-- extra test args]
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const own = sep >= 0 ? argv.slice(0, sep) : argv;
const extra = sep >= 0 ? argv.slice(sep + 1) : [];

const argVal = (flag, fallback) => {
  const i = own.indexOf(flag);
  return i >= 0 && i + 1 < own.length ? own[i + 1] : fallback;
};

const runs = Math.max(1, Number(argVal("--runs", "5")));
const baselineMs = Number(argVal("--baseline-ms", "184079"));
const jsonOut = argVal("--json", "");
const aseprite = argVal("--aseprite", "");

const env = { ...process.env };
if (aseprite === "none") env.ASEPRITE = "";
else if (aseprite) env.ASEPRITE = aseprite;

const samples = [];
let failures = 0;

for (let i = 0; i < runs; i++) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, ["scripts/test.mjs", ...extra], {
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const wallMs = performance.now() - t0;
  const out = (r.stdout || "") + (r.stderr || "");
  const ok = r.status === 0;
  if (!ok) failures++;

  // Count checks across all formats printed by the test scripts.
  let checks = 0;
  let failedChecks = 0;
  const sections = {};
  for (const line of out.split("\n")) {
    if (line.startsWith("✓ ") || line.startsWith("ok  ")) checks++;
    else if (line.startsWith("✗ ") || line.startsWith("FAIL ")) {
      checks++;
      failedChecks++;
    }
    const m = line.match(/^──\s+(.+?)\s+\(([0-9.]+)\s*(m?s)\)/);
    if (m) {
      const val = Number(m[2]);
      sections[m[1]] = m[3] === "s" ? val * 1000 : val;
    }
  }
  const bundleMatch = out.match(/bundle:\s*([0-9.]+)\s*ms/i);
  const bundleMs = bundleMatch ? Number(bundleMatch[1]) : null;
  samples.push({ run: i + 1, wallMs, ok, exit: r.status, checks, failedChecks, bundleMs, sections });
}

const sorted = samples.map((s) => s.wallMs).sort((a, b) => a - b);
const medianMs = sorted[Math.floor(sorted.length / 2)];
const minMs = sorted[0];
const maxMs = sorted[sorted.length - 1];
const speedup = baselineMs / medianMs;
const checks = samples[0]?.checks ?? 0;
const load = loadavg().map((v) => Number(v.toFixed(2)));
const cores = availableParallelism();

// Median per section
const sectionNames = [...new Set(samples.flatMap((s) => Object.keys(s.sections)))];
const sectionMedians = {};
for (const name of sectionNames) {
  const vals = samples.map((s) => s.sections[name]).filter((v) => v !== undefined).sort((a, b) => a - b);
  sectionMedians[name] = Number(vals[Math.floor(vals.length / 2)].toFixed(1));
}

const summary = {
  timestamp: new Date().toISOString(),
  runs,
  cores,
  load,
  extra,
  baselineMs,
  medianMs: Number(medianMs.toFixed(1)),
  minMs: Number(minMs.toFixed(1)),
  maxMs: Number(maxMs.toFixed(1)),
  speedup: Number(speedup.toFixed(2)),
  checks,
  failures,
  sectionMedians,
  samples: samples.map(({ run, wallMs, ok, checks: c, failedChecks, bundleMs }) => ({
    run, wallMs: Number(wallMs.toFixed(1)), ok, checks: c, failedChecks, bundleMs,
  })),
};

console.log(`bench-tests: median ${summary.medianMs} ms (range ${summary.minMs}..${summary.maxMs} ms, n=${runs})`);
console.log(`  speedup vs baseline (${baselineMs} ms): ${summary.speedup}x`);
console.log(`  checks: ${checks} | run failures: ${failures} | cores: ${cores} | load: ${load.join(", ")}`);
for (const [k, v] of Object.entries(sectionMedians)) {
  console.log(`  section ${k.padEnd(18)} ${v.toFixed(1).padStart(8)} ms`);
}

if (jsonOut) writeFileSync(jsonOut, JSON.stringify(summary, null, 2) + "\n");
process.exit(failures ? 1 : 0);
