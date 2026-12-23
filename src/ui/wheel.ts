/**
 * A mouse wheel rather than a trackpad: a wheel moves in notches (wheelDelta in steps of 120),
 * where a trackpad reports its own small deltas (and wheelDelta is then -3 × deltaY). A Mac's
 * mouse reports accelerated, uneven deltaY, so deltaY alone can't tell them apart.
 */
export function isMouseWheel(e: WheelEvent) {
  const wd = wheelDelta(e);
  return e.deltaMode !== 0 || (!!wd && Math.abs(wd) % 120 === 0 && wd !== -3 * e.deltaY && !e.deltaX);
}

const wheelDelta = (e: WheelEvent) => (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;

/**
 * How many zoom steps a mouse wheel moved (in, positive), from its notches: the same on every
 * system, where deltaY on a Mac is a fraction of Windows' for the same notch. Null when it
 * doesn't report notches (then zoom by deltaY).
 */
export function wheelNotches(e: WheelEvent) {
  const wd = wheelDelta(e);
  return e.deltaMode === 0 && wd && wd % 120 === 0 ? wd / 120 : null;
}
