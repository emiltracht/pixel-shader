import { exportToAseprite, useBridge } from "./bridge/session";
import { saveDocument, unsaved } from "./saved";
import { useStore } from "./store";

/**
 * Before a tab closes: true if nothing would be lost, or once it's saved or the person chose not
 * to. The desktop app asks the way a Mac app does (Save, Cancel, Don't Save), on that tab;
 * the website asks to confirm.
 */
export async function confirmClose(id: string): Promise<boolean> {
  if (!unsaved(id)) return true;
  const st = useStore.getState();
  const name = st.tabState(id)?.imageName || "Untitled";
  const desktop = window.pixelShaderDesktop;
  if (!desktop) return window.confirm(`Close “${name}”? Its zones and layers are only kept if you saved it as a project.`);
  if (st.activeTab !== id) st.switchTab(id);
  // A tab from Aseprite is saved by writing it back into the sprite.
  const b = useBridge.getState();
  const aseprite = b.tabId === id && b.status === "connected";
  const choice = await desktop.askSave(name, aseprite);
  if (choice !== "save") return choice === "discard";
  // Another sprite from Aseprite may have opened in front while the question was up: save this tab, not that one.
  const now = useStore.getState();
  if (!now.tabs.some((t) => t.id === id)) return false;
  if (now.activeTab !== id) now.switchTab(id);
  if (!aseprite) return (await saveDocument()) && !unsaved(id);
  const link = useBridge.getState();
  if (link.tabId !== id || link.status !== "connected") {
    now.fail(`“${name}” isn't linked to Aseprite any more. Save it as a project to keep it`);
    return false;
  }
  await exportToAseprite();
  return !unsaved(id);
}
