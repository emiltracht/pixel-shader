// Speed and exact-output check for optimizing the engine (not part of npm test).
// Renders and compiles every behaviour on the sample scene, times it, and
// hashes every frame and compiled zone, so a faster version can be proved
// to draw exactly the same:
//   npx esbuild scripts/bench-engine.ts --bundle --platform=node --format=esm --outfile=scripts/.bench.mjs
//   node scripts/.bench.mjs --write   # before the change: save the hashes
//   node scripts/.bench.mjs           # after: times, and "snapshot identical" or what differs
// BENCH_ONLY=relight,rays limits it to some behaviours, BENCH_N sets frames per run.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { compileZone } from "../src/engine/compile";
import { renderFrame } from "../src/engine/render";
import { BEHAVIOURS, defaultParams } from "../src/engine/behaviours";
import type { Zone } from "../src/engine/types";
import { makeSampleDoc } from "../src/sample";
import { renderComposite } from "../src/runtime";
import { frameCount } from "../src/engine/types";

/** Everything a compiled zone holds, in a stable order. */
function digest(v: unknown): string {
  const h = createHash("sha1");
  const seen = new Set<unknown>();
  const walk = (x: unknown) => {
    if (x === null || typeof x !== "object") return void h.update(`${typeof x}:${String(x)};`);
    if (seen.has(x)) return void h.update("@;");
    seen.add(x);
    if (ArrayBuffer.isView(x)) return void h.update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength));
    if (x instanceof Map) { h.update("M"); for (const [k, y] of x) { walk(k); walk(y); } return; }
    if (x instanceof Set) { h.update("S"); for (const y of x) walk(y); return; }
    if (x instanceof WeakRef) return;
    for (const k of Object.keys(x).sort()) { h.update(k); walk((x as Record<string, unknown>)[k]); }
  };
  walk(v);
  return h.digest("hex");
}

const doc = makeSampleDoc();
const img = doc.image!;
const tree = doc.labels.map((v) => (v === 4 ? 1 : 0));
const all = doc.labels.map((v) => (v ? 1 : 0));
const mode = process.argv[2];
const hashes: Record<string, string> = {};
const times: [string, number, number][] = [];
const variants: [string, Record<string, number>, Uint8Array][] = [
  ["def", {}, tree],
  ["wave", { pause: 0, life: 1, wave: 0.8, waveBand: 2 }, tree],
  ["all", { strength: 2 }, all],
];
for (const def of BEHAVIOURS) {
  if (process.env.BENCH_ONLY && !process.env.BENCH_ONLY.split(",").includes(def.id)) continue;
  for (const [vn, extra, map] of variants) {
    const zone: Zone = { id: 1, name: "b", behaviour: def.id, visible: true, seed: 7, color: "#ffffff", params: { ...defaultParams(def.id), ...extra } };
    let t = performance.now();
    const cz = compileZone(img, map, zone, 1);
    const tc = performance.now() - t;
    const m = new Map([[1, cz]]);
    hashes[`${def.id}/${vn}/compiled`] = digest(cz);
    const h = createHash("sha1");
    t = performance.now();
    const N = Number(process.env.BENCH_N ?? 48);
    for (let i = 0; i < N; i++) {
      const o = new Uint32Array(img.w * img.h);
      renderFrame(img, [zone], m, i / N, o, 4);
      h.update(o);
    }
    const tr = (performance.now() - t) / N;
    hashes[`${def.id}/${vn}`] = h.digest("hex");
    times.push([`${def.id}/${vn}`, tc, tr]);
  }
}
// Whole sample doc through the app's path.
{
  const h = createHash("sha1");
  const n = frameCount(doc.settings);
  const out = new Uint32Array(img.w * img.h);
  renderComposite(doc, 1, 0, out, { sync: true });
  const t = performance.now();
  for (let i = 0; i < n; i++) { renderComposite(doc, 1, i / n, out, { sync: true }); h.update(out); }
  hashes["doc"] = h.digest("hex");
  times.push(["doc", 0, (performance.now() - t) / n]);
}
times.sort((a, b) => b[2] - a[2]);
let tc = 0, tr = 0;
for (const [, c, r] of times) { tc += c; tr += r; }
if (mode !== "--quiet") for (const [k, c, r] of times.slice(0, 25)) console.log(`${k.padEnd(22)} compile ${c.toFixed(2).padStart(7)} ms  render ${r.toFixed(3).padStart(7)} ms/f`);
console.log(`TOTAL compile ${tc.toFixed(1)} ms, render ${tr.toFixed(2)} ms/frame-sum`);
const file = new URL("../.bench-golden.json", import.meta.url);
if (mode === "--write") writeFileSync(file, JSON.stringify(hashes, null, 1));
else {
  const gold = JSON.parse(readFileSync(file, "utf8"));
  // With BENCH_ONLY, only what ran is compared.
  const keys = Object.keys(gold).filter((k) => !process.env.BENCH_ONLY || k in hashes);
  const bad = keys.filter((k) => gold[k] !== hashes[k]);
  console.log(bad.length ? `MISMATCH: ${bad.join(", ")}` : `snapshot identical (${keys.length})`);
}
