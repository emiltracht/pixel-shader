import { pathToFileURL } from "node:url";
import { groupedChecks } from "./test-checks";
import { BEHAVIOURS, defaultParams } from "../src/engine/behaviours";
import { compileLit } from "../src/engine/light";
import { cycles, pack } from "../src/engine/util";
import { LOW, guessBits, modelInput, patchesOf, scaleOf, selectionOf } from "../src/aiSegment";
import { cloneFx, packFx, splitFx } from "../src/fx";
import { flattenGroup, type LayerInfo } from "../src/layers";
import { rle, unrle } from "../src/persist";
import { MAX_SHEET, sheetData, sheetLayout, type SheetSpec } from "../src/sheet";
import { tailnetSlots } from "./dev-slots.mjs";
import { PICTURE_HEIGHT, exact, pictureOf, snapAngle, turned, type Picture, type Values } from "../src/pictures";
import { optionIcon } from "../src/ui/optionIcons";
import type { Doc } from "../src/store";
export async function run() {
  const { check, report, result } = groupedChecks();
  // The shortcuts and node settings normally read browser storage when imported.
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: undefined });
  const [{ KEY_FIELDS }, { ACTIONS, bindings, eventBinding, keyLabel, keyParts, usePrefs }] = await Promise.all([
    import("../src/components/nodesUI"),
    import("../src/shortcuts"),
  ]);

  {
    const keys = ACTIONS.flatMap((a) => a.keys);
    check(new Set(keys).size === keys.length, "default shortcuts use each key once");

    const { bind, reset } = usePrefs.getState();
    reset();
    bind("tool.brush", "E");
    check(bindings("tool.brush").join() === "E" && bindings("tool.eraser").length === 0, "binding takes the key from its previous action");
    bind("tool.brush", "B");
    check(bindings("tool.brush").join() === "B" && !("tool.brush" in usePrefs.getState().custom),
      "binding the default drops the override");

    bind("tool.brush", "E");
    reset("tool.eraser");
    check(bindings("tool.eraser").join() === "E" && bindings("tool.brush").length === 0,
      "resetting one action restores its default and takes it back from its new owner");
    bind("play", "P");
    reset();
    check(Object.keys(usePrefs.getState().custom).length === 0 && ACTIONS.every((a) => bindings(a.id).join() === a.keys.join()),
      "resetting all actions clears every shortcut override");

    const key = (code: string, key: string, modifiers: Partial<KeyboardEvent> = {}) =>
      eventBinding({ code, key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers } as KeyboardEvent);
    check(key("KeyA", "å") === "A" && key("Digit1", "&") === "1" && key("Space", " ") === "Space",
      "letters and digits use physical key codes, and space has its own binding");
    check(key("KeyZ", "Z", { ctrlKey: true, shiftKey: true }) === "Mod+Shift+Z" &&
      key("KeyZ", "Z", { metaKey: true, shiftKey: true }) === "Mod+Shift+Z", "Ctrl and Command both map to Mod");
    check(key("Slash", "?", { shiftKey: true }) === "?" && key("Equal", "+", { shiftKey: true }) === "+",
      "shifted symbols omit Shift in the binding");
    check(key("ShiftLeft", "Shift", { shiftKey: true }) === null && key("MetaLeft", "Meta", { metaKey: true }) === null &&
      key("ControlLeft", "Control", { ctrlKey: true }) === null && key("AltLeft", "Alt", { altKey: true }) === null,
      "a modifier on its own has no binding");

    const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
    check(keyParts("+").join() === "+" && keyLabel("+") === "+" &&
      keyParts("Mod++").join() === (mac ? "⌘,+" : "Ctrl,+") && keyLabel("Mod++") === (mac ? "⌘+" : "Ctrl++"),
      "a literal plus key stays intact with or without Mod");
    report("shortcuts bind, reset and normalize physical keys");
  }

  // ---- the settings panel's icons and pictures
  {
    let missing = "", same = "", ragged = "";
    for (const def of BEHAVIOURS) for (const p of def.params) {
      if (p.kind !== "select") continue;
      const icons = p.options!.map((o) => optionIcon(def.id, p.id, o.value));
      if (icons.some((g) => !g)) missing += ` ${def.id}.${p.id}`;
      if (icons.some((g) => g && new Set(g.map((r) => r.length)).size > 1)) ragged += ` ${def.id}.${p.id}`;
      if (new Set(icons.map((g) => g?.join())).size < icons.length) same += ` ${def.id}.${p.id}`;
    }
    check(!missing, `every option has an icon (missing in${missing})`);
    check(!same, `no two options of a setting share an icon (${same})`);
    check(!ragged, `every icon is a full grid (${ragged})`);
    report("settings: every option has its own icon");
  }
  {
    /** Some values across a setting's range, both ends included. */
    const across = (p: { min: number; max: number; step: number; kind?: string }) => (p.kind === "angle" ? [0, 13, 27, 45, 90, 100, 153, 180, 227, 270, 297, 359] : [0, 0.04, 0.2, 0.5, 0.8, 1].map((k) => Number((p.min + Math.round((k * (p.max - p.min)) / p.step) * p.step).toFixed(3))));
    const equal = (a: Values, b: Values) => Object.keys(b).every((k) => a[k] === b[k]);
    /** The cells one drawing puts down in a colour. */
    const cells = (pic: Picture, v: Values, color: string) => {
      const on = new Set<string>();
      pic.draw(v, pic.zoom(v), { rect: () => {}, cell: (x, y, c, w = 1, h = 1) => { if (c === color) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) on.add(`${x + i},${y + j}`); } });
      return on;
    };
    const joined = (on: Set<string>) => {
      const [first] = on, seen = new Set([first]), todo = [first];
      while (todo.length) {
        const [x, y] = todo.pop()!.split(",").map(Number);
        for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) {
          const k = `${x + i},${y + j}`;
          if (on.has(k) && !seen.has(k)) seen.add(k), todo.push(k);
        }
      }
      return seen.size === on.size;
    };
    const LINES = new Set(["wave", "water", "rain", "wind", "hanging", "grass"]);
    const with_: string[] = [];
    let outside = "", drift = "", back = "", gap = "", keys = "", loose = "", states = 0;
    for (const def of BEHAVIOURS) for (const W of [300, 268]) {
      const base: Values = Object.fromEntries(def.params.map((p) => [p.id, p.default]));
      // As it comes, and with each choice (and Wave's upright direction) set in turn.
      const sets = [base, ...def.params.flatMap((p) => (p.kind === "select" ? p.options!.map((o) => ({ ...base, [p.id]: o.value })) : [])), ...(def.id === "wave" ? [{ ...base, direction: 90 }, { ...base, direction: 270, pin: 2 }] : [])];
      for (const set of sets) {
        const pic = pictureOf(def, (id) => set[id], () => true, W);
        if (!pic) continue;
        if (W === 300 && set === base) with_.push(def.id);
        const [a, b] = pic.params.map((id) => def.params.find((p) => p.id === id)!);
        // The pictures with a height and a length: wherever the pointer goes between their ends, the handle goes too.
        if (pic.axes && def.id !== "breathe") {
          const lo = Object.fromEntries([a, b].map((p) => [p.id, p.min])), hi = Object.fromEntries([a, b].map((p) => [p.id, p.max]));
          const xs = [lo, hi, { ...lo, [a.id]: a.max }, { ...lo, [b.id]: b.max }].map((v) => pic.hold(v)), ends = (k: 0 | 1) => xs.map((p) => p[k]).sort((m, n) => m - n);
          const [l, , , r] = ends(0), t = ends(1)[1], u = ends(1)[2];
          for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
            const x = l + ((r - l) * i) / 20, y = t + ((u - t) * j) / 20, v = pic.move(base, x, y, false), [mx, my] = pic.mark(v, pic.zoom(v));
            // (Half the way to the next value, where those are further apart.)
            const near = [-1, 1].map((k) => pic.hold({ ...v, ...pic.key(v, k, k, false) })).map((p) => Math.hypot(p[0] - mx, p[1] - my));
            if (Math.hypot(mx - x, my - y) > Math.max(8, ...near)) loose ||= `${def.id} at ${Math.round(x)},${Math.round(y)}: ${JSON.stringify(v)}, ${Math.round(Math.hypot(mx - x, my - y))}px`;
          }
        }
        for (const x of across(a)) for (const y of b ? across(b) : [0]) {
          const v: Values = { [a.id]: x, ...(b && { [b.id]: y }) }, at = `${def.id} ${JSON.stringify(v)}`;
          states++;
          const c = pic.zoom(v), [hx, hy] = pic.hold(v);
          for (const [mx, my] of [pic.mark(v, c), [hx, hy]]) if (!(mx >= 4 && my >= 4 && mx <= W - 4 && my <= PICTURE_HEIGHT - 4)) outside ||= at;
          const [px, py] = pic.mark(v, c);
          if (Math.hypot(px - hx, py - hy) > c * 0.75) loose ||= `${at}: ${Math.round(Math.hypot(px - hx, py - hy))}px`;
          if (!equal(pic.move(v, hx, hy, false), v)) drift ||= `${at} → ${JSON.stringify(pic.move(v, hx, hy, false))}`;
          // Out in steps, and back: every step shows what it showed on the way out.
          let now = v;
          const way: Values[] = [];
          const path = Array.from({ length: 12 }, (_, k) => [hx + k * 11, hy - k * 7]);
          for (const [px, py] of path) way.push((now = pic.move(now, px, py, false)));
          for (let k = path.length - 1; k >= 0; k--) {
            now = pic.move(now, path[k][0], path[k][1], false);
            // (Right by the middle no angle can be read, so it keeps the one it had.)
            const near = pic.rays && Math.hypot(path[k][0] - pic.rays[0], path[k][1] - pic.rays[1]) < 6;
            if (!near && !equal(now, way[k])) back ||= at;
          }
          if (LINES.has(def.id) && !joined(cells(pic, v, "#0fe69e"))) gap ||= at;
          for (const [r, u] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const shift of [false, true]) {
            const to = pic.key(v, r, u, shift);
            for (const p of [a, b]) if (p && !(to[p.id] >= p.min && to[p.id] <= p.max)) keys ||= at;
          }
        }
      }
    }
    check(!outside, `the handle is always inside the picture (${outside})`);
    check(!loose, `the handle stays under the pointer (${loose})`);
    check(!drift, `taking hold of the handle changes nothing (${drift})`);
    check(!back, `dragging out and back retraces the same values (${back})`);
    check(!gap, `lines stay in one piece, however steep (${gap})`);
    check(!keys, `arrow keys stay in range (${keys})`);
    check(with_.length === 25 && states > 10000, `25 modes have a picture (${with_.length}: ${with_.join(" ")}; ${states} states)`);
    // Not only the handle: what's drawn around it follows both settings too, moving or not.
    let still = "", wrong = "";
    for (const id of ["rain", "snow", "falling", "particles"]) {
      const def = BEHAVIOURS.find((b) => b.id === id)!, base: Values = Object.fromEntries(def.params.map((p) => [p.id, p.default]));
      const pic = pictureOf(def, (k) => base[k], () => true, 300)!, v: Values = Object.fromEntries(pic.params.map((k) => [k, base[k]]));
      const around = (v: Values, gone?: [number, number, number]) => {
        const out: string[] = [], [hx, hy] = pic.hold(v);
        const put = (x: number, y: number, ...rest: unknown[]) => void (Math.hypot(x - 150, y - 75) > Math.hypot(hx - 150, hy - 75) * 0.2 && out.push([x, y, ...rest].join()));
        pic.draw(v, pic.zoom(v), { rect: (x, y, w, h, c) => c !== "#0fe69e" && put(x, y, w, h, c), cell: (x, y, c) => c !== "#0fe69e" && put(150 + x, 75 + y, c) }, gone);
        return out.join("|");
      };
      for (const k of pic.params) {
        const p = def.params.find((q) => q.id === k)!;
        if (around(v) === around({ ...v, [k]: v[k] === p.max ? p.min : p.kind === "angle" ? v[k] + 40 : p.max })) still += ` ${id}.${k}`;
      }
      if (!pic.flow) continue;
      const slow = pic.flow({ direction: 0, fall: 5 }), fast = pic.flow({ direction: 0, fall: 20 }), up = pic.flow({ direction: 90, fall: 5 });
      if (!(slow[0] > 0 && Math.abs(slow[1]) < 1e-9 && fast[0] > slow[0] * 3.9 && up[1] < 0 && around(v, [40, 0, 40]) !== around(v))) wrong += ` ${id}`;
    }
    check(!still, `the whole picture follows its settings (${still} only moves the handle)`);
    check(!wrong, `what drifts goes the way it's pointed, as fast as it's set (${wrong})`);
    check(snapAngle(355) === 0 && snapAngle(292) === 297 && Math.abs(exact(297) - 296.565) < 1e-9 && exact(100) === 100, "Shift lands on clean angles");
    check(turned(359, 1, false) === 0 && turned(0, -1, true) === 333 && turned(100, 1, true) === 117, "arrow keys turn an angle all the way round");
    report("settings: dragging a picture is exact and reversible");
  }


  {
    const ids = BEHAVIOURS.map((b) => b.id);
    check(new Set(ids).size === ids.length, "behaviour ids are unique");
    const duplicates = BEHAVIOURS.filter((b) => new Set(b.params.map((p) => p.id)).size !== b.params.length).map((b) => b.id);
    check(duplicates.length === 0, `parameter ids are unique per behaviour${duplicates.length ? ` (${duplicates.join()})` : ""}`);
    const invalid = BEHAVIOURS.flatMap((b) => b.params.filter((p) => !(p.min <= p.default && p.default <= p.max && p.step > 0) ||
      (p.kind === "select" && !p.options?.some((o) => o.value === p.default))).map((p) => `${b.id}.${p.id}`));
    check(invalid.length === 0, `parameter defaults, ranges, steps and select options are valid${invalid.length ? ` (${invalid.join()})` : ""}`);
    const missing = BEHAVIOURS.flatMap((b) => (KEY_FIELDS[b.id] ?? []).filter((id) => !b.params.some((p) => p.id === id)).map((id) => `${b.id}.${id}`));
    check(missing.length === 0 && Object.keys(KEY_FIELDS).length === ids.length && BEHAVIOURS.every((b) => Object.hasOwn(KEY_FIELDS, b.id)),
      `key fields refer to actual behaviour parameters${missing.length ? ` (${missing.join()})` : ""}`);
    report("behaviour metadata and key fields are valid");
  }


  {
    const masks = [new Uint8Array(), Uint8Array.of(3), Uint8Array.of(0, 5, 0, 5), new Uint8Array(4096).fill(255)];
    check(masks.every((mask) => {
      const back = unrle(rle(mask), mask.length);
      return back.length === mask.length && back.every((v, i) => v === mask[i]);
    }), "mask RLE round-trips empty, single, alternating and long runs");
    check(unrle("garbage", 4).join() === "0,0,0,0" && unrle("2:2,7:", 4).join() === "2,2,0,0" &&
      unrle("9:999999999999", 4).join() === "9,9,9,9", "malformed and truncated mask runs are safe and oversized runs stop at the mask boundary");

    const fx = { 1: Uint8Array.of(1, 1, 0, 0), 2: Uint8Array.of(0, 2, 2, 0), 3: Uint8Array.of(0, 0, 0, 3) };
    const cloned = cloneFx(fx);
    cloned[1][0] = 0;
    delete cloned[3];
    check(fx[1][0] === 1 && fx[3][3] === 3 && cloned[2] !== fx[2], "cloning FX copies the map and its masks");
    const packed = packFx(fx, 4);
    const restored = splitFx(packed, 4);
    check(packed.length === 2 && Object.entries(fx).every(([id, mask]) => restored[Number(id)]?.join() === mask.join()),
      "overlapping FX use separate packed planes and retain their pixel ownership");
    report("mask RLE and packed FX preserve ownership");
  }


  {
    const group: LayerInfo = { id: "outer", name: "Outer", visible: true, kind: "group", merged: true };
    const inner: LayerInfo = { id: "inner", name: "Inner", parent: "outer", visible: true, kind: "group", merged: true, blend: "multiply" };
    const layers: LayerInfo[] = [
      { id: "base", name: "Base", parent: "outer", visible: true, opacity: 128 },
      { id: "shade", name: "Shade", parent: "inner", visible: true },
      inner,
      { id: "hidden", name: "Hidden", parent: "outer", visible: false },
      group,
    ];
    const images = new Map([
      ["base", { w: 1, h: 2, data: Uint32Array.of(0xff204080, 0) }],
      ["shade", { w: 1, h: 2, data: Uint32Array.of(0, 0xff808080) }],
      ["hidden", { w: 1, h: 2, data: Uint32Array.of(0xffffffff, 0xffffffff) }],
    ]);
    const flattened = () => flattenGroup(layers, group, (id) => images.get(id), 2);
    check(flattened().join() === Uint32Array.of(0x80204080, 0xff808080).join(),
      "flattening applies layer opacity, includes the visible nested group and leaves out hidden pixels");
    layers[0].opacity = 255;
    images.get("base")!.data[1] = 0xff4080c0;
    check(flattened()[1] === 0xff204060, "a merged nested group blends against its backdrop in multiply mode");
    inner.visible = false;
    check(flattened()[1] === 0xff4080c0, "hiding a nested group hides all its contents");
    report("flattened groups preserve opacity, nesting and blending");
  }


  {
    const samples = [0, 0.1, 1, 2.5, 4, 30].flatMap((speed) => [0.1, 1, 3, 4, 7.5].map((loop) => cycles(speed, loop)));
    check(samples.every((n) => Number.isInteger(n) && n >= 1) && cycles(1, 0.1) === 1 && cycles(2.5, 4) === 3,
      "loop cycle counts round to whole cycles with at least one");
    check(cycles(4, 1) === 1 && cycles(4, 2) === 2 && cycles(4, 8) === 8, "cycle count scales with loop length");
    report("loop cycles are whole and scale with duration");
  }

  {
    // Two greys equally close to both the lighter and the darker one: the first in the art is the step.
    const g = (v: number, a = 255) => pack(v, v, v, a);
    const art = [g(200), g(90, 254), g(90), g(20)];
    const { brighter, darker } = compileLit({ w: 4, h: 1, data: Uint32Array.from(art) }, Int32Array.of(0, 1, 2, 3));
    check(darker.get(art[0]) === art[1] && brighter.get(art[3]) === art[1] && brighter.get(art[2]) === art[0] && darker.get(art[1]) === art[3],
      "light: equally close colours step to the first one in the art");
    report("light steps to the closest shade");
  }
  {
    // Shaped like `tailscale serve status --json` on the Pi.
    const proxy = (port: number) => ({ Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } });
    const slots = tailnetSlots({
      Web: {
        "pi.example.ts.net:10002": proxy(3300),
        "pi.example.ts.net:10001": proxy(3299),
        "pi.example.ts.net:443": proxy(3100),
        "pi.example.ts.net:8443": proxy(3200),
        "pi.example.ts.net:10009": { Handlers: { "/": { Path: "/srv" } } },
      },
    });
    check(JSON.stringify(slots) === JSON.stringify([
      { port: 3299, url: "https://pi.example.ts.net:10001" },
      { port: 3300, url: "https://pi.example.ts.net:10002" },
    ]), "dev:tailnet takes only the tailnet test slots that proxy to a local port, in port order");
    check(tailnetSlots(null).length === 0 && tailnetSlots({}).length === 0, "dev:tailnet finds no slots without tailscale serve");
    report("dev:tailnet picks the right ports");
  }

  {
    const { isMouseWheel, wheelNotches } = await import("../src/ui/wheel");
    const wheel = (deltaY: number, wheelDeltaY: number, more: Partial<WheelEvent> = {}) =>
      isMouseWheel({ deltaMode: 0, deltaX: 0, deltaY, wheelDeltaY, ...more } as unknown as WheelEvent);
    check(wheel(4.000244140625, -120), "a Mac mouse's small, uneven notch is a mouse wheel");
    check(wheel(100, -120) && wheel(-100, 120), "a Windows mouse notch is a mouse wheel");
    check(wheel(3, 0, { deltaMode: 1 }), "a wheel scrolling by lines is a mouse wheel");
    check(!wheel(40, -120) && !wheel(7, -21) && !wheel(2, -6, { deltaX: 1 }), "a trackpad isn't a mouse wheel");
    const notches = (deltaY: number, wheelDeltaY: number, deltaMode = 0) =>
      wheelNotches({ deltaMode, deltaX: 0, deltaY, wheelDeltaY } as unknown as WheelEvent);
    check(notches(4.000244140625, -120) === -1 && notches(100, -120) === -1 && notches(-200, 240) === 2,
      "a notch is one zoom step on a Mac as on Windows, out for down");
    check(notches(3, 0, 1) === null && notches(7, -21) === null, "wheels without notches zoom by their delta");
    report("wheel: a mouse wheel zooms the canvas and the nodes alike");
  }

  {
    const [{ hasWork, markEdited, markSaved, unsaved, useSaved }] = await Promise.all([import("../src/saved")]);
    check(!unsaved("t1"), "a new tab has nothing to save");
    markEdited("t1");
    const at = useSaved.getState().edits.t1;
    markEdited("t1"); // while it saves
    markSaved("t1", at);
    check(unsaved("t1"), "an edit made while saving stays unsaved");
    markSaved("t1");
    check(!unsaved("t1") && !unsaved("t2"), "saved up to the last edit, other tabs untouched");
    const img = { w: 1, h: 1, data: new Uint8ClampedArray(4) };
    check(!hasWork({ image: img, zones: [], layers: [{}] } as never) && hasWork({ image: img, zones: [{}], layers: [{}] } as never) &&
      hasWork({ image: img, zones: [], layers: [{}, {}] } as never) && !hasWork({ image: null, zones: [{}], layers: [] } as never),
    "only zones or layers count as work to lose");
    report("closing: unsaved edits are tracked per tab");
  }

  // Object finder, without the model: the model's three guesses (as low-res mask
  // logits) become whole-pixel selections. Art: a 64² layer, its left half
  // one colour, plus one pixel alone on the right.
  {
    const W = 64;
    const art = { w: W, h: W, data: new Uint32Array(W * W) };
    for (let y = 0; y < W; y++) for (let x = 0; x < 32; x++) art.data[y * W + x] = pack(200, 100, 50);
    art.data[50 * W + 50] = pack(200, 100, 50);
    const s = scaleOf(W, W);
    const patches = patchesOf(art);
    check(patches.sizes.length === 9 && patches.sizes[0] === 256 && patches.sizes.at(-1) === 1 && patches.of[0] === patches.of[15 * W + 15] &&
      patches.of[16] !== patches.of[15] && patches.of[40] === -1,
      "patches: same-colour neighbours join, up to 16 px tiles; transparent pixels are in none");
    const seed = patches.seeds[patches.of[0]];
    check(seed % W >= 7 && seed % W <= 8 && Math.floor(seed / W) >= 7 && Math.floor(seed / W) <= 8, "patches: the model is asked at a patch's middle");
    // Guesses: everything; the top-left quarter; a 2×2 speck at (4, 4). Art pixel x covers low-res cells x·s/4 …
    const masks = new Float32Array(3 * LOW * LOW).fill(-5);
    const cell = (x: number) => Math.floor((x * s) / 4);
    for (let v = 0; v < LOW; v++) for (let u = 0; u < LOW; u++) {
      masks[v * LOW + u] = 5;
      if (u < cell(32) && v < cell(32)) masks[LOW * LOW + v * LOW + u] = 5;
      if (u >= cell(4) && u < cell(6) && v >= cell(4) && v < cell(6)) masks[2 * LOW * LOW + v * LOW + u] = 5;
    }
    // Per pixel, so the speck stays a speck: every pixel its own patch.
    const own = { of: Int32Array.from(art.data, (c, p) => (c ? p : -1)), seeds: [], sizes: new Array(W * W).fill(1) };
    const bits = guessBits(art, s, own, masks);
    const scores = [0.5, 0.6, 0.9];
    const pick = (size: "auto" | "small" | "medium" | "large", x = 4, y = 4, b = bits, sc: ArrayLike<number> = scores) => selectionOf(art, b, sc, x, y, size).length;
    check(pick("auto") === 32 * 32, "object finder: auto takes the smallest guess the model is nearly as sure of, skipping specks");
    check(pick("auto", 4, 4, bits, [0.95, 0.6, 0.9]) === 32 * W, "object finder: auto takes a bigger guess the model is much surer of");
    check(pick("small") === 4 && pick("medium") === 32 * 32 && pick("large") === 32 * W, "object finder: sizes rank the guesses by area");
    check(selectionOf(art, bits, scores, 4, 4, "large").every((p) => p % W < 32), "object finder: only opaque pixels joined to the click");
    check(pick("small", 20, 40) === 32 * W && pick("auto", 50, 50) === 1, "object finder: guesses that miss the click don't count");
    // Snapped to patches: the speck (4 of a tile's 256 px) drops out, a quarter cut along tile edges stays whole.
    const snapped = guessBits(art, s, patches, masks);
    check(pick("small", 4, 4, snapped) === 32 * 32, "object finder: a patch the model mostly leaves goes out whole");
    const most = masks.slice();
    for (let v = cell(2); v < cell(16); v++) for (let u = 0; u < cell(16); u++) most[LOW * LOW + v * LOW + u] = 5;
    for (let v = 0; v < cell(2); v++) for (let u = 0; u < cell(16); u++) most[LOW * LOW + v * LOW + u] = -5;
    check((guessBits(art, s, patches, most)[0] & 2) !== 0, "object finder: a patch the model mostly takes goes in whole");
    const half = masks.slice();
    for (let v = 0; v < cell(16); v++) for (let u = cell(8); u < cell(16); u++) half[LOW * LOW + v * LOW + u] = -5;
    const split = guessBits(art, s, patches, half);
    check((split[0] & 2) !== 0 && (split[12] & 2) === 0, "object finder: a patch the model splits keeps the model's edge");
    const k = 3;
    const input = modelInput({ w: 48, h: 64, data: art.data.subarray(0, 48 * 64) }, k);
    const rgb = (X: number, Y: number) => [...input.data.subarray((Y * input.w + X) * 3, (Y * input.w + X) * 3 + 3)].join();
    check(input.w === 48 * k && input.h === 64 * k && rgb(0, 0) === "200,100,50" && rgb(k - 1, k - 1) === "200,100,50" && rgb(40 * k, 0) === "128,128,128",
      "object finder: art is scaled by whole pixels and transparency is grey");
    report("object finder: the model's guesses become whole-pixel selections");
  }

  {
    let clash = "", outside = "", long = "", off = "";
    for (const [w, h] of [[16, 16], [37, 9], [320, 180]]) for (const scale of [1, 3, 8]) for (const count of [1, 7, 48, 97])
      for (const columns of [0, 1, 7, 8]) for (const vertical of [false, true]) {
        const spec: SheetSpec = { w, h, scale, count, columns, vertical }, id = JSON.stringify(spec);
        const sheet = sheetLayout(spec), data = sheetData(spec, 2.5, "fern", "fern.png");
        const frames = Array.from({ length: count }, (_, i) => data.frames[i].frame);
        // Frames sit on a grid of their own size, so two overlap only when they start at the same place.
        if (new Set(frames.map((f) => `${f.x},${f.y}`)).size !== count || frames.some((f) => f.x % (w * scale) || f.y % (h * scale))) clash = id;
        if (frames.some((f) => f.x + f.w > sheet.w || f.y + f.h > sheet.h)) outside = id;
        if ((vertical ? sheet.h : sheet.w) > MAX_SHEET) long = id;
        if (Object.values(data.frames).reduce((t, f) => t + f.duration, 0) !== 2500) off = id;
      }
    check(!clash, `sprite sheet: every frame has its own cell (${clash})`);
    check(!outside, `sprite sheet: every frame is inside the sheet (${outside})`);
    check(!long, `sprite sheet: a line too long for a canvas wraps (${long})`);
    check(!off, `sprite sheet: frame times add up to the loop (${off})`);
    const spec: SheetSpec = { w: 10, h: 20, scale: 2, count: 5, columns: 2 };
    const places = (vertical: boolean) => [0, 1, 2, 3, 4].map((i) => sheetLayout({ ...spec, vertical }).at(i).join()).join(" ");
    check(places(false) === "0,0 20,0 0,40 20,40 0,80" && places(true) === "0,0 0,40 20,0 20,40 40,0", "sprite sheet: rows run right then down, columns down then right");
    const { frames, meta } = sheetData(spec, 1, "fern", "fern_sheet.png");
    const tag = meta.frameTags[0];
    check(Object.keys(frames).join() === "0,1,2,3,4" && tag.name === "fern" && tag.from === 0 && tag.to === 4 && meta.image === "fern_sheet.png" &&
      meta.size.w === 40 && meta.size.h === 120 && meta.scale === "1", "sprite sheet: frames are named by number and the loop is a tag, as engines look them up");
    report("sprite sheets: frames laid out, wrapped and described for engines");
  }

  {
    // Workers that never answer a compile and draw nothing but 1s, so frames that weren't copied show. (Node has none of its own.)
    class FakeWorker {
      onmessage?: (e: { data: unknown }) => void;
      postMessage(m: { type: string; job: number; size: number }) {
        if (m.type === "frame") queueMicrotask(() => this.onmessage?.({ data: { job: m.job, pixels: new Uint32Array(m.size).fill(1) } }));
      }
      terminate() {}
    }
    globalThis.Worker = FakeWorker as unknown as typeof Worker;
    const { previewFrame, renderAllFrames, renderFramesWithProgress, startCompileWorker, startRenderPool } = await import("../src/runtime");
    startCompileWorker();
    startRenderPool();
    const w = 8, h = 8, n = 4, size = w * h;
    const zone = { id: 1, name: "bob", behaviour: "bob", visible: true, seed: 4, color: "#ffffff", params: { ...defaultParams("bob"), strength: 3 } };
    const doc = {
      image: { w, h, data: Uint32Array.from({ length: size }, (_, i) => pack(i * 3, 90, 200 - i, 255)) },
      labels: new Uint8Array(size).fill(1), fx: {}, pieces: new Uint8Array(size), zones: [zone],
      layers: [{ id: "a", name: "a", visible: true }], activeLayer: "a", others: {}, settings: { loopSeconds: 1, fps: n },
    } as unknown as Doc;
    const play = (d: Doc) => { for (let f = 0; f < n; f++) previewFrame(d, 1, f, n, new Uint32Array(size)); };
    const save = (d: Doc) => renderFramesWithProgress(d, 1, () => {});
    const same = (a: Uint32Array[], b: Uint32Array[]) => a.length === b.length && a.every((f, i) => f.join() === b[i].join());
    const anew = (a: Uint32Array[]) => a.length === n && a.every((f) => f.every((c) => c === 1));
    play(doc);
    check(anew(await save(doc)), "frames shown while a zone was still compiling aren't exported");
    play(doc);
    const first = await save(doc), want = renderAllFrames(doc, 1);
    check(same(first, want) && !same(want, want.map(() => want[0])), "a loop the stage has drawn is exported as it is");
    for (const f of first) f.fill(0);
    check(same(await save(doc), want), "what an exporter does to its frames leaves the stage's alone");
    check(anew(await save({ ...doc, zones: [{ ...zone, params: { ...zone.params, strength: 1 } }] } as Doc)), "a changed setting is drawn anew");
    report("exports reuse the stage's loop only when it's whole and up to date");
  }
  return result();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { failed, out } = await run();
  process.stdout.write(out);
  process.exitCode = failed ? 1 : 0;
}
