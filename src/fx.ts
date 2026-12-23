/**
 * Where effect zones are painted. Every effect zone has a mask of its own
 * (the zone's id where it's painted, 0 elsewhere), so effects overlap: rain
 * painted over fireflies leaves the fireflies alone. Moving zones still
 * share one map (`labels`), since a pixel can only move one way.
 *
 * Saved files keep the old shape: a few one-owner maps, as few as the
 * overlaps allow. The first goes where the single map used to be, so a
 * project without overlapping effects is saved exactly as before.
 */
export type FxMaps = Record<number, Uint8Array>;

export const cloneFx = (fx: FxMaps): FxMaps =>
  Object.fromEntries(Object.entries(fx).map(([id, m]) => [id, m.slice()]));

/** A zone's mask, made when it's painted for the first time. */
export function fxPlane(fx: FxMaps, id: number, n: number): Uint8Array {
  return (fx[id] ??= new Uint8Array(n));
}

const none = new Map<number, Uint8Array>();
/** A zone's mask to read: empty when it was never painted. */
export function fxOf(fx: FxMaps, id: number, n: number): Uint8Array {
  if (fx[id]) return fx[id];
  if (!none.has(n)) none.set(n, new Uint8Array(n));
  return none.get(n)!;
}

/** One-owner maps (as saved) to a mask per zone. */
export function splitFx(maps: Uint8Array[], n: number): FxMaps {
  const fx: FxMaps = {};
  for (const m of maps) {
    if (m.length !== n) continue;
    for (let i = 0; i < n; i++) if (m[i]) fxPlane(fx, m[i], n)[i] = m[i];
  }
  return fx;
}

/** Masks to one-owner maps for saving: each zone goes in the first map it fits. Always at least one map. */
export function packFx(fx: FxMaps, n: number): Uint8Array[] {
  const maps = [new Uint8Array(n)];
  for (const [key, plane] of Object.entries(fx)) {
    const id = Number(key);
    let map = maps.find((m) => {
      for (let i = 0; i < n; i++) if (plane[i] && m[i]) return false;
      return true;
    });
    if (!map) maps.push((map = new Uint8Array(n)));
    for (let i = 0; i < n; i++) if (plane[i]) map[i] = id;
  }
  return maps;
}
