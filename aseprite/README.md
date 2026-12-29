# Pixel Shader for Aseprite

Install `pixel-shader.aseprite-extension` (download it from the app's start
screen; in Aseprite: *Edit › Preferences › Extensions › Add Extension*).
It adds two ways to animate a sprite, both under *Edit › FX*. They save the
same animation, so what you made in one opens in the other.

**Pixel Shader** is a window inside Aseprite. It works offline and never
sends or opens anything.

1. Pick a layer in the list and click **Add** to choose an animation or a
   preset.
2. Paint where it goes, right on the preview while it plays. Something
   selected in Aseprite already? Then **Add** reads **Selection** and takes
   that instead.
3. Set it in the panel on the right, and click **Write to Sprite**.

The tools, with the web app's shortcuts:

| Tool | Key | |
| --- | --- | --- |
| Select | V | Click a zone in the picture, on any layer. Click beside the art, or press Escape, to select nothing and just watch. Cmd or Ctrl-click picks a layer. |
| Brush, eraser | B, E | `[` and `]` or Ctrl and the wheel change the size. The right button or Alt erases with any of these tools. |
| Magic wand | W | An object or a colour. Rest the pointer to see what it would pick. |
| Rectangle, lasso | M, Q | |
| Mark | K | The pieces a zone splits into, or the tree, ground or ledges it uses. |
| Eyedropper | I | The zone's colour, from the art. |
| Move the picture | H | Or hold Space, or drag with the middle button. The wheel zooms, F fits. |

- **Layers.** The list has every layer and group with its zones. The eye hides
  one in the preview only, the icon at the right of a group animates the
  group as one layer, and a dot marks layers that move.
- **Keyframes.** The diamond beside a setting sets a key at the frame shown.
  Its keys then have a lane under the preview: drag them, click one to choose how
  it leaves, and press Delete to take it away.
- **Looking.** S plays the selected zone alone, `\` held shows your art as it was, O shows the
  zones and P how one is split. Enter or a tap of Space plays and pauses, `,` and `.` step.

**Pixel Shader in Browser or App** opens the same sprite on the website or in the desktop app, which also have nodes:

1. The command opens the app
   with the sprite and all its layers: the desktop app when it's running,
   otherwise your browser. A small Pixel Shader
   window stays open in Aseprite while you work.
2. Animate, then click **Export to Aseprite**.
3. Close the small window when you're done: the sprite closes in the app too,
   with the app's window (or browser tab) when nothing else is open in it. If
   the sprite doesn't have your latest changes yet, Aseprite asks first: *Save
   to Sprite*, *Discard Changes* or *Cancel*. Layers you added in the app can't
   go into the sprite: save a project there to keep them. (Some browsers don't let a page
   close its own tab; it's left on the start page.)

The file then holds:

- **Source**: your layers and groups, untouched. They're set to
  continuous and hold their picture across every frame of the loop. A
  Background layer stays where it is (Aseprite keeps it out of groups).
- Each **animated layer** plays on a new layer right above it, named
  `<name> [ANIM]`, in the same group, and the original is hidden underneath (a group animated as one
  plays right above the group). Nothing that doesn't move is copied, so
  stacking, groups and blend modes stay as you drew them, and you keep
  editing your art where it is. A layer's effects (shine, glow, light,
  particles, rain, palette cycle…) go on a `<name> FX [ANIM]` layer above that,
  holding only the pixels they change: hide it or lower its opacity to
  tone them down without touching the art. On a layer with a blend mode
  other than Normal they stay in the layer.

The whole export is one undo step. The frame count and timing follow the
loop; later frames are only removed if they hold nothing but copies of
frame 1 (otherwise they stay and a "Pixel Shader loop" tag marks the loop).

**Reopening.** All zones and settings are saved on the Source group.
The window inside Aseprite picks them up when it opens; the app's command
offers *Continue editing* (or *Start over*). The next export replaces the animated layers, and a layer you stopped animating
shows again. The app always reads your own layers, never the animated
ones: edit the art there. Layers keep their identity through renames and
reordering. A layer you moved (same pixels, new place, or a resized
canvas) takes its zones along; an edited one keeps them in place; new
layers start empty. *Send art again* in the Aseprite window updates the
open tab after you edit the art. If an animated layer was painted on by hand since the
last export, you're asked before it's replaced (or tick *Keep the previous
animation*, which keeps them hidden as "(previous)").

**Files from older versions.** Before extension 0.5.0, Source was hidden and
an Anim group on top held a copy of every layer. Those files still open with
their animation, and the next export rewrites them in the layout above. If
you painted on those copies, the extension notices when you run the command
and offers to copy the changes into your own layers first, since that's
where the app reads the art.

**Files from newer versions.** An animation made with a newer version of Pixel
Shader can have modes this one doesn't know, and writing it would lose them.
The window doesn't open such a sprite: update the extension, or use the
browser. The app doesn't take it either until it's updated or reloaded.

**Animating part of the sprite in the app.** Select pixels in Aseprite (marquee,
lasso, magic wand…) before running the command, and only those pixels
animate: everything outside the selection stays exactly as drawn in every
frame, in the preview and in the export. A dashed line on the canvas shows
the selection and **Selection only** next to the timing turns it off.
It's saved with the animation, so reopening without a selection keeps it;
a new selection replaces it. *Send art again* sends the current selection.

**Privacy.** The window inside Aseprite uses no network. For the app, Aseprite and the browser meet at a small relay
([`relay/`](../relay/), a Cloudflare Worker). Everything is end-to-end encrypted with
ChaCha20-Poly1305 under a key made fresh for each session; the key only
travels inside the address fragment the extension opens on your machine
(browsers never send fragments to servers, and the app removes it from the
address bar at once). The relay forwards bytes it can't read and stores
nothing. Tampered or replayed messages are rejected. The built app's
content security policy only lets it connect to itself, the relay and the
usage stats, which take short labels and never art (`stats/`).
Aseprite's socket library has no TLS, so its side uses plain `ws://`; the
encryption is what protects the art. With the desktop app, the relay runs
inside the app and nothing leaves your computer.

**Limits.** RGB and indexed sprites (grayscale isn't supported yet);
frame 1 of the Source layers is animated; tilemap and reference layers stay
in Source but can't be animated.

**Setup** (once, for whoever hosts the app): deploy `relay/` (see
[`relay/README.md`](../relay/README.md)) and set `VITE_RELAY_URL` to its address in the app's
environment. The build bakes the app and relay addresses into the
extension it offers for download; the copy in `aseprite/pixel-shader/`
uses the local ones in its `config.lua`. *Edit › FX › Pixel Shader
Settings* only picks the desktop app, the browser, or the app while it's
running: no other address, so nobody can be talked into sending their art
somewhere else.
