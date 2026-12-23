# Mode icons

Drop a PNG here named after a mode's id and it replaces that mode's built-in
icon everywhere in the app (picker, zone list, inspector, toolbar chip).

- Any pixel size works (16×16, 12×12…). Square is best.
- Draw in one colour (any colour) and the app tints the icon like the
  built-ins: mint in the picker, the zone's colour in the zone list. Use two
  or more colours and the icon is shown exactly as drawn.
- They're scaled by whole screen pixels so pixels stay crisp, as close to each
  slot's size as possible (roughly 11–26 px).
- Delete a file to go back to the built-in icon. Restart `npm run dev` after
  adding or removing a file (editing an existing one reloads by itself).

`templates/` holds the current built-in icons as 10×10 PNGs to start from.
Files in there are not used by the app.

## Editing them all at once

`templates/sheet.png` has every icon in a grid of 16×16 cells, 6 across, in the
order of the table below (left to right, top to bottom). In Aseprite, set the
grid to 16×16 (View → Grid → Grid Settings) and draw over it.

```
npm run icons:split   # sheet.png → <mode id>.png for every non-empty cell
npm run icons:sheet   # rebuild the sheet from the current icons
```

Every non-empty cell becomes a full 16×16 icon; clear a cell to keep that
mode's built-in icon.

| File            | Mode             |
| --------------- | ---------------- |
| `leaves.png`    | Leaves           |
| `grass.png`     | Grass            |
| `hanging.png`   | Hanging          |
| `breathe.png`   | Breathe          |
| `bob.png`       | Float            |
| `water.png`     | Water            |
| `clouds.png`    | Sky              |
| `flicker.png`   | Flicker          |
| `fire.png`      | Fire             |
| `shimmer.png`   | Shimmer          |
| `shine.png`     | Shine            |
| `sparkle.png`   | Sparkle          |
| `glow.png`      | Pulse glow       |
| `letters.png`   | Text wave        |
| `cycle.png`     | Palette cycle    |
| `stars.png`     | Stars            |
| `particles.png` | Particles        |
| `wave.png`      | Wave             |
| `stretch.png`   | Squash & stretch |
| `rotate.png`    | Rotate           |
| `lean.png`      | Lean             |
| `pulse.png`     | Pulse            |
| `turn.png`      | Turn             |
| `bounce.png`    | Bounce           |
| `falling.png`   | Falling leaves   |
| `boil.png`      | Line boil        |
| `light.png`     | Light            |
| `relight.png`   | Relight          |
| `rain.png`      | Rain             |
| `snow.png`      | Snow             |
| `wander.png`    | Wandering light  |
| `emit.png`      | Glowing lights   |
| `lightning.png` | Lightning        |
| `shadows.png`   | Cast shadows     |
| `caustics.png`  | Caustics         |
| `rays.png`      | Light shafts     |
| `dissolve.png`  | Dissolve         |
| `drip.png`      | Drip             |
