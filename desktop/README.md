# Pixel Shader desktop app

The web app in an Electron window, with the Aseprite relay built in, so
everything works offline, including *Pixel Shader in Browser or App* in
Aseprite. It's an addition to the website, not a replacement.

```sh
cd desktop
npm ci
npm run start   # builds the app into web/, then opens it
npm test        # the relay, and the extension's link.lua in a fake Aseprite (fengari)
npm run e2e     # the real app, with this script playing Aseprite (no display: xvfb-run -a npm run e2e)
npm run dist    # installers into dist/: dmg on macOS, universal; nsis on Windows; AppImage on Linux (unsigned)
```

`npm run dist` needs the website's relay (`VITE_RELAY_URL=https://…` in the
root `.env` or the environment) and stops without one: the extension a
release offers for download falls back to the website when the app isn't
running. `npm run start` works without it.

This folder is its own package so the root `npm ci`, the website build and
the root `npm test` never download Electron. It uses the root's
`node_modules` (Vite, esbuild, jszip) for building and testing, so run
`npm ci` at the root first.

## How it fits together

- `build.mjs` builds the web app into `web/` with `VITE_RELAY_URL` set to
  the relay inside the app and no visit counting. The extension it offers
  for download is built with the normal settings (`.env`), so it still opens
  the website when the desktop app isn't running.
- `main.mjs` serves `web/` from `app://pixel-shader/` (a real origin, so
  workers and storage behave as on the website), keeps pages on it, opens
  websites in the browser, and allows only the clipboard and fullscreen.
  There's one editor window: each sprite sent from Aseprite opens in a new
  tab of it, and the window follows the latest session (*Show app* in Aseprite
  brings an earlier one that's still open back to its tab). On Windows and Linux there
  is no menu, so Alt, Alt+W and Ctrl+W reach the editor, and Ctrl+Shift+V
  pastes as a layer (Chromium would paste text only). macOS gets a full menu
  bar (File, Edit, Zone, View, Playback, Window, Help), built from what the
  focused editor sends (`src/menu.ts`: what applies now, and its own key
  bindings; ⌘⇧V pastes as a layer), and windows without a title bar: the
  traffic lights sit in the editor's header.
- Closing a window closes its art, as in any art app: each tab with unsaved
  edits asks *Save*, *Cancel* or *Don't Save* (`src/closing.ts`; on a tab
  from Aseprite, *Export to Aseprite*), then autosave lets go of its tabs, so
  the next launch starts on the start screen. After a crash or a restart into an
  update, autosave brings the tabs back, and they count as unsaved.
- Closing the extension's window in Aseprite closes the sprite's tab here, and
  the window when no other art is open in it. The app tells the extension what
  that would lose (`edited`), so the question comes up in Aseprite, which then
  sends `export`, `close` or neither. The app has the last word: `closed`, or
  `kept` when there are changes the person wasn't asked about.
- `preload.cjs` gives the editor `window.pixelShaderDesktop`: the update
  button (in the header and on the start screen), and the autosave each
  window saves before *Restart to update* installs, again while edits come
  in meanwhile (it doesn't install if one can't save, doesn't answer within
  10 s, or edits keep coming).
- `relay.mjs` is the relay of `relay/` on `127.0.0.1:47321`, with the same
  protocol. Websites can't join (any `http(s)` Origin is refused); only the
  app joins as the browser side.

## The link with Aseprite

While the app runs, it keeps a random 32-byte token in a file only your
user can read: `Pixel Shader/aseprite-link` in `~/Library/Application
Support` on macOS, `%APPDATA%` on Windows, `${XDG_CONFIG_HOME:-~/.config}`
on Linux. It writes the file once its relay listens and deletes it on quit.

Each time it starts, the packaged app also writes where it is to
`Pixel Shader/aseprite-app` (the `.app` on macOS, the AppImage or `.exe`
elsewhere), so the extension can start it.

*Edit › FX › Pixel Shader Settings* picks *Automatic* (the default),
*Pixel Shader app* or *Browser*. *Automatic* uses the app while it runs (its
token file is there) and the website otherwise; a token a crash left behind
only means the connection is refused, and it falls back to the website.
*Browser* never touches the app's port. With *Pixel Shader app*, the
extension connects to the app's relay; when the port refuses, it starts the
app from `aseprite-app` once and keeps retrying, and if the app never ran
here, it offers the download or the browser. Once connected, it sends
`{"t":"open","sealed":"<packet>"}` on its own session's socket: the message
`{"t":"open","link":"<session id>.<key>","show":true}`, sealed with the
token the way all its messages are sealed (`wire.lua`). The app takes a link
only when it opens with the token, so no other program can push a session
into it, and nothing that answers on the port in the app's place can read
the session key. The app then connects to that session as if the link had
been opened in a browser, and the extension's button reads *Show app*, which
starts the app again if it was quit.

The app keeps which tab belongs to each session (by session id, never its
key) in the editor's storage, so when Aseprite reconnects after the app
restarts, the session takes up its restored tab, unexported work included,
instead of opening Aseprite's copy in a new one.

The relay on the internet still only ever sees sealed messages, and in the
desktop app no message leaves the computer at all.

## The extension in Aseprite

The app ships the newest extension (`build.mjs` puts its files in
`web/extension.json`) and writes it over an older copy in Aseprite's folder
(`extension.mjs`). It asks the first time it finds one; after that it's the
switch in *Settings › Editor*. The answer is in `aseprite-extension.json` in
the app's data folder.

- It only replaces the published extension, in a plain folder, when it's older.
  It never installs one that isn't there or was removed, never goes back a
  version, and leaves links, copies from the repository and other builds alone.
- Each file is written in full next to the old one and renamed over it,
  `package.json` (the version) last, so one that stops partway is done again at
  the next launch. `__pref.lua` (the person's settings) isn't touched. Lua files
  of a copy from before 0.9.9 stay: an Aseprite that's running may still read them.
- Aseprite uses the new one from its next start.
- *Install in Aseprite* (or *Update*, when a sprite comes from one that's too
  old) opens the `.aseprite-extension` file in Aseprite when there's none to
  replace, or it can't be written.

Only a packaged app does this: `npm run start` leaves your Aseprite alone.

## Updates

A packaged build checks
[this repo's releases](https://github.com/emiltracht/pixel-shader/releases)
at launch and every 4 hours. That's the only request the app makes off the
computer: it's in `main.mjs`, never in the editor, and offline it fails
quietly (one warning on the console). On Windows and Linux (AppImage) the
update downloads in the background, installs on quit, and the header offers
*Restart to update* (or *Download update*, if installing fails or the
download was deleted since: that version then stays on *Download update*, and
isn't installed on quit). macOS needs a
signed app for that (and a `zip` target next to the `dmg`), so there the
header offers *Download update*, which opens the release page. Since that
means downloading the app again, the Mac app
offers a patch release only once the running build is a week old, and a new
minor or major version right away (`updates.mjs`; the build's date is in
`web/build.json`). The AppImage's name has no version, so an update replaces
that file and shortcuts to it keep working. The new AppImage is written in
full next to the old one and then renamed over it, so an update that fails
(a full disk, say) leaves the installed app as it was.

## Releasing

`.github/workflows/desktop-release.yml` releases every night at 03:00 UTC
when something that goes into the app changed since the last release (docs,
tests, dev tooling, stats and the relay worker don't count), and whenever it's run by hand
(Actions › Desktop release › Run workflow, or `gh workflow run
desktop-release.yml`), which releases whatever is new on `main`.

- The version is the next patch after the last release, or
  `desktop/package.json`'s when that's ahead: bump it there (and commit) for
  a minor or major version, which the Mac app offers right away. Nightly
  versions aren't committed; the build sets them.
- The release notes list the pull requests since the last release that
  changed the app, by title.
- It builds on macOS, Windows and Linux, starts each packaged app once
  (`npm run smoke`: its relay has to answer; the Mac is an Intel one, so of the
  Apple silicon half only the signature is checked), uploads them into a draft
  release `v<version>`, and publishes it once all three are in (the app never
  sees half a release). Publishing tags the commit it was built from, which the
  next run compares with. A version that's already published stops it; a draft
  a failed run left is uploaded to again, and each upload checks first that the
  release is still a draft. The jobs that run `npm ci` can't write releases: one
  without checkout or npm uploads what they built.

The packaged app has Electron's fuses set (`electronFuses` in
`package.json`): it can't run as plain Node, takes no `NODE_OPTIONS` or
`--inspect`, loads only its own `app.asar`, and on macOS and Windows refuses
an `app.asar` that was changed after the build. The macOS app is signed
ad hoc (no Apple Developer ID yet), and `after-pack.cjs` drops the camera,
microphone and Bluetooth prompts Electron's Info.plist carries.

The Actions variable `VITE_RELAY_URL` has to be the website's relay.
`VITE_APP_URL` stays unset, so the extension opens the public site.

Versions up to 0.2.9 were released in
[pixel-shader-desktop](https://github.com/emiltracht/pixel-shader-desktop) and
look for updates there. 0.3.0 is in both, so they find it and look here from
then on; that repo has to stay up, with 0.3.0 as its last release.
