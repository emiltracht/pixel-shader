import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { NarrowNotice, phoneOnly, touchOnly } from "./components/MobileNotice";
import { PixelCursor } from "./components/PixelCursor";
import { Welcome } from "./components/Welcome";
// The pixel face is in styles.css. The smooth font, for anyone who finds the pixel one hard to read (Settings → Appearance).
import "@fontsource-variable/inter/wght.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "./styles.css";
import { useStore } from "./store";
import { startCompileWorker, startRenderPool } from "./runtime";
import { startTheme } from "./theme";
import { startCounting } from "./stats";

// Handy for poking at state from the console during development.
if (import.meta.env.DEV) (window as unknown as { __store: typeof useStore }).__store = useStore;

// The chosen theme, before anything is drawn.
startTheme();

// Zones compile in a worker so big masks never freeze the editor.
startCompileWorker();
startRenderPool();

startCounting();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {phoneOnly ? (
      // Phones get the landing page and gallery, with a note that the editor needs a bigger screen.
      <Welcome intro />
    ) : (
      <>
        <App />
        <NarrowNotice />
        {!touchOnly && <PixelCursor />}
      </>
    )}
  </StrictMode>,
);
