import type { ReactNode } from "react";
import { EFFECTS, getBehaviour } from "../engine/behaviours";
import { PRESETS } from "../presets";
import { ModeIcon } from "../ui/ModeIcon";
import { Kbd } from "../ui/primitives";
import { Keys } from "../ui/keys";
import type { ActionId } from "../shortcuts";
import { CellGrid } from "../ui/grid";
import { ChevronIcon } from "../ui/icons";
import logo from "../assets/logo.png";
import { LegalLinks } from "./LegalLinks";
import { useShortcutList } from "./Overlays";
import { Starfield } from "./Starfield";
import { KindTag } from "./ZonesPanel";
import { GROUPS } from "../zoneUI";
import { count } from "../stats";

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl";

/** In-page jump without touching the URL hash (the Aseprite bridge reads it on load). */
export function jump(id: string) {
  return (e: { preventDefault: () => void }) => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
}

const SECTIONS = [
  ["start", "Bring your art"],
  ["zones", "Paint zones"],
  ["behaviours", "Behaviours"],
  ["tuning", "Tuning a zone"],
  ["stacking", "Zones over zones"],
  ["loop", "The loop"],
  ["layers", "Layers & groups"],
  ["export", "Export"],
  ["aseprite", "Aseprite"],
  ["tips", "Tips"],
  ["keys", "Shortcuts"],
] as const;

/** Where the guide lives. The landing page opens it in place (see Welcome); guide.html serves direct visits. */
export const GUIDE_PATH = "/guide.html";

/** Link handler that opens the guide in place: the landing page swaps to it on the popstate. */
export function openGuide(e: { preventDefault: () => void }) {
  e.preventDefault();
  history.pushState(history.state, "", GUIDE_PATH);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** guide.html: the guide on its own page, over the landing page's starfield. */
export function GuidePage() {
  return (
    <div className="relative h-full overflow-hidden bg-void">
      <Starfield className="pointer-events-none absolute inset-0" />
      <div id="top" className="relative h-full overflow-auto">
        <GuideHeader />
        <Guide />
        <footer data-quiet className="flex justify-center px-8 pt-4 pb-6">
          <LegalLinks dim className="justify-center" />
        </footer>
      </div>
    </div>
  );
}

/** Logo and the way back. With `onHome`, going back stays on the page (no reload). */
export function GuideHeader({ onHome }: { onHome?: () => void }) {
  const home = onHome
    ? (e: { preventDefault: () => void }) => {
        e.preventDefault();
        onHome();
      }
    : undefined;
  return (
    <header className="mx-auto flex w-full max-w-[920px] items-center justify-between gap-4 px-4 pt-8 sm:px-8">
      <a href="/" onClick={home} aria-label="Pixel Shader home">
        <img src={logo} alt="Pixel Shader" className="pixelated" style={{ width: "auto", height: 20 }} />
      </a>
      <a href="/" onClick={home} className="text-small text-muted transition-colors hover:text-fg">
        ← Open the app
      </a>
    </header>
  );
}

/** The long-form guide. */
export function Guide() {
  const shortcuts = useShortcutList();
  return (
    <main id="guide" data-quiet className="relative mx-auto w-full max-w-[920px] bg-void px-4 pt-16 pb-24 sm:border-x sm:border-edge sm:px-8">
      <div className="text-mini font-medium tracking-[2px] text-accent uppercase">Guide</div>
      <h1 className="mt-2 text-[24px] leading-tight font-semibold text-fg">
        From still image to living loop
      </h1>
      <p className="mt-3 max-w-[560px] text-base leading-relaxed text-soft">
        Everything Pixel Shader does, in the order you'll need it. It all runs in your browser: your art is never
        uploaded, and open tabs are kept on this device for next time.
      </p>

      {/* Phones: the chapters fold up above the guide instead of standing beside it. */}
      <details className="group mt-8 border border-edge bg-void/80 md:hidden">
        <summary className="flex h-11 items-center justify-between px-4 text-small text-soft">
          Contents
          <span className="text-muted transition-transform group-open:rotate-180"><ChevronIcon size={14} /></span>
        </summary>
        <ol className="space-y-1 border-t border-edge px-4 py-3 text-small">
          {SECTIONS.map(([id, title], i) => (
            <li key={id}>
              <a href={`#${id}`} onClick={jump(id)} className="flex min-h-8 items-center gap-2 text-muted hover:text-fg">
                <span className="w-5 font-mono text-faint">{String(i + 1).padStart(2, "0")}</span>
                {title}
              </a>
            </li>
          ))}
        </ol>
      </details>

      <div className="mt-12 grid gap-12 md:grid-cols-[160px_1fr]">
        <nav className="hidden md:block">
          <ol className="sticky top-8 space-y-1.5 text-small">
            {SECTIONS.map(([id, title], i) => (
              <li key={id}>
                <a href={`#${id}`} onClick={jump(id)} className="flex gap-2 text-muted transition-colors hover:text-fg">
                  <span className="w-5 font-mono text-faint">{String(i + 1).padStart(2, "0")}</span>
                  {title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="min-w-0 space-y-16">
          <Part id="start" n={1} title="Bring your art">
            <P>
              Drop a file anywhere on the window, click the drop field, or paste with <Kbd>{mod}</Kbd>
              <Kbd>V</Kbd>. PNG, GIF and WEBP work as they are. Aseprite files (<Code>.ase</Code>,{" "}
              <Code>.aseprite</Code>) keep their layers and groups, so you can animate each one on its own.
            </P>
            <P>
              Exported at 4× or 8× for a post? Pixel Shader notices upscaled art and scales it back to its real pixels
              before you start, and offers that scale again when you export.
            </P>
            <P>
              Each file opens in its own tab (<Kbd>Alt</Kbd>
              <Kbd>N</Kbd> for a new one), so opening a file never touches open work. To swap in a touched-up version of
              the art and keep your zones, use <em className="text-fg not-italic">Replace art…</em> in the Layers + menu.
            </P>
          </Part>

          <Part id="zones" n={2} title="Paint zones">
            <P>
              A zone is a patch of your art that moves one way: the tree canopy, the pond, the cat's chest. Paint it
              with any of the selection tools; it doesn't need to be tidy, since the motion follows the art's own
              outlines inside it.
            </P>
            <KeyRows
              rows={[
                ["tool.brush", "Brush. Hold Alt to erase, [ and ] for size"],
                ["tool.eraser", "Eraser"],
                ["tool.wand", "Magic wand: one click grabs an object, or every pixel of a colour"],
                ["tool.rect", "Rectangle"],
                ["tool.lasso", "Lasso"],
                ["zone.add", "New zone; 1–9 picks one"],
              ]}
            />
            <P>
              Press <Keys id="view.masks" /> to see every zone's mask, <Keys id="zone.solo" /> to play the selected zone alone, and hold{" "}
              <Keys id="compare.hold" /> to flick back to the original art and compare.
            </P>
          </Part>

          <Part id="behaviours" n={3} title="Behaviours">
            <P>
              Every zone gets a behaviour. <em className="text-fg not-italic">Parts</em> ones cut the zone into
              pieces that move on their own, like leaves in a clump. <em className="text-fg not-italic">Whole</em>{" "}
              ones move the whole thing at once: stretch, rotate, wave.
            </P>
            <P>
              Each one is also one of two kinds, tagged in the list. <Tag>Move</Tag> behaviours move your art's
              pixels. <Tag effect>FX</Tag> ones draw over the art without moving it: snow, rain, particles, shine,
              glow. An effect never takes pixels from a moving zone, so you can paint snow over the whole scene and
              everything under it keeps animating. Where effects overlap, the one higher in the list draws in front.
            </P>
            {GROUPS.map((g) => (
              <div key={g.label}>
                <h4 className="mb-3 text-micro font-medium tracking-[2px] text-faint uppercase">{g.label}</h4>
                <CellGrid className="max-w-[620px]">
                  {g.ids.map((id) => {
                    const b = getBehaviour(id);
                    return (
                      <div key={id} className="flex items-center gap-3 bg-void px-3 py-2.5">
                        <ModeIcon id={id} size={20} className="shrink-0 text-accent" />
                        <div>
                          <div className="flex items-center gap-1.5 text-small font-medium text-fg">
                            {b.label}
                            <KindTag effect={EFFECTS.has(id)} />
                          </div>
                          <div className="text-mini leading-snug text-muted">{b.blurb}</div>
                        </div>
                      </div>
                    );
                  })}
                </CellGrid>
              </div>
            ))}
            <P>
              Not sure where to start? The <em className="text-fg not-italic">Presets</em> tab has ready-made idles
              for common things ({PRESETS.flatMap((g) => g.items)
                .slice(0, 6)
                .map((p) => p.label.toLowerCase())
                .join(", ")}
              …). A preset is just a starting point; every setting stays adjustable.
            </P>
          </Part>

          <Part id="tuning" n={4} title="Tuning a zone">
            <P>Select a zone and its settings appear on the right. The ones you'll reach for most:</P>
            <Dl
              items={[
                ["The picture", "Drag the handle to set the mode's two main settings at once. Hold Shift for angles that make clean pixel lines."],
                ["Strength", "How far things move, in whole pixels. One or two is usually plenty."],
                ["Speed", "Counted in cycles per loop, so the motion always lands back where it started."],
                ["Direction", "Where the wind blows from, or which way something leans or drifts."],
                ["Variation", "How differently the pieces behave. Zero moves them in lockstep."],
                [
                  "Pieces & split",
                  "Auto cuts along the art's outlines. Switch to Manual and mark the pieces yourself with K when you want a clump to move as one.",
                ],
                [
                  "Wave",
                  "Every behaviour has it: the motion rolls across the zone instead of happening everywhere at once, like wind through a field.",
                ],
                ["Gap fill", "What shows where a piece moved away: the original art, a fill, a shadow, or nothing."],
              ]}
            />
            <P>
              Press <Keys id="view.pieces" /> to see how a zone was cut into pieces. The dice button rerolls the random split and
              timing until you like it.
            </P>
          </Part>

          <Part id="stacking" n={5} title="Zones over zones">
            <P>
              Two motions on the same pixels? Paint one zone over another. Both keep their pixels and both play: the
              zone lower in the list carries the one above it. An otter floats and breathes as it floats, a tail sways
              while the fox breathes, a lantern swings on a bobbing boat. It can go several zones deep.
            </P>
            <Dl
              items={[
                ["Paint over", "Paint the new zone right over the one below. Erasing it leaves the zone below as it was."],
                ["Add on top", "Or select a moving zone, open ⋯ (More) in its settings and choose Add a zone on top: the new zone goes right above it."],
                ["Order", "The list decides which carries which: drag a zone below another to let it carry that one."],
                ["Stacking", "Settings → Editor → Stacking brings back the old way: painting a zone takes the pixels from the one under it, and a zone rides another only when stacked on it (⋯ → Stack on…, or drag it onto that zone's row)."],
              ]}
            />
            <P>
              Any <Tag>Move</Tag> zone can carry others, and moving zones and palette cycles ride on it. Effects drawn
              over the art (shine, glow, particles…) stay where they're painted.
            </P>
          </Part>

          <Part id="loop" n={6} title="The loop">
            <P>
              The loop length and frame rate sit in the Scene panel, beside the canvas when no zone is selected (the fps
              menu on the timeline changes the rate too). Everything is timed to fit the loop exactly, so
              the last frame flows into the first with no seam.
            </P>
            <P>
              Motion snaps to whole pixels, the way you would animate by hand, so a low frame rate reads as
              hand-made: 8–12 fps is the sweet spot. <Keys id="play" /> plays and pauses, <Keys id="frame.prev" /> and{" "}
              <Keys id="frame.next" /> step a frame at a time.
            </P>
          </Part>

          <Part id="layers" n={7} title="Layers & groups">
            <P>
              Layers from an Aseprite file, or ones you add yourself (<Kbd>{mod}</Kbd>
              <Kbd>⇧</Kbd>
              <Kbd>V</Kbd> pastes as a new layer), each carry their own zones. Painted on
              the wrong one? Drag the zone onto another layer in the timeline. Blend modes come along from Aseprite.
            </P>
            <P>
              A group can be animated as one layer: the layers inside keep their own zones, and the group's zones
              run over their animated result. Good for a character built from many parts that should breathe as
              one, or a Relight or Particles over a whole scene of moving layers.
            </P>
          </Part>

          <Part id="export" n={8} title="Export">
            <Dl
              items={[
                ["Animated GIF", "The art's own colours, looping forever. Its pixels are clear or solid: GIF has no half see-through."],
                ["Sprite sheet", "One PNG with every frame, in a row, a square grid or 8 columns."],
                ["Aseprite file", "Every layer animated on its own, the source art kept untouched. Opens again here, or in the extension, with its zones and settings."],
                ["PNG frames", "A ZIP of numbered frames, ready to drop into Aseprite or an engine."],
                ["Project file", "Image, zones and settings, to pick up where you left off."],
              ]}
            />
            <P>
              Scale it up 2× to 8× on the way out for sharp previews on social media. <Keys id="export" /> opens the export,{" "}
              <Keys id="save" /> saves the project.
            </P>
          </Part>

          <Part id="aseprite" n={9} title="Aseprite">
            <P>
              With the{" "}
              <a href="/pixel-shader.aseprite-extension" download className="text-accent hover:underline" onClick={() => count("extension")}>
                extension
              </a>{" "}
              you never leave Aseprite. Install it under Edit › Preferences › Extensions › Add Extension and
              run Edit › FX › Pixel Shader. Add picks an animation, you paint where it goes right on the playing
              preview, and Write to Sprite adds it as frames. The tools and shortcuts are the ones from here.
            </P>
            <P>
              For nodes, run Edit › FX › Pixel Shader in Browser or App. The sprite opens here,
              connected; when you're done, Export to Aseprite writes the frames back. What you made in one opens in
              the other.
            </P>
            <P>
              Your own layers stay untouched in a Source group. Each animated layer plays on a new layer right above
              it, with the original hidden underneath; nothing that doesn't move is copied, so you keep editing your
              art where it is. Effects like shine and glow get a layer of their own above that, to hide or fade.
              The link between the two is end-to-end encrypted. The extension is not affiliated with Aseprite or Igara
              Studio.
            </P>
            <P>No extension? Open the .ase or .aseprite file here directly: layers, groups and blend modes come along.</P>
          </Part>

          <Part id="tips" n={10} title="Tips">
            <ul className="space-y-2.5 text-base leading-relaxed text-soft">
              {[
                "Less is more. Background motion should be felt before it's seen; drop strength until you almost miss it.",
                "Give big, slow things long cycles and small things quick ones. A tree sways once while its leaves rustle three times.",
                "Several zones with slightly different speeds feel alive. The same speed everywhere feels mechanical.",
                "Only your art's own colours are used unless you pick one, so the palette stays yours.",
              ].map((t) => (
                <li key={t} className="flex gap-3">
                  <span className="mt-[9px] size-1.5 shrink-0 bg-accent" />
                  {t}
                </li>
              ))}
            </ul>
          </Part>

          <Part id="keys" n={11} title="Shortcuts">
            <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
              {shortcuts.map(([group, items]) => (
                <div key={group}>
                  <h4 className="mb-3 text-micro font-medium tracking-[2px] text-faint uppercase">{group}</h4>
                  <ul className="space-y-1.5">
                    {items.map(([k, label]) => (
                      <li key={label} className="flex items-center justify-between gap-4 text-small text-soft">
                        {label}
                        <span className="flex shrink-0 gap-1">
                          {k.map((x, i) => (
                            <Kbd key={i}>{x}</Kbd>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <P>
              Press <Kbd>?</Kbd> inside the editor to bring this list up any time.
            </P>
          </Part>

          <a
            href="#top"
            onClick={jump("top")}
            className="inline-flex items-center gap-2 text-small text-muted transition-colors hover:text-fg"
          >
            ↑ Back to the top
          </a>
        </div>
      </div>
    </main>
  );
}

function Part({ id, n, title, children }: { id: string; n: number; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-8 space-y-4">
      <h3 className="flex items-baseline gap-3 text-[24px] font-semibold text-fg">
        <span className="font-mono text-small text-accent">{String(n).padStart(2, "0")}</span>
        {title}
      </h3>
      {children}
    </section>
  );
}

function P({ children }: { children: ReactNode }) {
  return <p className="max-w-[620px] text-base leading-relaxed text-soft">{children}</p>;
}

function Code({ children }: { children: ReactNode }) {
  return <code className="bg-elevated px-1 py-px font-mono text-small text-fg">{children}</code>;
}

function KeyRows({ rows }: { rows: [ActionId, string][] }) {
  return (
    <ul className="max-w-[620px] divide-y divide-edge border-y border-edge">
      {rows.map(([k, t]) => (
        <li key={k} className="flex items-center gap-4 py-2 text-small text-soft">
          <span className="flex min-w-6 shrink-0 gap-1">
            <Keys id={k} />
          </span>
          {t}
        </li>
      ))}
    </ul>
  );
}

function Dl({ items }: { items: [string, string][] }) {
  return (
    <dl className="max-w-[620px] divide-y divide-edge border-y border-edge">
      {items.map(([k, v]) => (
        <div key={k} className="grid gap-1 py-2.5 sm:grid-cols-[140px_1fr] sm:gap-4">
          <dt className="text-base font-medium text-fg">{k}</dt>
          <dd className="text-base leading-relaxed text-soft">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The Move / FX tag as it reads in running text. */
function Tag({ effect = false, children }: { effect?: boolean; children: ReactNode }) {
  return (
    <span className={effect ? "font-mono text-base tracking-[2px] text-fx uppercase" : "font-mono text-base tracking-[2px] text-accent uppercase"}>
      {children}
    </span>
  );
}
