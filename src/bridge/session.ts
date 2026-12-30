import { create } from "zustand";
import { deleteTab, loadTab } from "../persist";
import { useStore } from "../store";
import { useArtNotice } from "../artFrames";
import { aseResult } from "../aseExport";
import { docToProject, hasOwnLayers, isNewer, spriteToDoc, type CelAt, type CelInfo, type SpriteHeader } from "./convert";
import { EXTENSION_URL, outdatedExtension } from "./extension";
import { Channel, FROM_APP, FROM_ASEPRITE, decodeMessage, encodeMessage, fromBase64Url } from "./wire";
import { count } from "../stats";
import { hasWork, markEdited, markSaved, markWritten, unsaved, unwritten, useSaved } from "../saved";

/**
 * The live link to the Aseprite extension.
 *
 * "Pixel Shader in Browser or App" in Aseprite opens the app at
 *   #aseprite=<session id>.<key>
 * The key stays in this tab (the fragment never goes to a server, and it's
 * removed from the address bar at once); both sides meet at the relay under
 * the session id and everything they send is encrypted with the key.
 *
 * The sprite opens in a tab of its own, and only that tab can be exported
 * back. A reload keeps the link (sessionStorage is per browser tab).
 */

const RELAY: string = import.meta.env.VITE_RELAY_URL ?? "";
const STORE_KEY = "pixel-shader:aseprite";
/** {session id: count}: the last packet taken from each Aseprite session, so nothing older is taken again after a reload. */
const RECEIVED_KEY = "pixel-shader:aseprite:in";
/**
 * The desktop app forgets sessionStorage when it restarts (an update, or quit and
 * reopen) while Aseprite stays open, so it also keeps each session's tab and
 * received count here, under the session id (never its key). The web keeps
 * them per browser tab.
 */
const RESUME_KEY = "pixel-shader:aseprite:resume:";
const DESKTOP = location.protocol === "app:";
const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

export type BridgeStatus = "connecting" | "waiting" | "connected" | "offline" | "error";

interface BridgeState {
  /** No link: the app wasn't opened from Aseprite. */
  active: boolean;
  status: BridgeStatus;
  /** The tab holding the sprite. */
  tabId: string | null;
  spriteName: string;
  busy: boolean;
  error: string | null;
  /** Last export finished at (for a short "Sent" confirmation). */
  sentAt: number;
  /** The extension's version when it's too old for this app, else null. */
  outdated: string | null;
}

export const useBridge = create<BridgeState>(() => ({
  active: false,
  status: "connecting",
  tabId: null,
  spriteName: "",
  busy: false,
  error: null,
  sentAt: 0,
  outdated: null,
}));

const RESTART = "The Aseprite extension is up to date. Restart Aseprite if it's open";

/** Get the extension this app ships: the desktop app updates the one in Aseprite, or has Aseprite install it; the website downloads it. */
export async function getExtension() {
  const done = await window.pixelShaderDesktop?.updateExtension();
  if (done === "opened") return;
  if (done === "updated" || done === "current") return useStore.getState().notify(RESTART);
  const a = document.createElement("a");
  a.href = EXTENSION_URL;
  a.download = "pixel-shader.aseprite-extension";
  a.click();
  count("extension");
}

/** The desktop app: what it did about the extension by itself. Returns an unsubscribe. */
export const watchExtension = () => window.pixelShaderDesktop?.onExtension((what) => what === "updated" ? useStore.getState().notify(RESTART)
  : useStore.getState().notify("Couldn't update the Aseprite extension", { label: "Install it", run: getExtension }));

interface Saved {
  sid: string;
  key: string;
  relay: string;
  tabId: string | null;
  spriteName: string;
  cels: [string, CelAt][];
  /** Version the extension reported with the sprite. */
  extension?: string;
  /** The extension writes effects on layers of their own. */
  fxLayers?: boolean;
  /** The extension writes a layer's blend mode and opacity. */
  layerMix?: boolean;
  /** Which of the sprites Aseprite sent the tab has (SpriteHeader.n). */
  n?: number;
  /** The sprite has every edit of its tab. Not so when it isn't known: closing asks then. */
  written?: boolean;
  /**
   * The sprite may have an animation this version only knows a part of: nothing is exported until
   * Aseprite sent one it knows.
   */
  newer?: boolean;
  /** Which app kept this (by the extension it ships: its version goes up with the modes). */
  by?: string;
}

let ws: WebSocket | null = null;
let channel: Channel | null = null;
let saved: Saved | null = null;
let cels: CelInfo = new Map();
let retry = 0;
let retryTimer = 0;
let pingTimer = 0;
let pendingExport: ((ok: boolean, message?: string) => void) | null = null;
/** Names the export waiting for Aseprite's answer. */
let pendingExportId = "";
let started = false;
/** The link whose tab is being read from its autosave, before it connects. */
let loading: Saved | null = null;
/** Whether this page load counted its Aseprite link yet (stats.ts): reconnects aren't new links. */
let counted = false;
/** The last count taken from each Aseprite session, kept across reconnects. */
let received: Record<string, number> | null = null;

function persist() {
  if (!saved) return;
  saved.cels = [...cels];
  saved.by = __EXTENSION_VERSION__;
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(saved));
  } catch {
    /* private mode: the link just won't survive a reload */
  }
  remember();
}

type Resume = Pick<Saved, "tabId" | "spriteName" | "cels" | "extension" | "fxLayers" | "layerMix" | "n" | "written" | "newer" | "by"> & { received: number; at: number };

/** The desktop app's entry for a session (RESUME_KEY), if any. */
function resumed(sid: string): Resume | null {
  if (!DESKTOP) return null;
  try {
    const r = JSON.parse(localStorage.getItem(RESUME_KEY + sid) ?? "null");
    return r && typeof r === "object" && Number.isSafeInteger(r.received) && Array.isArray(r.cels) ? r : null;
  } catch {
    return null;
  }
}

function remember() {
  if (!DESKTOP || !saved) return;
  const { sid, tabId, spriteName, cels, extension, fxLayers, layerMix, n, written, newer } = saved;
  try {
    const fresh = localStorage.getItem(RESUME_KEY + sid) === null;
    const entry: Resume = { tabId, spriteName, cels, extension, fxLayers, layerMix, n, written, newer, by: __EXTENSION_VERSION__, received: lastReceived(sid), at: Date.now() };
    localStorage.setItem(RESUME_KEY + sid, JSON.stringify(entry));
    if (!fresh) return;
    // As many sessions as RECEIVED_KEY keeps; the oldest go.
    const all = Object.keys(localStorage).filter((k) => k.startsWith(RESUME_KEY));
    const age = (k: string) => resumed(k.slice(RESUME_KEY.length))?.at ?? 0;
    for (const old of all.sort((a, b) => age(a) - age(b)).slice(0, -256)) localStorage.removeItem(old);
  } catch {
    /* storage full or blocked: a restart starts this session over */
  }
}

/**
 * Whether the tab of a link kept from before is left as it is, and the sprite opens in one of its
 * own: a newer app kept it, so the tab may have lost what this version doesn't know; or the sprite
 * came with an animation too new for that tab, which this version may know by now.
 */
const startsOver = (kept: Pick<Saved, "newer" | "by">) =>
  kept.newer === true || (!!kept.by && outdatedExtension(__EXTENSION_VERSION__, kept.by) !== null);

function receivedCounts() {
  if (!received) {
    received = {};
    try {
      const all: unknown = JSON.parse(sessionStorage.getItem(RECEIVED_KEY) ?? "{}");
      if (all && typeof all === "object") {
        for (const [sid, n] of Object.entries(all)) if (Number.isSafeInteger(n)) received[sid] = n as number;
      }
    } catch {
      /* private mode, or damaged */
    }
  }
  return received;
}

function lastReceived(sid: string) {
  return Math.max(receivedCounts()[sid] ?? 0, resumed(sid)?.received ?? 0);
}

function keepReceived(sid: string, n: number) {
  const all = receivedCounts();
  delete all[sid];
  all[sid] = n;
  // A tab sees a few sessions at most; forget the oldest far beyond that.
  for (const old of Object.keys(all).slice(0, -256)) delete all[old];
  try {
    sessionStorage.setItem(RECEIVED_KEY, JSON.stringify(all));
  } catch {
    /* private mode: kept in memory for this page */
  }
  if (saved?.sid === sid) remember();
}

/** A link from Aseprite: `#aseprite=<session id>.<key>`, and for local development `&relay=`. */
function parseLink(hash: URLSearchParams) {
  const m = hash.get("aseprite")?.match(/^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/);
  // Another relay only for local development (a link can't redirect the deployed app).
  return m ? { sid: m[1], key: m[2], relay: (local && hash.get("relay")) || RELAY } : null;
}

function wsUrl(relay: string, sid: string) {
  return `${relay.replace(/^http/, "ws").replace(/\/+$/, "")}/s/${sid}?role=web`;
}

const isSame = (link: ReturnType<typeof parseLink>) =>
  !!saved && link?.sid === saved.sid && link.key === saved.key && link.relay === saved.relay;

/** The link out of the address bar (and history). */
const clearHash = () => history.replaceState(null, "", location.pathname + location.search);

/**
 * The desktop app: every sprite opens in a tab of the one window, so a link can come while the
 * session before it is still at work. Those wait here, in order.
 */
const waiting: URLSearchParams[] = [];
let waitTimer = 0;
/** When this session's link was taken, or its Aseprite last sent something. */
let heard = 0;
/** How long a session that sends nothing keeps the next one waiting for its sprite. */
const SPRITE_WAIT = 15_000;

/** Whether this session can't be left yet: its export is being made or written, or its sprite is on the way. */
function held() {
  const { tabId, status, busy } = useBridge.getState();
  return busy || !!loading ||
    (!!saved && !tabId && (status === "connecting" || status === "connected") && Date.now() - heard < SPRITE_WAIT);
}

function takeWaiting() {
  window.clearTimeout(waitTimer);
  if (!started || !waiting.length) return;
  if (!held()) switchLink(waiting.shift()!);
  if (waiting.length) waitTimer = window.setTimeout(takeWaiting, 200);
}

/** The desktop app: main.mjs handed over a link (it checked it), with `show` when it was asked for in Aseprite. */
function onDesktopLink(hash: URLSearchParams) {
  if (!isSame(parseLink(hash))) {
    const known = waiting.findIndex((h) => h.get("aseprite") === hash.get("aseprite"));
    if (known < 0) waiting.push(hash);
    return takeWaiting();
  }
  const s = useStore.getState();
  const tabId = saved!.tabId;
  if (hash.has("show") && tabId && loading !== saved) {
    if (s.tabs.some((t) => t.id === tabId)) {
      if (s.activeTab !== tabId) s.switchTab(tabId);
    } else if (!useBridge.getState().busy) {
      // Its tab was closed: ask Aseprite for the sprite again.
      saved!.tabId = null;
      return switchLink(hash);
    }
  }
  // A healthy connection stays, and so does the tab it's opening.
  if (loading !== saved && ws?.readyState !== WebSocket.OPEN) switchLink(hash);
}

if (DESKTOP) {
  // From the start, not from startBridge: a second link mustn't replace one that came while the
  // saved tabs were still being restored.
  const take = (url: string) => {
    const hash = new URLSearchParams(new URL(url).hash.slice(1));
    if (!hash.has("aseprite")) return;
    clearHash();
    onDesktopLink(hash);
  };
  window.addEventListener("hashchange", (e) => take(e.newURL));
  take(location.href);
}

/** Pick up a link from the address bar (or one this tab already had). Call once the saved tabs are restored. */
export function startBridge() {
  if (started) return;
  started = true;
  useSaved.subscribe(tellEdited);
  useBridge.subscribe(tellEdited);
  useStore.subscribe((s, prev) => s.tabs !== prev.tabs && tellEdited());
  if (DESKTOP) return void (waiting.length ? takeWaiting() : takeLink(new URLSearchParams()));
  // A browser may hand a new link to a tab that's already open, which only
  // changes the fragment and doesn't reload the page.
  window.addEventListener("hashchange", () => {
    const hash = new URLSearchParams(location.hash.slice(1));
    if (!hash.has("aseprite")) return;
    const link = parseLink(hash);
    const same = isSame(link);
    // Another page could swap the link of a tab it opened: a damaged link
    // leaves a live one alone, and a different one asks first.
    if (saved && (!link || (!same && !window.confirm("Connect this tab to a new Aseprite session? The current link will close.")))) return clearHash();
    // The same link again (Open browser in Aseprite) keeps a healthy connection, or the tab it's opening.
    if (same && (loading === saved || ws?.readyState === WebSocket.OPEN)) return clearHash();
    switchLink(hash);
  });
  takeLink(new URLSearchParams(location.hash.slice(1)));
}

/** Drops the connection; an export still waiting for its answer fails with `why`. */
function disconnect(why: string) {
  const old = ws;
  ws = null;
  old?.close();
  window.clearInterval(pingTimer);
  window.clearTimeout(retryTimer);
  retry = 0;
  pendingExport?.(false, why);
  pendingExport = null;
}

/** Leaves the session this window has for the one in `hash`. */
function switchLink(hash: URLSearchParams) {
  disconnect("A new link from Aseprite took over.");
  // Edits its tab gets from here on aren't followed.
  if (saved && !isSame(parseLink(hash))) {
    saved.written = false;
    remember();
  }
  takeLink(hash);
}

/** The tab holding the sprite, while it's open. */
function spriteTab() {
  const { tabId } = useBridge.getState();
  return useStore.getState().tabs.find((t) => t.id === tabId)?.id;
}

/** How many edits the sprite's tab has had; null without one. */
function editsNow() {
  const tab = spriteTab();
  return tab ? (useSaved.getState().edits[tab] ?? 0) : null;
}

/** What closing the sprite's tab would lose: edits the sprite doesn't have, and layers it can't take that aren't in a project file. */
function atRisk() {
  const tab = spriteTab();
  return {
    edited: !!tab && unwritten(tab),
    layers: !!tab && unsaved(tab) && hasOwnLayers(useStore.getState().tabState(tab)?.layers ?? []),
  };
}

/** What Aseprite was last told is at risk; empty when it has to be told (again). */
let told = "";
/** The edits there were when Aseprite last asked whether to save or discard them. */
let askedAt: number | null = null;

/** Tells Aseprite what closing its window would lose, so it can ask first. */
function tellEdited() {
  const risk = atRisk();
  if (saved?.tabId && saved.tabId === spriteTab() && saved.written !== !risk.edited) {
    saved.written = !risk.edited;
    persist();
  }
  if (useBridge.getState().status !== "connected") return;
  const now = JSON.stringify(risk);
  if (now !== told && send({ t: "edited", ...risk })) told = now;
}

/** Its window in Aseprite was closed, with changes to write into the sprite first. It asks to close once they are. */
async function exportForAseprite(id: string) {
  const tab = spriteTab();
  if (tab && useStore.getState().activeTab !== tab) useStore.getState().switchTab(tab);
  if (!(await exportSprite(id))) send({ t: "unsent", id });
}

/**
 * Its window in Aseprite was closed: the link ends, and the sprite's tab closes, with the whole
 * window when nothing else is open in it. `discard`: the changes there were when Aseprite asked
 * about them go. Anything else that would be lost keeps it all open, and Aseprite asks about that.
 */
async function closeFromAseprite(discard: boolean) {
  const tab = spriteTab();
  const risk = atRisk();
  if ((risk.edited || risk.layers) && !(discard && askedAt === editsNow())) return void send({ t: "kept" });
  send({ t: "closed" });
  disconnect("Its window in Aseprite was closed.");
  saved = null;
  channel = null;
  cels = new Map();
  try {
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* private mode: it wasn't kept */
  }
  useBridge.setState({ active: false, status: "connecting", tabId: null, spriteName: "", error: null, outdated: null });
  if (tab) markSaved(tab); // nothing left to ask about as it closes
  const s = useStore.getState();
  const others = waiting.length > 0 || s.tabs.some((t) => t.id !== tab && s.tabState(t.id)?.image);
  // The desktop app's window lets go of its tabs as it closes (App.tsx).
  if (DESKTOP && !others) return window.close();
  if (tab) {
    s.closeTab(tab);
    await deleteTab(tab); // before the page goes
  }
  // Some browsers only close a tab a page opened: it's left on the start page.
  if (!others) window.close();
}

async function takeLink(hash: URLSearchParams) {
  heard = Date.now();
  let resuming = false;
  if (hash.has("aseprite")) {
    // Out of the address bar before anything else.
    clearHash();
    const link = parseLink(hash);
    if (!link) return useBridge.setState({ active: true, status: "error", error: "That link from Aseprite is damaged. Run the command in Aseprite again." });
    // The same session sent again (Open browser in Aseprite) keeps its tab, and so does
    // one this window has nothing for whose tab the desktop app restored after a restart.
    const kept = saved?.sid === link.sid ? (saved.key === link.key ? saved : null) : resumed(link.sid);
    const tabId = kept && kept !== saved && startsOver(kept) ? null : (kept?.tabId ?? null);
    resuming = !!tabId && kept !== saved;
    if (!tabId) cels = new Map();
    else if (resuming) cels = new Map(kept!.cels);
    saved = { ...link, tabId, spriteName: tabId ? kept!.spriteName : "", cels: [], extension: kept?.extension, fxLayers: kept?.fxLayers, layerMix: kept?.layerMix, n: kept?.n, written: kept?.written, newer: !!tabId && kept!.newer === true };
    if (resuming) useBridge.setState({ outdated: outdatedExtension(saved.extension) });
    persist();
  } else {
    try {
      saved = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "null");
    } catch {
      saved = null;
    }
    if (!saved) return;
    if (startsOver(saved)) Object.assign(saved, { tabId: null, cels: [], newer: false });
    cels = new Map(saved.cels ?? []);
    // The sprite isn't sent again after a reload: remember what came with it.
    if (saved.tabId) useBridge.setState({ outdated: outdatedExtension(saved.extension) });
  }
  if (!saved.relay) {
    return useBridge.setState({ active: true, status: "error", error: "This copy of the app has no relay configured (VITE_RELAY_URL)." });
  }
  // A reloaded tab whose sprite tab was closed starts over. A desktop session's tab that's
  // missing (another window saved the tab list last) opens from its autosave, if it has one.
  const tabs = useStore.getState().tabs;
  if (saved.tabId && !tabs.some((t) => t.id === saved!.tabId)) {
    const mine = saved;
    loading = mine;
    let state = null;
    try {
      state = resuming ? await loadTab(mine.tabId!) : null;
    } finally {
      if (loading === mine) loading = null;
    }
    if (saved !== mine) return; // another link took over meanwhile
    if (state) {
      useStore.getState().addTab(saved.tabId!, state);
      // Kept by autosave, not saved: closing it asks first.
      if (hasWork(state)) markEdited(saved.tabId!);
    }
    else saved.tabId = null;
  }
  // After a reload its edits count from the start again: whether the sprite has them was kept with the link.
  if (saved.tabId && useSaved.getState().written[saved.tabId] === undefined) markWritten(saved.tabId, saved.written ? undefined : -1);
  // A session this window takes up again opens on its own tab.
  if (resuming && saved.tabId && useStore.getState().activeTab !== saved.tabId) useStore.getState().switchTab(saved.tabId);
  useBridge.setState({ active: true, tabId: saved.tabId, spriteName: saved.spriteName });
  connect();
}

function connect() {
  if (!saved) return;
  const key = fromBase64Url(saved.key);
  channel = new Channel(key, FROM_APP, FROM_ASEPRITE, lastReceived(saved.sid));
  useBridge.setState({ status: "connecting" });
  const sock = new WebSocket(wsUrl(saved.relay, saved.sid));
  sock.binaryType = "arraybuffer";
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    useBridge.setState({ status: "waiting", error: null });
    window.clearInterval(pingTimer);
    pingTimer = window.setInterval(() => sock.readyState === WebSocket.OPEN && sock.send("ping"), 30_000);
  };
  sock.onmessage = (e) => {
    if (typeof e.data === "string") return onRelay(e.data);
    onPacket(new Uint8Array(e.data as ArrayBuffer)).catch((err) => fail(err));
  };
  sock.onclose = (e) => {
    if (ws !== sock) return;
    window.clearInterval(pingTimer);
    ws = null;
    if (e.code === 4000) {
      // This session was opened in another tab (or someone took its place):
      // don't fight over it, but don't look connected either.
      useBridge.setState({ status: "error", error: "This link is open in another tab. Reload this tab to take it back." });
      pendingExport?.(false, "The link moved to another tab.");
      pendingExport = null;
      return;
    }
    useBridge.setState({ status: "offline" });
    pendingExport?.(false, "The connection dropped.");
    pendingExport = null;
    // Back off and keep trying while the tab is open.
    retryTimer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
  };
}

function onRelay(text: string) {
  let msg: { t?: string; aseprite?: boolean };
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.t !== "peers") return;
  if (msg.aseprite) {
    if (!counted) count("aseprite");
    counted = true;
    told = "";
    useBridge.setState({ status: "connected" });
    // Ask for the sprite unless this tab has it already, and may export it.
    send({ t: "hello", needSprite: !useBridge.getState().tabId || saved?.newer === true });
  } else {
    useBridge.setState({ status: "waiting" });
    pendingExport?.(false, "Aseprite disconnected.");
    pendingExport = null;
  }
}

function send(header: Record<string, unknown>, blobs: Uint8Array[] = []) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !channel) return false;
  for (const packet of channel.seal(encodeMessage(header, blobs))) ws.send(packet as Uint8Array<ArrayBuffer>);
  return true;
}

function fail(err: unknown) {
  console.warn("Aseprite link:", err);
  useBridge.setState({ error: (err as Error).message || String(err) });
}

async function onPacket(packet: Uint8Array) {
  if (!channel || !saved) return;
  let whole: Uint8Array | null;
  try {
    whole = channel.open(packet);
  } catch {
    // Not sealed with our key (not from our Aseprite), or taken before. Ignore it.
    return;
  }
  heard = Date.now();
  keepReceived(saved.sid, channel.received);
  if (!whole) return;
  const { header, blobs } = decodeMessage(whole);
  if (header.t === "sprite") await receiveSprite(header as unknown as SpriteHeader, blobs);
  // An answer naming another export (one that timed out) is late; older extensions name none.
  else if (header.t === "applied" && (header.id === undefined || header.id === pendingExportId)) {
    pendingExport?.(header.ok === true, typeof header.message === "string" ? header.message : undefined);
    pendingExport = null;
  } else if (header.t === "asking") askedAt = editsNow();
  else if (header.t === "export" && typeof header.id === "string") await exportForAseprite(header.id);
  else if (header.t === "close") await closeFromAseprite(header.discard === true);
}

const NEWER = `This sprite was animated with a newer version of Pixel Shader. ${DESKTOP ? "Update the app" : "Reload this page"} to change it.`;

async function receiveSprite(head: SpriteHeader, blobs: Uint8Array[]) {
  if (!saved) return;
  const s = useStore.getState();
  // Exporting it from here would lose what this version doesn't know.
  if (isNewer(head.project)) {
    saved.newer = true;
    persist();
    s.fail(NEWER);
    return useBridge.setState({ status: "error", error: NEWER });
  }
  let project = head.project;
  // Art sent again while this tab is open: keep the zones as they are here.
  const tabId = useBridge.getState().tabId;
  const live = tabId ? (tabId === s.activeTab ? s : s.tabState(tabId)) : undefined;
  if (live?.image) project = docToProject(live, cels);
  const { doc, cels: fresh, notes } = spriteToDoc({ ...head, project }, blobs);
  cels = fresh;
  saved.newer = false;
  saved.extension = typeof head.extension === "string" ? head.extension : undefined;
  const outdated = outdatedExtension(saved.extension);
  const wasOutdated = useBridge.getState().outdated;
  saved.fxLayers = head.fxLayers === true;
  saved.layerMix = head.layerMix === true;
  saved.n = Number.isSafeInteger(head.n) ? head.n : undefined;
  const st = useStore.getState();
  if (tabId && st.tabs.some((t) => t.id === tabId)) {
    if (st.activeTab !== tabId) st.switchTab(tabId);
  } else if (st.image) st.newTab();
  const wasUnsaved = !!live && unsaved(tabId!), wasUnwritten = !!live && unwritten(tabId!);
  useStore.getState().replaceDoc(doc);
  saved.tabId = useStore.getState().activeTab;
  // As it is in Aseprite: nothing to save, unless edits here weren't written back yet.
  if (!wasUnsaved) markSaved(saved.tabId);
  if (!wasUnwritten) markWritten(saved.tabId);
  saved.spriteName = doc.imageName;
  persist();
  useBridge.setState({ tabId: saved.tabId, spriteName: doc.imageName, status: "connected", error: null, outdated });
  if (outdated && !wasOutdated) {
    useStore.getState().notify(
      `Opened ${doc.imageName}. Your Aseprite extension is too old (${outdated}; the new one is ${__EXTENSION_VERSION__}): it can lose parts of newer animations${DESKTOP ? "" : ". Download the new one and double-click to install over the old one"}`,
      { label: DESKTOP ? "Update" : "Download", run: getExtension },
    );
  } else useStore.getState().notify([`${live ? "Updated" : "Opened"} ${doc.imageName} from Aseprite`, ...notes].join(". "));
  // Restricted mode is explained once per file it opens, not on every update.
  if (doc.art && !live?.art) useArtNotice.setState({ open: true });
}

/** Send the animation of the sprite's tab back into the Aseprite file. */
export const exportToAseprite = async () => void (await exportSprite(crypto.randomUUID()));

/** False if nothing was sent. */
async function exportSprite(id: string): Promise<boolean> {
  const b = useBridge.getState();
  const s = useStore.getState();
  if (b.busy || !b.tabId || s.activeTab !== b.tabId || !s.image) return false;
  if (saved?.newer) {
    s.fail(NEWER);
    return false;
  }
  if (b.status !== "connected") {
    s.fail("Aseprite isn't connected. Keep its Pixel Shader window open, or run the command there again.");
    return false;
  }
  useBridge.setState({ busy: true });
  let timer = 0, sent = false;
  try {
    const at = useSaved.getState().edits[s.activeTab] ?? 0;
    // Aseprite may send another sprite or go while it's being made.
    const n = saved?.n, link = ws, from = cels, taken = channel?.received;
    const { header, blobs } = await aseResult(s, s.labelsVersion, cels, { fxLayers: saved?.fxLayers === true, layerMix: saved?.layerMix === true });
    // Written over a newer sprite, it would undo what changed there.
    const coming = channel?.received !== taken && channel?.receiving;
    if (ws === link && (cels !== from || saved?.newer || coming)) throw new Error("the sprite changed in Aseprite. Export again");
    if (ws !== link || useBridge.getState().status !== "connected") throw new Error("Aseprite disconnected.");
    const done = new Promise<{ ok: boolean; message?: string }>((res) => {
      const mine = (ok: boolean, message?: string) => res({ ok, message });
      pendingExport = mine;
      // A big file can take a while to write in Aseprite. Only this export
      // gives up: a later one may be waiting by then.
      timer = window.setTimeout(() => {
        if (pendingExport === mine) {
          pendingExport = null;
          res({ ok: false, message: "Aseprite didn't answer." });
        }
      }, 180_000);
    });
    pendingExportId = id;
    sent = send({ ...header, id, n }, blobs);
    if (!sent) {
      pendingExport?.(false, "Aseprite isn't connected.");
      pendingExport = null;
    }
    const r = await done;
    if (r.ok) {
      useBridge.setState({ sentAt: Date.now() });
      markWritten(s.activeTab, at);
      count("export", "to-aseprite");
      const added = r.message ?? "Added to the Aseprite file";
      if (hasOwnLayers(s.layers)) {
        useStore.getState().notify(`${added}. The layers you added here aren't in the sprite: save a project to keep them`);
      } else {
        markSaved(s.activeTab, at);
        useStore.getState().notify(added);
      }
    } else useStore.getState().fail(`Not added: ${r.message ?? "something went wrong in Aseprite"}`);
  } catch (err) {
    useStore.getState().fail(`Couldn't export: ${(err as Error).message}`);
  } finally {
    window.clearTimeout(timer);
    useBridge.setState({ busy: false });
  }
  return sent;
}
