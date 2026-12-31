import { frameDurations } from "./aseWrite";

/** Browsers refuse canvases wider or taller than this. */
export const MAX_SHEET = 16384;

export interface SheetSpec {
  /** One frame of the art, before scaling. */
  w: number;
  h: number;
  scale: number;
  /** Frames in the loop. */
  count: number;
  /** Frames per line (0 = all in one line). */
  columns: number;
  /** Lines run top to bottom (columns of frames) instead of left to right. */
  vertical?: boolean;
}

/** Where each frame goes on the sheet: in lines, with more of them when one would be too long for a canvas. */
export function sheetLayout({ w, h, scale, count, columns, vertical }: SheetSpec) {
  const fw = w * scale, fh = h * scale;
  const wanted = columns > 0 ? Math.min(columns, count) : count;
  const along = Math.max(1, Math.min(wanted, Math.floor(MAX_SHEET / (vertical ? fh : fw))));
  const lines = Math.ceil(count / along);
  return {
    fw, fh,
    w: fw * (vertical ? lines : along),
    h: fh * (vertical ? along : lines),
    at: (i: number): [x: number, y: number] => {
      const line = Math.floor(i / along), k = i % along;
      return vertical ? [line * fw, k * fh] : [k * fw, line * fh];
    },
  };
}

/**
 * The sheet described the way Aseprite's own JSON export does (hash of frames, named by number), which engines
 * and their importers already read: where each frame is, how long it shows, and the loop as a tag.
 */
export function sheetData(spec: SheetSpec, loopSeconds: number, name: string, image: string) {
  const { fw, fh, w, h, at } = sheetLayout(spec);
  const durations = frameDurations(loopSeconds, spec.count);
  return {
    frames: Object.fromEntries(durations.map((duration, i) => {
      const [x, y] = at(i);
      return [String(i), {
        frame: { x, y, w: fw, h: fh },
        rotated: false,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: fw, h: fh },
        sourceSize: { w: fw, h: fh },
        duration,
      }];
    })),
    meta: {
      app: "https://www.pixel-shader.com",
      version: "1.0",
      image,
      format: "RGBA8888",
      size: { w, h },
      // Not the export's scale: engines take it for the art's resolution and would shrink the frames back.
      scale: "1",
      frameTags: [{ name, from: 0, to: spec.count - 1, direction: "forward", color: "#000000ff" }],
    },
  };
}
