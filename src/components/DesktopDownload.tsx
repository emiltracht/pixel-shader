import { useEffect, useRef } from "react";
import { ChevronIcon, DownloadIcon } from "../ui/icons";

/** The installers in the desktop app's latest release: desktop/package.json names them without a version. */
const LATEST = "https://github.com/emiltracht/pixel-shader/releases/latest/download/";
const SYSTEMS = [
  { name: "macOS", file: "Pixel-Shader-universal.dmg" },
  { name: "Windows", file: "Pixel-Shader-x64.exe" },
  { name: "Linux", file: "Pixel-Shader-x86_64.AppImage" },
];

/** The visitor's system first; macOS when it's none of the three. */
function bySystem(platform: string, userAgent: string) {
  const i = /win/i.test(platform) ? 1 : /linux/i.test(platform) && !/android/i.test(userAgent) ? 2 : 0;
  return [SYSTEMS[i], ...SYSTEMS.filter((_, j) => j !== i)];
}

export function DesktopDownload() {
  const nav = navigator as Navigator & { userAgentData?: { platform: string } };
  const systems = bySystem(nav.userAgentData?.platform || nav.platform || "", nav.userAgent);
  const menu = useRef<HTMLDetailsElement>(null);
  // A press outside closes the menu. Closing on blur alone loses the click in Safari and Firefox on
  // macOS: a link there doesn't take focus when pressed, so the menu shut before the click landed.
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const el = menu.current;
      if (el?.open && !el.contains(e.target as Node)) el.open = false;
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return (
    <details
      ref={menu}
      className="lp-download"
      onBlur={(e) => {
        // Tabbing out closes it; a press (no element taking focus) is left to the listener above.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.querySelector("summary")?.focus();
          e.currentTarget.open = false;
        }
      }}
    >
      <summary className="lp-primary"><DownloadIcon /> Download <ChevronIcon /></summary>
      <div>
        {systems.map(({ name, file }) => (
          <a key={file} href={LATEST + file}>Download for {name}</a>
        ))}
      </div>
    </details>
  );
}
