import { DurableObject } from "cloudflare:workers";

/**
 * Relay between the Aseprite extension and the Pixel Shader web app.
 *
 * Both sides connect to /s/<session id>?role=aseprite|web. Each session is
 * one Durable Object holding at most one socket per role; binary messages
 * from one side are forwarded to the other, as they are. Everything the
 * peers send is end-to-end encrypted with a key that only travels inside
 * the URL fragment the extension opens locally, so the relay never sees it.
 * Nothing is stored or logged; a message that has no one to go to is dropped.
 *
 * The relay's own text messages tell each side who is connected:
 *   {"t":"peers","aseprite":true,"web":false}
 *
 * Abuse limits (see README): each address may join 20 times a minute and
 * send 2000 messages a minute over all its sockets; a session holds one live
 * socket per role and a handful in all; each socket has a traffic budget (a
 * bucket that refills: room for the largest messages, little to sustain a
 * flood); a socket that has gone quiet (not even its 30 s ping), or is a day
 * old, is closed. The Origin check only keeps other websites out: any
 * program can claim an Origin. The session key is what protects a session.
 */

export interface Env {
  SESSIONS: DurableObjectNamespace<Session>;
  ALLOWED_ORIGINS: string;
  /** Joins, and messages over all sockets, per address per minute; the limits are set in wrangler.jsonc. */
  JOIN_LIMITER: RateLimit;
  TRAFFIC_LIMIT: RateLimit;
}

type Role = "aseprite" | "web";

/** Largest single message. Peers send in chunks well below this. */
const MAX_MESSAGE = 1 << 20;
/** Sockets one session may hold, counting replaced ones still closing. */
const MAX_SOCKETS = 4;
/** A socket that has sent nothing, not even a ping, for this long is gone. */
const QUIET_MS = 3 * 60_000;
/** A socket is closed after this long; a real session reconnects on its own. */
const MAX_SOCKET_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * Each socket's bucket holds two messages at their largest (320 MiB in
 * 192 KiB chunks, see src/bridge/wire.ts) back to back, and refills slowly.
 */
const BURST_MESSAGES = 4000;
const BURST_BYTES = 768 << 20;
const REFILL_MESSAGES = 20; // per second
const REFILL_BYTES = 4 << 20; // per second

/** What a socket carries through hibernation (never anything the peers send). */
interface Budget {
  opened: number;
  /** When it last sent a message. */
  seen: number;
  /** Who opened it (limitKey), for the limit over all of their sockets. */
  key: string;
  /** When the bucket was last topped up, and what's left in it. */
  at: number;
  messages: number;
  bytes: number;
}

const fresh = (now: number, key: string): Budget => ({ opened: now, seen: now, key, at: now, messages: BURST_MESSAGES, bytes: BURST_BYTES });

/** A socket's budget; null for one accepted before budgets were kept. */
const budget = (ws: WebSocket) => {
  const b = ws.deserializeAttachment() as Partial<Budget> | null;
  return b && typeof b.opened === "number" && typeof b.key === "string" ? (b as Budget) : null;
};

/** Who the join limit counts: the address, or for IPv6 its /64 (one household or server). */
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

const busy = (text: string) => new Response(text, { status: 429, headers: { "retry-after": "60" } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response("Pixel Shader relay\n", { headers: { "content-type": "text/plain" } });

    const m = url.pathname.match(/^\/s\/([0-9a-f]{32})$/);
    if (!m) return new Response("Not found\n", { status: 404 });
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket\n", { status: 426 });
    const role = url.searchParams.get("role");
    if (role !== "aseprite" && role !== "web") return new Response("Unknown role\n", { status: 400 });

    // Browsers always send their page's http(s) origin. Only the app may join
    // as "web", and no website may pose as the extension. (Aseprite's socket
    // library sends the relay's own ws:// address, or nothing.) This isn't
    // authentication: a program can send any Origin.
    const origin = req.headers.get("Origin");
    const fromBrowser = !!origin && !/^wss?:\/\//.test(origin);
    const allowed = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);
    if (fromBrowser && !allowed.includes(origin)) return new Response("Origin not allowed\n", { status: 403 });
    if (role === "web" && !fromBrowser) return new Response("Origin required\n", { status: 403 });

    // Counted per Cloudflare location, so it caps bursts rather than keeping
    // an exact worldwide count. Nothing about the address outlives the minute.
    const { success } = await env.JOIN_LIMITER.limit({ key: limitKey(req) });
    if (!success) return busy("Too many connections, try again in a minute\n");

    return env.SESSIONS.get(env.SESSIONS.idFromName(m[1])).fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Session extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request): Promise<Response> {
    const role = new URL(req.url).searchParams.get("role") as Role;
    // Replaced sockets linger until their peer answers the close; more than a
    // few means someone is churning this session on purpose.
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return busy("Session busy\n");
    // A reconnect (or a reloaded tab) takes over from the old socket, so
    // there's never more than one live socket per role.
    for (const old of this.ctx.getWebSockets(role)) {
      try {
        old.close(4000, "replaced");
      } catch {
        /* already closing */
      }
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [role]);
    pair[1].serializeAttachment(fresh(Date.now(), limitKey(req)));
    // Only a wake-up time is stored, never anything the peers send.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + QUIET_MS);
    this.announce();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Every few minutes while anyone's connected: close sockets that went quiet or are a day old. */
  async alarm() {
    const now = Date.now();
    for (const s of this.ctx.getWebSockets()) {
      if (s.readyState !== WebSocket.OPEN) continue;
      const b = budget(s);
      const sent = b?.seen ?? 0;
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(s)?.getTime() ?? 0;
      const why = now - Math.max(sent, pinged) > QUIET_MS ? "idle" : !b || now - b.opened > MAX_SOCKET_AGE_MS ? "too old" : null;
      if (!why) continue;
      try {
        s.close(why === "idle" ? 4001 : 1008, why);
      } catch {
        /* closing */
      }
    }
    this.announce();
    if (this.ctx.getWebSockets().length > 0) await this.ctx.storage.setAlarm(now + QUIET_MS);
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    const size = typeof msg === "string" ? msg.length : msg.byteLength;
    if (size > MAX_MESSAGE) return ws.close(1009, "message too large");
    const now = Date.now();
    const b = budget(ws);
    // From before budgets were kept: both sides reconnect on their own and get one.
    if (!b) return ws.close(1012, "relay updated");
    if (now - b.opened > MAX_SOCKET_AGE_MS) return ws.close(1008, "too old");
    // Every message counts, text too ("ping" is answered before it gets here).
    const s = (now - b.at) / 1000;
    b.at = b.seen = now;
    b.messages = Math.min(BURST_MESSAGES, b.messages + s * REFILL_MESSAGES) - 1;
    b.bytes = Math.min(BURST_BYTES, b.bytes + s * REFILL_BYTES) - size;
    ws.serializeAttachment(b);
    if (b.messages < 0 || b.bytes < 0) return ws.close(1008, "too much traffic");
    // Many sockets from one place mustn't add up to a flood either.
    if (!(await this.env.TRAFFIC_LIMIT.limit({ key: b.key })).success) return ws.close(1008, "too much traffic");
    // Peers only send binary (encrypted) messages; text is ignored.
    if (typeof msg === "string") return;
    const role = this.ctx.getTags(ws)[0] as Role;
    for (const peer of this.open(role === "web" ? "aseprite" : "web")) peer.send(msg);
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, "closed");
    } catch {
      /* already closed */
    }
    this.announce();
  }

  async webSocketError() {
    this.announce();
  }

  private open(role: Role) {
    return this.ctx.getWebSockets(role).filter((s) => s.readyState === WebSocket.OPEN);
  }

  private announce() {
    const msg = JSON.stringify({ t: "peers", aseprite: this.open("aseprite").length > 0, web: this.open("web").length > 0 });
    for (const s of this.ctx.getWebSockets()) {
      if (s.readyState !== WebSocket.OPEN) continue;
      try {
        s.send(msg);
      } catch {
        /* closing */
      }
    }
  }
}
