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
