// When the Mac app offers an update. It can't install one itself (it isn't signed), so each update
// means downloading the app again: a nightly patch waits until the running build is a week old, a
// new minor or major version is offered right away.

/** How old the running build gets before the Mac app offers a patch release. */
export const PATCH_WAIT = 7 * 24 * 60 * 60 * 1000;

/**
 * `current` and `next` are versions ("0.2.7"), `builtAt` when the running build was made (ms;
 * unknown in a dev build: offered right away).
 */
export function offerOnMac(current, next, builtAt, now = Date.now()) {
  const minor = (v) => String(v).split(".").slice(0, 2).join(".");
  if (minor(current) !== minor(next)) return true;
  return !(builtAt > 0) || now - builtAt >= PATCH_WAIT;
}
