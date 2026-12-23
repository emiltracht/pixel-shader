// Writes public/third-party-licenses.txt: the licence of every package the
// built app ships (production dependencies), as their licences require.
//   node scripts/third-party-licenses.mjs <package dir> <out>  also lists that
//   package's production dependencies, into <out> (the desktop app: desktop/build.mjs)
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [also, outPath = "public/third-party-licenses.txt"] = process.argv.slice(2);
const shipped = (cwd) =>
  execSync("npm ls --omit=dev --all --parseable", { cwd, encoding: "utf8" })
    .split("\n")
    .map((s) => s.trim())
    .filter((d) => d && d !== cwd);
const dirs = [...shipped(root), ...(also ? shipped(join(root, also)) : [])];

const seen = new Set();
const parts = [];
for (const dir of dirs.sort()) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  // Type-only packages never reach the bundle.
  if (pkg.name.startsWith("@types/") || pkg.name === "csstype") continue;
  const id = `${pkg.name}@${pkg.version}`;
  if (seen.has(id)) continue;
  seen.add(id);
  const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f));
  const text = file ? readFileSync(join(dir, file), "utf8").trim() : `License: ${pkg.license ?? "see package"}`;
  parts.push(`${id}\n${"-".repeat(id.length)}\n${text}`);
}

// Code ported into the app rather than installed: its notice lives in licenses/.
const vendored = join(root, "licenses");
if (existsSync(vendored)) {
  for (const f of readdirSync(vendored).sort()) parts.push(readFileSync(join(vendored, f), "utf8").trim());
}

const out = join(root, outPath);
writeFileSync(
  out,
  `Pixel Shader includes the following open-source software.\n\n${parts.join("\n\n\n")}\n`,
);
console.log(`licences: ${out} (${parts.length} packages)`);
if (!existsSync(out)) process.exit(1);
