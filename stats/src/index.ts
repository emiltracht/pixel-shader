/**
 * Pixel Shader usage stats: counts what the app is used for, and shows the
 * counts on a dashboard behind a password.
 *
 * POST /e  {"e":"mode","v":"rain"}  adds 1 to today's count for that event
 * and label. Nothing else is kept: no IP address, no ID, no cookie, no art,
 * no file names. A visit also counts the visitor's country (from Cloudflare)
 * and the site they came from (sent by the app, see labels.ts).
 *
 * GET /  the dashboard (HTTP Basic auth, any user name, the password is the
 * DASHBOARD_PASSWORD secret).
 */
import { MODES, SESSIONS, fromSite } from "./labels";
import { page, type Row } from "./page";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS: string;
  DASHBOARD_PASSWORD?: string;
  /** Events, and dashboard requests, per address per minute; the limits are set in wrangler.jsonc. */
  EVENT_LIMIT: RateLimit;
  LOGIN_LIMIT: RateLimit;
}

/** What the app counts; anything else is refused. */
export const EVENTS = ["visit", "mode", "export", "open", "aseprite", "artwork", "extension", "session"] as const;
type Event = (typeof EVENTS)[number];
/**
 * The labels each event may carry, so nothing like a file name can be stored
 * even by a caller that isn't the app: a fixed kind, or none. Visits and
 * modes are handled in parseEvent.
 */
const LABELS: Record<Exclude<Event, "visit" | "mode">, readonly string[]> = {
  export: ["gif", "sheet", "zip", "aseprite", "to-aseprite"],
  open: ["image", "aseprite", "project", "demo"],
  aseprite: [""],
  artwork: [""],
  extension: [""],
  session: SESSIONS,
};

/**
 * The event in a request body, or null when it isn't one the app sends. A
 * visit from a site that can't be kept, or a mode this list doesn't know,
 * counts as "other".
 */
export function parseEvent(body: string): { e: Event; v: string } | null {
  if (body.length > 256) return null;
  try {
    const { e, v = "" } = JSON.parse(body);
    if (e === "visit") return { e, v: typeof v === "string" ? fromSite(v) : "other" };
    if (typeof v !== "string") return null;
    if (e === "mode") return { e, v: MODES.includes(v) ? v : "other" };
    return EVENTS.includes(e) && LABELS[e as keyof typeof LABELS].includes(v) ? { e, v } : null;
  } catch {
    return null;
  }
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS counts (
  day TEXT NOT NULL, event TEXT NOT NULL, value TEXT NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (day, event, value)
) WITHOUT ROWID`;
let ready: Promise<unknown> | null = null;
const schema = (db: D1Database) => (ready ??= db.exec(SCHEMA.replace(/\n\s*/g, " ")).catch((err) => ((ready = null), Promise.reject(err))));

const today = () => new Date().toISOString().slice(0, 10);

/** Who a limit counts: the address, or for IPv6 its /64 (one household or server), as in relay/src/index.ts. */
function limitKey(req: Request) {
  const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const groups = head.split(":").filter(Boolean);
  if (ip.includes("::")) {
    const missing = 8 - groups.length - tail.split(":").filter(Boolean).length;
    for (let i = 0; i < missing; i++) groups.push("0");
    groups.push(...tail.split(":").filter(Boolean));
  }
  return groups.slice(0, 4).join(":") + "::/64";
}

async function record(req: Request, env: Env) {
  const origin = req.headers.get("Origin") ?? "";
  const allowed = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return new Response(null, { status: 403 });
  if (!(await env.EVENT_LIMIT.limit({ key: limitKey(req) })).success) return new Response(null, { status: 429 });
  const ev = parseEvent(await req.text());
  if (!ev) return new Response(null, { status: 400 });

  const rows: [string, string][] = [[ev.e, ev.e === "visit" ? "" : ev.v]];
  if (ev.e === "visit") {
    const cf = String((req.cf as { country?: string } | undefined)?.country ?? "");
    const country = cf === "T1" ? "XX" : cf; // Tor, shown as Unknown like XX
    if (/^[A-Z0-9]{2}$/.test(country)) rows.push(["country", country]);
    rows.push(["from", ev.v]);
  }
  await schema(env.DB);
  const add = env.DB.prepare("INSERT INTO counts VALUES (?1, ?2, ?3, 1) ON CONFLICT DO UPDATE SET n = n + 1");
  const day = today();
  await env.DB.batch(rows.map(([e, v]) => add.bind(day, e, v)));
  return new Response(null, { status: 204 });
}

async function sha256(s: string) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

/** Whether the Basic auth header carries the password (compared in constant time). */
async function signedIn(req: Request, password: string) {
  const m = /^Basic (.+)$/.exec(req.headers.get("Authorization") ?? "");
  let given = "";
  try {
    given = m ? new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))).replace(/^[^:]*:/, "") : "";
  } catch {
    return false;
  }
  return crypto.subtle.timingSafeEqual(await sha256(given), await sha256(password));
}

async function dashboard(req: Request, env: Env) {
  if (!env.DASHBOARD_PASSWORD) return new Response("Set the DASHBOARD_PASSWORD secret first (see stats/README.md).\n", { status: 503 });
  // Every request counts, right password or not, so guessing stays slow even when a guess is right.
  if (!(await env.LOGIN_LIMIT.limit({ key: limitKey(req) })).success) return new Response("Too many tries, wait a minute.\n", { status: 429 });
  if (!(await signedIn(req, env.DASHBOARD_PASSWORD)))
    return new Response("Sign in to see the stats.\n", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Pixel Shader stats", charset="UTF-8"' } });
  const asked = Number(new URL(req.url).searchParams.get("days"));
  const days = [7, 30, 90].includes(asked) ? asked : 30;
  const end = today();
  // This period and the one before it, which the figures are compared with.
  const from = new Date(Date.parse(end) - 2 * (days - 1) * 86_400_000).toISOString().slice(0, 10);
  await schema(env.DB);
  const { results } = await env.DB.prepare("SELECT day, event, value, n FROM counts WHERE day >= ?1").bind(from).all<Row>();
  return new Response(page(results, days, end), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "X-Robots-Tag": "noindex",
    },
  });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    // The password travels in a header: never over plain HTTP (local development aside).
    if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname))
      return req.method === "GET" ? Response.redirect(`https://${url.hostname}${url.pathname}${url.search}`, 308) : new Response(null, { status: 403 });
    if (url.pathname === "/e" && req.method === "POST") return record(req, env);
    if (url.pathname === "/" && req.method === "GET") return dashboard(req, env);
    return new Response("Not found\n", { status: 404 });
  },
};
