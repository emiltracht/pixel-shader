// Updates the AppImage in place (main.mjs), in plain Node so test.mjs can run it.
import { chmodSync, closeSync, copyFileSync, fsyncSync, openSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Where an update is copied to before it's renamed over `appImage`. */
export const stagedFor = (appImage) => join(dirname(appImage), `.${basename(appImage)}.update`);

/**
 * Puts `download` where `appImage` is: copied next to it in full first, then renamed over it,
 * which is atomic on one filesystem. If anything fails, the installed AppImage is as it was.
 * Once it's in, the download is removed.
 */
export function replaceAppImage(appImage, download) {
  const staged = stagedFor(appImage);
  try {
    copyFileSync(download, staged);
    chmodSync(staged, 0o755);
    // On disk before the rename, so a power cut right after can't leave a half-written app.
    const fd = openSync(staged, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(staged, appImage);
  } catch (err) {
    try {
      rmSync(staged, { force: true });
    } catch {} // the error to report is the one that stopped the update
    throw err;
  }
  try {
    rmSync(download, { force: true });
  } catch {} // installed already; a download left behind only takes space
}
