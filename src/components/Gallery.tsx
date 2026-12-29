import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRightIcon, CloseIcon } from "../ui/icons";
import overStill from "../assets/gallery/over.png";
import overLoop from "../assets/gallery/over.webp";
import moveStill from "../assets/gallery/move.png";
import moveLoop from "../assets/gallery/move.webp";
import homeStill from "../assets/gallery/home.png";
import homeLoop from "../assets/gallery/home.webp";
import ameliaStill from "../assets/gallery/amelia.png";
import ameliaLoop from "../assets/gallery/amelia.webp";
import xmasLoop from "../assets/gallery/merrychristmas.webp";
import xmasStill from "../assets/gallery/merrychristmas.png";
import xmasProject from "../assets/demo/merrychristmas.pxshader.json?url";
import ameliaProject from "../assets/demo/amelia.pxshader.json?url";
import homeProject from "../assets/landing/home.pxshader.json?url";

const SAEG = { artist: "sæg", link: "https://sageplus.carrd.co/" };
const scenes = [
  { title: "Merry Christmas", ...SAEG, still: xmasStill, loop: xmasLoop, project: xmasProject, size: "256 / 340", position: "50% 0%" },
  { title: "Home", ...SAEG, still: homeStill, loop: homeLoop, project: homeProject, size: "256 / 310", position: "50% 100%" },
  { title: "Amelia", artist: "Heriumu", link: "https://x.com/ElioUbaldi", still: ameliaStill, loop: ameliaLoop, project: ameliaProject, size: "2 / 3", position: "50% 85%" },
  { title: "Over", ...SAEG, still: overStill, loop: overLoop, project: null, size: "1" },
  { title: "Move", ...SAEG, still: moveStill, loop: moveLoop, project: null, size: "256 / 321" },
];
export const firstDemo = xmasProject;

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
function subscribe(change: () => void) {
  reduced.addEventListener("change", change);
  return () => reduced.removeEventListener("change", change);
}

/** Px per second the reel drifts. */
const SPEED = 36;

/** Identical runs in the track; the animation slides it by exactly one. */
const RUNS = 4;

/** A CSS animation slides the track on the compositor, so the motion stays smooth
 * between whole pixels. Native scrolling on top lets touch and keyboard users
 * reach every scene; it wraps by a run too, so the track never runs out. With
 * motion disabled there's one run. Each frame keeps its artwork's proportions. */
export function Filmstrip({ onDemo }: { onDemo?: (project: string) => void }) {
  const film = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(scenes[0]);
  const still = useSyncExternalStore(subscribe, () => reduced.matches);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [viewing, setViewing] = useState(false);

  const track = useRef<HTMLDivElement>(null);
  // The same speed at every width: one run's width at SPEED px/s.
  useEffect(() => {
    const el = track.current!;
    if (still) return;
    const fit = () => { el.style.animationDuration = el.scrollWidth / RUNS / SPEED + "s"; };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [still]);
  const wrap = () => {
    const el = film.current!;
    const run = track.current!.scrollWidth / RUNS;
    if (!still && run && el.scrollLeft >= run) el.scrollLeft -= run;
  };

  function open(scene: typeof scenes[number]) {
    if (!scene.project) return;
    if (onDemo) return onDemo(scene.project);
    setSelected(scene);
    setViewing(true);
    preview.current?.showModal();
  }

  return (
    <>
      <div
        ref={film}
        role="region"
        aria-label="Animated scenes"
        className="lp-film"
        onScroll={wrap}
        onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
        onPointerLeave={() => setHover(false)}
        onTouchStart={() => setHover(true)}
        onTouchEnd={() => setHover(false)}
        onTouchCancel={() => setHover(false)}
        onFocus={(e) => setFocus(e.target.matches(":focus-visible"))}
        onBlur={() => setFocus(false)}
      >
        <div ref={track} className="lp-track" data-paused={hover || focus || viewing || undefined}>
        {(still ? [0] : Array.from({ length: RUNS }, (_, i) => i)).map((copy) => (
          <div className="lp-strip" key={copy} aria-hidden={copy > 0}>
            {scenes.map((scene) => {
              const artwork = (
                <>
                  <img className="pixelated" draggable={false} src={still ? scene.still : scene.loop} alt="" style={{ objectPosition: "position" in scene ? scene.position : undefined }} />
                  <span>{scene.title} by {scene.artist} {scene.project && <ArrowRightIcon />}</span>
                </>
              );
              if (!scene.project) return <div key={scene.title} style={{ aspectRatio: scene.size }}>{artwork}</div>;
              return (
                <button
                  key={scene.title}
                  style={{ aspectRatio: scene.size }}
                  tabIndex={copy ? -1 : 0}
                  type="button"
                  aria-label={`Open ${scene.title} by ${scene.artist}${onDemo ? " in the editor" : ""}`}
                  onClick={() => open(scene)}
                >
                  {artwork}
                </button>
              );
            })}
          </div>
        ))}
        </div>
      </div>
      {!onDemo && (
        <dialog ref={preview} className="lp-preview" aria-label={selected.title}
          onClose={() => setViewing(false)} onClick={(e) => e.target === e.currentTarget && preview.current?.close()}>
          <header>
            <span>{selected.title} by <a target="_blank" rel="noopener noreferrer" href={selected.link}>{selected.artist}</a></span>
            <button type="button" aria-label="Close preview" onClick={() => preview.current?.close()}><CloseIcon /></button>
          </header>
          {viewing && <img className="pixelated" src={selected.loop} alt={selected.title} />}
        </dialog>
      )}
    </>
  );
}
