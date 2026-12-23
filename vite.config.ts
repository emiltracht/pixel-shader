import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";

/**
 * The built app may only talk to itself, the Aseprite relay and the usage
 * stats worker (which keeps only short labels, stats/README.md), so even an
 * injected script couldn't send artwork anywhere else. (Left out of the dev
 * server, which needs its own hot-reload socket.)
 */
function contentSecurityPolicy(relay: string, stats: string): Plugin {
  // https://host wss://host, or for the desktop app's relay on this computer http://host ws://host.
  const r = relay ? new URL(relay) : null;
  const relaySources = r ? ` ${r.protocol}//${r.host} ${r.protocol.replace("http", "ws")}//${r.host}` : "";
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' data: blob:${relaySources}${stats ? ` ${new URL(stats).origin}` : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: (html) =>
      html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`),
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [react(), tailwindcss(), contentSecurityPolicy(env.VITE_RELAY_URL ?? "", env.VITE_STATS_URL ?? "")],
    // The Aseprite extension this app ships, so it can tell an older one to update.
    define: { __EXTENSION_VERSION__: JSON.stringify(JSON.parse(readFileSync("aseprite/pixel-shader/package.json", "utf8")).version) },
    // The app, and the guide on a page of its own.
    build: { rollupOptions: { input: { main: "index.html", guide: "guide.html" } } },
    // Scan both pages up front, or the dev server finds the guide's imports late and reloads it.
    optimizeDeps: { entries: ["index.html", "guide.html"] },
    // Reachable through `tailscale serve`, which proxies to 127.0.0.1 (Vite would pick ::1) with a *.ts.net host.
    server: { host: "127.0.0.1", allowedHosts: [".ts.net"] },
  };
});
