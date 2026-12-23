import { cn } from "../ui/primitives";

/** Impressum, privacy and licences: plain pages, reachable from anywhere in the app. */
export function LegalLinks({ className, dim }: { className?: string; dim?: boolean }) {
  const link = dim ? "text-faint transition-colors hover:text-muted" : "text-muted hover:text-soft hover:underline";
  return (
    <nav className={cn("flex flex-wrap gap-x-4 gap-y-1 text-mini", className)}>
      <a className={link} href="/impressum.html" target="_blank" rel="noopener">Impressum</a>
      <a className={link} href="/datenschutz.html" target="_blank" rel="noopener">Datenschutz / Privacy</a>
      <a className={link} href="/third-party-licenses.txt" target="_blank" rel="noopener">Open-source licences</a>
    </nav>
  );
}
