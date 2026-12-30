import { pathToFileURL } from "node:url";
import { findAseprite, runAseprite } from "./find-aseprite";
import { compiledEngine, groupedChecks } from "./test-checks";
// The Aseprite bridge, checked across both languages: the Lua side
// (aseprite/pixel-shader) runs inside Aseprite in batch mode and must agree
// with the app's side (src/bridge/wire.ts) byte for byte:
// - ChaCha20-Poly1305 against RFC 8439 and @noble/ciphers, tampering rejected
// - whole messages both ways, chunked, with attachments
// - run-length encoded frames
// - writing an export into a sprite: each animated layer right above its
//   hidden original, nothing else copied, replacing, files from older
//   exports (Anim group) opening and moving to the new layout,
//   effects on their own layer, keeping the previous version, noticing
//   hand edits, one undo step,
//   indexed sprites, the marquee selection
// Lua checks are skipped when Aseprite isn't installed (set ASEPRITE to its binary).
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import JSZip from "jszip";
import { buildExtension } from "./build-extension.mjs";
import { Channel, FROM_APP, FROM_ASEPRITE, decodeMessage, encodeMessage, rlePixels } from "../src/bridge/wire";
import { aseToDoc, docToProject, docToResult, isNewer, spriteToDoc, type SpriteHeader } from "../src/bridge/convert";
import { parseAse } from "../src/ase";
import { defaultParams } from "../src/engine/behaviours";
import { OLDEST_EXTENSION, outdatedExtension } from "../src/bridge/extension";
import { BLEND_MODES, composite } from "../src/engine/blend";
import { exportFrames, renderAllFrames } from "../src/runtime";
import { rleMap, sanitizeGraph, unrleMap, type SceneSignal, type ZoneGraph } from "../src/engine/sockets";

const root = process.cwd();
const { check, report, result } = groupedChecks();

// ---- the app's side alone: sprite in, document, project and frames out
{
  const W = 16, H = 12, canopyW = 10, canopyH = 6;
  const rgba = (w: number, h: number, f: (x: number, y: number) => number) => {
    const d = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = f(x, y);
    return new Uint8Array(d.buffer);
  };
  // A canopy: dark outline, two lit clumps split by a dark gap.
  const canopy = rgba(canopyW, canopyH, (x, y) => (x === 0 || y === 0 || x === canopyW - 1 || y === canopyH - 1 || x === 5 ? 0xff1e3c14 : 0xff3c8c3c));
  const sky = rgba(W, H, () => 0xffe6aa78);
  const head = (cx: number, project: string | null, pixels = canopy): [SpriteHeader, Uint8Array[]] => [{
    t: "sprite", name: "test", w: W, h: H, project,
    layers: [
      { uid: "aa", name: "Sky", group: false, parent: null, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 0, y: 0, w: W, h: H, pixels: 0 },
      { uid: "bb", name: "Tree", group: false, parent: "cc", visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: cx, y: 4, w: canopyW, h: canopyH, pixels: 1 },
      { uid: "cc", name: "Group", group: true, parent: null, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 0, y: 0 },
    ],
  }, [sky, pixels]];
  const first = spriteToDoc(...head(4, null));
  const d = first.doc;
  d.settings = { loopSeconds: 1, fps: 4 };
  check(d.layers.map((l) => l.name).join(",") === "Sky,Tree,Group" && d.activeLayer === "abb" && d.image!.data[5 * W + 6] === 0xff3c8c3c,
    "sprite becomes a document with its layers, group and active layer");
  // Paint a Leaves zone over the canopy.
  const zone = { id: 1, name: "Leaves", behaviour: "leaves" as const, visible: true, seed: 3, params: defaultParams("leaves"), color: "#ffffff" };
  for (let y = 4; y < 4 + canopyH; y++) for (let x = 4; x < 4 + canopyW; x++) d.labels[y * W + x] = 1;
  d.zones = [zone];
  const project = docToProject(d, first.cels);
  const moved = spriteToDoc(...head(6, project)).doc;
  const at = (doc: typeof d, x: number, y: number) => doc.labels[y * W + x];
  check(moved.zones.length === 1 && at(moved, 6, 4) === 1 && at(moved, 5, 4) === 0 && at(moved, 6 + canopyW - 1, 4 + canopyH - 1) === 1,
    "zones follow a layer that moved with the same pixels");
  report("sprite import and position-aware zone restoration");
  // Nodes: the graph and the scene's signals come back, and a painted map
  // stays on the art when the layer moves or the canvas grows.
  {
    const map = new Uint8Array(W * H);
    for (let y = 4; y < 4 + canopyH; y++) for (let x = 4; x < 10; x++) map[y * W + x] = 255;
    const graph: ZoneGraph = {
      nodes: [
        { id: "m", type: "map", x: 0, y: 0, map: rleMap(map) },
        { id: "s", type: "signal", x: 0, y: 0, signal: "wind" },
        { id: "h", type: "hold", x: 0, y: 0, n: 2, name: "Twos", fold: true },
      ],
      plugs: { "@timing": "m", "@reach": "s", "@time": "h" },
      frames: [{ id: "f", label: "Wind", x: 0, y: 0, w: 300, h: 200 }],
    };
    const signals: SceneSignal[] = [{ id: "wind", name: "Scene wind", graph: { nodes: [{ id: "o", type: "map", x: 0, y: 0, map: rleMap(map) }], plugs: { out: "o" } } }];
    const saved = docToProject({ ...d, zones: [{ ...zone, graph }], settings: { ...d.settings, signals } }, first.cels);
    const back = spriteToDoc(...head(4, saved)).doc;
    const mapAt = (g: ZoneGraph | undefined, w: number, x: number, y: number) => unrleMap(g!.nodes.find((n) => n.type === "map")!.map!, w * H)![y * w + x];
    const shifted = spriteToDoc(...head(6, saved)).doc.zones[0]?.graph;
    const wide = spriteToDoc(...(() => {
      const [h, b] = head(4, saved);
      return [{ ...h, w: 32 }, b] as [SpriteHeader, Uint8Array[]];
    })()).doc;
    const wideGraph = [...wide.zones, ...Object.values(wide.others).flatMap((o) => o.zones)][0]?.graph;
    check(JSON.stringify(sanitizeGraph(back.zones[0]?.graph)) === JSON.stringify(sanitizeGraph(graph)) && back.settings.signals?.[0]?.graph.plugs.out === "o" &&
      mapAt(shifted, W, 6, 4) === 255 && mapAt(shifted, W, 4, 4) === 0 && mapAt(shifted, W, 11, 4) === 255 &&
      mapAt(wideGraph, 32, 4, 5) === 255 && mapAt(wideGraph, 32, 10, 5) === 0 && mapAt(wide.settings.signals?.[0]?.graph, 32, 4, 5) === 255,
      "nodes come back with the animation, painted maps following a moved layer and a resized canvas");
  }

  report("socket graphs and painted maps survive the bridge");
  // Saved by a newer version: known by what this one would drop, or by its revision.
  {
    const saved = (change: (p: ReturnType<typeof JSON.parse>) => void) => {
      const p = JSON.parse(project);
      change(p);
      return JSON.stringify(p);
    };
    const graph = { nodes: [{ id: "a", type: "fromthefuture" }], plugs: {} };
    const newer = {
      mode: saved((p) => (p.layers[0].zones[0].behaviour = "fromthefuture")),
      node: saved((p) => (p.layers[0].zones[0].graph = graph)),
      signal: saved((p) => (p.settings.signals = [{ id: "s", name: "S", graph }])),
      revision: saved((p) => p.settings.defaults++),
      format: saved((p) => (p.v = 2)),
    };
    const older = [project, saved((p) => delete p.settings.defaults), saved((p) => (p.settings.defaults = 1)), saved((p) => delete p.layers[0].zones[0].behaviour), "not json", "null", "", null];
    for (const [what, p] of Object.entries(newer)) check(isNewer(p), `a newer version's animation is known by its ${what}`);
    check(older.every((p) => !isNewer(p)), "an animation from this version or an older one isn't newer");
    check(spriteToDoc(...head(4, newer.mode)).notes.some((n) => n.includes("newer version")), "opened from a file, it says parts may be missing");
  }
  report("animations made with a newer version");
  // The same animation saved in an .aseprite file by the extension (its
  // properties on the layers), opened straight from disk: the zones come back.
  {
    const bytes: number[] = [];
    const u8 = (v: number) => bytes.push(v & 0xff);
    const u16 = (v: number) => (u8(v), u8(v >> 8));
    const u32 = (v: number) => (u16(v), u16(v >>> 16));
    const str = (t: string) => {
      const b = new TextEncoder().encode(t);
      u16(b.length);
      for (const x of b) u8(x);
    };
    let chunks: number[][] = [];
    const chunk = (type: number, body: () => void) => {
      bytes.length = 0;
      body();
      const out: number[] = [];
      const n = bytes.length + 6;
      out.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24, type & 0xff, type >> 8, ...bytes);
      chunks.push(out);
    };
    const layer = (name: string, group: boolean, level: number) => chunk(0x2004, () => {
      u16(1 | 2); u16(group ? 1 : 0); u16(level); u16(0); u16(0); u16(0); u8(255); u8(0); u8(0); u8(0); str(name);
    });
    // User data: one property map, the extension's (external file entry 1).
    const props = (entries: [string, string | boolean][]) => chunk(0x2020, () => {
      u32(4); u32(0); u32(1); u32(1); u32(entries.length);
      for (const [k, v] of entries) {
        str(k);
        if (typeof v === "boolean") { u16(0x01); u8(v ? 1 : 0); } else { u16(0x0d); str(v); }
      }
    });
    const cel = (index: number, x: number, y: number, w: number, h: number, px: Uint8Array) => chunk(0x2005, () => {
      u16(index); u16(x); u16(y); u8(255); u16(0); u16(0); for (let i = 0; i < 5; i++) u8(0);
      u16(w); u16(h); for (const b of px) u8(b);
    });
    const aseFile = (source: [string, string | boolean][]) => {
      chunks = [];
      chunk(0x2008, () => { u32(1); for (let i = 0; i < 8; i++) u8(0); u32(1); u8(3); for (let i = 0; i < 7; i++) u8(0); str("pixel-shader"); });
      layer("Source", true, 0); props(source);
      layer("Sky", false, 1); props([["uid", "aa"]]);
      layer("Tree", false, 1); props([["uid", "bb"], ["hiddenForAnim", true]]);
      layer("Tree [ANIM]", false, 1); props([["role", "anim"], ["src", "bb"]]);
      cel(1, 0, 0, W, H, sky);
      cel(2, 4, 4, canopyW, canopyH, canopy);
      cel(3, 4, 4, canopyW, canopyH, canopy);
      const body = chunks.flat();
      const frame = [...[16 + body.length].flatMap((n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]), 0xfa, 0xf1, chunks.length, 0, 100, 0, 0, 0, chunks.length, 0, 0, 0, ...body];
      const file = new Uint8Array(128 + frame.length);
      const dv = new DataView(file.buffer);
      dv.setUint32(0, file.length, true); dv.setUint16(4, 0xa5e0, true); dv.setUint16(6, 1, true);
      dv.setUint16(8, W, true); dv.setUint16(10, H, true); dv.setUint16(12, 32, true); dv.setUint32(14, 1, true);
      file.set(frame, 128);
      return file;
    };
    const file = aseFile([["role", "source"], ["project", project]]);
    const ase = await parseAse(file.buffer);
    const opened = aseToDoc("test.aseprite", ase)?.doc;
    const zones = opened ? [...opened.zones, ...Object.values(opened.others).flatMap((o) => o.zones)] : [];
    const tree = opened && (opened.activeLayer === "abb" ? opened : opened.others.abb);
    check(!!opened && opened.layers.map((l) => l.name).join(",") === "Sky,Tree,Group" && zones.length === 1 && !!tree && tree.labels[4 * W + 4] === 1 &&
      opened.layers.find((l) => l.name === "Tree")?.visible === true,
      "an .aseprite file the extension saved opens with its animation, without the [ANIM] copies");
    const plain = { ...ase, layers: ase.layers.map(({ props: _props, ...layer }) => layer) };
    check(aseToDoc("plain.aseprite", plain) === null, "an .aseprite file without a saved animation opens as plain layers");
    // A project too long for one text property (64 KB) is saved in parts.
    const cut = [project.slice(0, 40), project.slice(40, 90), project.slice(90)];
    const parted = aseToDoc("parts.aseprite", await parseAse(aseFile([["role", "source"], ["project", cut[0]], ["project2", cut[1]], ["project3", cut[2]]]).buffer))?.doc;
    check(!!parted && [...parted.zones, ...Object.values(parted.others).flatMap((o) => o.zones)].length === 1, "an animation saved in parts opens whole");
  }
  report("Aseprite project properties and split project text");
  // Saved by a version before Feather: the untouched Breathe settings it
  // carries open as today's, and the next export stamps them as current.
  const { feather: _f, inbetween: _i, ...oldBreathe } = { ...defaultParams("breathe"), flow: 0.5, hold: 0.3 };
  const old = JSON.parse(project);
  old.settings = { loopSeconds: 4, fps: 12, speedPer: 4 };
  old.layers[0].zones = [{ ...zone, behaviour: "breathe", params: oldBreathe }];
  const reopened = spriteToDoc(...head(4, JSON.stringify(old))).doc;
  const p = reopened.zones[0]?.params;
  const again = spriteToDoc(...head(4, docToProject(reopened, first.cels))).doc.zones[0]?.params;
  check(p?.flow === 1 && p.hold === 0.15 && p.feather === undefined && again?.flow === 1 && JSON.parse(docToProject(reopened, first.cels)).settings.defaults >= 3,
    "an animation saved by an older version opens with today's untouched defaults");
  const edited = canopy.slice();
  edited[0] = 0;
  const redrawn = spriteToDoc(...head(6, project, edited)).doc;
  check(at(redrawn, 4, 4) === 1 && at(redrawn, 4 + canopyW, 4) === 0, "zones stay put on a layer whose pixels changed");
  report("old settings migrate and edited art keeps its zones");
  const { header, blobs } = docToResult(d, 1, first.cels);
  const tree = header.layers.find((l) => l.uid === "bb");
  check(header.frames === 4 && header.layers.length === 1 && !!tree && tree.frames.length === 4 &&
    tree.frames.some((f) => "same" in f) && tree.frames.some((f) => "rle" in f && f.x !== 4),
    "export renders only the animated layer, deduplicates repeats, crops and moves pieces");
  check(blobs.every((b) => b.length % 4 === 0), "frames are run-length encoded words");
  // A shine: on a layer of its own only for an extension that can write one.
  d.zones = [zone, { id: 2, name: "Shine", behaviour: "shine", visible: true, seed: 1, params: { ...defaultParams("shine"), whole: 1 }, color: "#ffffff" }];
  const split = docToResult(d, 2, first.cels, { fxLayers: true }).header.layers.find((l) => l.uid === "bb");
  const baked = docToResult(d, 3, first.cels).header.layers.find((l) => l.uid === "bb");
  check(!!split?.fx && split.fx.length === 4 && !!baked && !baked.fx, "effects come apart only for an extension that writes FX layers");

  report("export crop, deduplication, pixel encoding and separate FX");
  // Only the marquee selection animates: the left half of the canopy.
  const selW = 5, selH = canopyH;
  const selMask = new Uint8Array(selW * selH).fill(1);
  const selected = (proj: string | null, sel = true): [SpriteHeader, Uint8Array[]] => {
    const [h, b] = head(4, proj);
    return sel ? [{ ...h, selection: { x: 4, y: 4, w: selW, h: selH, mask: 2 } }, [...b, selMask]] : [h, b];
  };
  d.zones = [zone];
  const clipped = spriteToDoc(...selected(docToProject(d, first.cels)));
  const cd = clipped.doc;
  const inSel = (i: number) => i % W >= 4 && i % W < 4 + selW && Math.floor(i / W) >= 4 && Math.floor(i / W) < 4 + selH;
  const art = exportFrames(cd, 9, cd.settings, false).art;
  const still = art.every((f) => f.every((c, i) => inSel(i) || c === cd.image!.data[i]));
  const moves = art.some((f) => f.some((c, i) => inSel(i) && c !== cd.image!.data[i]));
  const free = exportFrames(d, 10, d.settings, false).art.some((f) => f.some((c, i) => !inSel(i) && c !== d.image!.data[i]));
  check(!!cd.settings.clip && still && moves && free && clipped.notes.includes("only the selection animates"),
    "only the selected pixels animate; outside them every frame is the art");
  const kept = spriteToDoc(...selected(docToProject(cd, first.cels), false)).doc.settings.clip;
  const wider = new Uint8Array(W * H).fill(1);
  const replaced = spriteToDoc(...(() => {
    const [h, b] = head(4, docToProject(cd, first.cels));
    return [{ ...h, selection: { x: 0, y: 0, w: W, h: H, mask: 2 } }, [...b, wider]] as [SpriteHeader, Uint8Array[]];
  })()).doc.settings.clip;
  const cleared = spriteToDoc(...selected(docToProject({ ...cd, settings: { loopSeconds: 4, fps: 12 } }, first.cels), false)).doc.settings.clip;
  check(!!kept && kept.every((v, i) => !!v === inSel(i)) && !!replaced && replaced.every((v) => v === 1) && !cleared,
    "the selection is saved with the animation, a new one replaces it, and a cleared one stays cleared");
  const empty = spriteToDoc(...(() => {
    const [h, b] = head(4, null);
    return [{ ...h, selection: { x: 30, y: 30, w: 2, h: 2, mask: 2 } }, [...b, new Uint8Array(4).fill(1)]] as [SpriteHeader, Uint8Array[]];
  })()).doc.settings.clip;
  check(!empty, "a selection off the canvas animates everything");

  report("marquee selection clips animation and round-trips");
  // A group made in the app around Sky, animated as one: Anim mirrors it,
  // and reopening puts it back with its animation.
  const base = spriteToDoc(...head(4, null));
  const g = base.doc;
  g.settings = d.settings;
  const sky0 = g.layers[0];
  g.layers = [{ ...sky0, parent: "lmade" }, { id: "lmade", name: "Clouds", visible: true, kind: "group", collapsed: true, merged: true }, ...g.layers.slice(1)];
  const n = W * H;
  g.others.lmade = { image: g.others.aaa.image, labels: new Uint8Array(n).fill(1), fx: {}, pieces: new Uint8Array(n), zones: [{ ...zone, behaviour: "breathe", params: defaultParams("breathe") }], selectedZoneId: 1, version: 0 };
  const res = docToResult(g, 1, base.cels).header;
  const made = res.tree.find((e) => e.name === "Clouds");
  check(!!made && /^[0-9a-f]{8}$/.test(made.uid) && res.tree.find((e) => e.uid === "aa")?.parent === made.uid &&
    res.layers.some((l) => l.uid === made.uid) && docToResult(g, 1, base.cels).header.tree.find((e) => e.name === "Clouds")?.uid === made.uid,
    "a group made in the app goes out in the tree with its frames, under the same uid every time");
  const back = spriteToDoc(...head(4, res.project)).doc;
  const clouds = back.layers.find((l) => l.name === "Clouds");
  const cd2 = clouds && (back.activeLayer === clouds.id ? back : back.others[clouds.id]);
  check(!!clouds && clouds.merged === true && clouds.collapsed === true && back.layers.find((l) => l.name === "Sky")?.parent === clouds.id &&
    back.layers.map((l) => l.name).join(",") === "Sky,Clouds,Tree,Group" && cd2?.zones[0]?.behaviour === "breathe",
    "reopening puts the app's group back, animated as one, with its zones");
  const again2 = spriteToDoc(...head(4, docToProject(back, base.cels))).doc;
  check(again2.layers.map((l) => `${l.name}${l.parent ? "<" + again2.layers.find((p) => p.id === l.parent)?.name : ""}`).join(",") === "Sky<Clouds,Clouds,Tree<Group,Group",
    "and keeps it on the next export");
  const [movedHead, movedBlobs] = head(4, res.project);
  movedHead.layers[0] = { ...movedHead.layers[0], parent: "cc" };
  const elsewhere = spriteToDoc({ ...movedHead, layers: [movedHead.layers[0], movedHead.layers[1], movedHead.layers[2]] }, movedBlobs).doc;
  check(!elsewhere.layers.some((l) => l.name === "Clouds"), "a layer moved in Aseprite since stays where it is now");
  report("merged groups round-trip with stable identity");
  // Blend modes and opacities set in the app: what plays in Aseprite is the preview, and they come back.
  for (const what of ["layers", "a group animated as one", "art animated by hand"] as const) {
    const [h, b] = head(4, null);
    h.layers[1].blend = 2; // Screen in the file; its opacity there is in the pixels
    h.layers[1].opacity = 200;
    if (what === "art animated by hand") {
      h.durations = [250, 250];
      h.layers[1].frames = [{ x: 4, y: 4, w: canopyW, h: canopyH, pixels: 1 }, { x: 5, y: 4, w: canopyW, h: canopyH, pixels: 1 }];
    }
    const opened = spriteToDoc(h, b), m = opened.doc;
    const layer = (name: string) => m.layers.find((l) => l.name === name)!;
    const dataOf = (id: string) => (id === m.activeLayer ? m : m.others[id]);
    const drawn = what === "art animated by hand";
    if (!drawn) m.settings = { loopSeconds: 1, fps: 4 };
    const plainly = docToResult(m, 1, opened.cels, { fxLayers: true, layerMix: true }).header;
    check(!plainly.layers.length && !JSON.parse(plainly.project).layers.length, `${what}: nothing is sent or saved for a still layer that mixes as in the file`);
    const tree = dataOf(layer("Tree").id);
    if (drawn) {
      tree.zones = [{ id: 1, name: "Glow", behaviour: "glow", visible: true, seed: 1, params: { ...defaultParams("glow"), whole: 1 }, color: "#ffffff" }];
    } else {
      tree.labels.set(d.labels);
      tree.zones = [zone];
    }
    Object.assign(layer("Sky"), { opacity: 90 }); // still
    if (what === "a group animated as one") {
      Object.assign(layer("Group"), { merged: true, blend: "multiply", opacity: 150 });
      m.others.acc = { image: { w: W, h: H, data: tree.image!.data.slice() }, labels: new Uint8Array(W * H), fx: {}, pieces: new Uint8Array(W * H), zones: [], selectedZoneId: null, version: 0 };
    } else Object.assign(layer("Tree"), { blend: "multiply", opacity: 128 });
    /** The file's layers with the result on them, flattened as Aseprite does. */
    const playing = (r: ReturnType<typeof docToResult>, f: number) => {
      const out = new Uint32Array(W * H);
      for (const l of h.layers) {
        const got = r.header.layers.find((o) => o.uid === l.uid);
        if (what === "a group animated as one" ? l.uid === "bb" : l.group) continue;
        for (const list of got ? [got.frames, got.fx] : []) {
          let o = list?.[f];
          if (!o) continue;
          if ("same" in o) o = list![o.same];
          if ("same" in o) continue;
          const words = new Uint32Array(r.blobs[o.rle].slice().buffer), px: number[] = [];
          for (let i = 0; i < words.length;) {
            const n = words[i] & 0x7fffffff;
            if (words[i++] >>> 31) { for (let k = 0; k < n; k++) px.push(words[i]); i++; }
            else for (let k = 0; k < n; k++) px.push(words[i++]);
          }
          px.forEach((c, i) => {
            const at = ((o as { y: number }).y + Math.floor(i / (o as { w: number }).w)) * W + (o as { x: number }).x + (i % (o as { w: number }).w);
            const a = Math.round(((c >>> 24) * (got!.opacity ?? 255)) / 255);
            if (a) out[at] = composite(out[at], ((c & 0xffffff) | (a << 24)) >>> 0, BLEND_MODES[got!.blend ?? l.blend].id);
          });
        }
      }
      return out;
    };
    const now = docToResult(m, 1, opened.cels, { fxLayers: true, layerMix: true });
    const want = renderAllFrames(m, 1);
    const starts = drawn ? [0, want.length / 2] : want.map((_, f) => f);
    const differ = starts.filter((f, k) => { const got = playing(now, k); return want[f].some((c, i) => c !== got[i]); }).length;
    check(now.header.layers.some((l) => l.uid === "aa") && differ === 0, `${what}: with blend modes and opacities set in the app, Aseprite plays the preview (${differ} of ${starts.length} frames differ)`);
    // An extension that can't write them: opacity goes in the pixels.
    const older = docToResult(m, 1, opened.cels, { fxLayers: true });
    const sky = older.header.layers.find((l) => l.uid === "aa");
    const word = new Uint32Array(older.blobs[(sky!.frames[0] as { rle: number }).rle].slice().buffer)[1];
    check(word >>> 24 === 90 && older.header.layers.every((l) => l.opacity === undefined && l.blend === undefined), `${what}: an older extension gets the opacity in the pixels`);
    // Opened again, and once more from there.
    const mixes = (x: typeof m) => x.layers.map((l) => `${l.name}:${l.blend ?? "normal"}:${l.opacity ?? 255}`).join();
    const again = spriteToDoc({ ...h, project: now.header.project }, b);
    const twice = spriteToDoc({ ...h, project: docToProject(again.doc, again.cels) }, b).doc;
    const same = renderAllFrames(twice, 1).every((px, f) => px.every((c, i) => c === want[f][i]));
    check(mixes(again.doc) === mixes(m) && mixes(twice) === mixes(m) && same, `${what}: blend modes and opacities come back (${mixes(twice)})`);
    // Its blend mode changed in Aseprite since: that one counts.
    if (what === "layers") {
      const changed = spriteToDoc({ ...h, project: now.header.project, layers: h.layers.map((l) => (l.uid === "bb" ? { ...l, blend: 4 } : l)) }, b).doc;
      const t = changed.layers.find((l) => l.name === "Tree")!;
      check(t.blend === "darken" && t.opacity === 128, `a blend mode changed in Aseprite since the export stays (${t.blend}, ${t.opacity})`);
    }
  }
  report("blend modes and opacities set in the app reach Aseprite and come back");
}
// ---- an older extension is asked to update
check(outdatedExtension("0.1.0", "0.2.0") === "0.1.0" && outdatedExtension(undefined, "0.2.0") === "0.1.0" && outdatedExtension("0.2.0", "0.2.0") === null &&
  outdatedExtension("0.10.0", "0.9.1") === null && outdatedExtension("0.2", "0.2.1") === "0.2" && outdatedExtension("dev", "9.0.0") === null &&
  outdatedExtension(undefined, "0.1.0") === null && outdatedExtension("nonsense", "0.2.0") === "0.1.0",
  "extension versions: older ones (and ones that don't say, before 0.2.0) are out of date, dev never");
{
  const { version } = JSON.parse(readFileSync(join(root, "aseprite/pixel-shader/package.json"), "utf8"));
  check(outdatedExtension(version) === null && outdatedExtension(OLDEST_EXTENSION) === null, "the extension the app ships is one it takes");
}

report("extension version compatibility");
// ---- the extension built for production opens pixel-shader.com, whatever
// Vercel or a local .env says
{
  const dir = mkdtempSync(join(tmpdir(), "ps-ext-"));
  try {
    const out = join(dir, "x.aseprite-extension");
    await buildExtension(out, {
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "pixel-shader-seven.vercel.app",
      VITE_APP_URL: "https://pixel-shader-seven.vercel.app",
    }, { compression: "STORE", engine: compiledEngine() });
    const zip = await JSZip.loadAsync(readFileSync(out));
    check(Object.keys(zip.files).sort().join() === "LICENSE,package.json,plugin.lua", "all of the extension's code ships in one file");
    const config = (await zip.file("plugin.lua")?.async("string"))?.split('["config.lua"] = ')[1]?.slice(0, 400);
    check(!!config && /appUrl = "https:\/\/pixel-shader\.com",/.test(config) && !config.includes("vercel.app"),
      "production extension opens https://pixel-shader.com");
    const version = JSON.parse(readFileSync(join(root, "aseprite/pixel-shader/package.json"), "utf8")).version;
    check(!!config && config.includes(`version = "${version}"`), `the built extension carries its version (${version})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

report("production ZIP has the public app URL and extension version");
const largeMessageSize = 192 * 1024 + 1;
const rejects = (fn: () => unknown) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

// ---- wire framing and authentication without Aseprite
{
  const k = new Uint8Array(32).fill(1);
  const tx = new Channel(k, FROM_APP, FROM_ASEPRITE);
  const rx = new Channel(k, FROM_ASEPRITE, FROM_APP);

  const encoded = encodeMessage({ t: "ping", text: "héllo" });
  const [single, ...extra] = tx.seal(encoded);
  const ping = decodeMessage(rx.open(single)!);
  check(extra.length === 0 && ping.header.t === "ping" && ping.header.text === "héllo" && ping.blobs.length === 0,
    "one packet carries a message without attachments");
  check(rejects(() => rx.open(single)), "app packet replay is rejected");

  const big = Buffer.alloc(largeMessageSize, 42);
  big[big.length - 1] = 17;
  const small = Buffer.from([1, 0, 255]);
  const parts = tx.seal(encodeMessage({ t: "result" }, [big, small]));
  const partial = rx.open(parts[1]);
  const message = decodeMessage(rx.open(parts[0])!);
  check(parts.length === 2 && partial === null && message.header.t === "result" && message.blobs.length === 2 &&
    big.equals(message.blobs[0]) && small.equals(message.blobs[1]), "two chunks reassemble out of order with both attachments intact");

  report("wire messages, attachments and out-of-order chunks round-trip");
  const [packet] = tx.seal(encoded);
  const changed = (i: number) => {
    const copy = packet.slice();
    copy[i] ^= 1;
    return copy;
  };
  check(rejects(() => rx.open(changed(12))) && rejects(() => rx.open(changed(packet.length - 1))),
    "tampered ciphertext and tag are rejected");
  const wrongKey = new Channel(new Uint8Array(32).fill(2), FROM_ASEPRITE, FROM_APP);
  check(rejects(() => wrongKey.open(packet)) && rejects(() => tx.open(packet)),
    "packets with the wrong key or direction are rejected");
  check(rx.open(packet) !== null, "tampered attempts leave the original packet usable");

  // Aseprite writes a counter to the nonce, starting at 1.
  const nonce = Buffer.alloc(12);
  nonce.writeUInt32LE(FROM_ASEPRITE, 0);
  nonce.writeUInt32LE(1, 4);
  const chunk = Buffer.alloc(12);
  chunk.writeUInt32LE(1, 8);
  const fromAseprite = Buffer.concat([nonce, chacha20poly1305(k, nonce).encrypt(Buffer.concat([chunk, encoded]))]);
  const reply = decodeMessage(tx.open(fromAseprite)!);
  const reopened = new Channel(k, FROM_APP, FROM_ASEPRITE, tx.received);
  check(reply.header.t === "ping" && tx.received === 1 && rejects(() => tx.open(fromAseprite)) && rejects(() => reopened.open(fromAseprite)),
    "Aseprite packet replay is rejected, including after reconnect");

  report("wire authentication, direction and replay protection");
  const rawHeader = (json: string) => {
    const header = Buffer.from(json);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(header.length);
    return Buffer.concat([length, header]);
  };
  check(rejects(() => decodeMessage(encoded.subarray(0, 3))) && rejects(() => decodeMessage(encoded.subarray(0, -1))),
    "a truncated length prefix or JSON header is rejected");
  check(["{", "[]", "null", "42"].every((json) => rejects(() => decodeMessage(rawHeader(json)))),
    "malformed and non-object JSON headers are rejected");
  const withBlob = encodeMessage({ t: "result" }, [small]);
  check(rejects(() => decodeMessage(withBlob.subarray(0, -1))) &&
    [-1, 1.5, 4294967296].every((len) => rejects(() => decodeMessage(rawHeader(`{"blobs":[${len}]}`)))),
    "truncated attachments and invalid attachment lengths are rejected");

  report("malformed messages are rejected");
  const words = (pixels: number[]) => {
    const bytes = rlePixels(Uint32Array.from(pixels));
    return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4).join();
  };
  const red = 0xff0000ff, blue = 0xffff0000;
  check(words([]) === "" && words([red, red, red, red]) === `${0x80000004},${red}` &&
    words([red, blue, red, blue]) === `4,${red},${blue},${red},${blue}`,
    "pixel RLE writes empty input, a repeat and alternating literals");
  report("pixel RLE writes runs and literals");
}

// Unfinished messages don't pile up: only the latest few are kept.
{
  const key = new Uint8Array(randomBytes(32));
  const rx = new Channel(key, FROM_APP, FROM_ASEPRITE);
  let counter = 0;
  // Partial reassembly works on authenticated chunks of any size. Use tiny
  // openings for the abandoned messages and normal chunk sizes for the survivor.
  const part = (id: number, index: number, payloadSize = 1) => {
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32LE(FROM_ASEPRITE, 0);
    nonce.writeUInt32LE(++counter, 4);
    const plain = Buffer.alloc(12 + payloadSize, id);
    plain.writeUInt32LE(id, 0);
    plain.writeUInt32LE(index, 4);
    plain.writeUInt32LE(2, 8);
    return Buffer.concat([nonce, chacha20poly1305(key, nonce).encrypt(plain)]);
  };
  for (let id = 0; id < 4; id++) check(rx.open(part(id, 0)) === null, `message ${id} is incomplete`);
  check(rx.open(part(4, 0, largeMessageSize - 1)) === null, "fifth message is incomplete");
  const evicted = rx.open(part(0, 1)) === null;
  const kept = rx.open(part(4, 1));
  check(evicted && kept?.length === largeMessageSize && kept[0] === 4 && kept.at(-1) === 4,
    "the oldest partial is evicted and the newest can reassemble");
}

report("unfinished messages are capped");
const bin = findAseprite();

if (!bin) {
  console.log("bridge: Aseprite not found, Lua checks skipped (set ASEPRITE=/path/to/aseprite)");
} else {
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  const dir = mkdtempSync(join(tmpdir(), "ps-bridge-"));

  // ---- crypto cases
  const cases: Record<string, string>[] = [{
    key: "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f",
    nonce: "070000004041424344454647",
    aad: "50515253c0c1c2c3c4c5c6c7",
    plain: hex(Buffer.from("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.")),
    sealed: "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b6116" + "1ae10b594f09e26a7e902ecbd0600691",
  }];
  for (const n of [0, 1, 15, 16, 17, 63, 64, 65, 127, 1000, 300000]) {
    const key = randomBytes(32), nonce = randomBytes(12), aad = randomBytes(n % 20), plain = randomBytes(n);
    cases.push({ key: hex(key), nonce: hex(nonce), aad: hex(aad), plain: hex(plain), sealed: hex(chacha20poly1305(key, nonce, aad).encrypt(plain)) });
  }

  // ---- app → Aseprite: a message with attachments, big enough to be chunked
  const key = new Uint8Array(randomBytes(32));
  const app = new Channel(key, FROM_APP, FROM_ASEPRITE);
  const big = new Uint8Array(randomBytes(500_000));
  const toLua = app.seal(encodeMessage({ t: "result", n: 42, s: "héllo" }, [new Uint8Array([1, 2, 3]), big]));
  const tampered = toLua[0].slice();
  tampered[40] ^= 1;
  // ---- frames
  const px = new Uint32Array(5000);
  for (let i = 0; i < px.length; i++) px[i] = i % 700 < 400 ? 0xff336699 : (i * 2654435761) >>> 0;
  px.fill(0, 4000, 4990);

  writeFileSync(join(dir, "in.json"), JSON.stringify({
    cases,
    key: hex(key),
    packets: toLua.map(hex),
    tampered: hex(tampered),
    bigHash: hex(big.subarray(0, 64)) + ":" + big.length,
    rle: hex(rlePixels(px)),
    raw: hex(new Uint8Array(px.buffer)),
  }));

  const lua = `
local base = ${JSON.stringify(join(root, "aseprite/pixel-shader"))}
local C = dofile(base .. "/crypto.lua")
local W = dofile(base .. "/wire.lua")
local S = dofile(base .. "/sprite.lua")
local function unhex(s) return (s:gsub("..", function(h) return string.char(tonumber(h, 16)) end)) end
local function tohex(s) return (s:gsub(".", function(c) return string.format("%02x", c:byte()) end)) end
local f = io.open(${JSON.stringify(join(dir, "in.json"))}, "rb"); local input = json.decode(f:read("a")); f:close()
local out = {}
local function say(s) out[#out + 1] = s end
for _, c in ipairs(input.cases) do
  local key, nonce, aad, plain = unhex(c.key), unhex(c.nonce), unhex(c.aad), unhex(c.plain)
  local bad = unhex(c.sealed):sub(1, -2) .. string.char((unhex(c.sealed):byte(-1) ~ 1))
  say(string.format("crypto %d bytes: seal %s open %s rejects-tampering %s", #plain,
    tostring(tohex(C.seal(key, nonce, plain, aad)) == c.sealed), tostring(C.open(key, nonce, unhex(c.sealed), aad) == plain),
    tostring(C.open(key, nonce, bad, aad) == nil)))
end
local ch = W.channel(C, unhex(input.key))
local whole
for _, p in ipairs(input.packets) do whole = W.open(ch, unhex(p)) or whole end
local h, blobs = W.decode(whole)
say("message app->aseprite: " .. tostring(h.t == "result" and h.n == 42 and h.s == "héllo" and #blobs == 2 and blobs[1] == "\\1\\2\\3"
  and tohex(blobs[2]:sub(1, 64)) .. ":" .. #blobs[2] == input.bigHash))
say("replayed packet rejected: " .. tostring(not pcall(W.open, ch, unhex(input.packets[1]))))
local ch2 = W.channel(C, unhex(input.key))
say("tampered packet rejected: " .. tostring(not pcall(W.open, ch2, unhex(input.tampered))))
say("rle frames: " .. tostring(S.unrle(unhex(input.rle), 5000) == unhex(input.raw)))
say("rle run past the frame rejected: " .. tostring(not pcall(S.unrle, string.pack("<I4I4", 0x80000000 | 0x7fffffff, 0), 10)))
say("rle cut short rejected: " .. tostring(not pcall(S.unrle, string.pack("<I4", 5) .. "abcd", 5)))
-- Writing an export into a sprite.
local function rlePx(r, g, b, n) return string.pack("<I4I4", 0x80000000 | n, r | (g << 8) | (b << 16) | 0xff000000) end
local function scene(indexed)
  local spr = Sprite(32, 32, indexed and ColorMode.INDEXED or ColorMode.RGB)
  if indexed then
    local pal = Palette(4)
    pal:setColor(0, Color { r = 0, g = 0, b = 0, a = 0 }); pal:setColor(1, Color { r = 255, g = 0, b = 0 })
    pal:setColor(2, Color { r = 0, g = 255, b = 0 }); pal:setColor(3, Color { r = 0, g = 0, b = 255 })
    spr:setPalette(pal)
  end
  local function solid(w, h, k, c)
    local i = Image(w, h, indexed and ColorMode.INDEXED or ColorMode.RGB)
    i:clear(indexed and k or c)
    return i
  end
  local bg = spr.layers[1]; bg.name = "Background"
  spr:newCel(bg, 1, solid(32, 32, 3, Color { r = 0, g = 0, b = 255 }), Point(0, 0))
  app.command.BackgroundFromLayer()
  local tree = spr:newLayer(); tree.name = "Tree"; spr:newCel(tree, 1, solid(6, 10, 1, Color { r = 255, g = 0, b = 0 }), Point(5, 5))
  local leaves = spr:newLayer(); leaves.name = "Leaves"; spr:newCel(leaves, 1, solid(8, 4, 2, Color { r = 0, g = 255, b = 0 }), Point(4, 3))
  local g = spr:newGroup(); g.name = "Trees"; tree.parent = g; leaves.parent = g
  local fx = spr:newLayer(); fx.name = "Fx"; fx.opacity = 128
  return spr
end
local function outline(layers, d)
  d = d or ""
  local o = {}
  for i = #layers, 1, -1 do
    local l = layers[i]
    o[#o + 1] = d .. l.name .. (l.isGroup and "/" or "") .. (l.isVisible and "" or "(hidden)") .. (l.isContinuous and "(c)" or "") .. (l.isGroup and "" or ":" .. #l.cels)
    if l.isGroup then o[#o + 1] = outline(l.layers, d .. " ") end
  end
  return table.concat(o, ",")
end
local function export(spr, keep, tag, none)
  local tree = S.sourceTree(spr)
  S.assignIds(tree, function(n) local t = {} for i = 1, n do t[i] = string.char(math.random(0, 255)) end return table.concat(t) end)
  local uid
  for _, n in ipairs(tree) do if n.children then for _, k in ipairs(n.children) do if k.layer.name == "Leaves" then uid = k.uid end end end end
  local head = { frames = 4, duration = 125, project = '{"tag":"' .. tag .. '"}', layers = none and {} or { { uid = uid, frames = {
    { rle = 0, x = 4, y = 3, w = 8, h = 4 }, { rle = 0, x = 5, y = 3, w = 8, h = 4 }, { same = 0 }, { rle = 0, x = 3, y = 3, w = 8, h = 4 } },
    fx = { { rle = 0, x = 4, y = 3, w = 8, h = 4 }, { same = 0 }, { same = 0 }, { same = 0 } } } } }
  return S.apply(spr, tree, head, { rlePx(0, 250, 10, 32) }, keep)
end
local function rnd(n) local t = {} for i = 1, n do t[i] = string.char(math.random(0, 255)) end return table.concat(t) end
local function find(nodes, name)
  for _, nd in ipairs(nodes) do
    if nd.layer.name == name then return nd end
    local k = nd.children and find(nd.children, name)
    if k then return k end
  end
end
local function names(layers)
  local o = {}
  for _, l in ipairs(layers) do o[#o + 1] = l.name end
  return table.concat(o, ",")
end
do
  -- A group made in the app ("Made", around Fx, animated as one) and Leaves
  -- moved out of Trees: the animation plays right above what's in Made,
  -- which is hidden; nothing else is copied.
  local spr = scene(false)
  local tree = S.sourceTree(spr)
  S.assignIds(tree, rnd)
  local uid = {}
  local function index(nodes) for _, n in ipairs(nodes) do uid[n.layer.name] = n.uid if n.children then index(n.children) end end end
  index(tree)
  local list = {
    { uid = uid.Background, name = "Background", visible = true },
    { uid = uid.Tree, parent = uid.Trees, name = "Tree", visible = true },
    { uid = uid.Trees, group = true, name = "Trees", visible = true },
    { uid = uid.Leaves, name = "Leaves", visible = true },
    { uid = uid.Fx, parent = "0000made", name = "Fx", visible = true },
    { uid = "0000made", group = true, name = "Made", visible = true },
  }
  local head = { frames = 2, duration = 125, project = "{}", tree = list,
    layers = { { uid = "0000made", frames = { { rle = 0, x = 0, y = 0, w = 2, h = 2 }, { same = 0 } } } } }
  local a = S.apply(spr, tree, head, { rlePx(9, 9, 9, 4) }, false)
  local got = outline(spr.layers)
  local want = "Source/, Made [ANIM]:2, Fx(hidden)(c):0, Trees/,  Leaves(c):2,  Tree(c):2,Background(c):2"
  say("app's groups animated in place: " .. tostring(a == 1 and got == want) .. (got == want and "" or (" got " .. got)))
  spr:close()
end
do
  -- Blend mode and opacity as set in the app; from an app that doesn't send them, the original's blend mode.
  local spr = scene(false)
  local tree = S.sourceTree(spr)
  S.assignIds(tree, rnd)
  local leaf = find(tree, "Leaves")
  leaf.layer.blendMode = BlendMode.SCREEN
  local function run(blend, opacity)
    local head = json.decode(json.encode({ frames = 1, duration = 125, project = "{}",
      layers = { { uid = leaf.uid, blend = blend, opacity = opacity, frames = { { rle = 0, x = 0, y = 0, w = 2, h = 2 } } } } }))
    local now = S.sourceTree(spr)
    S.assignIds(now, rnd)
    S.apply(spr, now, head, { rlePx(9, 9, 9, 4) }, false)
    for _, l in ipairs(leaf.layer.parent.layers) do if l.name == "Leaves [ANIM]" then return l end end
  end
  local a = run(1, 128)
  local set = a.blendMode == BlendMode.MULTIPLY and a.opacity == 128
  local b = run(nil, nil)
  say("blend mode and opacity from the app: " .. tostring(set and b.blendMode == BlendMode.SCREEN and b.opacity == 255
    and leaf.layer.blendMode == BlendMode.SCREEN and leaf.layer.opacity == 255 and S.describe(spr, S.sourceTree(spr), nil).layerMix == true))
  spr:close()
end
do
  -- A file from an export before 0.5.0: Source hidden, a copy of every
  -- layer in Anim with the animation saved on it, and the art painted on
  -- the copy of Tree.
  local spr = scene(false)
  local tree = S.sourceTree(spr)
  S.assignIds(tree, rnd)
  local src = spr:newGroup(); src.name = "Source"; src.properties("pixel-shader").role = "source"
  for _, n in ipairs(tree) do if not n.layer.isBackground then n.layer.parent = src end end
  src.isVisible = false
  local treeSrc = find(tree, "Tree").layer
  local anim = spr:newGroup(); anim.name = "Anim"
  local copy = spr:newLayer(); copy.parent = anim; copy.name = "Tree"
  local img = treeSrc:cel(1).image:clone()
  img:drawPixel(0, 0, Color { r = 0, g = 255, b = 0, a = 255 })
  spr:newCel(copy, 1, img, treeSrc:cel(1).position)
  local tuid = treeSrc.properties("pixel-shader").uid
  copy.properties("pixel-shader").src = tuid
  local ap = anim.properties("pixel-shader")
  ap.role = "anim"; ap.project = '{"tag":"old"}'; ap.hashes = { [tuid] = "0" }; ap.frames = 1
  say("old file opens: " .. tostring(S.savedProject(spr) == '{"tag":"old"}' and #S.sourceTree(spr) == 3))
  local edits = S.stillEdits(spr)
  S.copyIntoSource(spr, edits)
  say("old file: edits on the copies go into Source: " .. tostring(#edits == 1 and edits[1].anim == copy and treeSrc:cel(1).image:isEqual(img)
    and #S.stillEdits(spr) == 0 and #S.handEdits(spr) == 0))
  export(spr, false, "new")
  local got = outline(spr.layers)
  local want = "Source/, Fx(c):0, Trees/,  Leaves FX [ANIM]:4,  Leaves [ANIM]:4,  Leaves(hidden)(c):4,  Tree(c):4,Background(c):4"
  say("old file: next export has the new layout: " .. tostring(got == want and S.animGroup(spr) == nil and S.savedProject(spr) == '{"tag":"new"}'
    and treeSrc:cel(4).image:isEqual(img)) .. (got == want and "" or (" got " .. got)))
  spr:close()
end
for _, indexed in ipairs({ false, true }) do
  local kind = indexed and "indexed" or "rgb"
  local spr = scene(indexed)
  local a, n = export(spr, false, "one")
  say(kind .. " first export: " .. tostring(a == 1 and n == 4 and #spr.frames == 4 and math.abs(spr.frames[2].duration - 0.125) < 1e-6))
  -- Only Leaves is animated: it plays right above its original, which is hidden.
  local want = "Source/, Fx(c):0, Trees/,  Leaves FX [ANIM]:4,  Leaves [ANIM]:4,  Leaves(hidden)(c):4,  Tree(c):4,Background(c):4"
  local got = outline(spr.layers)
  say(kind .. " layout: " .. tostring(got == want) .. (got == want and "" or (" got " .. got)))
  local trees = S.sourceGroup(spr).layers[1]
  local leaves = trees.layers[3]
  say(kind .. " frames placed: " .. tostring(leaves:cel(2).position.x == 5 and leaves:cel(3).position.x == 4 and leaves:cel(4).position.x == 3
    and leaves:cel(1).image.colorMode == spr.colorMode))
  if indexed then
    -- The rest is the same in both. The app's green isn't in the palette: its nearest is entry 2.
    say("indexed colours are the palette's nearest: " .. tostring(leaves:cel(1).image:getPixel(0, 0) == 2))
    spr:close()
    goto continue
  end
  say("saved project: " .. tostring(S.savedProject(spr) == '{"tag":"one"}'))
  say("no hand edits yet: " .. tostring(#S.handEdits(spr) == 0))
  leaves:cel(2).image:drawPixel(0, 0, Color { r = 255, g = 0, b = 0, a = 255 })
  say("hand edit noticed: " .. tostring(S.handEdits(spr)[1] == "Leaves [ANIM]"))
  export(spr, true, "two")
  say("keep previous: " .. tostring(names(spr.layers) == "Background,Source"
    and names(trees.layers) == "Tree,Leaves,Leaves [ANIM],Leaves FX [ANIM],Leaves [ANIM] (previous),Leaves FX [ANIM] (previous)"
    and not trees.layers[5].isVisible and S.savedProject(spr) == '{"tag":"two"}'))
  app.command.Undo()
  say("one undo step: " .. tostring(names(trees.layers) == "Tree,Leaves,Leaves [ANIM],Leaves FX [ANIM]" and S.savedProject(spr) == '{"tag":"one"}'))
  export(spr, false, "three")
  say("replaces the animation: " .. tostring(names(spr.layers) == "Background,Source" and names(trees.layers) == "Tree,Leaves,Leaves [ANIM],Leaves FX [ANIM]"
    and S.savedProject(spr) == '{"tag":"three"}'))
  local leavesSrc = find(S.sourceTree(spr), "Leaves").layer
  local sent
  for _, d in ipairs(S.describe(spr, S.sourceTree(spr), nil).layers) do if d.name == "Leaves" then sent = d.visible end end
  say("original hidden, still sent as shown: " .. tostring(leavesSrc == trees.layers[2] and not leavesSrc.isVisible and sent == true))
  export(spr, false, "four", true)
  say("not animated any more, shows again: " .. tostring(leavesSrc.isVisible and names(trees.layers) == "Tree,Leaves"
    and leavesSrc.properties("pixel-shader").hiddenForAnim == nil))
  say("says it writes FX layers: " .. tostring(S.describe(spr, S.sourceTree(spr), nil).fxLayers == true))
  spr.selection = Selection(Rectangle(2, 3, 4, 2))
  spr.selection:add(Rectangle(5, 4, 3, 3))
  local sh, sb = S.describe(spr, S.sourceTree(spr), nil)
  local s = sh.selection
  local m = s and sb[s.mask + 1]
  -- Bounds 2..7 x 3..6: row 0 is the first rectangle only, row 2 the second only.
  say("sends the selection: " .. tostring(s ~= nil and s.x == 2 and s.y == 3 and s.w == 6 and s.h == 4 and #m == 24
    and m:sub(1, 6) == "\\1\\1\\1\\1\\0\\0" and m:sub(13, 18) == "\\0\\0\\0\\1\\1\\1"))
  spr.selection:deselect()
  say("no selection, none sent: " .. tostring(S.describe(spr, S.sourceTree(spr), nil).selection == nil))
  spr:close()
  ::continue::
end
do
  -- Art animated by hand: Walk changes every frame (100 ms each), Bg holds
  -- still. It's sent frame by frame, and an export of twice its length
  -- plays it twice, adds only its effects and leaves its frames as drawn.
  local spr = Sprite(8, 8, ColorMode.RGB)
  local bg = spr.layers[1]; bg.name = "Bg"
  local function solid(c) local i = Image(2, 2, ColorMode.RGB); i:clear(c); return i end
  spr:newCel(bg, 1, solid(Color { r = 0, g = 0, b = 255 }), Point(0, 0))
  local walk = spr:newLayer(); walk.name = "Walk"
  spr:newEmptyFrame(2); spr:newEmptyFrame(3)
  for f = 1, 3 do spr:newCel(walk, f, solid(Color { r = 80 * f, g = 0, b = 0 }), Point(f, 1)); spr.frames[f].duration = 0.1 end
  local tree = S.sourceTree(spr)
  S.assignIds(tree, rnd)
  local h = S.describe(spr, tree, nil)
  local sentWalk, sentBg
  for _, d in ipairs(h.layers) do if d.name == "Walk" then sentWalk = d elseif d.name == "Bg" then sentBg = d end end
  say("hand-drawn frames sent: " .. tostring(#sentWalk.frames == 3 and sentWalk.frames[3].x == 3 and sentBg.frames == nil
    and h.durations and h.durations[2] == 100))
  local wuid = find(tree, "Walk").uid
  local fx = {}
  for f = 1, 6 do fx[f] = f == 1 and { rle = 0, x = 0, y = 0, w = 2, h = 2 } or { same = 0 } end
  -- As the app sends it: decoded JSON is userdata, not tables.
  local function sent(t) return json.decode(json.encode(t)) end
  S.apply(spr, tree, sent { frames = 6, duration = 100, project = "{}", art = { frames = 3 }, layers = { { uid = wuid, frames = {}, fx = fx, keep = true } } },
    { rlePx(9, 9, 9, 4) }, false)
  local drawn = true
  for f = 4, 6 do
    local a, b = walk:cel(f), walk:cel(f - 3)
    drawn = drawn and a and a.image:isEqual(b.image) and a.position == b.position
  end
  local got = outline(spr.layers)
  local want = "Source/, Walk FX [ANIM]:6, Walk:6, Bg(c):6"
  say("hand-drawn art plays twice, effects on their own layer: " .. tostring(drawn and #spr.frames == 6 and got == want
    and walk:cel(2).position.x == 2 and math.abs(spr.frames[5].duration - 0.1) < 1e-6) .. (got == want and "" or (" got " .. got)))
  local noted = S.describe(spr, S.sourceTree(spr), nil).artFrames
  S.apply(spr, S.sourceTree(spr), sent { frames = 3, duration = 100, project = "{}", art = { frames = 3 }, layers = {} }, {}, false)
  say("hand-drawn art back to one pass: " .. tostring(noted == 3 and #spr.frames == 3 and #spr.tags == 0 and outline(spr.layers) == "Source/, Walk:3, Bg(c):3"))
  -- A frame twice as long keeps its length, and so does its repeat.
  spr.frames[3].duration = 0.2
  S.apply(spr, S.sourceTree(spr), sent { frames = 6, duration = 100, project = "{}", art = { frames = 3 }, layers = {} }, {}, false)
  say("frame lengths kept as drawn: " .. tostring(#spr.frames == 6 and walk:cel(6).image:isEqual(walk:cel(3).image)
    and math.abs(spr.frames[3].duration - 0.2) < 1e-6 and math.abs(spr.frames[6].duration - 0.2) < 1e-6 and math.abs(spr.frames[2].duration - 0.1) < 1e-6))
  -- A layer drawn on frames 1 and 2 and left empty on 3 blinks: it's drawn by hand, and an export leaves the gap.
  local blink = spr:newLayer(); blink.name = "Blink"
  spr:newCel(blink, 1, solid(Color { r = 0, g = 200, b = 0 }), Point(0, 0))
  spr:newCel(blink, 2, solid(Color { r = 0, g = 200, b = 0 }), Point(0, 0))
  local frameOne = Sprite(4, 4, ColorMode.RGB)
  frameOne:newEmptyFrame(2)
  frameOne:newCel(frameOne.layers[1], 1, solid(Color { r = 1, g = 2, b = 3 }), Point(0, 0))
  S.apply(spr, S.sourceTree(spr), sent { frames = 6, duration = 100, project = "{}", art = { frames = 3 }, layers = {} }, {}, false)
  say("a gap is a blank frame of a drawing: " .. tostring(S.drawnByHand(blink, 3) and blink:cel(3) == nil and not blink.isContinuous
    and not S.drawnByHand(frameOne.layers[1], 2)))
  frameOne:close()
  spr:close()
end
do
  -- A project longer than a text property holds (64 KB, a painted map makes
  -- one): saved in parts, the file reopens with all of it; a shorter one
  -- after it leaves no parts behind.
  local spr = scene(false)
  local long = string.rep("é", 50000)
  export(spr, false, long)
  local path = ${JSON.stringify(join(dir, "long.aseprite"))}
  spr:saveAs(path)
  spr:close()
  spr = app.open(path)
  local whole = S.savedProject(spr) == '{"tag":"' .. long .. '"}'
  export(spr, false, "short")
  local p = S.sourceGroup(spr).properties("pixel-shader")
  say("long project saved in parts: " .. tostring(whole and S.savedProject(spr) == '{"tag":"short"}' and p.project2 == nil))
  spr:close()
end

-- Aseprite -> app
local back = {}
local bigBack = string.rep("abcdefgh", 60000)
for _, p in ipairs(W.seal(ch, W.encode({ t = "applied", ok = true, message = "fine" }, { "xyz", bigBack }))) do back[#back + 1] = tohex(p) end
local o = io.open(${JSON.stringify(join(dir, "out.json"))}, "wb"); o:write(json.encode({ lines = out, back = back })); o:close()
  `;
  writeFileSync(join(dir, "t.lua"), lua);
  await runAseprite(bin, join(dir, "t.lua"));
  const res = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as { lines: string[]; back: string[] };
  for (const line of res.lines) check(!line.includes("false"), line);

  report("Lua compatibility and application workflow");
  // Aseprite → app
  let msg: Uint8Array | null = null;
  for (const p of res.back) msg = app.open(new Uint8Array(Buffer.from(p, "hex"))) ?? msg;
  const m = msg ? decodeMessage(msg) : null;
  check(!!m && m.header.t === "applied" && m.header.ok === true && m.blobs.length === 2 &&
    Buffer.from(m.blobs[0]).toString() === "xyz" && m.blobs[1].length === 480000, `message aseprite->app (${res.back.length} chunks)`);
  let replay = false;
  try { app.open(new Uint8Array(Buffer.from(res.back[0], "hex"))); } catch { replay = true; }
  check(replay, "replayed packet rejected by the app");
  // A reconnect or reload starts a new channel with the last count taken, so
  // packets recorded earlier are still refused.
  const again = new Channel(key, FROM_APP, FROM_ASEPRITE, app.received);
  let replayAfter = false;
  try { again.open(new Uint8Array(Buffer.from(res.back.at(-1)!, "hex"))); } catch { replayAfter = true; }
  const fresh = new Channel(key, FROM_APP, FROM_ASEPRITE);
  check(replayAfter && app.received === res.back.length && fresh.open(new Uint8Array(Buffer.from(res.back[0], "hex"))) === null,
    "replayed packet rejected after a reconnect");
  report("Aseprite replies round-trip and reject replay after reconnect");
}

// ---- the app's side of the link: what a new sprite does to an export that's being made
{
  const key = randomBytes(32);
  let count = 0;
  const ase = new Channel(key, FROM_ASEPRITE, FROM_APP);
  /** As the extension seals: its nonces count up. */
  const seal = (header: Record<string, unknown>, blobs: Uint8Array[]) => {
    const random = crypto.getRandomValues;
    crypto.getRandomValues = ((a: Uint8Array) => (new DataView(a.buffer, a.byteOffset).setUint32(0, ++count, true), a)) as typeof random;
    try { return ase.seal(encodeMessage(header, blobs)); } finally { crypto.getRandomValues = random; }
  };
  const got: Record<string, unknown>[] = [];
  let socket!: FakeSocket;
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    onopen = () => {};
    onmessage = (_e: { data: unknown }) => {};
    onclose = (_e: { code: number }) => {};
    constructor() { socket = this; }
    send(d: Uint8Array | string) {
      const whole = typeof d === "string" ? null : ase.open(d);
      if (whole) got.push(decodeMessage(whole).header);
    }
    close() {}
  }
  // A worker that fails when told to: the page then makes the export.
  let release = () => {};
  class FakeWorker {
    onmessage = (_e: { data: unknown }) => {};
    postMessage() { release = () => this.onmessage({ data: null }); }
    terminate() {}
  }
  Object.assign(globalThis, {
    window: globalThis, addEventListener: () => {}, WebSocket: FakeSocket, Worker: FakeWorker, history: { replaceState: () => {} },
    location: { protocol: "http:", hostname: "localhost", pathname: "/", search: "", hash: `#aseprite=${"a".repeat(32)}.${key.toString("base64url")}&relay=http://localhost` },
  });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
  const { exportToAseprite, startBridge, useBridge } = await import("../src/bridge/session");
  const { useStore } = await import("../src/store");
  const art = new Uint8Array(new Uint32Array(64).fill(0xff3c8c3c).buffer);
  const sprite = (n: number) => seal({
    t: "sprite", name: "link", w: 8, h: 8, n, fxLayers: true, layerMix: true, extension: "9.9.9",
    layers: [{ uid: "aa", name: "Art", group: false, parent: null, visible: true, blend: 0, opacity: 255, celOpacity: 255, collapsed: false, x: 0, y: 0, w: 8, h: 8, pixels: 0 }],
  }, [art, new Uint8Array(300_000)]); // (big enough for two packets)
  const take = (packets: Uint8Array[]) => packets.forEach((p) => socket.onmessage({ data: p.slice().buffer }));
  startBridge();
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ t: "peers", aseprite: true }) });
  take(sprite(1));
  /** An export with `meanwhile` happening while it's made: the sprite its result names, if one was sent, and what the app says. */
  const during = async (meanwhile: () => void) => {
    got.length = 0;
    const exported = exportToAseprite();
    meanwhile();
    release();
    await new Promise((r) => setTimeout(r, 50));
    const sent = got.find((h) => h.t === "result");
    if (sent) take(seal({ t: "applied", id: sent.id, ok: true }, []));
    await exported;
    return `${sent ? `sent for ${sent.n}` : "not sent"}, ${useStore.getState().toast?.text}`;
  };
  const quiet = console.error;
  console.error = () => {};
  const changed = "not sent, Couldn't export: the sprite changed in Aseprite. Export again";
  const alone = await during(() => {});
  const whole = await during(() => take(sprite(2)));
  const next = sprite(3);
  const half = await during(() => take(next.slice(0, 1)));
  take(next.slice(1));
  const after = await during(() => {});
  console.error = quiet;
  check(alone.startsWith("sent for 1") && after.startsWith("sent for 3"), `an export goes to the sprite it was made from (${alone}; ${after})`);
  check(whole === changed, `a new sprite came while it was made: ${whole}`);
  check(half === changed, `a new sprite is on its way: ${half}`);
  check(!useBridge.getState().busy, "and the next export can start");
  socket.onclose({ code: 4000 });
  report("an export isn't written over a sprite that changed meanwhile");
}
export const outcome = result();
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(outcome.out);
  process.exitCode = outcome.failed ? 1 : 0;
}
