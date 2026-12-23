import { getBehaviour, type ParamDef } from "./behaviours";
import type { Ease, Key, Zone } from "./types";
import { plugSettings, plugged } from "./sockets";

/**
 * Keyframes: any number setting of a zone can change over the loop.
 *
 * A setting with keys has a track: values at points of the loop (0..1, the
 * same phase the renderer gets), eased from one to the next. The track is a
 * ring: after the last key it eases back into the first, so the value at the
 * end of the loop is the value at its start and the loop stays seamless
 * whatever the keys are.
 *
 * Each key's ease shapes the way out of it, toward the next key:
 * - smooth: eases out and in (the default, calm)
 * - linear: constant rate
 * - in: starts slow, arrives fast
 * - out: starts fast, settles
 * - hold: stays until the next key, then jumps
 *
 * Positions (the Relight lamp) are two settings keyed together; the canvas
 * shows them as a path with a point per key.
 */

export const EASES: { id: Ease; label: string }[] = [
  { id: "smooth", label: "Smooth" },
  { id: "linear", label: "Linear" },
  { id: "in", label: "In" },
  { id: "out", label: "Out" },
  { id: "hold", label: "Hold" },
];

export function ease(e: Ease | undefined, u: number) {
  switch (e) {
    case "linear":
      return u;
    case "in":
      return u * u * u;
    case "out":
      return 1 - (1 - u) ** 3;
    case "hold":
      return 0;
    default:
      return u * u * (3 - 2 * u);
  }
}

/** Loop time into [0, 1). */
export const wrap01 = (t: number) => t - Math.floor(t);

/** Keys sorted by time, one per time. */
export function sortKeys(keys: Key[]) {
  return [...keys].sort((a, b) => a.t - b.t);
}

/** The track's value at loop time `t` (any real: it wraps). Keys must be sorted. */
export function trackValue(keys: Key[], t: number): number {
  const n = keys.length;
  if (n === 0) return 0;
  if (n === 1) return keys[0].v;
  const u = wrap01(t);
  // The key at or before u; before the first key, the last one (from the previous lap).
  let i = n - 1;
  for (let k = 0; k < n; k++) {
    if (keys[k].t <= u) i = k;
    else break;
  }
  const a = keys[i], b = keys[(i + 1) % n];
  let span = b.t - a.t;
  let into = u - a.t;
  if (span <= 0) span += 1;
  if (into < 0) into += 1;
  const f = ease(a.ease, Math.min(1, into / span));
  return a.v + (b.v - a.v) * f;
}

/** Settings that can be keyed: sliders and angles that don't re-split the zone or set a pace. */
export function keyable(p: ParamDef) {
  return (p.kind === undefined || p.kind === "slider" || p.kind === "angle") && !p.structural && p.format !== "cycles";
}

/** The zone's keyed settings. An empty track plays the slider value. */
export function zoneTracks(z: Zone): Record<string, Key[]> {
  const def = getBehaviour(z.behaviour);
  const out: Record<string, Key[]> = {};
  for (const p of def.params) {
    // A node plugged into the setting plays instead of its keys.
    if (z.graph?.plugs[p.id] && plugged(z, p.id)) continue;
    const keys = z.keys?.[p.id];
    if (keys && keys.length && keyable(p)) out[p.id] = keys;
  }
  return out;
}

export function isKeyed(z: Zone, id: string) {
  return !!zoneTracks(z)[id];
}

/** Every key time used by the zone, sorted, for stepping between keys. */
export function keyTimes(z: Zone) {
  const set = new Set<number>();
  for (const keys of Object.values(zoneTracks(z))) for (const k of keys) set.add(k.t);
  return [...set].sort((a, b) => a - b);
}

/**
 * The zone as it is at loop time `ph`: keyed settings take their track's
 * value. The same object comes back when nothing is keyed.
 */
export function zoneAt(z: Zone, ph: number): Zone {
  const tracks = zoneTracks(z);
  const ids = Object.keys(tracks);
  const wired = plugSettings(z, ph, z.params);
  if (!ids.length && !wired) return z;
  const params = wired ?? { ...z.params };
  for (const id of ids) params[id] = trackValue(tracks[id], ph);
  return { ...z, params };
}

/** Two key times count as the same frame within this. */
export const SAME_KEY = 1e-6;

/** The track with `v` set at time `t`: the key there changed, or a new one. */
export function setKey(keys: Key[], t: number, v: number, e?: Ease): Key[] {
  const at = keys.find((k) => Math.abs(k.t - t) < SAME_KEY);
  if (at) return sortKeys(keys.map((k) => (k === at ? { ...k, v, ...(e ? { ease: e } : {}) } : k)));
  return sortKeys([...keys, { t, v, ...(e ? { ease: e } : {}) }]);
}
