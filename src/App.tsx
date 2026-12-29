import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import logo from "./assets/logo.png";
import { SupportButton } from "./components/DonateBanner";
import demoProject from "./assets/demo/merrychristmas.pxshader.json?url";
import { ExportDialog } from "./components/ExportDialog";
import { Inspector } from "./components/Inspector";
import { ArtNotice, HelpDialog, Toast } from "./components/Overlays";
import { useArtNotice } from "./artFrames";
import { Tour, restartTour } from "./components/Onboarding";
import { Stage } from "./components/Stage";
import { useNodesUI } from "./components/nodesUI";
/** Loaded once the editor has something open: the landing page doesn't download them, and the first open doesn't wait for them. */
const loadNodes = () => import("./components/NodesPanel");
const NodesPanel = lazy(() => loadNodes().then((m) => ({ default: m.NodesPanel })));
import { Welcome } from "./components/Welcome";
import { EmptyTab, recentFile } from "./components/EmptyTab";
import { syncMenu } from "./menu";
import { DEMO_TIMELINE_H, InspectorRail, PanelToggle, RAIL, ResizeHandle, TIMELINE_H, useDemoTabs, usePanelWidths, usePanels, useSizes } from "./components/Rails";
import { importImage } from "./io";
import { deleteTab, loadProject, loadSession, saveIndex, saveTab } from "./persist";
import { TabBar } from "./components/TabBar";
import { AsepriteLink, AsepriteWaiting } from "./components/AsepriteLink";
import { DesktopUpdate } from "./components/DesktopUpdate";
import { togglePanels } from "./components/StageChrome";
import { TimelinePanel } from "./components/TimelinePanel";
import { exportToAseprite, startBridge, useBridge } from "./bridge/session";
import { addLayerFiles } from "./components/LayersPanel";
import { isAse, parseAse } from "./ase";
import { aseToDoc } from "./bridge/convert";
import { useStore, ZOOM_STEP, type Tool } from "./store";
import { useTheme } from "./theme";
import { canColour } from "./zoneUI";
import { getBehaviour } from "./engine/behaviours";
import { actionFor, baseKey, usePrefs, type ActionId } from "./shortcuts";
import { FolderIcon, RedoIcon, SaveIcon, SettingsIcon, UndoIcon, DownloadIcon } from "./ui/icons";
import { SettingsDialog } from "./components/Settings";
import { IconButton, cn, iconUnit } from "./ui/primitives";
import { count } from "./stats";
import { hasWork, markEdited, markSaved, saveDocument } from "./saved";
import { confirmClose } from "./closing";

export function App() {
  const image = useStore((s) => s.image);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const [dragOver, setDragOver] = useState(false);
  const [restored, setRestored] = useState(false);
  // A big .aseprite or image can take a moment to decode: say so while it does.
  const [opening, setOpening] = useState<string | null>(null);
  // Nothing open yet: the landing page gets the whole window, no header or banner.
  // The header stays mounted (hidden) so its file input keeps working for shortcuts.
  const blank = useStore((s) => !s.image && s.tabs.length === 1);
  // The desktop app is the editor only: no landing page, an empty tab's start screen instead.
  const linked = useBridge((b) => b.active);
  const landing = !window.pixelShaderDesktop && !linked && blank;
  // Opened from Aseprite and its sprite isn't here yet.
  const awaiting = useBridge((b) => b.active && !b.tabId);
  const fileInput = useRef<HTMLInputElement>(null);
  // The landing page's entrance plays once per page load, and only when the
  // landing page is where the visitor arrives: not after saved art comes back,
  // and not on a new empty tab later. It's decided once the saved tabs are
  // restored, so a reload with art open never starts it.
  const intro = useRef<"wait" | "play" | "done">("wait");
  if (restored && intro.current === "wait") intro.current = landing ? "play" : "done";
  useEffect(() => {
    if (intro.current === "play") intro.current = "done";
  });
  // dragenter/leave fire for every child crossed; count them so the overlay
  // only disappears when the drag really leaves the window.
  const dragDepth = useRef(0);
  const full = useStore((s) => s.panelsHidden) && !!image;
  const nodesOpen = useNodesUI((u) => u.open);
  // A new theme redraws everything (zones take their kind's colour from it).
  useTheme((t) => t.current);
  usePanelWidths();
  // The inspector is the one side column, right or left (Settings); the timeline runs under the stage.
  const unfolded = usePanels((p) => p.inspector);
  const panelSide = usePrefs((p) => p.panelSide);
  // The document's actions sit over the inspector, or in the stage's header beside a folded one,
  // or when the window's buttons take the left inspector's header (the desktop app on macOS).
  const inset = useTitlebarInset();
  const actionsInStage = !unfolded || (inset && panelSide === "left");
  const sizes = useSizes();
  // Full view keeps the timeline's top bar (play, ruler, Export) and folds its rows.
  const activeTab = useStore((s) => s.activeTab);
  const demo = useDemoTabs((d) => d.ids.includes(activeTab));
  const timeline = full ? 37 : (sizes.timeline ?? (demo ? DEMO_TIMELINE_H : TIMELINE_H));

  // ---- loading -----------------------------------------------------------
  // A file goes into the current tab when it's empty, or when it's an edited
  // version of the same picture (same size: zones are kept). Anything else
  // opens in a new tab, so open work is never replaced.
  const openFile = useCallback(async (file: Blob, name = "pasted") => {
    const s = useStore.getState();
    const slow = window.setTimeout(() => setOpening(name === "pasted" ? "image" : name), 150);
    let failed = false;
    try {
      if (name.endsWith(".json") || file.type === "application/json") {
        const doc = await loadProject(file);
        if (useStore.getState().image) useStore.getState().newTab();
        useStore.getState().replaceDoc(doc);
        useStore.getState().notify("Project loaded");
        count("open", "project");
        return;
      }
      // An Aseprite file opens with all of its layers.
      if (/\.(ase|aseprite)$/i.test(name) || isAse(new Uint8Array(await file.slice(0, 6).arrayBuffer()))) {
        // Every frame: art animated by hand opens in restricted mode. Too many
        // frames at this size: frame 1, as before.
        const buf = await file.arrayBuffer();
        const ase = await parseAse(buf, 0, true).catch(async () => {
          const one = await parseAse(buf);
          one.notes.unshift("its frames are too many to open at this size, so it opens as a still (frame 1)");
          one.durations = [];
          return one;
        });
        if (useStore.getState().image) useStore.getState().newTab();
        count("open", "aseprite");
        // Animated and saved here or with the Aseprite extension: its zones come back too.
        const animated = aseToDoc(name, ase);
        if (animated) {
          useStore.getState().replaceDoc(animated.doc);
          useStore.getState().notify([`Opened ${name} with its animation`, ...animated.notes].join(". "));
          if (animated.doc.art) useArtNotice.setState({ open: true });
          return;
        }
        const artNotes = useStore.getState().loadLayers(name, ase.layers, ase.durations);
        const n = ase.layers.filter((l) => !l.group).length;
        const g = ase.layers.length - n;
        const art = useStore.getState().art;
        const frames = art ? [`${art.frames} frames animated by hand: restricted mode`] : ase.frames > 1 && ase.durations.length && !artNotes.length ? ["its frames hold still, so it opens as a still"] : [];
        useStore.getState().notify([`Opened ${n} layer${n === 1 ? "" : "s"}${g ? ` in ${g} group${g === 1 ? "" : "s"}` : ""} from ${name}`, ...frames, ...artNotes, ...ase.notes].join(". "));
        if (art) useArtNotice.setState({ open: true });
        return;
      }
      const { img, scale } = await importImage(file);
      // Opening is always a new document; replacing a layer's art is its own,
      // explicit action (the layer menu), so a same-size file never overwrites work.
      if (useStore.getState().image) useStore.getState().newTab();
      useStore.getState().loadImage(img, name, scale);
      count("open", "image");
      if (scale > 1) s.notify(`Detected ${scale}× upscale, working at native ${img.w}×${img.h}`);
      else if (img.w * img.h > 1_000_000)
        s.notify(`${img.w}×${img.h} is very large for pixel art. If it's an upscaled export, downscale it first for best results`);
    } catch (err) {
      failed = true;
      console.warn(err);
      // Say why, as far as we can tell.
      const what = name === "pasted" ? "That image" : name;
      const why =
        file.size === 0 ? "is empty (0 bytes)"
        : !file.type.startsWith("image/") && !/\.(ase|aseprite|json)$/i.test(name) ? "isn't an image or an Aseprite file"
        : `couldn't be decoded. It may be damaged, or a format ${window.pixelShaderDesktop ? "Pixel Shader" : "the browser"} can't read`;
      s.fail(`${what} ${why}. Pixel Shader opens PNG, GIF, WEBP and .aseprite`);
    } finally {
      // As it is on disk: nothing to save yet. (Pasted art isn't on disk, but opens again by pasting.)
      if (!failed) markSaved(useStore.getState().activeTab);
      // The desktop app lists it on the start screen (a file from disk, not a paste).
      if (!failed && file instanceof File) window.pixelShaderDesktop?.remember(file);
      window.clearTimeout(slow);
      setOpening(null);
    }
  }, []);

  // Several images at once: the first opens as the document, the rest are
  // stacked on top as layers (e.g. background.png + foliage.png).
  const openFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    await openFile(files[0], files[0].name);
    const rest = files.slice(1).filter((f) => f.type.startsWith("image/") || /\.(ase|aseprite)$/i.test(f.name));
    if (rest.length) {
      await addLayerFiles(rest);
      const s = useStore.getState();
      if (s.layers.length > 1) s.notify(`Opened ${s.layers.length} layers`);
    }
  }, [openFile]);

  // Fetched in the background, so the nodes open at once when asked for.
  const editing = !!image;
  useEffect(() => {
    if (!editing) return;
    const t = window.setTimeout(loadNodes, 2000);
    return () => window.clearTimeout(t);
  }, [editing]);

  // Restore the last session (all tabs).
  useEffect(() => {
    loadSession().then((session) => {
      if (session && !useStore.getState().image) {
        useStore.getState().restoreTabs(session.tabs, session.active);
        // Kept by autosave (after a crash, an update, or on the website), not saved: closing one asks first.
        for (const t of session.tabs) if (hasWork(t.state)) markEdited(t.id);
      }
      setRestored(true);
      // After the restore, so a sprite from Aseprite opens next to the saved tabs.
      startBridge();
    });
  }, []);

  // Autosave, debounced, after any document change; the tab list right away.
  useEffect(() => {
    if (!restored) return;
    let t = 0;
    // The index goes with every tab save: a first visit fills the starting
    // tab without changing the tab list, and without an index nothing is
    // restored on the next load.
    // A failed autosave says so once (storage full or blocked), with the way
    // to keep the work; it tries again on the next change.
    let warned = false;
    const failed = (err: unknown) => {
      if (warned) return;
      warned = true;
      useStore.getState().fail(`Autosave failed (${(err as Error).message}). Save a project file to keep this work`);
    };
    let pending = false;
    let last = Promise.resolve();
    const saveActive = () => {
      pending = false;
      const st = useStore.getState();
      last = saveTab(st.activeTab, st).then(() => saveIndex(st.tabs.map((x) => x.id), st.activeTab));
      last.then(() => (warned = false), failed);
      return last;
    };
    /** Saves started by a tab switch: the tab we left (by id), and the tab list. */
    const left = new Map<string, Promise<void>>();
    let index = Promise.resolve();
    // The desktop app saves what's waiting (or failed) before restarting into an update: the tabs
    // we left and the tab list, then this tab. If any fails, it says so and doesn't restart.
    const desktop = window.pixelShaderDesktop;
    const offFlush = desktop?.onFlush(async () => {
      warned = false;
      const st = useStore.getState();
      try {
        await Promise.all([
          ...[...left].map(([id, save]) => save.catch(() => {
            const doc = st.tabs.some((x) => x.id === id) && st.tabState(id);
            return doc ? saveTab(id, doc) : undefined;
          })),
          index.catch(() => saveIndex(st.tabs.map((x) => x.id), st.activeTab)),
        ]);
      } catch (err) {
        failed(err);
        throw err;
      }
      // Only now: if a retry above failed, the waiting edit keeps its timer.
      window.clearTimeout(t);
      return pending ? saveActive() : last.catch(saveActive);
    });
    // The window is closing, as documents close in any art app: each tab with unsaved edits asks
    // first (Save, Cancel, Don't Save), then autosave lets go of them, so they don't open again
    // next time. Autosave still brings them back after a crash or a restart into an update.
    let closing = false;
    // A tab another window has open too (each window restores the same autosave) stays, with it,
    // unless it was edited here: the other window has it as it was before.
    const touched = new Set<string>();
    const offClose = desktop?.onClose(async (shared) => {
      const mine = () => useStore.getState().tabs.filter((x) => !shared.includes(x.id));
      for (const { id } of useStore.getState().tabs) if ((!shared.includes(id) || touched.has(id)) && !(await confirmClose(id))) return false;
      closing = true;
      window.clearTimeout(t);
      await Promise.allSettled([last, index, ...left.values()]);
      await Promise.allSettled(mine().map((x) => deleteTab(x.id)));
      return true;
    });
    const offFailed = desktop?.onUpdateFailed((why) => useStore.getState().notify(why === "install"
      ? "Couldn't install the update. Download it instead."
      : "Couldn't restart to update: a window is still busy. Try again in a moment"));
    const unsub = useStore.subscribe((s, prev) => {
      if (closing) return;
      if (s.activeTab !== prev.activeTab) {
        // Flush the tab we're leaving: `prev` still holds its document.
        window.clearTimeout(t);
        if (prev.tabs.some((x) => x.id === prev.activeTab)) {
          const id = prev.activeTab;
          const save = saveTab(id, prev);
          left.set(id, save);
          save.then(() => left.get(id) === save && left.delete(id), () => {});
        }
      }
      if (s.tabs !== prev.tabs || s.activeTab !== prev.activeTab) {
        for (const old of prev.tabs) if (!s.tabs.some((x) => x.id === old.id)) deleteTab(old.id);
        index = saveIndex(s.tabs.map((x) => x.id), s.activeTab);
        index.catch(() => {});
        desktop?.edited();
      }
      if (s.image === prev.image && s.zones === prev.zones && s.labelsVersion === prev.labelsVersion &&
        s.settings === prev.settings && s.imageName === prev.imageName && s.layers === prev.layers && s.others === prev.others) return;
      // Switching tabs or layers shows another document or layer; it doesn't edit one.
      if (s.activeTab === prev.activeTab && !(s.activeLayer !== prev.activeLayer && s.layers === prev.layers)) {
        markEdited(s.activeTab);
        touched.add(s.activeTab);
      }
      window.clearTimeout(t);
      pending = true;
      t = window.setTimeout(saveActive, 800);
      desktop?.edited();
    });
    return () => {
      unsub();
      offFlush?.();
      offClose?.();
      offFailed?.();
      window.clearTimeout(t);
    };
  }, [restored]);

  // Paste images (e.g. a layer copied in Aseprite).
  useEffect(() => {
    // ⌘⇧V / Ctrl+Shift+V pastes as a new layer; a plain paste opens the image in a new tab.
    // The desktop app's Paste as Layer menu item says so with a "paste-as-layer" event first.
    let asLayer = false;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "v" && (e.metaKey || e.ctrlKey)) asLayer = e.shiftKey;
    };
    const onAsLayer = () => (asLayer = true);
    const onPaste = (e: ClipboardEvent) => {
      const layer = asLayer;
      asLayer = false;
      const target = e.target as HTMLElement;
      if (target instanceof Element && target.closest("input, textarea")) return;
      for (const item of Array.from(e.clipboardData?.items ?? [])) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            if (layer && useStore.getState().image) addLayerFiles([new File([f], "Pasted", { type: f.type })]);
            else openFile(f, "pasted");
            return;
          }
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("paste-as-layer", onAsLayer);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("paste-as-layer", onAsLayer);
      window.removeEventListener("paste", onPaste);
    };
  }, [openFile]);

  useHotkeys(fileInput);

  // The desktop app's menu bar: kept in step with this window, and its items run here.
  useEffect(() => {
    const desktop = window.pixelShaderDesktop;
    if (!desktop) return;
    const stopSync = syncMenu(desktop.setMenu);
    const offMenu = desktop.onMenu((id, file) => {
      // Undo and redo in a text field are the field's own.
      if ((id === "undo" || id === "redo") && document.activeElement?.closest("input, textarea, [contenteditable]")) return void document.execCommand(id);
      if (id === "save.as") return void saveDocument(true);
      if (id === "aseprite.export") return void exportToAseprite();
      if (id === "tour") return restartTour();
      if (id === "guide") return void window.open("/guide.html");
      if (id === "files") return void (Array.isArray(file) && openFiles(file.map(recentFile)));
      if (id === "recent") return file && !Array.isArray(file) ? openFile(recentFile(file), file.name) : useStore.getState().fail("That file isn't there any more");
      perform(id, () => fileInput.current?.click());
    });
    return () => {
      stopSync();
      offMenu();
    };
  }, [openFile, openFiles]);

  // The landing page's demo: a scene with its zones already painted.
  const openDemo = async (project = demoProject) => {
    try {
      const doc = await loadProject(await (await fetch(project)).blob());
      if (useStore.getState().image) useStore.getState().newTab();
      useStore.getState().replaceDoc(doc);
      useStore.getState().selectZone(null);
      markSaved(useStore.getState().activeTab);
      useDemoTabs.setState((d) => ({ ids: [...d.ids, useStore.getState().activeTab] }));
      count("open", "demo");
      // Fitted once the editor has laid itself out around it.
      requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event("pixel-shader:fit"))));
    } catch (err) {
      useStore.getState().fail(`The demo couldn't be opened (${(err as Error).message})`);
    }
  };

  // The landing page's tutorial: the visitor's own art, and the tour from the top once it's open.
  const openTutorial = async (f: File) => {
    await openFile(f, f.name);
    if (useStore.getState().image) restartTour();
  };

  const dropHandlers = {
    onDragEnter: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      dragDepth.current++;
      setDragOver(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) e.preventDefault();
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragOver(false);
      openFiles(Array.from(e.dataTransfer.files));
    },
  };

  // Undo, redo, open, save, the extension and settings: over the inspector, or
  // in the header while the inspector is folded (on a tablet), so they're never
  // more than a tap away.
  const docActions = (
    <>
      <IconButton label={canUndo ? "Undo" : "Nothing to undo"} action="undo" disabled={!canUndo} onClick={() => useStore.getState().undo()}>
        <UndoIcon />
      </IconButton>
      <IconButton label={canRedo ? "Redo" : "Nothing to redo"} action="redo" disabled={!canRedo} onClick={() => useStore.getState().redo()}>
        <RedoIcon />
      </IconButton>
      <span aria-hidden className="mx-1.5 h-4 w-px bg-edge" />
      <IconButton label="Open image or project" action="open" onClick={() => fileInput.current?.click()}>
        <FolderIcon />
      </IconButton>
      <IconButton label="Save project" action="save" onClick={() => saveDocument()}>
        <SaveIcon />
      </IconButton>
      <ExtensionButton />
      {actionsInStage ? <span aria-hidden className="mx-1.5 h-4 w-px bg-edge" /> : <span className="flex-1" />}
      <IconButton label="Settings and shortcuts" action="settings" onClick={() => useStore.getState().set({ settingsOpen: true })}>
        <SettingsIcon />
      </IconButton>
    </>
  );

  // The editor is one sheet on the void, divided by hairlines that run from
  // edge to edge: columns | stage | inspector, header — body — timeline.
  // Each line is a 1px track of its own; a + sits where two of them cross.
  // Text, framed buttons and boxes sit 20px in from the lines; rows of
  // frameless icon buttons sit 12px in, so their icons land on the same 20px.
  return (
    <div
      // The landing page is black under its starfield; the editor and an empty tab sit on the editor's ground.
      className={cn("editor-grid h-screen", landing ? "bg-black" : "bg-void", landing ? "grid-rows-[minmax(0,1fr)]" : image ? "editor-rows" : "editor-rows-empty")}
      style={{
        "--timeline": `${timeline}px`,
        ...(unfolded && sizes.inspector && { "--col-panel": `${sizes.inspector}px` }),
        ...(image && !unfolded && { "--col-panel": `${RAIL}px` }),
        ...(full && { "--col-panel": "0px" }),
        // The landing page is one column at any width: the side column's fixed width would push a phone sideways.
        ...(landing && { gridTemplateColumns: "minmax(0, 1fr)" }),
      } as React.CSSProperties}
      data-panel={panelSide}
      {...dropHandlers}
    >
      {landing ? (
        <div className="col-span-full">
          {/* Until the saved tabs are back, just the void: the editor or the landing page follows. */}
          {restored && <Welcome onFile={(f) => openFile(f, f.name)} onDemo={openDemo} onTutorial={openTutorial} intro={intro.current === "play"} />}
        </div>
      ) : (
        <>
          {/* Header: logo and tabs over the stage; the document's actions and the inspector's fold over the inspector. */}
          {/* The first cell from the left leaves room for the window's buttons in the desktop app on macOS. */}
          <div data-lead={!image || full || panelSide !== "left" ? "" : unfolded ? undefined : "after-rail"} className={cn("titlebar row-start-1 flex min-w-0 items-center gap-2 px-5", !image || full ? "col-span-full" : "col-[stage]")}>
            <img src={logo} alt="Pixel Shader" className="pixelated mr-3 shrink-0" style={{ height: 11 * iconUnit(), width: "auto" }} />
            <TabBar />
            <span className="min-w-2 flex-1" />
            {image && !full && actionsInStage && <div className="flex shrink-0 items-center gap-0.5">{docActions}</div>}
            <AsepriteLink />
            <DesktopUpdate />
            {/* With nothing open, Support stays in the header; in the editor it sits beside Export. */}
            {!image && <SupportButton />}
          </div>
          {image && !full && (
            <div data-lead={panelSide === "left" && unfolded ? "" : undefined} data-under-buttons={panelSide === "left" && !unfolded ? "" : undefined} className={cn("titlebar col-[panel] row-start-1 flex min-w-0 items-center", unfolded ? "gap-0.5 px-3" : "justify-center")}>
              {unfolded && !actionsInStage && docActions}
              {unfolded && actionsInStage && <span className="flex-1" />}
              <PanelToggle />
            </div>
          )}

          {image ? (
            <>
              {!full && (unfolded ? <Inspector /> : <InspectorRail />)}
              {/* The nodes panel folds out beside the canvas (see NodesPanel); it sizes itself against this row. */}
              <div data-tour="stage" className="@container col-[stage] row-start-3 flex min-h-0 min-w-0">
                <Stage />
                {nodesOpen && !full && <Suspense fallback={null}><NodesPanel /></Suspense>}
              </div>
              <TimelinePanel />
            </>
          ) : (
            <div className="col-span-full row-start-3 min-h-0">
              {awaiting ? <AsepriteWaiting /> : <EmptyTab onFile={(f) => openFile(f, f.name)} onDemo={() => openDemo()} />}
            </div>
          )}

          <GridLines full={!!image} />
          {image && !full && unfolded && <ResizeHandle side="inspector" className="col-[line] row-span-3 row-start-3" />}
          {image && !full && <ResizeHandle side="timeline" className="col-[stage] row-start-4" />}
        </>
      )}
      <input
        ref={fileInput}
        type="file"
        accept="image/*,.json,.ase,.aseprite"
        multiple
        className="hidden"
        onChange={(e) => {
          openFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />

      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-accent/8 ring-4 ring-accent ring-inset">
          {/* On the landing page the drop field says it itself. */}
          {image && (
            <div className="border border-accent/60 bg-void px-5 py-3 text-center shadow-float">
              <div className="text-base font-medium text-accent">Drop to open in a new tab</div>
            </div>
          )}
        </div>
      )}
      {opening && (
        <div role="status" className="pointer-events-none fixed inset-x-0 bottom-24 z-[60] flex justify-center">
          <div className="flex items-center gap-2.5 border border-edge-strong bg-void px-4 py-2.5 text-small text-soft shadow-float">
            <span aria-hidden className="size-2 animate-pulse bg-accent" />
            Opening {opening}…
          </div>
        </div>
      )}
      <ExportDialog />
      <HelpDialog />
      <ArtNotice />
      <SettingsDialog />
      <Tour />
      <Toast />
    </div>
  );
}

/** The desktop app on macOS: the window's buttons sit at the header's left (desktop/preload.cjs marks it). */
function useTitlebarInset() {
  const read = () => document.documentElement.dataset.titlebar === "inset";
  const [inset, setInset] = useState(read);
  useEffect(() => {
    const o = new MutationObserver(() => setInset(read()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-titlebar"] });
    setInset(read()); // set between the render and now
    return () => o.disconnect();
  }, []);
  return inset;
}

/** Downloads the Aseprite extension, for animating straight from Aseprite. */
function ExtensionButton() {
  return (
    <IconButton
      label="Download the Aseprite extension"
      onClick={() => {
        const a = document.createElement("a");
        a.href = "/pixel-shader.aseprite-extension";
        a.download = "pixel-shader.aseprite-extension";
        a.click();
        count("extension");
      }}
    >
      <DownloadIcon />
    </IconButton>
  );
}

const TOOL_ACTIONS: Partial<Record<ActionId, Tool>> = {
  "tool.view": "view", "tool.brush": "brush", "tool.eraser": "eraser", "tool.wand": "wand", "tool.rect": "rect",
  "tool.lasso": "lasso", "tool.hand": "hand", "tool.pieces": "pieces",
};

function useHotkeys(fileInput: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    // Actions running while their key is held, by key, with how each ends.
    const held = new Map<string, () => void>();
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t instanceof Element && t.closest("input, textarea, select, [contenteditable]")) return;
      const s = useStore.getState();
      const mod = e.metaKey || e.ctrlKey;
      // Alt 1–9 switches tabs (by key position, so macOS Option characters
      // don't get in the way).
      const tabDigit = e.altKey && !mod && /^Digit([1-9])$/.exec(e.code);
      if (tabDigit) {
        const tab = s.tabs[Number(tabDigit[1]) - 1];
        if (tab) {
          e.preventDefault();
          s.switchTab(tab.id);
        }
        return;
      }
      const a = actionFor(e);
      if (!a) {
        if (mod || e.altKey || !s.image || s.exportOpen || s.helpOpen || s.settingsOpen) return;
        const digit = /^Digit([1-9])$/.exec(e.code);
        if (digit) {
          const z = [...s.zones].reverse()[Number(digit[1]) - 1];
          if (z) s.selectZone(z.id);
        }
        return;
      }

      // With a dialog up, only the dialogs' own keys work: nothing changes the document behind it.
      if ((s.exportOpen || s.helpOpen || s.settingsOpen) && a.id !== "help" && a.id !== "settings") return;
      if (!ANYWHERE.has(a.id)) {
        if (!s.image || s.exportOpen || s.helpOpen || s.settingsOpen) return;
        // Space and Enter on a button reached with the keyboard still press it;
        // after a click, the button just lets go of focus.
        if (t instanceof HTMLElement && (t instanceof HTMLButtonElement || t.getAttribute("role") === "slider" || t.getAttribute("role") === "button")) {
          if ((e.key === " " || e.key === "Enter") && t.matches(":focus-visible") && t.getAttribute("role") !== "slider") return;
          if (e.key === " " || e.key === "Enter") t.blur();
        }
      }
      // "?" for help types into nothing, so it keeps its key.
      if (a.id !== "help") e.preventDefault();
      if (a.hold) {
        const key = baseKey(e)!;
        if (e.repeat || held.has(key)) return;
        if (a.id === "compare.hold") {
          held.set(key, () => useStore.getState().set({ compare: false }));
          return s.set({ compare: true });
        }
        if (s.tool === "hand") return;
        const prev = s.tool;
        held.set(key, () => useStore.getState().tool === "hand" && useStore.getState().setTool(prev));
        return s.setTool("hand");
      }
      perform(a.id, open);
    };
    const open = () => fileInput.current?.click();
    const up = (e: KeyboardEvent) => {
      const key = baseKey(e);
      if (!key) return;
      held.get(key)?.();
      held.delete(key);
    };
    // Keys released while the window was in the background never send keyup.
    const blur = () => {
      for (const end of held.values()) end();
      held.clear();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [fileInput]);
}

/** Actions that work everywhere, even with nothing open. */
const ANYWHERE = new Set<ActionId>(["help", "settings", "undo", "redo", "open", "save", "export", "tab.new", "tab.close"]);

/** One action, from its key or the desktop app's menu bar. Hold actions are the keys' own. */
function perform(id: ActionId, open: () => void) {
  const s = useStore.getState();
  // With a dialog up, only the dialogs' own actions work: nothing changes the document behind it.
  if ((s.exportOpen || s.helpOpen || s.settingsOpen) && id !== "help" && id !== "settings") return;
  switch (id) {
    case "help":
      return s.set({ helpOpen: !s.helpOpen, settingsOpen: false });
    case "settings":
      return s.set({ settingsOpen: !s.settingsOpen, helpOpen: false });
    case "undo":
      return s.undo();
    case "redo":
      return s.redo();
    case "open":
      return open();
    case "save":
      return void saveDocument();
    case "export":
      return s.image && s.set({ exportOpen: true });
    case "tab.new":
      return s.newTab();
    case "tab.close": {
      const id = s.activeTab;
      return void confirmClose(id).then((ok) => ok && useStore.getState().closeTab(id));
    }
  }
  if (!s.image) return;
  const tool = TOOL_ACTIONS[id];
  if (tool) return s.setTool(tool);
  switch (id) {
    case "tool.picker": {
      const z = s.zones.find((zz) => zz.id === s.selectedZoneId);
      if (s.tool === "picker") return s.stopPick();
      if (!z) return s.notify("Select a zone first: the eyedropper picks its colour");
      if (!canColour(z)) return s.notify(`${getBehaviour(z.behaviour).label} keeps the art's colours here`);
      return s.startPick(z.id, "colour");
    }
    case "brush.smaller":
      return s.setBrushSize(s.brushSize - 1);
    case "brush.bigger":
      return s.setBrushSize(s.brushSize + 1);
    case "play":
      return s.setPlaying(!s.playing);
    case "frame.prev":
      return s.stepFrame(-1);
    case "frame.next":
      return s.stepFrame(1);
    case "fit":
      return window.dispatchEvent(new Event("pixel-shader:fit"));
    case "view.panels":
      return togglePanels();
    case "layer.group":
      return window.dispatchEvent(new Event("pixel-shader:group-layers"));
    case "zoom.in":
      return s.zoomAround(s.zoom * ZOOM_STEP);
    case "zoom.out":
      return s.zoomAround(s.zoom / ZOOM_STEP);
    case "zone.add":
      return s.set({ pickerOpen: !s.pickerOpen });
    case "zone.solo":
      return s.selectedZoneId && s.set({ solo: s.solo === s.selectedZoneId ? null : s.selectedZoneId });
    case "view.masks":
      return s.set({ showMasks: !s.showMasks });
    case "view.pieces":
      return s.set({ showPieces: !s.showPieces });
    case "zone.delete":
      return s.selectedZoneId && s.deleteZone(s.selectedZoneId);
    case "deselect":
      if (s.pickerOpen) return s.set({ pickerOpen: false });
      if (s.solo) return s.set({ solo: null });
      if (s.tool === "picker") return s.stopPick();
      if (s.tool !== "view") return s.setTool("view");
      return s.selectZone(null);
  }
}

/**
 * The hairlines between the editor's areas, each in its own 1px track so they
 * run from edge to edge, and a + in every cell where two of them cross. With
 * no picture open only the logo is divided from the tabs.
 */
function GridLines({ full }: { full: boolean }) {
  return (
    <>
      {full && <span aria-hidden className="col-[line] row-span-5 row-start-1 bg-edge" />}
      <span aria-hidden className="col-span-full col-start-1 row-start-2 bg-edge" />
      {full && (
        <>
          {/* The timeline sits under the stage; the inspector runs down past it. */}
          <span aria-hidden className="col-[stage] row-start-4 bg-edge" />
        </>
      )}
    </>
  );
}
