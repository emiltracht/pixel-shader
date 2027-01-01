# Pixel Shader: engineering notes

For anyone changing the code, coding agents included. Pixel Shader makes calm, seamless loops for
pixel art: a Vite + React 19 + TypeScript + zustand web app, an Aseprite extension (Lua) that runs
the same engine in its own window and links to the app through an end-to-end-encrypted relay, and an Electron desktop app.

## Project map

To see how a mode is wired, grep its id with the quotes: `git grep -n '"drip"'`.

| Area | Where |
| --- | --- |
| Engine (pure TS, no DOM, runs in node for tests) | `src/engine/`: `types.ts` (`BehaviourId`), `behaviours.ts` (every mode: label, `blurb`, `tip`, `icon`, params, defaults), `compile.ts` (per-zone one-off work), `render.ts` (per-frame passes, `splat`), `modes.ts` (modes that keep their own state) |
| Motion and effects | One file per family in `src/engine/`: movers `classic.ts`, `blades.ts`, `wind.ts`, `letters.ts`, `parallax.ts`, `boil.ts`; overlays `particles.ts`, `precip.ts`, `falling.ts`, `drip.ts`, `smoke.ts`; light and colour `light.ts`, `lights.ts`, `shine.ts`, `glow.ts`, `cycle.ts`, `wander.ts` |
| Wave, keyframes, nodes | `src/engine/wave.ts` (`waveField`, `effectLag`), `keys.ts`, `sockets.ts` (node graphs; `FAMILIES`, `MOVERS`, `QUIET`) |
| App state and saving | `src/store.ts` (document, zones, undo, tabs; `isOverlay`), `src/persist.ts` (loading old files: `DEFAULT_CHANGES`, `ADDED_PARAMS`) |
| Rendering in the app | `src/runtime.ts`, `composite.ts`, `compileWorker.ts`, `renderWorker.ts` |
| Files and export | `src/ase.ts`, `aseWrite.ts`, `aseExport.ts` + `aseWorker.ts` (exports for Aseprite, off the main thread), `io.ts`, `exporters.ts` (GIF, sheet, frames), `sheet.ts` (sheet layout and its JSON), `src/engine/gif.ts`, `src/components/ExportDialog.tsx` |
| Editor UI | `src/components/`: `Stage.tsx`, `ZonesPanel.tsx` (mode picker), `Inspector.tsx` (zone settings; the picture on top is `Picture.tsx` + `src/pictures.ts`), `TimelinePanel.tsx`, `LayersPanel.tsx`, `Node*.tsx` + `nodesUI.ts` |
| Shared UI | `src/ui/primitives.tsx` (buttons, sliders, popovers), `icons.tsx` (UI icons), `optionIcons.ts` (an icon for each option), `ModeIcon.tsx` + `src/assets/mode-icons/` (PNG overrides, `templates/sheet.png`); cursors `src/components/PixelCursor.tsx` + `src/assets/cursor/` |
| Presets, demo art | `src/presets.ts`, `src/assets/demo/`, `src/assets/gallery/`, `src/sample.ts` |
| Landing and guide | `src/phone.tsx` (all that phones load: keep the store and engine out of it; `main.tsx` picks it or `editor.tsx`), `src/components/Welcome.tsx`, `Gallery.tsx`, `Starfield.tsx`, `Guide.tsx`; `src/components/landing.css` |
| Aseprite link | Extension `aseprite/pixel-shader/` (Lua); app side `src/bridge/` (`wire.ts` crypto, `session.ts`, `convert.ts`, `extension.ts` version check); relay `relay/` (Cloudflare Worker) |
| Window inside Aseprite | `aseprite/pixel-shader/`: `editor.lua` (layers, settings, playing, writing), `canvas.lua` (the picture and its tools), `ui.lua` (controls); its engine is `src/native/` (`index.ts`, `paint.ts` strokes and wand, `tracks.ts` keys, `guides.ts` handles, `tree.ts` layers) and everything it imports, compiled to Lua by `scripts/lua/compile.mjs` (runtime in `runtime.lua`); logic shared with the web app in `src/zoneUI.ts` and `src/overlay.ts` |
| Desktop | `desktop/` (own `package.json`; released nightly when the app changed, or `gh workflow run desktop-release.yml`) |
| Tests | `scripts/test.mjs` runs `test-engine.ts` (per-mode checks, Wave, old files), `test-bridge.ts`, `test-ase-export.ts`, `test-stats.ts`, `test-unit.ts`, `test-native.ts` (the Lua engine draws the same pixels), `test-window.ts` (the window inside Aseprite); `scripts/defaults.json` |

**Adding a mode.** Copy the closest existing mode and go down this list:

1. `src/engine/types.ts`: add the id to `BehaviourId`.
2. `src/engine/behaviours.ts`: the definition (label, `blurb`, `tip`, 10×10 `icon`, params) with
   `...wave(dir)` (→ Wave, below); add it to `EFFECTS` there if it draws over the art or recolours it
   without moving pixels, and to `LIGHT_MODES` if it lights the art.
3. The motion: moving the art's pieces goes in `compile.ts` / `render.ts` (see `classic.ts`,
   `blades.ts`, `wind.ts`); a mode with its own state that draws over the art is a new
   `src/engine/<mode>.ts` exporting a `Mode`, registered in `modes.ts` (see `drip.ts`, `smoke.ts`).
4. `src/store.ts` `isOverlay` if it draws over the art. If it needs a painted tree, ground or
   ledge (like falling, drip, wind): `compile.ts` and `markedPaint()` in `behaviours.ts`.
5. UI: the picker tab in `src/components/ZonesPanel.tsx`; custom controls, if any, in
   `Inspector.tsx` (params show up there on their own). Each option of a choice needs an icon in
   `src/ui/optionIcons.ts` (`npm test` checks); when a drawing in `src/pictures.ts` fits the mode's
   two main settings, add it to `pictureOf`.
6. Nodes: its family in `src/engine/sockets.ts` and its main sliders in `src/components/nodesUI.ts`.
7. The icon list in `scripts/mode-icons.mjs` and the table in `src/assets/mode-icons/README.md`.
8. `MODES` in `stats/src/labels.ts` (the usage stats).
9. `scripts/defaults.json` and checks in `scripts/test-engine.ts` (→ Checking motion).

Commands: `npm run dev`, `npm test` (`-- --quick` while working, `-- <mode>` for one mode), `npx tsc --noEmit`,
`npm run build`.

## Pull requests

- Branch from a fresh `origin/main`; one change per PR, with nothing unrelated in the diff.
- Run `npm ci` in every checkout or worktree. A symlinked `node_modules` makes Vite block the fonts.
- Before opening it: `npx tsc --noEmit` and the full `npm test`. Check UI changes in the browser and
  motion with frames (→ Checking motion). Say what you couldn't check.

## Wave: every mode has it

Each behaviour in `src/engine/behaviours.ts` offers Wave:

- Add `...wave(dir)` to its params; light and colour effects that don't move pieces (shine, glow,
  palette cycle…) use `...wave(dir, { effect: true })`.
- Make it work when rendering: moving pieces use `waveField(img, z, c)` and per-slice lag/env (see
  `splat` in `render.ts`, `classic.ts`, `letters.ts`); effects subtract `effectLag(img, z, c)`
  from their time (see `shine.ts`, `glow.ts`).
- `npm test` fails otherwise. Don't add entries to `WAVE_EXEMPT` in `scripts/test-engine.ts`.

## Checking motion

Verify modes visually and with property tests in `scripts/test-engine.ts`: render contact sheets
of frames (zoomed PNGs) and look at them; test seamless loops, palette use,
holes and rest frames. Motion stays whole-pixel, and only uses colours from the art unless the
user picks one.

## Old files keep opening right

Zones save every setting they were made with, so a changed default in `behaviours.ts` doesn't
reach older Aseprite files, projects or autosaves on its own:

- Changing a default: add it to `DEFAULT_CHANGES` in `src/persist.ts` (a new list for the release)
  and update `scripts/defaults.json`; untouched old values then move to the new default on load.
- Adding a setting whose default changes how existing zones play: add it to `ADDED_PARAMS` so
  older files keep playing as before.
- `npm test` checks both ("old files: …").
- An older extension or desktop app must not write back an animation it only knows a part of. It
  tells by an unknown mode or node, or by the number of `DEFAULT_CHANGES` lists (`madeByNewer`): for
  anything else it would play differently (a new option, say), add a list, empty if no default changed.
- Never remove or renumber a behaviour, param or option value: unknown behaviours are dropped on
  load.

## Aseprite extension

- Modes, params and presets show up in the window inside Aseprite on their own: it runs the engine's
  TypeScript, compiled to Lua at build time. The compiler refuses what it can't translate and says
  where; write it more plainly, or teach `scripts/lua/compile.mjs`. A regular expression goes in its
  `REGEX` and in `runtime.lua`.
- `npm test` compares a part of the Lua engine's frames with the TypeScript ones; `ALL=1 npm test`
  (and CI) compares them all. Run that after changing the engine or the compiler.
- The window's tests find controls by the `name` they're drawn with. `SHOTS=dir` keeps pictures of
  the window: look at them after changing it.
- The window never opens a file, runs a command or uses the network: Aseprite asks the user for
  permission each time. What it needs is built into the Lua (`icons.lua`).

- Any change to what the extension ships bumps `version` in `aseprite/pixel-shader/package.json`: its
  Lua, and the engine, modes, presets and icons built into it. CI checks (`npm run check:extension`).
- The app asks people to update only below `OLDEST_EXTENSION` (`src/bridge/extension.ts`). Raise it
  only when an older extension would lose something, not for every release. When the app starts
  sending something an older one can't write, keep the old way working for it too (the sprite message
  says what the extension can do, like `fxLayers`). Users only get a change after downloading the
  extension again: say so in the PR.
- The built extension is one Lua file, `plugin.lua`, with the others in it as text
  (`packedFiles` in `scripts/build-extension.mjs`). Load them with `M.load`, never `dofile`.
- The desktop app replaces an older installed copy with the one it ships (`desktop/extension.mjs`). It
  recognizes it by `name`, `publisher` and `version` in `package.json` and the `appUrl` in `plugin.lua`,
  and writes `plugin.lua`, `LICENSE` and `package.json`: don't rename those, and add a new file there too.
- Source layers stay untouched on export, and the relay must never be able to read the art.
- `npm test` runs the extension's Lua in headless Aseprite when it's installed
  (`scripts/find-aseprite.ts` has the paths it looks in) and skips those checks otherwise: say so in
  the PR if they didn't run.
