/**
 * The dashboard page, in the house style of the invoicing app: one dark theme,
 * flat near-black panels split by hairlines, lavender for the main figure and
 * mint, lemon and sky for the others. Plain HTML and SVG, no scripts (the CSP
 * allows none); hovering a day shows its numbers.
 */

import { MODES } from "./labels";

export interface Row {
  day: string;
  event: string;
  value: string;
  n: number;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (d: string) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n: number) => n.toLocaleString("en-US");
const f = (n: number) => n.toFixed(1);

type Hue = "accent" | "green" | "amber" | "sky";

const ICONS = {
  visit: '<circle cx="8" cy="8" r="2"/><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/>',
  export: '<path d="M8 2.5v7.5m0 0L5 7m3 3 3-3M3 13h10"/>',
  mode: '<path d="M8 2v3m0 6v3M2 8h3m6 0h3M4 4l1.5 1.5m5 5L12 12m0-8-1.5 1.5m-5 5L4 12"/>',
  open: '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5Z"/>',
  aseprite: '<path d="m6.5 9.5 3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1m-2 4-1 1a2.8 2.8 0 0 1-4-4l1-1"/>',
  chart: '<path d="M2 13.5h12M3.5 10.5l3-3 2.5 2 4-4.5"/>',
  country: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2.2 2 2.2 10 0 12M8 2c-2.2 2-2.2 10 0 12"/>',
  from: '<path d="m5 11 6-6M6 5h5v5"/>',
  artwork: '<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="m2.5 11 3.5-3.5 3 3 1.5-1.5 3 3"/><circle cx="10.5" cy="5.5" r="1"/>',
  extension: '<path d="M6 2.5h4v2.2a1.3 1.3 0 1 0 2.6 0V2.5h.9v11h-11v-11h.9v2.2a1.3 1.3 0 1 0 2.6 0Z"/>',
  session: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
};
const icon = (name: keyof typeof ICONS) => `<svg aria-hidden="true" viewBox="0 0 16 16" class="icon">${ICONS[name]}</svg>`;

/** Curve segments through the points that never overshoot them (monotone cubic), one per gap. */
function smooth(pts: [number, number][]): string[] {
  const n = pts.length;
  const d = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / (p[0] - pts[i][0]));
  const m = pts.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2));
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) (m[i] = (3 / Math.sqrt(s)) * a * d[i]), (m[i + 1] = (3 / Math.sqrt(s)) * b * d[i]);
  }
  return pts.slice(1).map((p, i) => {
    const q = pts[i], h = (p[0] - q[0]) / 3;
    return `C${f(q[0] + h)},${f(q[1] + m[i] * h)} ${f(p[0] - h)},${f(p[1] - m[i + 1] * h)} ${f(p[0])},${f(p[1])}`;
  });
}

/** A round top for the y axis and the ticks up to it (whole numbers: these are counts). */
function scale(max: number) {
  const rough = Math.max(1, max) / 4;
  const p = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((k) => k * p).find((s) => s >= rough)!);
  const top = Math.max(step, Math.ceil(max / step) * step);
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/** A country's flag and English name ("Unknown" for Cloudflare's XX, which Tor is stored as too). */
function country(code: string) {
  let name = code;
  try {
    name = new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {}
  if (code === "XX" || name === code) return "Unknown";
  return `${String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0)))}&ensp;${esc(name)}`;
}

/** The dashboard for `days` days ending `today` (UTC); the full days among them are compared with as many full days before. */
export function page(rows: Row[], days: number, today: string): string {
  const end = Date.parse(today);
  const dates = Array.from({ length: days }, (_, i) => iso(end - (days - 1 - i) * DAY));
  const from = dates[0];
  const cur = rows.filter((r) => r.day >= from && r.day <= today);
  const sum = (rs: Row[], event: string) => rs.reduce((t, r) => t + (r.event === event ? r.n : 0), 0);
  // Today isn't over, so the change compares full days only: these days up to yesterday with as many before them.
  const yesterday = iso(end - DAY);
  const fullFrom = iso(Date.parse(from) - (days - 1) * DAY);
  const full = rows.filter((r) => r.day >= from && r.day <= yesterday);
  const fullBefore = rows.filter((r) => r.day >= fullFrom && r.day < from);
  const daily = (event: string) => {
    const by = new Map<string, number>();
    for (const r of cur) if (r.event === event) by.set(r.day, (by.get(r.day) ?? 0) + r.n);
    return dates.map((d) => by.get(d) ?? 0);
  };
  const parts = (event: string) => {
    const by = new Map<string, number>();
    for (const r of cur) if (r.event === event) by.set(r.value, (by.get(r.value) ?? 0) + r.n);
    return [...by].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  };
  const visits = daily("visit");
  const exports = daily("export");
  const empty = `<p class="empty">Nothing counted in these ${days} days.</p>`;

  // A figure card: the label, the value, how it compares with the days before, and behind them the daily values.
  const stat = (label: string, event: string, ic: keyof typeof ICONS, hue: Hue | null, note = "") => {
    const now = sum(cur, event), was = sum(fullBefore, event);
    const change = was ? Math.round(((sum(full, event) - was) / was) * 100) : null;
    const vs = change === null ? "" : `${change > 0 ? "+" : change < 0 ? "−" : "±"}${Math.abs(change)}% vs. the period before`;
    // The backdrop is the running total, a calm rise rather than daily spikes.
    let run = 0;
    const vals = daily(event).map((v) => (run += v)), top = Math.max(1, run);
    const pts = vals.map((v, i) => [(i / (vals.length - 1)) * 100, 40 - (v / top) * 34] as [number, number]);
    const line = `M${f(pts[0][0])},${f(pts[0][1])} ${smooth(pts).join(" ")}`;
    return `<div class="card stat${hue ? ` hue-${hue}` : ""}">
<div class="stat-grid" aria-hidden="true"></div>
<svg class="spark" aria-hidden="true" viewBox="0 0 100 40" preserveAspectRatio="none"><path class="spark-area" d="${line} L100,40 L0,40 Z"/><path class="spark-line" vector-effect="non-scaling-stroke" d="${line}"/></svg>
<div class="stat-label">${icon(ic)}<span>${label}</span></div>
<div class="stat-value">${num(now)}</div>
<div class="stat-sub"${vs ? ' title="The change compares full days: today is left out until it\'s over."' : ""}>${[note, vs].filter(Boolean).join(" · ") || "&nbsp;"}</div>
</div>`;
  };

  const section = (title: string, ic: keyof typeof ICONS, hue: Hue, body: string, actions = "", cls = "") =>
    `<section class="card section ${cls}"><header><h2><span class="${hue}">${icon(ic)}</span>${title}</h2>${actions}</header><div class="body">${body}</div></section>`;

  // Where a total comes from: one split bar, then the three biggest parts and the rest with their shares.
  const shares = (event: string, label: (v: string) => string, noun: string) => {
    const all = parts(event);
    const total = all.reduce((t, [, n]) => t + n, 0);
    if (!total) return empty;
    const named = all.length === 4 ? 4 : 3;
    const rest = all.slice(named);
    const legend = [
      ...all.slice(0, named).map(([v, n], i) => ({ label: label(v), n, dot: ["accent", "green", "amber", "sky"][i] })),
      ...(rest.length ? [{ label: `${rest.length} other${rest.length > 1 ? "s" : ""}`, n: rest.reduce((t, [, n]) => t + n, 0), dot: "rest" }] : []),
    ];
    return `<div class="shares">
<div class="shares-total">${num(total)}</div><div class="shares-caption">${noun} in ${all.length} kind${all.length > 1 ? "s" : ""}</div>
<div class="split" aria-hidden="true">${legend.map((p) => `<span class="${p.dot}" style="flex-grow:${p.n}"></span>`).join("")}</div>
<ul class="legend">${legend
      .map((p) => `<li><div class="pct">${Math.round((p.n / total) * 100)}<small>%</small></div><div class="name"><i class="dot ${p.dot}"></i>${esc(p.label)}</div><div class="count">${num(p.n)}</div></li>`)
      .join("")}</ul></div>`;
  };

  // The biggest few, each with a bar against the biggest; the rest summed up in one line.
  const rowsOf = (list: [string, number][], label: (v: string) => string, max: number) =>
    list
      .map(([v, n]) => `<tr><td class="name">${label(v)}</td><td class="num">${num(n)}</td><td class="meter"><span class="bar">${n ? `<span style="width:${((n / max) * 100).toFixed(1)}%"></span>` : ""}</span></td></tr>`)
      .join("");
  const ranked = (event: string, label: (v: string) => string, order?: string[], shown = 8) => {
    const all = order ? order.map((o) => [o, parts(event).find(([v]) => v === o)?.[1] ?? 0] as [string, number]) : parts(event);
    if (!all.some(([, n]) => n)) return empty;
    const max = Math.max(...all.map(([, n]) => n));
    const rest = all.slice(shown);
    return `<table class="ranked">${rowsOf(all.slice(0, shown), label, max)}${rest.length ? `<tr class="more"><td>${rest.length} more</td><td class="num">${num(rest.reduce((t, [, n]) => t + n, 0))}</td><td></td></tr>` : ""}</table>`;
  };
  // Every mode, the unused ones too (that's what to look for), biggest first, in columns.
  const modes = () => {
    const counted = new Map(parts("mode"));
    const all = [...MODES, "other"].map((m) => [m, counted.get(m) ?? 0] as [string, number]).filter(([m, n]) => m !== "other" || n).sort((a, b) => b[1] - a[1]);
    if (!all.some(([, n]) => n)) return empty;
    const max = all[0][1], per = Math.ceil(all.length / 2);
    const label = (v: string) => (v === "other" ? "Other (not a mode the app has)" : esc(cap(v)));
    return `<div class="cols">${[all.slice(0, per), all.slice(per)].map((c) => `<table class="ranked">${rowsOf(c, label, max)}</table>`).join("")}</div>`;
  };

  // Visits and exports per day: smooth lines over a soft fill. Today is still running, so its last stretch is dashed.
  const { top, ticks } = scale(Math.max(...visits, ...exports));
  const W = days * 10, H = 100;
  const x = (i: number) => (i + 0.5) * 10;
  const y = (v: number) => H - (v / top) * H;
  const curve = (vals: number[]) => {
    const pts = vals.map((v, i) => [x(i), y(v)] as [number, number]);
    const segs = smooth(pts);
    const at = (i: number) => `M${f(pts[i][0])},${f(pts[i][1])}`;
    return { all: `${at(0)} ${segs.join(" ")}`, solid: `${at(0)} ${segs.slice(0, -1).join(" ")}`, tail: `${at(pts.length - 2)} ${segs[segs.length - 1]}` };
  };
  const v = curve(visits), e = curve(exports);
  const tip = (i: number) => `${short(dates[i])}${i === days - 1 ? " (so far)" : ""}: ${num(visits[i])} visit${visits[i] === 1 ? "" : "s"}, ${num(exports[i])} export${exports[i] === 1 ? "" : "s"}`;
  const ns = 'vector-effect="non-scaling-stroke"';
  const chart = `<div class="chart">
<div class="yaxis" aria-hidden="true"><i>${num(top)}</i>${ticks.map((t) => `<span style="bottom:${((t / top) * 100).toFixed(2)}%">${num(t)}</span>`).join("")}</div>
<div class="plot">
<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Visits and exports per day, ${short(from)} to today">
<defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9f90ff" stop-opacity=".22"/><stop offset="1" stop-color="#9f90ff" stop-opacity="0"/></linearGradient></defs>
${ticks.map((t) => `<line class="gridline" ${ns} x1="0" x2="${W}" y1="${f(y(t))}" y2="${f(y(t))}"/>`).join("")}
<path class="area" d="${v.all} L${f(x(days - 1))},${H} L${f(x(0))},${H} Z"/>
<path class="line accent" ${ns} d="${v.solid}"/><path class="line accent tail" ${ns} d="${v.tail}"/>
<path class="line green" ${ns} d="${e.solid}"/><path class="line green tail" ${ns} d="${e.tail}"/>
${dates.map((_, i) => `<rect class="hit" x="${i * 10}" y="0" width="10" height="${H}"><title>${tip(i)}</title></rect>`).join("")}
</svg>
<div class="xaxis"><span>${short(dates[0])}</span><span>${short(dates[Math.floor(days / 2)])}</span><span>Today</span></div>
</div></div>
<details class="raw"><summary>Daily numbers</summary><div class="table-box"><table class="table"><thead><tr><th>Day</th><th class="num">Visits</th><th class="num">Exports</th></tr></thead><tbody>${dates
    .map((d, i) => `<tr><td>${short(d)}</td><td class="num">${num(visits[i])}</td><td class="num">${num(exports[i])}</td></tr>`)
    .reverse()
    .join("")}</tbody></table></div></details>`;
  const key = `<div class="key"><span><i class="dot accent"></i>Visits <b>${num(sum(cur, "visit"))}</b></span><span><i class="dot green"></i>Exports <b>${num(sum(cur, "export"))}</b></span></div>`;

  const totalVisits = sum(cur, "visit");
  const exportRate = totalVisits ? `${Math.round((sum(cur, "export") / totalVisits) * 100)} per 100 visits` : "";
  const kinds: Record<string, string> = { gif: "GIF", sheet: "Sprite sheet", zip: "Frames (zip)", aseprite: "Aseprite file", "to-aseprite": "Into Aseprite (link)" };
  const opened: Record<string, string> = { image: "Image", aseprite: "Aseprite file", project: "Project", demo: "Demo" };
  const SESSIONS: Record<string, string> = { "under-1m": "Under a minute", "1-5m": "1 to 5 minutes", "5-15m": "5 to 15 minutes", "15-60m": "15 to 60 minutes", "over-1h": "Over an hour" };
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Usage · Pixel Shader</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='3' fill='%23131313'/%3E%3Cpath fill='%239f90ff' d='M3 9h2v4H3zm4-3h2v7H7zm4-3h2v10h-2z'/%3E%3C/svg%3E">
<style>
:root{color-scheme:dark;--bg:#0b0b0b;--panel:#131313;--panel-2:#1a1a1a;--panel-3:#242424;--line:rgb(255 255 255/.075);--line-strong:rgb(255 255 255/.12);--text:#f2f2f2;--muted:#9b9b9b;--faint:#838383;--accent:#9f90ff;--green:#6ee0a1;--amber:#f1dc52;--sky:#7cc4fa}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text)}
body{font:13px/1.4 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-feature-settings:"cv11","ss01","tnum";-webkit-text-size-adjust:100%}
main{max-width:1120px;margin:0 auto;padding:28px 16px 48px}
@media (min-width:768px){main{padding:40px 32px 64px}}
a{color:inherit}
:where(a,summary):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.icon{width:15px;height:15px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.accent{color:var(--accent)}.green{color:var(--green)}.amber{color:var(--amber)}.sky{color:var(--sky)}
.head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 16px;margin-bottom:24px}
h1{margin:0;font-size:22px;font-weight:500;letter-spacing:-.015em}
.subtitle{margin-top:4px;color:var(--muted)}
.seg{display:flex;gap:2px;padding:3px;border-radius:12px;background:var(--panel-2)}
.seg a{padding:4px 10px;border-radius:9px;font-size:12px;font-weight:500;color:var(--muted);text-decoration:none;white-space:nowrap}
.seg a:hover{color:var(--text)}.seg a[aria-current]{background:var(--panel-3);color:var(--text)}
.seg a:focus-visible{outline-offset:-2px}
.card{border:1px solid var(--line);border-radius:20px;background:var(--panel)}
.strip{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;overflow:hidden;border:1px solid var(--line);border-radius:20px;background:var(--line);margin-bottom:16px}
.strip>.card{border:0;border-radius:0}
@media (min-width:640px){.strip{grid-template-columns:repeat(3,minmax(0,1fr))}}
.stat{position:relative;overflow:hidden;padding:14px 16px 16px;min-width:0}
@media (min-width:640px){.stat{padding:20px 20px 28px}}
.stat-grid{position:absolute;inset:auto 0 0;height:75%;background-image:repeating-linear-gradient(90deg,rgb(255 255 255/.04) 0 1px,transparent 1px 22px);-webkit-mask-image:linear-gradient(to top,#000 10%,transparent);mask-image:linear-gradient(to top,#000 10%,transparent);pointer-events:none}
.spark{position:absolute;inset:auto 0 0;width:100%;height:60%;pointer-events:none;-webkit-mask-image:linear-gradient(to bottom,#000,transparent 95%);mask-image:linear-gradient(to bottom,#000,transparent 95%)}
.spark-area{fill:rgb(255 255 255/.045)}.spark-line{fill:none;stroke:rgb(255 255 255/.13);stroke-width:1}
.stat.hue-accent .spark-area{fill:rgb(159 144 255/.13)}.stat.hue-accent .spark-line{stroke:rgb(159 144 255/.8);stroke-width:1.5}
.stat.hue-green .spark-area{fill:rgb(110 224 161/.11)}.stat.hue-green .spark-line{stroke:rgb(110 224 161/.75);stroke-width:1.5}
.stat.hue-amber .spark-area{fill:rgb(241 220 82/.09)}.stat.hue-amber .spark-line{stroke:rgb(241 220 82/.7);stroke-width:1.5}
.stat.hue-sky .spark-area{fill:rgb(124 196 250/.11)}.stat.hue-sky .spark-line{stroke:rgb(124 196 250/.75);stroke-width:1.5}
.stat-label{position:relative;display:flex;align-items:center;gap:8px;font-weight:500;color:var(--muted);white-space:nowrap;overflow:hidden}
.stat-label span{overflow:hidden;text-overflow:ellipsis}
.hue-accent .icon{color:var(--accent)}.hue-green .icon{color:var(--green)}.hue-amber .icon{color:var(--amber)}.hue-sky .icon{color:var(--sky)}
.stat-value{position:relative;margin-top:12px;font-size:24px;line-height:1.15;font-weight:600;letter-spacing:-.02em}
.stat-sub{position:relative;margin-top:10px;font-size:12px;line-height:1.35;color:var(--faint)}
.section{min-width:0}
.section header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;min-height:60px;padding:16px 16px 12px}
@media (min-width:768px){.section header{padding:20px 20px 12px}}
.section h2{display:flex;align-items:center;gap:10px;margin:0;font-size:14px;font-weight:600;letter-spacing:-.01em}
.section h2>span{display:flex}
.section .body{padding:0 16px 16px}
@media (min-width:768px){.section .body{padding:0 20px 20px}}
.grid{display:grid;gap:16px;margin-top:16px}
.grid.two{grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))}
.grid.three{grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}
.key{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--muted)}
.key b{margin-left:4px;font-weight:600;color:var(--text)}
.dot{display:inline-block;width:6px;height:6px;margin-right:6px;border-radius:50%;vertical-align:middle;background:currentColor}
.dot.accent{background:var(--accent)}.dot.green{background:var(--green)}.dot.amber{background:var(--amber)}.dot.sky{background:var(--sky)}.dot.rest{background:rgb(255 255 255/.25)}
.chart{display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 10px}
.yaxis{position:relative;height:220px;min-width:24px;font-size:12px;color:var(--faint);text-align:right}
.yaxis span{position:absolute;right:0;transform:translateY(50%);line-height:1}
.yaxis i{visibility:hidden;font-style:normal}
.plot svg{display:block;width:100%;height:220px;overflow:visible}
@media (min-width:768px){.yaxis,.plot svg{height:280px}}
.gridline{stroke:rgb(255 255 255/.06);stroke-width:1}
.area{fill:url(#fade)}
.line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.line.accent{stroke:var(--accent)}.line.green{stroke:var(--green)}
.line.tail{stroke-dasharray:3 4;opacity:.55}
.hit{fill:transparent}.hit:hover{fill:rgb(255 255 255/.05)}
.xaxis{display:flex;justify-content:space-between;margin-top:8px;font-size:12px;color:var(--faint)}
.raw{margin-top:12px}
.raw summary{cursor:pointer;width:max-content;font-size:12px;color:var(--muted)}
.raw summary:hover{color:var(--text)}
.table-box{max-height:320px;overflow:auto;margin-top:8px}
.table{width:100%;border-collapse:separate;border-spacing:0}
.table th{position:sticky;top:0;background:var(--panel);padding:8px 12px;border-bottom:1px solid var(--line);font-size:12px;font-weight:500;color:var(--muted);text-align:left}
.table td{padding:8px 12px;border-bottom:1px solid var(--line)}
.table :is(th,td)+:is(th,td){border-left:1px solid var(--line)}
.table tbody tr:last-child td{border-bottom:0}
.table tbody tr:hover{background:rgb(255 255 255/.03)}
.num{text-align:right!important;white-space:nowrap;font-variant-numeric:tabular-nums}
.shares-total{font-size:24px;line-height:1;font-weight:600;letter-spacing:-.025em}
.shares-caption{margin-top:8px;color:var(--muted)}
.split{display:flex;gap:4px;height:8px;margin-top:20px}
.split span{min-width:6px;border-radius:99px}
.split .accent{background:var(--accent)}.split .green{background:var(--green)}.split .amber{background:var(--amber)}.split .sky{background:var(--sky)}.split .rest{background:rgb(255 255 255/.25)}
.shares{container-type:inline-size}
.legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 0;margin:20px 0 0;padding:0;list-style:none}
.legend li{min-width:0;padding-right:12px}
.legend li:nth-child(even){border-left:1px solid var(--line);padding-left:16px}
@container (min-width:460px){.legend{grid-template-columns:repeat(4,minmax(0,1fr))}.legend li:not(:first-child){border-left:1px solid var(--line);padding-left:16px}}
.pct{font-size:20px;line-height:1;font-weight:500;letter-spacing:-.02em}
.pct small{margin-left:2px;font-size:12px;font-weight:400;color:var(--muted)}
.legend .name{margin-top:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
.legend .count{margin-top:4px;font-size:12px;color:var(--faint)}
.ranked{width:100%;border-collapse:collapse}
.ranked td{padding:7px 0;border-bottom:1px solid var(--line);vertical-align:middle}
.ranked tr:last-child td{border-bottom:0}
.ranked .name{overflow-wrap:anywhere}
.ranked .num{width:1%;padding:0 12px;color:var(--muted)}
.ranked .meter{width:38%}
.bar{display:block;height:6px;border-radius:99px;background:rgb(255 255 255/.06);overflow:hidden}
.bar span{display:block;height:100%;min-width:3px;border-radius:99px;background:var(--accent)}
.ranked .more td{color:var(--faint)}
.cols .ranked tr:last-child td{border-bottom:1px solid var(--line)}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:0 32px}
.empty{margin:0;color:var(--muted)}
.foot{margin-top:24px;font-size:12px;color:var(--faint)}
@media (pointer:coarse){.seg a{min-height:44px;display:flex;align-items:center}.raw summary{min-height:44px;display:flex;align-items:center}}
</style></head><body><main>
<div class="head"><div><h1>Usage</h1><div class="subtitle">Pixel Shader · ${short(from)} to today, days in UTC</div></div>
<nav class="seg" aria-label="Range">${[7, 30, 90].map((d) => `<a href="?days=${d}"${d === days ? ' aria-current="page"' : ""}>${d} days</a>`).join("")}</nav></div>
<div class="strip">
${stat("Visits", "visit", "visit", "accent", visits[days - 1] ? `${num(visits[days - 1])} today` : "")}
${stat("Artworks animated", "artwork", "artwork", "sky", totalVisits ? `${Math.round((sum(cur, "artwork") / totalVisits) * 100)} per 100 visits` : "")}
${stat("Exports", "export", "export", "green", exportRate)}
${stat("Modes picked", "mode", "mode", "amber")}
${stat("Extension downloads", "extension", "extension", null)}
${stat("Aseprite links", "aseprite", "aseprite", null)}
</div>
${section("Visits and exports per day", "chart", "accent", totalVisits || sum(cur, "export") ? chart : empty, key)}
<div class="grid two">
${section("Exports", "export", "green", shares("export", (v) => kinds[v] ?? v, "Exports"))}
${section("Files opened", "open", "sky", shares("open", (v) => opened[v] ?? v, "Files"))}
</div>
<div class="grid three">
${section("Time in the app", "session", "accent", ranked("session", (v) => SESSIONS[v] ?? v, Object.keys(SESSIONS)))}
${section("Countries", "country", "accent", ranked("country", country))}
${section("Came from", "from", "green", ranked("from", (v) => (v === "other" ? "Other (not a domain)" : v ? esc(v) : "Direct or unknown")))}
</div>
<div class="grid">${section("Modes", "mode", "amber", modes())}</div>
<p class="foot">Counts only. No IP addresses, IDs, cookies, art or file names are kept, so a visit is one opening of the app, not one person, and time in the app is measured per opening.</p>
</main></body></html>`;
}
