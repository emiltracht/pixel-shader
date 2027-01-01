# Pixel Shader

Calm, seamless loops for pixel art, painted directly onto images or Aseprite files.

[Web app](https://www.pixel-shader.com) · [Desktop downloads](https://github.com/emiltracht/pixel-shader/releases/latest) · [Discord](https://www.pixel-shader.com/discord)

![Home by sæg](src/assets/gallery/home.webp)

*Home* by [sæg](https://sageplus.carrd.co/).

## How it works

Paint zones on your art and give each a mode. Pieces move by whole pixels, only the art's own colours are used unless you pick one, and every cycle fits the loop length so the last frame meets the first without a seam.

The modes:

- **Nature:** Leaves, Falling leaves, Rain, Snow, Drip, Grass, Hanging, Wind, Water, Sky
- **Life:** Breathe, Float, Line boil
- **Light:** Light, Relight, Wandering light, Glowing lights, Lightning, Cast shadows, Caustics, Light shafts
- **Fire, smoke & sparkle:** Fire, Smoke, Flicker, Shimmer, Palette cycle, Stars, Particles
- **UI & items:** Shine, Sparkle, Pulse glow, Text wave
- **Whole-object:** Squash & stretch, Bounce, Pulse, Rotate, Lean, Turn, Wave, Dissolve

## Using it

- **Web:** Open [pixel-shader.com](https://www.pixel-shader.com) and drop or paste a PNG, GIF, WebP, or Aseprite file (`.ase`, `.aseprite` — layers, groups, and blend modes come along). Everything runs locally in your browser; your art is never uploaded.
- **Desktop app:** Download for macOS, Windows, or Linux from [GitHub Releases](https://github.com/emiltracht/pixel-shader/releases/latest). Works offline, with the Aseprite relay built in. It isn't signed yet, so the first launch needs a click: on macOS, *System Settings › Privacy & Security › Open Anyway*; on Windows, *More info › Run anyway*. On Linux, make the AppImage executable. Its Object wand finds objects with a small bundled segmentation model ([MobileSAM](https://github.com/ChaoningZhang/MobileSAM)) that runs on your computer; it only makes selections, and your art isn't sent anywhere or used for training.
- **Aseprite extension:** Download `pixel-shader.aseprite-extension` from the app's start screen, install it in Aseprite, and run *Edit › FX › Pixel Shader* to animate a sprite in a window inside Aseprite, offline: paint where it moves on the live preview, set it, and write animated layers. *Pixel Shader in Browser or App* opens the same sprite in the app, which also has nodes, and brings the result back. Your own layers stay untouched in a `Source` group. Between Aseprite and the web app, traffic is end-to-end encrypted with ChaCha20-Poly1305 so the relay cannot read your art; with the desktop app, nothing leaves your computer. More in [aseprite/README.md](aseprite/README.md).

**Exports:** animated GIF (exact palette, 1-bit transparency), PNG sprite sheet (vertical or horizontal strip or grid, with optional frame positions and timing in Aseprite's JSON format), `.aseprite` file (animated layers above untouched source layers; opens again with its zones and settings), numbered PNG frames ZIP, project file (`.pxshader.json`), or straight back into Aseprite through the extension. GIF, sprite sheet, and PNG frame exports support integer upscaling up to 8×.

## Running locally

Requires Node.js 24.

```bash
npm ci
npm run dev     # web editor
npm test        # engine, bridge, export, extension, and unit tests
npm run build   # typecheck, bundle the Aseprite extension, and build the app
```

## Repository

- [`src/engine/`](src/engine/) — pure TypeScript animation engine (no DOM; runs in browser, workers, and Node tests)
- [`src/`](src/) — web editor (React 19, TypeScript, Zustand), Aseprite file reader/writer, exporters, and bridge client
- [`aseprite/pixel-shader/`](aseprite/pixel-shader/) — Aseprite extension in Lua; the window inside Aseprite runs the same engine, compiled to Lua by [`scripts/lua/`](scripts/lua/)
- [`desktop/`](desktop/) — Electron desktop app with built-in relay ([desktop/README.md](desktop/README.md))
- [`relay/`](relay/) — Cloudflare Worker forwarding encrypted Aseprite bridge traffic ([relay/README.md](relay/README.md))
- [`stats/`](stats/) — optional anonymous usage-count Cloudflare Worker ([stats/README.md](stats/README.md))

See [AGENTS.md](AGENTS.md) for the fuller code map and engineering rules.

## Contributing

Issues and pull requests are welcome. Read [AGENTS.md](AGENTS.md) before changing modes or saved formats, and run `npx tsc --noEmit` and `npm test` before opening a PR.

Please report security problems privately; see [SECURITY.md](SECURITY.md).

## Licence

The code is under the MIT Licence; see [LICENSE](LICENSE).

The artwork is not covered by the MIT Licence. Everything in [`src/assets/gallery/`](src/assets/gallery/), [`src/assets/demo/`](src/assets/demo/), and [`src/assets/landing/`](src/assets/landing/) belongs to its artists — [sæg](https://sageplus.carrd.co/) and [Heriumu](https://x.com/ElioUbaldi) — and may not be reused without their permission.

Bundled pixel fonts are under the SIL Open Font License; font and vendored third-party licences live in [`licenses/`](licenses/).

Pixel Shader is not affiliated with, endorsed or sponsored by Aseprite or Igara Studio S.A. "Aseprite" is a trademark of Igara Studio S.A.
