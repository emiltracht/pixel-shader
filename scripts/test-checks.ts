import { readFileSync } from "node:fs";

/** The engine in Lua when scripts/test.mjs compiled it already, for every suite at once; undefined when a suite runs on its own. */
export const compiledEngine = () => (process.env.ENGINE_LUA ? readFileSync(process.env.ENGINE_LUA, "utf8") : undefined);

export function groupedChecks() {
  const lines: string[] = [];
  let failed = false;
  let errors: string[] = [];
  return {
    check(ok: boolean, what: string) {
      if (!ok) errors.push(what);
    },
    report(what: string) {
      failed ||= errors.length > 0;
      lines.push(errors.length ? `FAIL ${what}\n  ${errors.join("\n  ")}` : `ok  ${what}`);
      errors = [];
    },
    result() {
      if (errors.length) throw new Error(errors.join("\n"));
      return { failed, out: lines.join("\n") + "\n" };
    },
  };
}
