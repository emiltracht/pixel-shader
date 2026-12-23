import { pathToFileURL } from "node:url";
import { groupedChecks } from "./test-checks";
// The usage stats worker (stats/): only the app's own events with fixed
// labels are counted, so nothing like a file name can get in, a referrer is
// cut to its site, and the dashboard shows what it holds escaped.
import { BEHAVIOURS } from "../src/engine/behaviours";
import { EVENTS, parseEvent } from "../stats/src/index";
import { MODES, sessionBucket } from "../stats/src/labels";
import { page } from "../stats/src/page";

export function run() {
  const { check, report, result } = groupedChecks();
  const ids = BEHAVIOURS.map((b) => b.id);
  check(ids.every((id) => MODES.includes(id)) && MODES.every((m) => ids.includes(m as never)),
    `the stats know every mode (add new ones to MODES in stats/src/labels.ts): missing ${ids.filter((id) => !MODES.includes(id)).join(", ") || "none"}`);
  const sample = { visit: "", mode: "rain", export: "gif", open: "demo", aseprite: "", artwork: "", extension: "", session: "5-15m" };
  check(EVENTS.every((e) => parseEvent(JSON.stringify({ e, v: sample[e] }))?.e === e), "every event the app sends is counted");
  check(parseEvent('{"e":"export","v":"to-aseprite"}')?.v === "to-aseprite" && parseEvent('{"e":"export","v":"project"}') === null && parseEvent('{"e":"session","v":"over-1h"}')?.v === "over-1h", "labels: an export kind, a time in the app");
  check(
    ['{"e":"open","v":"sprite.png"}', '{"e":"export","v":"walk-cycle"}', '{"e":"aseprite","v":"x"}', '{"e":"artwork","v":"cat.png"}', '{"e":"session","v":"42s"}', '{"e":"mode","v":3}', '{"e":"art"}', '{"v":"rain"}', "not json", "null", `{"e":"visit","v":"${"a".repeat(300)}"}`].every((b) => parseEvent(b) === null),
    "refused: labels an event doesn't have, non-text labels, unknown events, junk",
  );
  report("stats labels match app events and reject malformed input");

  const mode = (v: string) => parseEvent(JSON.stringify({ e: "mode", v }))?.v;
  check(mode("rain") === "rain" && mode("acme-client-walkcycle") === "other" && mode("sprite.png") === "other", "a mode the app doesn't have counts as \"other\", never as text someone sent");
  const from = (v: unknown) => parseEvent(JSON.stringify({ e: "visit", v }))?.v;
  check(from("name.itch.io") === "itch.io" && from("old.reddit.com") === "reddit.com" && from("news.bbc.co.uk") === "bbc.co.uk" && from("x.com") === "x.com" && from("") === "",
    "a visit keeps only the referring site, without subdomains that can name an account");
  check(from("192.168.0.1") === "other" && from(`${"a".repeat(70)}.com`) === "other" && from(3) === "other",
    "a visit from a site that can't be kept still counts, as from \"other\"");
  check([0, 59e3, 60e3, 299e3, 300e3, 899e3, 900e3, 3599e3, 3600e3, 864e5].map(sessionBucket).join() === "under-1m,under-1m,1-5m,1-5m,5-15m,5-15m,15-60m,15-60m,over-1h,over-1h", "time in the app falls into its step");

  report("stats normalize modes, referrers and session lengths");

  const html = page([{ day: "2026-11-29", event: "from", value: "<b>x</b>", n: 2 }], 7, "2026-11-29");
  check(!html.includes("<b>x</b>") && html.includes("&#60;b&#62;x&#60;/b&#62;"), "the dashboard escapes what it shows");
  // Seven days to the 29th: today's 5 shows in the figure but not the change, which compares full days (23rd to 28th: 12) with as many before (17th to 22nd: 10).
  const two = page([{ day: "2026-11-29", event: "visit", value: "", n: 5 }, { day: "2026-11-28", event: "visit", value: "", n: 12 }, { day: "2026-11-22", event: "visit", value: "", n: 10 }, { day: "2026-11-16", event: "visit", value: "", n: 99 }], 7, "2026-11-29");
  check((two.match(/<rect class="hit"/g) ?? []).length === 7, "the chart has each day, empty ones too");
  check(/stat-value">17</.test(two) && two.includes("+20% vs. the period before"), "figures count this period, today too, and compare full days with as many before, nothing older");
  report("dashboard escapes labels and counts the right dates");
  return result();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { failed, out } = run();
  process.stdout.write(out);
  process.exitCode = failed ? 1 : 0;
}
