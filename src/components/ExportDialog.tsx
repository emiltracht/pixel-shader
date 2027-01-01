import { fpsText } from "../artFrames";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { frameCount } from "../engine/types";
import { aseFile } from "../aseExport";
import { exportGif, exportSheet, exportSheetWithData, exportZip, type ExportKind } from "../exporters";
import { baseName, canvasToBlob, download, pixelsToCanvas, upscale } from "../io";
import { saveProject } from "../persist";
import { renderComposite, renderFramesWithProgress } from "../runtime";
import { sheetLayout } from "../sheet";
import { useStore } from "../store";
import { CheckIcon, ClipboardIcon, DownloadIcon, HeartIcon } from "../ui/icons";
import { Dialog } from "../ui/grid";
import { KOFI, askThisVisit, markSupported } from "./DonateBanner";
import { DialogHead } from "./Overlays";
import { Button, Segmented, cn } from "../ui/primitives";
import { count } from "../stats";

type Kind = ExportKind | "aseprite" | "project";

const KINDS: { id: Kind; title: string; body: string }[] = [
  { id: "gif", title: "Animated GIF", body: "Loops forever, in the art's colours plus any you picked" },
  { id: "sheet", title: "Sprite sheet", body: "One PNG with every frame, for game engines" },
  { id: "aseprite", title: "Aseprite file", body: "Every layer animated on its own, source art and zones kept" },
  { id: "zip", title: "PNG frames", body: "ZIP of numbered frames. Drop them into Aseprite" },
  { id: "project", title: "Project file", body: "Image, zones and settings to continue later" },
];

/** The scale last picked, per picture, so exporting again starts there. */
const lastScale = new WeakMap<object, number>();

export function ExportDialog() {
  const open = useStore((s) => s.exportOpen);
  const set = useStore((s) => s.set);
  const settings = useStore((s) => s.settings);
  const image = useStore((s) => s.image);
  const nativeScale = useStore((s) => s.nativeScale);
  const imageName = useStore((s) => s.imageName);
  const layerCount = useStore((s) => s.layers.filter((l) => l.kind !== "group").length);
  const [kind, setKind] = useState<Kind>("gif");
  const [scale, setScale] = useState(1);
  // A vertical strip by default: what game engines and sprite tools expect.
  const [columns, setColumns] = useState(0);
  const [direction, setDirection] = useState<"vertical" | "horizontal">("vertical");
  const vertical = direction === "vertical";
  // A JSON file beside the sheet, with where each frame is and its timing.
  const [data, setData] = useState(false);
  const [busy, setBusy] = useState(false);
  // What a running export is doing, for the button: "Rendering 12/48", "Encoding".
  const [progress, setProgress] = useState("");
  // The file just saved: the dialog then says so (and offers Ko-fi) instead of closing.
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (open) setDone(null);
  }, [open]);

  useEffect(() => {
    if (open) setScale((image && lastScale.get(image)) || Math.max(1, Math.min(8, nativeScale > 1 ? nativeScale : image && image.w <= 200 ? 4 : 2)));
  }, [open, nativeScale, image]);

  useEffect(() => {
    if (!open) return;
    // Not while an export is running: the dialog shows when it's done.
    const k = (e: KeyboardEvent) => e.key === "Escape" && !busy && set({ exportOpen: false });
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, set, busy]);

  if (!open || !image) return null;
  const n = frameCount(settings);
  const name = baseName(imageName);
  const perLine = columns === -1 ? Math.ceil(Math.sqrt(n)) : columns;
  const zipped = kind === "zip" || (kind === "sheet" && data);

  const run = async () => {
    const s = useStore.getState();
    setBusy(true);
    setProgress("Saving");
    try {
      let file: string;
      if (kind === "project") {
        download(await saveProject(s), (file = `${name}.pxshader.json`));
      } else if (kind === "aseprite") {
        const bytes = await aseFile(s, s.labelsVersion);
        download(new Blob([bytes as BlobPart], { type: "application/octet-stream" }), (file = `${name}.aseprite`));
      } else {
        const frames = await renderFramesWithProgress(s, s.labelsVersion, (i, total) => setProgress(`Rendering ${i}/${total}`));
        setProgress("Encoding");
        await new Promise((r) => setTimeout(r));
        const job = { frames, w: image.w, h: image.h, scale, loopSeconds: settings.loopSeconds, columns: perLine, vertical };
        if (kind === "gif") download(await exportGif(job), (file = `${name}.gif`));
        else if (kind === "sheet") {
          const sheet = `${name}_sheet_${n}f`;
          if (data) download(await exportSheetWithData(job, name, sheet), (file = `${sheet}.zip`));
          else download(await exportSheet(job), (file = `${sheet}.png`));
        }
        else download(await exportZip(job, name), (file = `${name}_frames.zip`));
      }
      setDone(file);
      if (kind !== "project") count("export", kind);
    } catch (err) {
      s.fail(`Export failed: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const copyFrame = async () => {
    const s = useStore.getState();
    const f = new Uint32Array(image.w * image.h);
    renderComposite(s, s.labelsVersion, s.frame / n, f, { sync: true });
    const c = pixelsToCanvas(upscale(f, image.w, image.h, scale), image.w * scale, image.h * scale);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": await canvasToBlob(c) })]);
      s.notify(`Frame ${s.frame + 1} copied`);
    } catch {
      s.fail("Clipboard not available in this browser");
    }
  };

  const { w: outW, h: outH } = kind === "sheet"
    ? sheetLayout({ w: image.w, h: image.h, scale, count: n, columns: perLine, vertical })
    : { w: image.w * scale, h: image.h * scale };

  if (done) return <Exported file={done} onBack={() => setDone(null)} onClose={() => set({ exportOpen: false })} />;

  return (
    <Dialog width={520} label="Export loop" onClose={() => !busy && set({ exportOpen: false })}>
      <DialogHead
        title="Export loop"
        sub={`${n} frames, ${settings.loopSeconds.toFixed(1)}s at ${fpsText(settings.fps)}fps, seamless`}
        onClose={() => !busy && set({ exportOpen: false })}
        closeDisabled={busy}
      />

      {/* Frozen while it runs: the job uses these settings, so they can't change under it. */}
      <fieldset disabled={busy} className={cn("min-w-0 space-y-5 p-5 transition-opacity", busy && "opacity-60")}>
        <div className="grid grid-cols-2 gap-2">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => setKind(k.id)}
              aria-pressed={kind === k.id}
              className={cn(
                "border p-3 text-left transition-colors",
                // Five kinds: the last one takes the whole row.
                k.id === "project" && "col-span-2",
                kind === k.id ? "border-accent bg-accent/8" : "border-edge hover:border-faint",
              )}
            >
              <div className={cn("flex items-center justify-between text-small font-medium", kind === k.id ? "text-accent" : "text-fg")}>
                {k.title}
                {kind === k.id && <CheckIcon />}
              </div>
              <div className="mt-0.5 text-mini leading-snug text-muted">{k.body}</div>
            </button>
          ))}
        </div>

        {kind !== "project" && kind !== "aseprite" && (
          <Row label="Scale" note={nativeScale > 1 ? `Imported at ${nativeScale}×` : undefined}>
            <Segmented label="Scale" value={scale} onChange={(v) => (setScale(v), image && lastScale.set(image, v))} options={[1, 2, 3, 4, 6, 8].map((v) => ({ value: v, label: `${v}×` }))} />
          </Row>
        )}
        {kind === "sheet" && (
          <div className="flex flex-wrap gap-3">
            <Row label="Direction">
              <Segmented label="Sheet direction"
                value={direction}
                onChange={setDirection}
                options={[
                  { value: "vertical", label: "Vertical" },
                  { value: "horizontal", label: "Horizontal" },
                ]}
              />
            </Row>
            <Row label="Layout">
              <Segmented label="Sheet layout"
                value={columns}
                onChange={setColumns}
                options={[
                  { value: 0, label: vertical ? "One column" : "One row" },
                  { value: -1, label: "Square grid" },
                  { value: 8, label: vertical ? "8 rows" : "8 columns" },
                ]}
              />
            </Row>
            <Row label="Files">
              <Segmented label="Sheet files"
                value={data ? 1 : 0}
                onChange={(v) => setData(v === 1)}
                options={[
                  { value: 0, label: "PNG" },
                  { value: 1, label: "PNG + JSON", title: "Where each frame is and how long it shows, in Aseprite's JSON format" },
                ]}
              />
            </Row>
          </div>
        )}
        {kind !== "project" && (
          <div className="flex items-stretch gap-3 border border-edge p-2">
            {/* The loop as it will come out, at the chosen scale: its middle, at real pixels. */}
            <ExportPreview scale={kind === "aseprite" ? 1 : scale} w={image.w} h={image.h} />
            <dl className="grid flex-1 content-center gap-1 font-mono text-mini text-muted">
              <div className="flex justify-between gap-3"><dt>Size</dt><dd className="text-soft">{kind === "aseprite" ? `${image.w}×${image.h}` : `${outW}×${outH}`} px</dd></div>
              <div className="flex justify-between gap-3"><dt>Frames</dt><dd className="text-soft">{n} at {fpsText(settings.fps)} fps</dd></div>
              {kind === "gif" && <div className="flex justify-between gap-3"><dt>Per frame</dt><dd className="text-soft">≈{Math.round(1000 / settings.fps)} ms</dd></div>}
              {/* GIF has no partial transparency: a pixel is clear or solid. */}
              {kind === "gif" && <div className="flex justify-between gap-3"><dt>Transparency</dt><dd className="text-soft">1-bit</dd></div>}
              {kind === "aseprite" && <div className="flex justify-between gap-3"><dt>Layers</dt><dd className="text-soft">{layerCount}</dd></div>}
            </dl>
          </div>
        )}
      </fieldset>

      <div className="flex items-center justify-between gap-2 border-t border-edge px-5 py-4">
        <Button variant="ghost" onClick={copyFrame} disabled={busy} className="-ml-3 text-mini">
          <ClipboardIcon size={14} /> Copy current frame
        </Button>
        <Button variant="solid" onClick={run} disabled={busy} className="min-w-32">
          {busy ? <span className="tabular-nums" aria-live="polite">{progress}… {kind === "gif" ? "GIF" : zipped ? "ZIP" : kind === "sheet" ? "PNG" : kind === "aseprite" ? "Aseprite" : "project"}{kind !== "project" && kind !== "aseprite" ? ` ${outW}×${outH}` : ""}</span> : (
            <>
              <DownloadIcon size={14} /> Export {kind === "gif" ? "GIF" : zipped ? "ZIP" : kind === "sheet" ? "PNG" : kind === "aseprite" ? "Aseprite" : "project"}
            </>
          )}
        </Button>
      </div>
    </Dialog>
  );
}

/** After a successful export: what was saved, and a gentle Ko-fi ask. */
function Exported({ file, onBack, onClose }: { file: string; onBack: () => void; onClose: () => void }) {
  const [ask, setAsk] = useState(askThisVisit);
  return (
    <Dialog width={440} label="Export complete" onClose={onClose}>
      <div className="relative p-7 text-center">
        <div className="mx-auto flex size-14 items-center justify-center border border-accent/50 bg-accent/10 text-accent">
          <CheckIcon size={30} />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-fg">Download started</h2>
        <p className="mt-1 font-mono text-mini break-all text-muted">{file}</p>
        {ask ? (
          // On the visits that ask (the 3rd, then every 10th), here, once the work is saved: never mid-task.
          <div className="mt-6 border border-[#ff5a5a]/35 bg-[#ff5a5a]/6 p-4 text-left">
            <p className="text-base leading-relaxed text-soft">
              Pixel Shader is free, with no ads or accounts, and made by one person. If it saved you some frames, a coffee on Ko-fi helps keep it that way.
            </p>
            <div className="mt-3 flex items-center gap-3">
              <a
                href={KOFI}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-2 border border-[#ff5a5a]/70 bg-[#ff5a5a]/15 px-3 text-small font-medium text-[#ffb0b0] transition-colors hover:border-[#ff5a5a] hover:bg-[#ff5a5a]/25 hover:text-[#ffd0d0]"
              >
                <HeartIcon /> Support on Ko-fi
              </a>
              <button type="button" className="text-mini text-muted hover:text-fg" onClick={() => (markSupported(), setAsk(false))}>
                I already did, thanks
              </button>
            </div>
          </div>
        ) : (
          <a
            href={KOFI}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-5 inline-flex h-9 items-center justify-center gap-2 px-3 text-small font-medium text-soft transition-colors hover:text-fg [&>svg]:text-[#ff7a7a]"
          >
            <HeartIcon size={14} /> Support Pixel Shader on Ko-fi
          </a>
        )}
        {/* Done is the way out; another export is the alternative. */}
        <div className="mt-4 flex gap-2">
          <Button variant="subtle" className="flex-1" onClick={onBack}>
            Export another
          </Button>
          <Button variant="solid" className="flex-1" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function Row({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-mini">
        <span className="text-soft">{label}</span>
        {note && <span className="text-faint">{note}</span>}
      </div>
      {children}
    </div>
  );
}

/** A small window on the stage's own frame at the export scale, playing. */
function ExportPreview({ scale, w, h }: { scale: number; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // The whole frame, at the export scale when it fits, else fitted to the box.
  const BOX = 104;
  const shown = Math.min(scale, BOX / Math.max(w, h));
  const cw = w;
  const ch = h;
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const from = document.querySelector<HTMLCanvasElement>("canvas[data-frame]");
      const ctx = ref.current?.getContext("2d");
      if (from && ctx && from.width) {
        ctx.clearRect(0, 0, cw, ch);
        ctx.drawImage(from, Math.floor((w - cw) / 2), Math.floor((h - ch) / 2), cw, ch, 0, 0, cw, ch);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [w, h, cw, ch]);
  return (
    <div className="checker flex size-[104px] shrink-0 items-center justify-center" style={{ ["--checker-size" as string]: "6px" }}>
      <canvas ref={ref} width={cw} height={ch} aria-label="Preview of the exported loop" className="pixelated" style={{ width: Math.round(cw * shown), height: Math.round(ch * shown) }} />
    </div>
  );
}
