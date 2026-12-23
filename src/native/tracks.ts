import { CLIPPABLE, CLIP_BASES, clipBase, getBehaviour, isClipped, param } from "../engine/behaviours";
import { SAME_KEY, setKey, sortKeys, trackValue, zoneTracks } from "../engine/keys";
import { frameCount, type Ease, type Key, type Zone } from "../engine/types";
import { releaseOrphans } from "../store";
import { formatValue } from "../zoneUI";
import { change, commit, zoneOf, type Session } from "./session";

/** Settings that change over the loop: keys on the selected zone's settings, by frame. */

const timeOf = (s: Session, f: number) => f / frameCount(s.doc.settings);
const trackOf = (z: Zone, key: string): Key[] => z.keys?.[key] ?? [];
const sameTime = (a: number, b: number) => Math.abs(a - b) < SAME_KEY;

/** The selected zone's keyed settings, as rows of keys. */
export function tracks(s: Session) {
  const zone = zoneOf(s, s.zone);
  if (!zone) return [];
  const def = getBehaviour(zone.behaviour), n = frameCount(s.doc.settings);
  return Object.entries(zoneTracks(zone)).map(([id, keys]) => {
    const p = def.params.find((q) => q.id === id)!;
    return {
      id, label: p.label,
      keys: keys.map((k) => ({ frame: Math.min(n - 1, Math.round(k.t * n)), text: formatValue(p, k.v, s.doc.settings.loopSeconds), ease: (k.ease ?? "smooth") as string })),
    };
  });
}

/** The key nearest to a frame: keys keep their exact time when the loop gets another length. */
const keyNear = (s: Session, keys: Key[], f: number) => {
  const n = frameCount(s.doc.settings);
  return keys.find((k) => Math.min(n - 1, Math.round(k.t * n)) === f);
};

/** A key at frame `f` with the setting as it is there, or the one there taken away. */
export function toggleKey(s: Session, id: number, key: string, f: number) {
  const zone = zoneOf(s, id);
  if (!zone) return;
  const keys = trackOf(zone, key), at = keyNear(s, keys, f), t = timeOf(s, f);
  commit(s);
  const left = at ? keys.filter((k) => k !== at) : keys.length
    ? setKey(keys, t, trackValue(keys, t))
    : [{ t, v: param(zone.params, getBehaviour(zone.behaviour), key) }];
  // Taking the last key away leaves the setting where it was.
  change(s, id, (z) => ({ ...z, keys: { ...z.keys, [key]: left }, params: left.length ? z.params : { ...z.params, [key]: keys[0].v } }));
}

/** Sets a keyed setting at frame `f`: a key there, new or changed. */
export function putKey(s: Session, id: number, key: string, f: number, value: number, tag: string) {
  const zone = zoneOf(s, id);
  if (!zone) return;
  const keys = trackOf(zone, key), at = keyNear(s, keys, f);
  commit(s, tag);
  change(s, id, (z) => ({ ...z, keys: { ...z.keys, [key]: setKey(keys, at ? at.t : timeOf(s, f), value) } }));
}

export function moveKey(s: Session, id: number, key: string, from: number, to: number) {
  const zone = zoneOf(s, id);
  if (!zone || from === to) return;
  const keys = trackOf(zone, key), at = keyNear(s, keys, from), t = timeOf(s, to);
  if (!at) return;
  commit(s, `move:${id}:${key}`);
  // Onto another key: it takes that one's place.
  const over = keyNear(s, keys, to);
  change(s, id, (z) => ({ ...z, keys: { ...z.keys, [key]: sortKeys(keys.filter((k) => k !== over && !(k !== at && sameTime(k.t, t))).map((k) => (k === at ? { ...k, t } : k))) } }));
}

/** How the setting leaves the key at frame `f` toward the next one. */
export function easeKey(s: Session, id: number, key: string, f: number, ease: Ease) {
  const zone = zoneOf(s, id);
  if (!zone) return;
  const keys = trackOf(zone, key), at = keyNear(s, keys, f);
  commit(s);
  change(s, id, (z) => ({ ...z, keys: { ...z.keys, [key]: keys.map((k) => (k === at ? { ...k, ease: ease === "smooth" ? undefined : ease } : k)) } }));
}

// ---- clipping an effect to the zone below ----------------------------------------------

/** What an effect could be clipped to, and whether it is. Null: nothing. */
export function clipTo(s: Session, id: number) {
  const { zones } = s.doc;
  const i = zones.findIndex((z) => z.id === id);
  if (i < 0 || !CLIPPABLE.has(zones[i].behaviour)) return null;
  let j = i - 1;
  while (j >= 0 && isClipped(zones[j])) j--;
  if (j < 0 || !CLIP_BASES.has(zones[j].behaviour)) return null;
  return { name: zones[j].name, on: !!clipBase(zones, i) };
}

export function setClipTo(s: Session, id: number, on: boolean) {
  const zone = zoneOf(s, id);
  if (!zone || !clipTo(s, id)) return;
  commit(s);
  change(s, id, (z) => ({
    ...z,
    params: {
      ...z.params, clip: on ? 1 : 0,
      // Clipped, Shine has no outline to run around.
      ...(on && z.behaviour === "shine" && param(z.params, getBehaviour("shine"), "mode") === 1 ? { mode: 0 } : {}),
    },
  }));
  s.doc = { ...s.doc, zones: releaseOrphans(s.doc.zones) };
}
