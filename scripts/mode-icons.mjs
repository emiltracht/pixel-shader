// Mode icons as one editable sheet.
//
//   npm run icons:sheet   writes src/assets/mode-icons/templates/sheet.png:
//                         every mode's icon in a grid of 16×16 cells, 6 across
//                         (your PNG if there is one, else the built-in one).
//   npm run icons:split   cuts the sheet back into <mode id>.png files, one
//                         per non-empty cell (an empty cell keeps the
//                         built-in icon).
//
// Cells are read left to right, top to bottom, in the order of ORDER below.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { decode, encode } from "./png.mjs";

const DIR = new URL("../src/assets/mode-icons/", import.meta.url).pathname;
const SHEET = DIR + "templates/sheet.png";
const CELL = 16;
const COLS = 6;
const ORDER = [
  "leaves", "grass", "hanging", "breathe", "bob", "water",
  "clouds", "flicker", "fire", "shimmer", "shine", "sparkle",
  "glow", "letters", "cycle", "stars", "particles", "wave",
  "stretch", "rotate", "lean", "pulse", "turn", "bounce",
  "falling", "boil", "light", "relight", "rain", "snow",
  "wander", "emit", "lightning", "shadows", "caustics", "rays",
  "dissolve", "drip", "wind",
];

// ---- sheet ------------------------------------------------------------------
const rows = Math.ceil(ORDER.length / COLS);
const blank = (w, h) => ({ w, h, px: new Uint8Array(w * h * 4) });
function blit(dst, src, dx, dy) {
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < src.w; x++) {
      const tx = dx + x, ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= dst.w || ty >= dst.h) continue;
      dst.px.set(src.px.subarray((y * src.w + x) * 4, (y * src.w + x) * 4 + 4), (ty * dst.w + tx) * 4);
    }
}
// What a cell holds when nobody has edited it: the icon, centred.
function cellFor(id) {
  const own = DIR + id + ".png";
  const icon = decode(readFileSync(existsSync(own) ? own : DIR + "templates/" + id + ".png"));
  const cell = blank(CELL, CELL);
  blit(cell, icon, Math.floor((CELL - icon.w) / 2), Math.floor((CELL - icon.h) / 2));
  return cell;
}

const cmd = process.argv[2];
if (cmd === "sheet") {
  const sheet = blank(COLS * CELL, rows * CELL);
  ORDER.forEach((id, i) => blit(sheet, cellFor(id), (i % COLS) * CELL, Math.floor(i / COLS) * CELL));
  writeFileSync(SHEET, encode(sheet));
  console.log(`Wrote ${SHEET}\n${COLS * CELL}×${rows * CELL}, ${CELL}×${CELL} cells, in this order:`);
  for (let r = 0; r < rows; r++) console.log("  " + ORDER.slice(r * COLS, r * COLS + COLS).join(", "));
} else if (cmd === "split") {
  const sheet = decode(readFileSync(SHEET));
  const written = [];
  ORDER.forEach((id, i) => {
    const cell = blank(CELL, CELL);
    blit(cell, sheet, -(i % COLS) * CELL, -Math.floor(i / COLS) * CELL);
    if (!cell.px.some((v, j) => j % 4 === 3 && v)) return;
    writeFileSync(DIR + id + ".png", encode(cell));
    written.push(id);
  });
  console.log(written.length ? `Wrote ${written.map((id) => id + ".png").join(", ")}` : "The sheet is empty");
} else {
  console.log("Usage: node scripts/mode-icons.mjs sheet|split");
}
