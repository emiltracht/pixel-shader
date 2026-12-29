import { create } from "zustand";
import { baseName, download } from "./io";
import { saveProject } from "./persist";
import { useStore, type Doc } from "./store";

/**
 * Per tab: how many edits it has had, how many of them are saved (in a project file, or written
 * into Aseprite), how many are written into Aseprite, and, in the desktop app, the project file it
 * was last saved to.
 */
export const useSaved = create<{
  edits: Record<string, number>; saved: Record<string, number>; written: Record<string, number>; paths: Record<string, string>;
}>(() => ({ edits: {}, saved: {}, written: {}, paths: {} }));

export const unsaved = (id: string) => {
  const s = useSaved.getState();
  return (s.edits[id] ?? 0) !== (s.saved[id] ?? 0);
};

export const markEdited = (id: string) => useSaved.setState((s) => ({ edits: { ...s.edits, [id]: (s.edits[id] ?? 0) + 1 } }));

/** Saved up to edit `at` (taken when the save began: an edit made meanwhile stays unsaved). */
export const markSaved = (id: string, at = useSaved.getState().edits[id] ?? 0) =>
  useSaved.setState((s) => ({ saved: { ...s.saved, [id]: at } }));

/** Whether a sprite's tab has edits its sprite in Aseprite doesn't: a project file doesn't put them there. */
export const unwritten = (id: string) => {
  const s = useSaved.getState();
  return (s.edits[id] ?? 0) !== (s.written[id] ?? 0);
};

export const markWritten = (id: string, at = useSaved.getState().edits[id] ?? 0) =>
  useSaved.setState((s) => ({ written: { ...s.written, [id]: at } }));

/** Zones or layers that would be lost: an image on its own opens again from its file. */
export const hasWork = (d: Pick<Doc, "image" | "zones" | "layers">) => !!d.image && (d.zones.length > 0 || d.layers.length > 1);

/**
 * Saves the open tab as a project file: in the desktop app to the file it was saved to before
 * (a first save, or Save As, asks where); on the website, as a download. True once it's saved.
 */
export async function saveDocument(as = false): Promise<boolean> {
  const s = useStore.getState();
  if (!s.image) return false;
  const id = s.activeTab;
  const at = useSaved.getState().edits[id] ?? 0;
  const name = `${baseName(s.imageName)}.pxshader.json`;
  try {
    const blob = await saveProject(s);
    const desktop = window.pixelShaderDesktop;
    if (!desktop) {
      download(blob, name);
    } else {
      const path = await desktop.saveFile(as ? null : (useSaved.getState().paths[id] ?? null), name, new Uint8Array(await blob.arrayBuffer()));
      if (!path) return false;
      useSaved.setState((st) => ({ paths: { ...st.paths, [id]: path } }));
    }
    markSaved(id, at);
    return true;
  } catch (err) {
    useStore.getState().fail(`Couldn't save ${name} (${(err as Error).message})`);
    return false;
  }
}
