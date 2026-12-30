import { phoneOnly } from "./device";
// Every style of the first page, here rather than with what uses it, so index.html links them all.
// The pixel face is in styles.css. The smooth font, for anyone who finds the pixel one hard to read (Settings → Appearance).
import "@fontsource-variable/inter/wght.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "./styles.css";
import "./components/landing.css";

// Phones only get the landing page, so they don't download the editor. This stays tiny and
// index.html already preloads what it picks (vite.config.ts), so picking costs no time.
if (phoneOnly) import("./phone");
else import("./editor");
