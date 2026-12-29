import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Welcome } from "./components/Welcome";
import { startTheme } from "./theme";
import { startCounting } from "./stats";

// Phones get the landing page and gallery, with a note that the editor needs a bigger screen.

startTheme();
startCounting();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Welcome />
  </StrictMode>,
);
