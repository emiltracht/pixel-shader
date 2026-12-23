import { pathToFileURL } from "node:url";
import { groupedChecks } from "./test-checks";
// The .aseprite export, read back by the app's own reader and, when it's
// installed, opened in Aseprite in batch mode:
// - the layers untouched in Source, each animated one playing right above
//   its hidden original (nothing else copied), with blend modes, eyes and a
//   group animated as one
// - effects on a "<name> FX" layer above the layer they light
// - every frame Aseprite draws equals the app's own render, pixel for pixel
// - repeats are linked cels, frame lengths add up to the loop, a Loop tag
// Aseprite checks are skipped when it isn't installed (set ASEPRITE to its binary).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseAse } from "../src/ase";
import { docToAse, frameDurations, writeAse } from "../src/aseWrite";
import { spriteToDoc, type SpriteHeader } from "../src/bridge/convert";
import { defaultParams } from "../src/engine/behaviours";
import { frameCount } from "../src/engine/types";
import { flattenGroup } from "../src/layers";
import { renderFrame } from "../src/engine/render";
import { compiledFor, exportFrames, renderAllFrames } from "../src/runtime";
import { docToResult } from "../src/bridge/convert";
import { fitLoop, frameStarts, readArt } from "../src/artFrames";
import { useStore } from "../src/store";
import { rle } from "../src/persist";
import { composite } from "../src/engine/blend";

const { check, report, result } = groupedChecks();

// A scene: sky; a group with a tree (leaves) under a multiply shade; a
// hidden ghost; a bush group animated as one.
const W = 16, H = 12;
const rgba = (w: number, h: number, f: (x: number, y: number) => number) => {
  const d = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = f(x, y);
  return new Uint8Array(d.buffer);
};
const L = (uid: string, name: string, parent: string | null, pixels: number | undefined, more: Partial<SpriteHeader["layers"][number]> = {}) => ({
  uid, name, group: pixels === undefined, parent, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false,
  x: 0, y: 0, ...(pixels === undefined ? {} : { w: W, h: H, pixels }), ...more,
});
const { doc } = spriteToDoc({
  t: "sprite", name: "scene", w: W, h: H,
  layers: [
    L("aa", "Sky", null, 0),
    L("bb", "Tree", "cc", 1),
    L("dd", "Shade", "cc", 2, { blend: 1 }),
    L("cc", "Grove", null, undefined, { collapsed: true }),
    L("ee", "Ghost", null, 3, { visible: false }),
    L("ff", "Leaf", "gg", 4),
    L("gg", "Bush", null, undefined),
  ],
}, [
  rgba(W, H, (_, y) => (y < 8 ? 0xffe6aa78 : 0xff3c6e28)),
  rgba(W, H, (x, y) => (x >= 2 && x < 12 && y >= 3 && y < 9 ? (x === 2 || y === 3 || x === 11 || y === 8 || x === 7 ? 0xff1e3c14 : 0xff3c8c3c) : 0)),
  rgba(W, H, (x, y) => (x >= 1 && x < 6 && y >= 1 && y < 11 ? 0xff8080c0 : 0)),
  rgba(W, H, (x, y) => (x === 14 && y === 2 ? 0xffffffff : 0)),
  rgba(W, H, (x, y) => (x >= 11 && x < 15 && y >= 8 && y < 11 ? ((x + y) % 3 ? 0xff2a7a3a : 0xff154020) : 0)),
]);
doc.settings = { loopSeconds: 1, fps: 4 };
const leaves = (id: number, seed: number) => ({ id, name: "Leaves", behaviour: "leaves" as const, visible: true, seed, params: { ...defaultParams("leaves"), strength: 2 }, color: "#ffffff" });
const dataOf = (name: string) => {
  const id = doc.layers.find((l) => l.name === name)!.id;
  return id === doc.activeLayer ? doc : doc.others[id];
};
const tree = dataOf("Tree");
for (let y = 3; y < 9; y++) for (let x = 2; x < 12; x++) tree.labels[y * W + x] = 1;
// A shine over the whole tree: it goes on a "Tree FX" layer of its own.
const shine = { id: 2, name: "Shine", behaviour: "shine" as const, visible: true, seed: 1, params: { ...defaultParams("shine"), whole: 1 }, color: "#ffffff" };
// Keep the shine visible on the frame read back below.
tree.zones = [leaves(1, 3), { ...shine, params: { ...shine.params, delay: 0.505 } }];
// The bush is animated as one: its group carries the flattened picture and the zone.
const bush = doc.layers.find((l) => l.name === "Bush")!;
bush.merged = true;
const bushImg = { w: W, h: H, data: flattenGroup(doc.layers, bush, (id) => (id === doc.activeLayer ? doc.image : doc.others[id]?.image), W * H) };
const bushLabels = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) if (bushImg.data[i]) bushLabels[i] = 1;
doc.others[bush.id] = { image: bushImg, labels: bushLabels, fx: {}, pieces: new Uint8Array(W * H), zones: [leaves(1, 9)], selectedZoneId: 1, version: 0 };

const n = frameCount(doc.settings);
const spec = docToAse(doc, 1);
const bytes = await writeAse(spec);

// ---- read back with the app's reader
const path = (layers: { name: string; parent: number; group: boolean }[]) =>
  layers.map((l) => (l.parent >= 0 ? layers[l.parent].name + "/" : "") + l.name).join(" ");
const a = await parseAse(bytes.slice().buffer, 3);
check(a.w === W && a.h === H && a.frames === n && n === 4, `${n} frames at ${W}×${H}`);
check(path(a.layers) === "Source Source/Sky Source/Grove Grove/Tree Grove/Tree [ANIM] Grove/Tree FX [ANIM] Grove/Shade Source/Ghost Source/Bush Bush/Leaf Source/Bush [ANIM]",
  `layer tree: ${path(a.layers)}`);
report("export dimensions, frame count and layer hierarchy");
const sourceOk = ["Sky", "Tree", "Shade", "Ghost", "Leaf"].every((name) => {
  const orig = dataOf(name).image!.data;
  return a.layers.find((x) => x.name === name)!.image!.data.every((v, i) => v === orig[i]);
});
const shown = (name: string) => a.layers.filter((l) => l.name === name).map((l) => l.visible).join();
check(shown("Tree") === "false" && shown("Tree [ANIM]") === "true" && shown("Bush") === "false" && shown("Bush [ANIM]") === "true" && shown("Sky") === "true" && a.layers.filter((l) => l.name === "Sky").length === 1,
  "animated originals hidden under their animation, still layers not copied");
check(sourceOk, "Source layers keep the original pixels on every frame");
check(a.layers.find((l) => l.name === "Source")!.visible === true && a.layers.find((l) => l.name === "Ghost")!.visible === false &&
  a.layers.filter((l) => l.name === "Shade").every((l) => l.blend === "multiply"), "eyes and blend modes carried over");
report("source pixels, visibility and blend modes round-trip");
// The shine lifted off: Tree moves without it, Tree FX holds only the lit
// pixels, and the two together are the full render.
{
  const art = spec.layers.find((l) => l.name === "Tree [ANIM]")!.frames;
  const fx = spec.layers.find((l) => l.name === "Tree FX [ANIM]")!.frames;
  const baked = exportFrames(tree, 1, doc.settings, false);
  const compiled = compiledFor(tree, 1, true);
  const moving = new Uint32Array(W * H);
  let exact = true, plain = true, lit = 0;
  for (let f = 0; f < n; f++) {
    renderFrame(tree.image, [tree.zones[0]], compiled, f / n, moving, doc.settings.loopSeconds);
    for (let i = 0; i < W * H; i++) {
      if ((fx[f][i] || art[f][i]) !== baked.art[f][i]) exact = false;
      if (art[f][i] !== moving[i]) plain = false;
      if (fx[f][i]) lit++;
    }
  }
  check(lit > 0 && exact, "Tree FX over Tree is the full render");
  check(plain, "hiding Tree FX shows the tree moving without the shine");
  check(baked.fx === null, "a layer that isn't lifted keeps its effects");
}
report("FX cels compose to the baked animation");
check(a.durations.length === n && a.durations.every((d) => d === 250), "the file holds four frames of 250 ms each");
const durations = frameDurations(2, 24);
check(durations.length === 24 && durations.reduce((s, d) => s + d, 0) === 2000 && durations.every((d) => d === 83 || d === 84),
  "fractional frame lengths round to whole milliseconds that add up to the loop");

report("exact and fractional frame durations");
// ---- art animated by hand (restricted mode)
{
  // Walk: a block stepping right over 3 frames of 100 ms; Sky holds still.
  const step = (k: number) => rgba(W, H, (x, y) => (x >= 2 + k * 3 && x < 5 + k * 3 && y >= 6 && y < 9 ? 0xff2040c0 : 0));
  const blobs = [rgba(W, H, (_, y) => (y < 8 ? 0xffe6aa78 : 0xff3c6e28)), step(0), step(1), step(2)];
  const walkLayer = (frames: number[]) => L("a2", "Walk", null, 1, { frames: frames.map((k) => ({ x: 0, y: 0, w: W, h: H, pixels: k })) });
  const head: SpriteHeader = { t: "sprite", name: "walk", w: W, h: H, durations: [100, 100, 100], layers: [L("a1", "Sky", null, 0), walkLayer([1, 2, 3])] };
  const hd = spriteToDoc(head, blobs).doc;
  const art = hd.art;
  check(!!art && art.frames === 3 && art.ms === 100 && Object.keys(art.cels).length === 1 && hd.settings.fps === 10 && frameCount(hd.settings) === 3,
    `hand-drawn frames open in restricted mode: ${art?.frames} frames, ${hd.settings.fps} fps, ${frameCount(hd.settings)} in the loop`);
  check(!spriteToDoc({ ...head, layers: [L("a1", "Sky", null, 0), walkLayer([1, 1, 1])] }, blobs).doc.art,
    "frames that only repeat the first (a Pixel Shader export's source) open as a still");
  const twice = [{ id: "w", frames: [0, 1, 2, 0, 1, 2].map((k) => ({ w: W, h: H, data: new Uint32Array(blobs[k + 1].buffer) })) }];
  check(readArt(Array(6).fill(100), twice).art?.frames === 6 && readArt(Array(6).fill(100), twice, 3).art?.frames === 3 && readArt(Array(6).fill(100), twice, 4).art?.frames === 6,
    "a drawing that repeats itself keeps all its frames, unless an export noted the rest repeat it");
  const held = readArt([100, 200], [{ id: "w", frames: [1, 2].map((k) => ({ w: W, h: H, data: new Uint32Array(blobs[k].buffer) })) }]).art;
  check(held?.frames === 3 && held.ms === 100 && held.split?.join() === "1,2" && held.cels.w[1] === held.cels.w[2] && frameStarts(held, 6).join() === "0,1,3,4",
    "a frame twice as long holds for two, and is written once from where it starts");
  const odd = readArt([80, 130], [{ id: "w", frames: [1, 2].map((k) => ({ w: W, h: H, data: new Uint32Array(blobs[k].buffer) })) }]);
  check(!odd.art && odd.notes.length === 1, "frame lengths with no common step of 16 ms open as a still, never retimed");
  const lengths = [0.1, 0.5, 0.75, 2, 40].map((s) => frameCount(fitLoop({ loopSeconds: s, fps: 12 }, art!)));
  check(lengths.join() === "3,6,9,21,399", `the loop is whole passes of the art: ${lengths}`);

  report("drawn frames and their original timing open in restricted mode");
  // An effect on Walk (a shine over all of it), over two passes.
  const walkId = hd.layers.find((l) => l.name === "Walk")!.id;
  const walk = walkId === hd.activeLayer ? hd : hd.others[walkId];
  walk.zones = [{ ...shine, id: 1 }];
  hd.settings = fitLoop({ ...hd.settings, loopSeconds: 0.6 }, art);
  const m = frameCount(hd.settings);
  const plainFrames = renderAllFrames({ ...hd, ...(walkId === hd.activeLayer ? { zones: [] } : { others: { ...hd.others, [walkId]: { ...walk, zones: [] } } }) }, 1);
  const cels = art!.cels[walkId];
  const sky = new Uint32Array(blobs[0].buffer);
  const drawnOk = plainFrames.every((px, f) => px.every((v, i) => v === (cels[f % 3].data[i] >>> 24 ? cels[f % 3].data[i] : sky[i])));
  check(m === 6 && drawnOk, "each frame of the loop shows that frame of the drawing");
  const hs = docToAse(hd, 1);
  const names = hs.layers.map((l) => l.name).join();
  const source = hs.layers.find((l) => l.name === "Walk")!;
  const fx = hs.layers.find((l) => l.name === "Walk FX [ANIM]")!.frames;
  check(source.frames.every((px, f) => px.every((v, i) => v === cels[f % 3].data[i])) && fx.some((px) => px.some(Boolean)),
    "the drawing is exported as it is, the shine apart");
  check(names === "Source,Sky,Walk,Walk FX [ANIM]" && source.visible && source.frames.length === 6 && source.frames.every((px, f) => px === cels[f % 3].data),
    `.aseprite: the drawn frames stay in Source, played twice, with the effects above (${names})`);
  const back = await parseAse((await writeAse(hs)).slice().buffer, 0, true);
  // Its effects layer is Pixel Shader's own, not drawn by hand; the drawing is now 6 frames long (nothing notes it repeats).
  const reread = readArt(back.durations, back.layers.filter((l) => l.frames).map((l) => ({ id: l.name, frames: l.frames! }))).art;
  check(back.frames === 6 && back.durations.every((d) => d === 100) && reread?.frames === 6 && Object.keys(reread.cels).join() === "Walk"
    && !back.layers.find((l) => l.name === "Walk FX [ANIM]")?.frames,
    `the written file reads back as the drawing, its effects not taken for one (${reread?.frames}, ${Object.keys(reread?.cels ?? {})})`);
  report("drawn frames stay in Source with separate FX");
  // A cel on frame 1 only holds still; a gap after later cels is a blank frame.
  const A = new Uint32Array(blobs[1].buffer), none = new Uint32Array(W * H);
  const gaps = await parseAse((await writeAse({ w: W, h: H, durations: [100, 100, 100], layers: [
    { name: "Held", visible: true, blend: "normal", group: false, collapsed: false, level: 0, frames: [A, none, none] },
    { name: "Blink", visible: true, blend: "normal", group: false, collapsed: false, level: 0, frames: [A, A, none] },
  ] })).slice().buffer, 0, true);
  const blink = gaps.layers.find((l) => l.name === "Blink")?.frames;
  check(!gaps.layers.find((l) => l.name === "Held")?.frames && !!blink && blink[0] === blink[1] && blink[2].data.every((v) => v === 0),
    "a cel on frame 1 only holds still; a frame left empty after that is a blank frame of the drawing");
  // On the drawing, the effects layer over the drawn frame is exactly what the app shows.
  {
    const alone = { ...hd, layers: hd.layers.map((l) => (l.name === "Sky" ? { ...l, visible: false } : l)) };
    const shown = renderAllFrames(alone, 1);
    const same = shown.every((px, f) => px.every((v, i) => v === (fx[f][i] ? composite(cels[f % 3].data[i], fx[f][i], "normal") : cels[f % 3].data[i])));
    // Rain over the whole layer would clear the drawing's pixels: on a drawing it can only draw over them.
    const rain = { id: 3, name: "Rain", behaviour: "rain" as const, visible: true, seed: 2, params: { ...defaultParams("rain"), source: 2 }, color: "#9fc4e8" };
    const zones = walk.zones;
    walk.zones = [rain];
    const kept = renderAllFrames(alone, 2).every((px, f) => px.every((v, i) => !(cels[f % 3].data[i] >>> 24) || v >>> 24 === 255));
    walk.zones = zones;
    check(same && kept, `a drawing's effects only ever draw over it: preview = export (${same}), never cleared (${kept})`);
  }
  report("held and empty cels read back and FX stay over the drawing");
  {
    // A frame twice as long stays one frame of the written file, twice as long.
    const held = spriteToDoc({ ...head, durations: [100, 200, 100] }, blobs).doc;
    const spec = docToAse(held, 1);
    check(held.art?.frames === 4 && spec.durations.join() === "100,200,100" && spec.layers.find((l) => l.name === "Walk")!.frames.length === 3,
      `.aseprite: frame lengths kept as drawn (${spec.durations})`);
  }
  const { header } = docToResult(hd, 1, new Map(), { fxLayers: true });
  const sent = header.layers.find((l) => l.uid === "a2");
  check(header.art?.frames === 3 && header.frames === 6 && header.duration === 100 && sent?.keep === true && sent.frames.length === 0 && sent.fx?.length === 6,
    "to Aseprite: only the effects of the drawn layer are sent, and how long a pass is");

  report("drawn cels keep their hold duration and survive bridge export");
  // In the editor: the drawn layer takes effects only, other layers anything; the loop stays whole passes.
  const st = useStore.getState();
  st.replaceDoc(hd);
  st.selectLayer(walkId);
  const before = useStore.getState().zones.length;
  useStore.getState().addZone("leaves");
  const refused = useStore.getState().zones.length === before;
  useStore.getState().addZone("glow");
  const glowed = useStore.getState().zones.at(-1)?.behaviour === "glow";
  useStore.getState().setBehaviour(useStore.getState().zones.at(-1)!.id, "water");
  const stayed = useStore.getState().zones.at(-1)?.behaviour === "glow";
  useStore.getState().selectLayer(hd.layers.find((l) => l.name === "Sky")!.id);
  useStore.getState().addZone("leaves");
  const skyMoves = useStore.getState().zones.at(-1)?.behaviour === "leaves";
  useStore.getState().setSettings({ loopSeconds: 1, fps: 24 });
  const after = useStore.getState().settings;
  check(refused && glowed && stayed && skyMoves && after.fps === 10 && frameCount(after) === 9,
    `restricted: motion refused on the drawn layer (${refused}, ${stayed}), effects (${glowed}) and other layers' motion (${skyMoves}) allowed, loop ${frameCount(after)} frames at ${after.fps} fps`);
  // Into a group animated as one, the drawing makes it a plain group again.
  const grp = useStore.getState().groupLayers([hd.layers.find((l) => l.name === "Sky")!.id])!;
  useStore.getState().updateLayer(grp, { merged: true });
  useStore.getState().moveLayer(walkId, grp, null);
  check(useStore.getState().layers.find((l) => l.id === grp)?.merged === false && !!useStore.getState().art, "a drawn layer moved into a group animated as one: the group lets go");
  // Other tabs don't take the restriction along.
  useStore.getState().newTab();
  const blankTab = !useStore.getState().art;
  useStore.getState().replaceDoc(hd);
  const restricted = !!useStore.getState().art;
  useStore.getState().deleteLayer(walkId);
  check(blankTab && restricted && !useStore.getState().art, "a new tab isn't restricted; deleting the last drawn layer lifts it");

  report("store layer and tab actions respect restricted mode");
  // Saved before restricted mode existed: a layer with motion keeps it and plays frame 1 as then.
  const project = JSON.stringify({ app: "pixel-shader", v: 1, w: W, h: H, settings: { loopSeconds: 2, fps: 12 }, active: "a2",
    layers: [{ uid: "a2", zones: [leaves(1, 3)], labels: rle(new Uint8Array(W * H)), fx: rle(new Uint8Array(W * H)), pieces: rle(new Uint8Array(W * H)) }] });
  const old = spriteToDoc({ ...head, project }, blobs);
  check(!old.doc.art && old.doc.zones.length === 1 && old.notes.some((t) => t.includes("kept its saved motion")) && frameCount(old.doc.settings) === 24,
    `an older file's motion on a drawn layer is kept, as before (${old.notes.join("; ")})`);
  report("older projects keep their saved motion");
}

// ---- in Aseprite
const bin = [
  process.env.ASEPRITE,
  join(homedir(), ".local/bin/aseprite"),
  "/usr/local/bin/aseprite",
  "/usr/bin/aseprite",
  join(homedir(), "Library/Application Support/Steam/steamapps/common/Aseprite/Aseprite.app/Contents/MacOS/aseprite"),
  "/Applications/Aseprite.app/Contents/MacOS/aseprite",
  "C:/Program Files/Aseprite/Aseprite.exe",
].find((p) => p && existsSync(p));
if (!bin) {
  console.log("aseprite export: Aseprite not found, checks in Aseprite skipped (set ASEPRITE=/path/to/aseprite)");
} else {
  const dir = mkdtempSync(join(tmpdir(), "ps-ase-"));
  writeFileSync(join(dir, "scene.aseprite"), bytes);
  const q = (p: string) => JSON.stringify(join(dir, p));
  writeFileSync(join(dir, "t.lua"), `
local spr = app.open(${q("scene.aseprite")})
local out = {}
local function walk(layers, path)
  for _, l in ipairs(layers) do
    out[#out + 1] = path .. l.name .. (l.isGroup and "/" or "") .. (l.isVisible and "" or "(hidden)") .. (l.isGroup and l.isCollapsed and "(closed)" or "")
      .. (l.blendMode == BlendMode.MULTIPLY and "(multiply)" or "")
    if l.isGroup then walk(l.layers, path .. l.name .. "/") end
  end
end
walk(spr.layers, "")
local total = 0
for _, f in ipairs(spr.frames) do total = total + math.floor(f.duration * 1000 + 0.5) end
local sky = spr.layers[1].layers[1]
local o = io.open(${q("info.txt")}, "w")
o:write(table.concat(out, " "), "\\n", #spr.frames, " ", total, " ", spr.tags[1].name, " ", spr.tags[1].fromFrame.frameNumber, "-", spr.tags[1].toFrame.frameNumber,
  " ", tostring(sky:cel(1).image.id == sky:cel(#spr.frames).image.id), " ", #spr.palettes[1], "\\n")
o:close()
for i = 1, #spr.frames do
  local img = Image(spr.width, spr.height, ColorMode.RGB)
  img:drawSprite(spr, i)
  local f = io.open(${q("f")} .. i, "wb"); f:write(img.bytes); f:close()
end
  `);
  execFileSync(bin, ["-b", "--script", join(dir, "t.lua")], { stdio: "ignore" });
  const [layersLine, info] = readFileSync(join(dir, "info.txt"), "utf8").trim().split("\n");
  check(layersLine === "Source/ Source/Sky Source/Grove/(closed) Source/Grove/Tree(hidden) Source/Grove/Tree [ANIM] Source/Grove/Tree FX [ANIM] Source/Grove/Shade(multiply) " +
    "Source/Ghost(hidden) Source/Bush/(hidden) Source/Bush/Leaf Source/Bush [ANIM]", `Aseprite's layers: ${layersLine}`);
  report("Aseprite opens the intended layer tree");
  const colours = new Set<number>();
  // The palette holds the art's colours: the still pictures, not the animation.
  for (const l of spec.layers) if (l.frames.length === 1) for (const f of l.frames) for (const c of f) if (c >>> 24) colours.add(c);
  check(info === `${n} 1000 Loop 1-${n} true ${colours.size}`, `frames, lengths, tag, linked cels, palette: ${info}`);
  report("Aseprite reads the timing, loop tag, linked cels and palette");
  const want = renderAllFrames(doc, 1);
  let differ = 0;
  for (let i = 0; i < n; i++) {
    const got = new Uint32Array(new Uint8Array(readFileSync(join(dir, `f${i + 1}`))).buffer);
    if (got.some((v, k) => v !== want[i][k] && (v >>> 24 || want[i][k] >>> 24))) differ++;
  }
  check(differ === 0, `Aseprite draws every frame as the app does (${differ} of ${n} differ)`);
  check(new Set(want.map((f) => f.join())).size > 1, "the scene moves");
  report("Aseprite composites every animated frame like the app");
}
export const outcome = result();
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(outcome.out);
  process.exitCode = outcome.failed ? 1 : 0;
}
