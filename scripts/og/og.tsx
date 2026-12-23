// The link preview (public/og.png): the landing page's backdrop, logo and
// heading, without the drop field or buttons. Rendered by scripts/og-image.mjs.
import { createRoot } from "react-dom/client";
import "../../src/styles.css";
import logo from "../../src/assets/logo.png";
import { Starfield } from "../../src/components/Starfield";
import { Headline } from "../../src/components/Welcome";

function Preview() {
  return (
    <div className="relative h-full overflow-hidden bg-void">
      <Starfield className="pointer-events-none absolute inset-0" />
      <main className="relative flex h-full items-center justify-center pb-4">
        <div className="w-full max-w-[600px]" style={{ zoom: 1.2 }}>
          <img src={logo} alt="" className="mx-auto pixelated" style={{ width: "auto", height: 25 }} />
          <Headline play={false} />
        </div>
      </main>
      {/* No typing cursor in the still. */}
      <style>{".animate-caret { display: none; }"}</style>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
