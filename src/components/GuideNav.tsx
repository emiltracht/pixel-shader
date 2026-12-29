import logo from "../assets/logo.png";

/** Where the guide lives. The landing page opens it in place (see Welcome); guide.html serves direct visits. */
export const GUIDE_PATH = "/guide.html";

/** Link handler that opens the guide in place: the landing page swaps to it on the popstate. */
export function openGuide(e: { preventDefault: () => void }) {
  e.preventDefault();
  history.pushState(history.state, "", GUIDE_PATH);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** Logo and the way back. With `onHome`, going back stays on the page (no reload). */
export function GuideHeader({ onHome }: { onHome?: () => void }) {
  const home = onHome
    ? (e: { preventDefault: () => void }) => {
        e.preventDefault();
        onHome();
      }
    : undefined;
  return (
    <header className="mx-auto flex w-full max-w-[920px] items-center justify-between gap-4 px-4 pt-8 sm:px-8">
      <a href="/" onClick={home} aria-label="Pixel Shader home">
        <img src={logo} alt="Pixel Shader" className="pixelated" style={{ width: "auto", height: 20 }} />
      </a>
      <a href="/" onClick={home} className="text-small text-muted transition-colors hover:text-fg">
        ← Open the app
      </a>
    </header>
  );
}
