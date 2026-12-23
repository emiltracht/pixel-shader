// The relay of relay/src/index.ts, on this computer: the desktop app and the
// Aseprite extension meet here, so the link works offline. Same protocol:
// /s/<session id>?role=aseprite|web, one socket per role (a new one replaces
// the old with close 4000), {"t":"peers",...} announcements, "ping" answered
// "pong", binary messages forwarded as they are, 1 MB at most each.
//
// One addition: the extension hands this app its link (see README.md),
//   {"t":"open","sealed":"<base64url packet>"}
// on its own session's socket, where the packet is a wire.ts/wire.lua message
// {"t":"open","link":"<session id>.<key>","show":true} sealed with the token
// main.mjs writes for the extension. Nothing else can hand the app a link.
import { createServer } from "node:http";
// (Electron's node:crypto has no ChaCha20-Poly1305; the app's wire.ts uses this one.)
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { WebSocketServer } from "ws";

/** Also in scripts/build-extension.mjs and aseprite/pixel-shader/config.lua (desktopRelay); npm test checks they agree. */
export const PORT = 47321;
/** Largest single message. Peers send in chunks well below this. */
const MAX_MESSAGE = 1 << 20;
/** Sockets one session may hold, counting replaced ones still closing. */
const MAX_SOCKETS = 4;
const LINK = /^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/;

/**
 * The message in a packet sealed with `key` the way wire.lua seals (one
 * chunk, sent by Aseprite), or null when it isn't one.
 * @param {Uint8Array} key 32 bytes
 * @param {Buffer} packet nonce (12) | ciphertext | tag (16)
 */
export function openSealed(key, packet) {
  if (packet.length < 12 + 16 + 16 || packet.readUInt32LE(0) !== 1) return null;
  try {
    const plain = Buffer.from(chacha20poly1305(key, packet.subarray(0, 12)).decrypt(packet.subarray(12)));
    // u32 id | u32 index | u32 count (1) | u32 header length | JSON header
    const n = plain.readUInt32LE(12);
    if (plain.readUInt32LE(8) !== 1 || 16 + n > plain.length) return null;
    return JSON.parse(plain.subarray(16, 16 + n).toString());
  } catch {
    return null; // not sealed with this key, or not a message
  }
}

/**
 * Starts the relay on 127.0.0.1. Resolves once it listens; rejects when it
 * can't (EADDRINUSE: another program has the port).
 * @param {{ appOrigin: string, token: Uint8Array, onOpen: (link: string, show: boolean) => void, port?: number }} options
 *   appOrigin: the only Origin allowed to join as "web" (the app's own).
 *   token: the key the extension seals its handoff with (main.mjs writes it for the extension).
 *   onOpen: the extension handed over a link for this app.
 * @returns {Promise<import("node:http").Server & { hasAseprite: (sid: string) => boolean }>}
 */
export function startRelay({ appOrigin, token, onOpen, port = PORT }) {
  /** @type {Map<string, Set<import("ws").WebSocket & { role: string }>>} */
  const sessions = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  const server = createServer((_req, res) => res.writeHead(426).end("Expected a WebSocket\n"));

  const refuse = (socket, status, text) => socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  const open = (sockets, role) => [...sockets].filter((s) => s.role === role && s.readyState === s.OPEN);
  const announce = (sockets) => {
    const msg = JSON.stringify({ t: "peers", aseprite: open(sockets, "aseprite").length > 0, web: open(sockets, "web").length > 0 });
    for (const s of sockets) if (s.readyState === s.OPEN) s.send(msg);
  };

  server.on("upgrade", (req, socket, head) => {
    const dropped = () => socket.destroy();
    socket.on("error", dropped);
    // Any website can send this a request, so nothing here may throw.
    let url;
    try {
      url = new URL(req.url ?? "", "http://relay");
    } catch {
      return refuse(socket, 400, "Bad Request");
    }
    const sid = url.pathname.match(/^\/s\/([0-9a-f]{32})$/)?.[1];
    const role = url.searchParams.get("role");
    if (!sid || !req.url.startsWith("/s/")) return refuse(socket, 404, "Not Found");
    if (role !== "aseprite" && role !== "web") return refuse(socket, 400, "Bad Request");
    // Any website can open a socket to 127.0.0.1, and browsers always send
    // its http(s) Origin: none may join. Only the app joins as "web", and only
    // Aseprite's socket library (no Origin, or a ws:// one) as "aseprite".
    // Not authentication (a local program can send any Origin): the session
    // key is what protects a session.
    const origin = req.headers.origin;
    const ok = role === "web" ? origin === appOrigin : !origin || /^wss?:\/\//.test(origin);
    if (!ok) return refuse(socket, 403, "Forbidden");
    if ((sessions.get(sid)?.size ?? 0) >= MAX_SOCKETS) return refuse(socket, 429, "Too Many Requests");

    wss.handleUpgrade(req, socket, head, (ws) => {
      socket.off("error", dropped);
      const sockets = sessions.get(sid) ?? new Set();
      sessions.set(sid, sockets);
      // A reconnect (or a reloaded app) takes over from the old socket.
      for (const old of open(sockets, role)) old.close(4000, "replaced");
      ws.role = role;
      sockets.add(ws);
      announce(sockets);
      ws.on("message", (data, binary) => {
        if (binary) {
          for (const peer of open(sockets, role === "web" ? "aseprite" : "web")) peer.send(data, { binary: true });
          return;
        }
        const text = data.toString();
        if (text === "ping") return ws.send("pong");
        if (role === "aseprite") handOver(sid, text);
      });
      ws.on("close", () => {
        sockets.delete(ws);
        if (sockets.size === 0) sessions.delete(sid);
        announce(sockets);
      });
      // ws closes the socket itself (1009 for an oversized message).
      ws.on("error", () => {});
    });
  });

  /** The extension's link for this session, sealed with the token; any other text is ignored, as on the web relay. */
  function handOver(sid, text) {
    let sealed;
    try {
      sealed = JSON.parse(text);
    } catch {
      return;
    }
    if (sealed?.t !== "open" || typeof sealed.sealed !== "string") return;
    const msg = openSealed(token, Buffer.from(sealed.sealed, "base64url"));
    if (msg?.t !== "open" || typeof msg.link !== "string" || !LINK.test(msg.link) || msg.link.slice(0, 32) !== sid) return;
    onOpen(msg.link, msg.show === true);
  }

  /** Whether Aseprite is connected to this session (it's still open there). */
  const hasAseprite = (sid) => open(sessions.get(sid) ?? [], "aseprite").length > 0;

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(Object.assign(server, { hasAseprite }));
    });
  });
}
