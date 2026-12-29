/// <reference types="vite/client" />

/** Version of the Aseprite extension in this build (aseprite/pixel-shader/package.json). */
declare const __EXTENSION_VERSION__: string;

interface ImportMetaEnv {
  /** Relay that links the app with the Aseprite extension (https://…workers.dev). */
  readonly VITE_RELAY_URL?: string;
  /** Usage stats worker (stats/README.md); without it the app counts nothing. */
  readonly VITE_STATS_URL?: string;
}

/** A newer desktop app: downloaded and ready, or (macOS) to download from its release page. */
type DesktopUpdateState = { version: string; ready: true } | { version: string; download: true };

/** The Aseprite extension: the version this app ships, the one installed that it can update (null: none), and whether it keeps it up to date. */
type ExtensionState = { shipped: string; installed: string | null; keep: boolean };

/** A file the desktop app read from disk for the editor. */
type OpenedFile = { name: string; bytes: Uint8Array<ArrayBuffer> };

/** A file on the desktop app's start screen: its name, and its folder with home as ~. */
type RecentFile = { path: string; name: string; folder: string };

interface Window {
  /** Only in the desktop app (desktop/preload.cjs). */
  readonly pixelShaderDesktop?: {
    /** The object finder's model (src/aiSelect.ts); not on Intel Macs. */
    ai?: {
      /** Reads a layer, given as the model's input (src/aiSegment.ts modelInput), under `key`. */
      encode(key: string, w: number, h: number, rgb: Uint8Array): Promise<void>;
      /** The model's three guesses (3 × 256 × 256 mask logits) and how sure it is of each, for a click at (x, y) in the input's pixels. */
      decode(key: string, x: number, y: number): Promise<{ masks: Float32Array; scores: Float32Array }>;
      /** Stops the model and frees its memory. */
      release(): void;
    };
    onUpdate(callback: (state: DesktopUpdateState) => void): () => void;
    update(): void;
    /** Restart to update gave up ("busy": a window didn't answer, or edits kept coming) or couldn't install ("install"). Returns an unsubscribe. */
    onUpdateFailed(callback: (why: "busy" | "install") => void): () => void;
    /** Before restarting into an update: saves what autosave hasn't yet; rejects if it couldn't. Returns an unregister. */
    onFlush(flush: () => Promise<void>): () => void;
    /** Every edit: one that comes while (or after) a flush runs makes the app flush again before restarting. */
    edited(): void;
    /** The recent files now and on every change. Returns an unsubscribe. */
    onRecent(callback: (files: RecentFile[]) => void): () => void;
    /** A file the editor opened; listed if it came from disk. */
    remember(file: File): void;
    forget(path: string): void;
    /** Its name and bytes, or null if it isn't there any more (it's dropped from the list). */
    openRecent(path: string): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> } | null>;
    /**
     * The window is closing: resolves true once it may (each unsaved tab asked first), false to keep it open.
     * `shared`: tabs another window has open too (it restored the same autosave), which stay. Returns an unregister.
     */
    onClose(handler: (shared: string[]) => Promise<boolean>): () => void;
    /** Null when this app doesn't look after the extension (a dev run). */
    extension(): Promise<ExtensionState | null>;
    /** Whether the app keeps the extension in Aseprite up to date. */
    keepExtension(keep: boolean): Promise<ExtensionState | null>;
    /** Updates it now, or has Aseprite install it ("opened"). "current": the one there is new enough already. */
    updateExtension(): Promise<"updated" | "current" | "opened" | "failed">;
    /** The app updated the extension by itself, or couldn't. Returns an unsubscribe. */
    onExtension(callback: (what: "updated" | "failed") => void): () => void;
    /** Asks whether to save a tab before it closes (Save, Cancel, Don't Save). */
    askSave(name: string, aseprite: boolean): Promise<"save" | "cancel" | "discard">;
    /** Writes a project file: to `path` (one this app saved to before), or where the person picks. Its path, or null if they cancelled. */
    saveFile(path: string | null, name: string, bytes: Uint8Array): Promise<string | null>;
    /** The menu bar's state for this window (src/menu.ts). */
    setMenu(state: import("./menu").MenuState): void;
    /**
     * A menu bar item: an action, or "save.as", "aseprite.export", "tour", "guide", "recent" (with the file,
     * or null if it's gone), "files" (with the files picked in File › Open…). Returns an unsubscribe.
     */
    onMenu(callback: (id: import("./shortcuts").ActionId | "save.as" | "aseprite.export" | "tour" | "guide" | "recent" | "files", file?: OpenedFile | OpenedFile[] | null) => void): () => void;
  };
}
