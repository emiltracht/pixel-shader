import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { touchOnly } from "./device";
import { NarrowNotice } from "./components/MobileNotice";
import { PixelCursor } from "./components/PixelCursor";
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
    <App />
    <NarrowNotice />
    {!touchOnly && <PixelCursor />}
  </StrictMode>,
);
