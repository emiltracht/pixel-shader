// Stops a production build while the Impressum, privacy page or LICENSE still
// have [[PLACEHOLDERS]] in them (other builds only warn).
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = ["public/impressum.html", "public/datenschutz.html", "LICENSE", "aseprite/pixel-shader/LICENSE"];
const open = files.flatMap((f) => [...new Set(readFileSync(join(root, f), "utf8").match(/\[\[[^\]]+\]\]/g) ?? [])].map((p) => `${f}: ${p}`));
if (open.length) {
  const production = process.env.VERCEL_ENV === "production";
  console[production ? "error" : "warn"](`legal: still to fill in\n  ${open.join("\n  ")}`);
  if (production) process.exit(1);
}
