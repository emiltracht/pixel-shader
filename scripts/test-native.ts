// The animation engine inside the Aseprite extension is the web app's own,
// compiled to Lua (scripts/lua/compile.mjs). Here every mode, preset and kind
// of setting plays in both, and the frames must be the same pixels, under a
// plain Lua 5.4 and, when it's installed, inside Aseprite itself.
//
//   ONLY=smoke,rain    only the jobs whose name has one of these
//   ALL=1              every job, as in CI; without it every mode as it
//                      starts, the editor, and a third of the variations
//   QUICK=1            a tenth of those
//   WHERE=lua          plain Lua only; aseprite: every job there instead of a sixth
//   TIMES=1            the slowest jobs, in Lua
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LuaFactory } from "wasmoon";
import type { SpriteHeader } from "../src/bridge/convert";
import { BEHAVIOURS, markedPaint } from "../src/engine/behaviours";
import { PORTS, TIME_IN, rleMap, socketsOf } from "../src/engine/sockets";
import type { BehaviourId, NodeType, SNode, Zone, ZoneGraph } from "../src/engine/types";
import * as native from "../src/native/index";
import { ALL_PRESETS } from "../src/presets";
import { makeSampleDoc } from "../src/sample";
import { findAseprite } from "./find-aseprite";
import { compiledEngine } from "./test-checks";

const ONLY = (process.env.ONLY ?? "").split(",").filter(Boolean);
const hex = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");
const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const bytes = (d: Uint32Array) => new Uint8Array(d.buffer, d.byteOffset, d.byteLength);

// ---- the art: corners of the sample scene, with its zones as selections ----
const sample = makeSampleDoc();
const W = 60, H = 46;
interface Art { scene: string; fox: string; labels: Uint8Array; bytes: Uint8Array }
/** The scene from (x0, y0) on. */
function artAt(x0: number, y0: number): Art {
  const scene = new Uint32Array(W * H), labels = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    scene[y * W + x] = sample.image!.data[(y0 + y) * 192 + x0 + x];
    labels[y * W + x] = sample.labels[(y0 + y) * 192 + x0 + x];
  }
  // The fox alone, on nothing: art with an outline and see-through surroundings.
  return { scene: hex(bytes(scene)), fox: hex(bytes(scene.map((c, i) => (labels[i] === 5 ? c : 0)))), labels, bytes: bytes(scene) };
}
const TREE = artAt(8, 6), FOX = artAt(60, 74), WATER = artAt(100, 74), GRASS = artAt(8, 74), LAMP = artAt(40, 32);
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h, mask: { hex: "01".repeat(w * h) } });

/** Bytes written as hex, back to bytes. */
const fixed = (v: unknown): unknown => (v && typeof v === "object" && "hex" in v ? unhex(v.hex as string) : v && typeof v === "object" && "mask" in v ? { ...v, mask: fixed(v.mask) } : v);

type Step = [string, ...unknown[]];
interface Job { name: string; head: SpriteHeader; blobs: string[]; steps: Step[]; frames: number[]; result?: boolean }
interface Answer { name: string; said?: string[]; frames?: string[]; header?: string; parts?: string[]; error?: string; ms: number }

const layer = (uid: string, name: string, pixels: number) =>
  ({ uid, name, group: false, parent: null, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 0, y: 0, w: W, h: H, pixels });
const head = (): SpriteHeader => ({ t: "sprite", name: "scene", w: W, h: H, layers: [layer("0a", "Scene", 0)], fxLayers: true });

/** What each mode is painted on in the sample: where, and which of its zones (4: the tree's crown). */
const ON: Partial<Record<BehaviourId, [Art, number]>> = {
  grass: [GRASS, 3], water: [WATER, 2], caustics: [WATER, 2], breathe: [FOX, 5], bob: [FOX, 5], bounce: [FOX, 5], stretch: [FOX, 5], rotate: [FOX, 5],
  turn: [FOX, 5], pulse: [FOX, 5], letters: [FOX, 5], boil: [FOX, 5], flicker: [LAMP, 6], fire: [LAMP, 6], emit: [LAMP, 6],
};
const artFor = (b: BehaviourId) => ON[b]?.[0] ?? TREE;
const areaFor = (b: BehaviourId) => {
  const { labels } = artFor(b), id = ON[b]?.[1] ?? 4;
  return { x: 0, y: 0, w: W, h: H, mask: { hex: hex(labels.map((l) => (l === id ? 1 : 0))) } };
};
const AIR = new Set<BehaviourId>(["rain", "snow", "falling", "particles", "smoke", "stars", "drip", "rays"]);

const jobs: Job[] = [];
const add = (name: string, steps: Step[], more: Partial<Job> = {}) => {
  if (ONLY.length && !ONLY.some((o) => name.includes(o))) return;
  jobs.push({ name, head: head(), blobs: [TREE.scene], steps, frames: [0, 13, 30], ...more });
};
const zone = (b: BehaviourId, preset?: string, picked: unknown = AIR.has(b) ? box(2, 1, 54, 40) : areaFor(b)): Step => ["addZone", b, preset ?? null, picked, 4242];

for (const def of BEHAVIOURS) {
  const b = def.id;
  add(`${b}: as it starts`, [zone(b), ["settings"], ["zoneInfo"], ["zones"]], { blobs: [artFor(b).scene] });
  add(`${b}: on a cut-out, no selection`, [["addZone", b, null, null, 77]], { blobs: [FOX.fox], frames: [7] });
  add(`${b}: with Wave`, [zone(b), ["setParam", 1, "wave", 0.7], ["setParam", 1, "speed", 2]], { blobs: [artFor(b).scene], frames: [3, 21] });
  // Every choice of every select, a few to a job.
  for (const p of def.params) {
    if (p.kind !== "select") continue;
    for (const o of p.options ?? []) {
      if (o.value === p.default) continue;
      const steps: Step[] = [zone(b)];
      // What has to be set for the setting to count.
      const need = [p.showIf ?? []].flat();
      for (const c of need) steps.push(["setParam", 1, c.param, c.values?.[0] ?? (c.above ?? 0) + 1]);
      steps.push(["setParam", 1, p.id, o.value]);
      const marked = markedPaint(b);
      if (marked?.param === p.id && marked.value === o.value) steps.push(["setMarks", 1, box(10, 18, 30, 5)], ["marks", 1]);
      add(`${b}: ${p.label} ${o.label}`, steps, { blobs: [artFor(b).scene], frames: [17] });
    }
  }
  // Every slider away from where it starts, all at once.
  const steps: Step[] = [zone(b)];
  for (const p of def.params) if (p.kind !== "select" && p.kind !== "clip") steps.push(["setParam", 1, p.id, Math.round((p.min + (p.max - p.min) * 0.6) / p.step) * p.step]);
  add(`${b}: every slider moved`, [...steps, ["settings"]], { blobs: [artFor(b).scene], frames: [28] });
}
for (const p of ALL_PRESETS) add(`preset ${p.id}`, [zone(p.behaviour, p.id)], { blobs: [artFor(p.behaviour).scene], frames: [19] });

// ---- the editor itself: areas, undo, layers, the loop, what gets written
add("editor: many zones, changed and taken back", [
  zone("leaves"), zone("grass"), zone("breathe"), zone("snow"), ["setParam", 1, "strength", 3], ["slide", 2, "strength", 12], ["setArea", 3, box(30, 24, 20, 16), "add"],
  ["setArea", 1, box(0, 0, 12, 40), "cut"], ["setMode", 2, "shine", null], ["setMode", 3, "lean", "tree"], ["moveZone", 1, 1], ["deleteZone", 4], ["undo"], ["reroll", 1, 99], ["undo"], ["redo"],
  ["setVisible", 2, false], ["rename", 1, "Oak"], ["zones"], ["zoneInfo"], ["selectZone", 1], ["settings"], ["resetZone", 1], ["loop"], ["setLoop", 2, 10], ["loop"], ["areaOf", 3],
], { frames: [0, 9], result: true });
add("editor: only the selection", [zone("leaves"), ["setClip", box(10, 0, 30, 30)], ["setLoop", 1, 8]], { frames: [1, 5], result: true });
add("editor: lists", [["menu"], ["layers"], ["loop"], ["moving"]], { frames: [0] });
const two = (): Partial<Job> => ({
  head: { ...head(), layers: [layer("0a", "Scene", 0), { ...layer("0b", "Fox", 1), blend: 0 }, { ...layer("0c", "Glow", 2), blend: 2, opacity: 128, x: 3, y: -2 }] },
  blobs: [FOX.scene, FOX.fox, FOX.fox],
});
add("editor: three layers", [
  zone("glow"), ["setLayer", "a0b"], zone("breathe"), zone("shine"), ["setLayer", "a0a"], zone("water"), zone("rain"), ["layers"], ["moving"], ["setLoop", 1, 8], ["undo"], ["redo"],
], { ...two(), frames: [0, 3, 6], result: true });

add("editor: particles and a blended effect over another layer", [
  ["setLoop", 1, 8], zone("leaves"), ["setLayer", "a0b"], zone("particles"), ["setParam", 1, "style", 1], ["setParam", 1, "colours", 1], zone("stars"), ["setParam", 2, "source", 1], ["setMix", 2, 200, "multiply"],
], { ...two(), frames: [3], result: true });

// Drawing on the canvas: every tool, erasing, marks and pieces, the wand, handles, keys, groups.
const loop2: Step = ["setLoop", 2, 8];
add("paint: brush, box, lasso, erase", [
  loop2, ["addZone", "leaves", null, null, 7, true], ["zoneInfo"], ["moving"], ["beginStroke", 1, "area", false, false], ["strokeColour"], ["strokeTo", 8, 8, 30, 14, 5], ["strokeTo", 30, 14, 33, 20, 5], ["endStroke"],
  ["beginStroke", 1, "area", false, false], ["strokeRect", 40, 30, 28, 22], ["endStroke"], ["beginStroke", 1, "area", false, false], ["strokeLasso", [5, 5, 20, 3, 24, 18, 9, 22]], ["endStroke"],
  ["beginStroke", 1, "area", true, false], ["strokeTo", -3, 10, 14, 10, 4], ["strokeColour"], ["endStroke"], ["grow", 1, 1], ["grow", 1, -1], ["grow", 1, -1], ["areaOf", 1], ["outline", 1], ["tint", 1, true, false],
  ["undo"], ["beginStroke", 1, "area", false, false], ["strokeTo", 1, 1, 9, 9, 3], ["cancelStroke"], ["endStroke"], ["duplicate", 1, 5], ["zones"], ["clearArea", 1], ["undo"], ["hit", 12, 12], ["hit", 59, 45], ["layerAt", 12, 12, 0],
], { frames: [0, 5], result: true });
add("paint: pieces marked by hand", [
  loop2, zone("leaves"), ["pieces", 1, false], ["marks", 1], ["beginStroke", 1, "marks", false, false], ["strokeColour"], ["strokeTo", 10, 10, 24, 12, 3], ["endStroke"], ["beginStroke", 1, "marks", false, false], ["strokeTo", 26, 20, 30, 24, 3], ["endStroke"],
  ["beginStroke", 1, "marks", false, true], ["strokeTo", 30, 10, 32, 12, 2], ["endStroke"], ["marks", 1], ["pieces", 1, true], ["beginStroke", 1, "marks", true, false], ["strokeTo", 10, 10, 14, 10, 2], ["endStroke"], ["tint", 1, false, true], ["setMarks", 1, null], ["undo"],
], { frames: [3], result: true });
add("paint: the ground", [loop2, zone("rain"), ["marks", 1], ["beginStroke", 1, "marks", false, false], ["strokeTo", 0, 36, 59, 38, 4], ["endStroke"], ["marks", 1], ["tint", 1, true, true], ["pieces", 1, true]], { frames: [3], result: true });
add("paint: an effect over the whole layer", [loop2, ["addZone", "glow", null, null, 3], ["setParam", 1, "whole", 1], ["zoneInfo"], ["beginStroke", 1, "area", true, false], ["strokeRect", 0, 0, 30, 20], ["endStroke"], ["zoneInfo"], ["setMix", 1, 120, "screen"], ["zoneInfo"], ["blends"]], { frames: [3] });
for (const [x, y] of [[20, 14], [44, 20], [30, 40], [3, 3]]) add(`paint: the wand at ${x}, ${y}`, [
  ["wand", x, y, 0, true, -1, true], ["wand", x, y, 0, true, 40, true], ["wand", x, y, 0, false, 24, true], ["wand", x, y, 0, false, 24, false], ["wand", x, y, 0, false, 0, true],
], { blobs: [y > 30 ? FOX.scene : TREE.scene], frames: [] });
add("paint: colours and shapes from the art", [
  zone("glow"), ["pickColour", 1, "main", 20, 14, 0], ["zoneInfo"], ["pickColour", 1, "outer", 40, 4, 2, true], ["zoneInfo"], ["setColour", 1, "outer", ""], ["pickColour", 1, "main", 58, 2, 0], ["zoneInfo"], ["pickColour", 1, "main", 20, 14, 1, true, { solo: true }], ["pickColour", 1, "outer", 20, 14, 1, true, { original: true }], ["zoneInfo"], zone("stars"), ["addShape", 2, 40, 4, 0], ["addShape", 2, 2, 2, 0], ["addShape", 2, 20, 14, 0], ["zoneInfo"], ["found"], ["dropShape", 2, 0], ["setParam", 2, "source", 0], ["found"], ["zoneInfo"],
], { frames: [2] });
for (const [b, more] of [["relight", []], ["smoke", []], ["particles", [["setParam", 1, "style", 1], ["setParam", 1, "source", 1]]], ["wander", []], ["breathe", []], ["rays", []], ["rotate", [["setParam", 1, "pivot", 5]]]] as [BehaviourId, Step[]][]) {
  const ids = b === "wander" ? ["centre"] : b === "breathe" ? ["pivot"] : b === "rays" || b === "rotate" ? ["spot"] : b === "particles" ? ["place", "end"] : ["place"];
  add(`handles: ${b}`, [loop2, zone(b), ...more, ["guides", 0], ...ids.flatMap((id, i): Step[] => [["dragGuide", id, 18.3 + i * 9, 12.6, 0], ["guides", 4]]), ["settings", 0]], { blobs: [artFor(b).scene], frames: [5] });
}
add("keys: set, moved, eased, taken away", [
  loop2, zone("leaves"), ["toggleKey", 1, "strength", 0], ["slide", 1, "strength", 20, 6], ["tracks"], ["keyed", 3], ["settings", 6], ["easeKey", 1, "strength", 0, "hold"], ["moveKey", 1, "strength", 6, 10], ["moveKey", 1, "strength", 10, 0], ["undo"],
  ["toggleKey", 1, "strength", 13], ["tracks"], ["setLoop", 1, 8], ["tracks"], ["toggleKey", 1, "strength", 0], ["tracks"], ["keyed", 2], ["setParam", 1, "strength", 2, 3], ["tracks"],
], { frames: [0, 3, 5], result: true });
add("keys: a lamp that travels", [loop2, zone("relight"), ["toggleKey", 1, "lightX", 0], ["toggleKey", 1, "lightY", 0], ["dragGuide", "place", 40, 30, 8], ["guides", 4], ["tracks"]], { frames: [4, 8] });
add("clip: shine on the snow", [loop2, zone("snow"), zone("shine"), ["settings", 0], ["setParam", 2, "clip", 1], ["settings", 0], ["zoneInfo"], ["setParam", 2, "clip", 0]], { frames: [4] });
const grouped = (): Partial<Job> => {
  const t = two();
  const [a, b, c] = t.head!.layers;
  return { ...t, head: { ...t.head!, layers: [a, { ...b, parent: "0d" }, { ...c, parent: "0d" }, { ...layer("0d", "Fox and glow", 0), group: true, w: undefined, h: undefined, pixels: undefined }] } };
};
add("groups: listed, hidden, animated as one", [
  loop2, ["tree"], ["thumbnail", "a0b", 12], ["thumbnail", "a0d", 12], ["setEye", "a0b", false], ["tree"], ["setEye", "a0b", true], ["setLayer", "a0b"], zone("breathe"), ["setMerged", "a0d", true], ["tree"], zone("bob"), ["hit", 30, 26], ["thumbnail", "a0d", 12], ["tree"], ["moving"],
], { ...grouped(), frames: [0, 5], result: true });
add("groups: on their own again", [loop2, ["setMerged", "a0d", true], zone("bob"), ["setMerged", "a0d", false], ["tree"], ["layerAt", 30, 26, 0]], { ...grouped(), frames: [5], result: true });

// ---- node graphs, and keyframes as the app saves them, in
// files saved there and played here
const saved = (b: BehaviourId, change: (z: Zone) => void) => {
  const s = native.open(head(), [artFor(b).bytes]);
  native.addZone(s, b, undefined, fixed(AIR.has(b) ? box(2, 1, 54, 40) : areaFor(b)) as native.Picked, 4242);
  change(s.doc.zones[0]);
  return native.project(s);
};
const played = (name: string, b: BehaviourId, change: (z: Zone) => void, frames = [16]) => {
  if (ONLY.length && !ONLY.some((o) => name.includes(o))) return;
  add(name, [["zones"], ["settings"]], { head: { ...head(), project: saved(b, change) }, blobs: [artFor(b).scene], frames });
};
const map = new Uint8Array(W * H).map((_, i) => (i % W) * 2);
const NODES: Record<string, Partial<SNode>> = {
  value: { v: 0.4 }, curve: { pts: [{ t: 0, v: 0.1 }, { t: 0.4, v: 0.9 }, { t: 0.7, v: 0.3 }] }, noise: { cycles: 4, seed: 3 }, wave: { cycles: 1, lo: 0.1, hi: 0.9 },
  random: { seed: 5 }, gradient: { angle: 40, lo: 0, hi: 1 }, radial: { lo: 0, hi: 1 }, bright: {}, edge: {}, map: { map: rleMap(map) },
};
for (const def of BEHAVIOURS) {
  const slider = def.params.find((p) => p.kind === undefined || p.kind === "slider");
  if (slider) played(`${def.id}: ${slider.label} keyed`, def.id, (z) => { z.keys = { [slider.id]: [{ t: 0, v: slider.min }, { t: 0.5, v: slider.max }] }; });
  for (const so of socketsOf(def.id)) {
    if (so.kind === "setting") continue;
    const type = so.kind === "timing" ? "gradient" : so.kind === "time" ? "hold" : "noise";
    played(`${def.id}: ${so.label} from a node`, def.id, (z) => { z.graph = { nodes: [{ id: "n", type, x: 0, y: 0, ...NODES[type] }], plugs: { [so.id]: "n" } }; });
  }
}
for (const type of Object.keys(PORTS) as NodeType[]) {
  if (type === "signal") continue;
  const inputs = PORTS[type];
  const graph: ZoneGraph = {
    nodes: [
      { id: "w", type: "wave", x: 0, y: 0, ...NODES.wave }, { id: "g", type: "gradient", x: 0, y: 0, ...NODES.gradient },
      { id: "n", type, x: 0, y: 0, ...NODES[type], ...(inputs.length ? { in: Object.fromEntries(inputs.map((p, i) => [p, i === 1 ? "g" : "w"])) } : {}) },
    ],
    plugs: { [TIME_IN.has(type) ? "@time" : "@reach"]: "n" },
  };
  for (const b of ["leaves", "glow"] as BehaviourId[]) played(`nodes: ${type} on ${b}`, b, (z) => { z.graph = structuredClone(graph); }, [11, 23]);
}

// ---- both sides
function here(job: Job): Answer {
  const s = native.open(JSON.parse(JSON.stringify(job.head)), job.blobs.map(unhex));
  const api = native as unknown as Record<string, (...a: unknown[]) => unknown>;
  const said = job.steps.map(([fn, ...args]) => {
    const r = api[fn](s, ...args.map((a) => (a === null && fn !== "setClip" ? undefined : fixed(a))));
    return r === undefined || r === null ? "nil" : JSON.stringify(r, (_, v) => (ArrayBuffer.isView(v) ? hex(v as Uint8Array) : v === null ? undefined : v));
  });
  const frames = job.frames.map((f) => hex(bytes(native.frame(s, f, false))));
  if (!job.result) return { name: job.name, said, frames, ms: 0 };
  const { header, frames: written } = native.result(s);
  return { name: job.name, said, frames, header: JSON.stringify(header), parts: written.map((b) => hex(new Uint8Array(b))), ms: 0 };
}

/** The same whatever order an object's names come in, or a project's layers (each has its uid). */
const plain = (json: string | undefined): string => {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v);
  if (json === undefined || json === "nil") return String(json);
  const v = JSON.parse(json);
  if (typeof v?.project === "string") {
    v.project = JSON.parse(v.project);
    v.project.layers.sort((a: { uid: string }, b: { uid: string }) => (a.uid < b.uid ? -1 : 1));
  }
  return JSON.stringify(sort(v));
};

export async function run() {
  const lines: string[] = [];
  let failed = false;
  const { compileLua } = (await import(join(process.cwd(), "scripts/lua/compile.mjs"))) as { compileLua: (entry: string) => { code: string } };
  const code = compiledEngine() ?? compileLua("src/native/index.ts").code;
  const driver = readFileSync("scripts/lua/driver.lua", "utf8");
  if (!process.env.ALL && !process.env.CI && !ONLY.length) {
    const every = process.env.QUICK ? 10 : 3;
    jobs.splice(0, jobs.length, ...jobs.filter((j, i) => i % every === 0 || j.name.endsWith("as it starts") || j.result));
  }
  // A share of the jobs each, for processes side by side.
  const shards = Number(process.env.SHARDS ?? 1), shard = Number(process.env.SHARD ?? 0);
  if (shards > 1) jobs.splice(0, jobs.length, ...jobs.filter((_, i) => i % shards === shard));
  const expected = new Map(jobs.map((job) => [job, here(job)]));

  /**
   * `loose`: the system's own sin and cos may round the last bit another way
   * than JavaScript's (macOS does), which moves a pixel sitting right on a
   * tie: a handful in a few frames is fine there.
   */
  const compare = (where: string, jobs: Job[], answers: Answer[], loose = false) => {
    const wrong: string[] = [];
    let ties = 0;
    answers.forEach((a, k) => {
      const job = jobs[k], e = expected.get(job)!;
      if (a.error) return void wrong.push(`${job.name}: ${a.error}`);
      job.steps.forEach(([fn], i) => {
        if (fn === "areaOf") return;
        if (plain(a.said![i]) !== plain(e.said![i])) wrong.push(`${job.name}: ${fn} (step ${i + 1})\n    here ${plain(e.said![i]).slice(0, 300)}\n    Lua  ${plain(a.said![i]).slice(0, 300)}`);
      });
      e.frames!.forEach((f, i) => {
        if (f === a.frames![i]) return;
        let n = 0;
        for (let p = 0; p < f.length; p += 8) if (f.slice(p, p + 8) !== a.frames![i].slice(p, p + 8)) n++;
        if (loose && n <= 8 && ++ties <= 8) return;
        wrong.push(`${job.name}: frame ${job.frames[i]} differs in ${n} pixels`);
      });
      if (job.result) {
        const [h, l] = [plain(e.header), plain(a.header)];
        if (h !== l) {
          let i = 0;
          while (h[i] === l[i]) i++;
          wrong.push(`${job.name}: what's written differs\n    here ${h.slice(Math.max(0, i - 80), i + 120)}\n    Lua  ${l.slice(Math.max(0, i - 80), i + 120)}`);
        }
        if (e.parts!.join() !== a.parts!.join()) wrong.push(`${job.name}: the written frames differ`);
      }
    });
    failed ||= wrong.length > 0;
    lines.push(wrong.length ? `FAIL native engine ${where}: ${wrong.length} differences\n  ${wrong.slice(0, 60).join("\n  ")}` : `ok  native engine ${where}: ${jobs.length} jobs, ${jobs.reduce((n, j) => n + j.frames.length, 0)} frames, the same pixels as the web app${ties ? ` (${ties} with a tie rounded the other way)` : ""}`);
    if (process.env.TIMES) lines.push(...[...answers].sort((a, b) => b.ms - a.ms).slice(0, 25).map((a) => `    ${a.ms.toFixed(0)} ms  ${a.name}`), `    ${(answers.reduce((n, a) => n + a.ms, 0) / 1000).toFixed(1)} s in all`);
  };

  if (process.env.WHERE !== "aseprite") {
    const lua = await new LuaFactory().createEngine();
    lua.global.set("ENGINE", code);
    // (Aseprite's own math.tointeger, which rounds down where plain Lua says nil.)
    await lua.doString("math.tointeger = function(v) return type(v) == 'number' and v == v and (math.abs(v) < 2^62 and v // 1 | 0) or nil end");
    await lua.doString(`engine = assert(load(ENGINE, "=engine.lua"))()\ndriver = (function() ${driver} end)()`);
    // A few at a time: all their frames at once are more than its memory holds.
    const answers: Answer[] = [];
    for (let i = 0; i < jobs.length; i += 40) {
      lua.global.set("INPUT", JSON.stringify(jobs.slice(i, i + 40)));
      answers.push(...JSON.parse((await lua.doString("collectgarbage() return driver(engine, INPUT)")) as string));
    }
    lua.global.close();
    compare("in Lua 5.4", jobs, answers);
  }

  const bin = findAseprite();
  if (bin && process.env.WHERE !== "lua") {
    const dir = mkdtempSync(join(tmpdir(), "ps-native-"));
    const some = process.env.WHERE === "aseprite" || ONLY.length ? jobs : jobs.filter((j, i) => i % 6 === 0 || j.result);
    try {
      writeFileSync(join(dir, "engine.lua"), code);
      writeFileSync(join(dir, "driver.lua"), driver);
      writeFileSync(join(dir, "in.json"), JSON.stringify(some));
      const at = (f: string) => JSON.stringify(join(dir, f));
      writeFileSync(join(dir, "run.lua"), `local f = io.open(${at("in.json")}, "rb") local text = f:read("a") f:close()
local out = dofile(${at("driver.lua")})(dofile(${at("engine.lua")}), text)
f = io.open(${at("out.json")}, "wb") f:write(out) f:close()`);
      execFileSync(bin, ["-b", "--script", join(dir, "run.lua")], { stdio: "pipe" });
      compare("in Aseprite", some, JSON.parse(readFileSync(join(dir, "out.json"), "utf8")), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else if (!bin) lines.push("native: Aseprite not found, only checked in plain Lua");
  return { failed, out: lines.join("\n") + "\n" };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { failed, out } = await run();
  process.stdout.write(out);
  process.exit(failed ? 1 : 0);
}
