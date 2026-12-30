import { chacha20poly1305 } from "@noble/ciphers/chacha.js";

/**
 * What travels between the Aseprite extension and the app (through the
 * relay), shared with aseprite/pixel-shader/wire.lua:
 *
 * A message is a JSON header plus binary attachments (PNGs):
 *   u32 headerLength | header (UTF-8 JSON, with "blobs": [length, …]) | blob 0 | blob 1 | …
 *
 * It is cut into chunks so no single socket message gets large:
 *   u32 messageId | u32 chunkIndex | u32 chunkCount | bytes
 *
 * and every chunk is sealed with ChaCha20-Poly1305 under the session key:
 *   nonce (12) | ciphertext | tag (16)
 * The nonce's first word says who sent it (1 = Aseprite, 2 = app), so the
 * two directions can never share a nonce. Aseprite counts up (u64 after the
 * word); the app uses random nonces, because a reloaded page has forgotten
 * its counter.
 *
 * Replays: the app only takes Aseprite's packets in counting order, and keeps
 * the last count across reconnects and reloads, so a recorded packet can't
 * be played to it again. Aseprite remembers every nonce it took for the
 * whole session (it never reloads).
 */

export const FROM_ASEPRITE = 1;
export const FROM_APP = 2;
const CHUNK = 192 * 1024;
/** Most a message may grow to while its chunks arrive, and how many may be on the way at once. */
const MAX_MESSAGE = 320 * 1024 * 1024;
const MAX_PARTIAL = 4;

export interface Message {
  // Parsed JSON; checked by whoever reads it.
  header: Record<string, unknown>;
  blobs: Uint8Array[];
}

export function encodeMessage(header: Record<string, unknown>, blobs: Uint8Array[] = []): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({ ...header, blobs: blobs.map((b) => b.length) }));
  const total = 4 + json.length + blobs.reduce((n, b) => n + b.length, 0);
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  let o = 4 + json.length;
  for (const b of blobs) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

export function decodeMessage(bytes: Uint8Array): Message {
  if (bytes.length < 4) throw new Error("short message");
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  if (4 + n > bytes.length) throw new Error("bad header length");
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
  if (!header || typeof header !== "object" || Array.isArray(header)) throw new Error("bad header");
  const lengths: unknown = header.blobs;
  const blobs: Uint8Array[] = [];
  let o = 4 + n;
  if (Array.isArray(lengths)) {
    for (const len of lengths) {
      if (!Number.isInteger(len) || len < 0 || o + len > bytes.length) throw new Error("bad attachment");
      blobs.push(bytes.subarray(o, o + len));
      o += len;
    }
  }
  return { header, blobs };
}

/** Seals outgoing messages and opens, checks and reassembles incoming ones. */
export class Channel {
  /**
   * Random at first: a reconnected page starts a new channel, and Aseprite may
   * still hold chunks of an interrupted message under an id counted from 1.
   */
  private nextId = crypto.getRandomValues(new Uint32Array(1))[0];
  private partial = new Map<number, { parts: (Uint8Array | undefined)[]; got: number; bytes: number }>();
  private seen = new Set<string>();

  /**
   * `received`: the last count taken from Aseprite (when `expect` is
   * FROM_ASEPRITE), as saved by the page before a reload.
   */
  constructor(private key: Uint8Array, private from: number, private expect: number, public received = 0) {}

  /** Whether a message has only come in part so far. */
  get receiving() { return this.partial.size > 0; }

  /** The socket messages for one message. */
  seal(message: Uint8Array): Uint8Array[] {
    const id = this.nextId;
    this.nextId = (id + 1) >>> 0;
    const count = Math.max(1, Math.ceil(message.length / CHUNK));
    const out: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const part = message.subarray(i * CHUNK, (i + 1) * CHUNK);
      const plain = new Uint8Array(12 + part.length);
      const dv = new DataView(plain.buffer);
      dv.setUint32(0, id, true);
      dv.setUint32(4, i, true);
      dv.setUint32(8, count, true);
      plain.set(part, 12);
      const nonce = new Uint8Array(12);
      crypto.getRandomValues(nonce.subarray(4));
      new DataView(nonce.buffer).setUint32(0, this.from, true);
      const sealed = chacha20poly1305(this.key, nonce).encrypt(plain);
      const wire = new Uint8Array(12 + sealed.length);
      wire.set(nonce);
      wire.set(sealed, 12);
      out.push(wire);
    }
    return out;
  }

  /** One socket message in; a whole message out once its last chunk arrives. Throws on tampering. */
  open(wire: Uint8Array): Uint8Array | null {
    if (wire.length < 12 + 16 + 12) throw new Error("short packet");
    const nonce = wire.subarray(0, 12);
    if (new DataView(nonce.buffer, nonce.byteOffset, 12).getUint32(0, true) !== this.expect) throw new Error("wrong direction");
    // Each nonce is used once; a repeat is a replay.
    const ndv = new DataView(nonce.buffer, nonce.byteOffset, 12);
    const counter = ndv.getUint32(4, true) + ndv.getUint32(8, true) * 2 ** 32;
    const counted = this.expect === FROM_ASEPRITE;
    const tag = Array.from(nonce, (b) => b.toString(16).padStart(2, "0")).join("");
    if (counted ? counter <= this.received : this.seen.has(tag)) throw new Error("replayed packet");
    const plain = chacha20poly1305(this.key, nonce).decrypt(wire.subarray(12));
    if (counted) this.received = counter;
    else this.seen.add(tag);
    const dv = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
    const id = dv.getUint32(0, true), index = dv.getUint32(4, true), count = dv.getUint32(8, true);
    if (count < 1 || count > 1 << 16 || index >= count) throw new Error("bad chunk");
    const data = plain.subarray(12);
    if (count === 1) return data;
    let p = this.partial.get(id);
    if (!p) {
      // Unfinished messages are dropped, oldest first, rather than piling up.
      if (this.partial.size >= MAX_PARTIAL) this.partial.delete(this.partial.keys().next().value!);
      this.partial.set(id, (p = { parts: new Array(count), got: 0, bytes: 0 }));
    }
    if (p.parts.length !== count) throw new Error("bad chunk count");
    if (!p.parts[index]) p.got++;
    p.bytes += data.length - (p.parts[index]?.length ?? 0);
    if (p.bytes > MAX_MESSAGE) {
      this.partial.delete(id);
      throw new Error("message too large");
    }
    p.parts[index] = data;
    if (p.got < count) return null;
    this.partial.delete(id);
    const total = p.parts.reduce((n, b) => n + b!.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const b of p.parts) {
      out.set(b!, o);
      o += b!.length;
    }
    return out;
  }
}

export function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Run-length encoding the extension can unpack quickly (u32 words): a word
 * with the top bit set repeats the next pixel that many times, otherwise
 * that many literal pixels follow. Pixel art is mostly runs.
 */
export function rlePixels(px: Uint32Array): Uint8Array {
  const out = new Uint32Array(px.length * 2 + 2);
  let o = 0, i = 0, lit = -1;
  while (i < px.length) {
    let j = i + 1;
    while (j < px.length && px[j] === px[i] && j - i < 0x7fffffff) j++;
    if (j - i >= 3) {
      lit = -1;
      out[o++] = (0x80000000 | (j - i)) >>> 0;
      out[o++] = px[i];
      i = j;
    } else {
      if (lit < 0) {
        lit = o;
        out[o++] = 0;
      }
      for (; i < j; i++) {
        out[o++] = px[i];
        out[lit]++;
      }
    }
  }
  return new Uint8Array(out.buffer, 0, o * 4).slice();
}
