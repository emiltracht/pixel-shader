import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { GuidePage } from "./components/Guide";
import { touchOnly } from "./components/MobileNotice";
import { PixelCursor } from "./components/PixelCursor";
// Same faces (the pixel one is in styles.css) and saved theme as the app.
// The smooth font, for anyone who finds the pixel one hard to read (Settings → Appearance).
import "@fontsource-variable/inter/wght.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "./styles.css";
import { startTheme } from "./theme";

startTheme();

// The guide on its own page (guide.html), linked from the landing page.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <GuidePage />
    {!touchOnly && <PixelCursor />}
  </StrictMode>,
);
