// Which ports `npm run dev:tailnet` may use (scripts/dev-server.mjs). Kept
// apart from the command so the unit tests can check it without starting
// anything.

/**
 * The test slots `tailscale serve` already publishes on the tailnet: each
 * served port from 10000 up whose root proxies to a port on this machine.
 * The lower ones (443, 8443) are real apps, never test slots. Takes the
 * output of `tailscale serve status --json`.
 */
export function tailnetSlots(status) {
  const slots = [];
  for (const [hostPort, site] of Object.entries(status?.Web ?? {})) {
    const host = /^(.+):(\d+)$/.exec(hostPort);
    if (!host || Number(host[2]) < 10000) continue;
    const proxy = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(site?.Handlers?.["/"]?.Proxy ?? "");
    if (proxy) slots.push({ port: Number(proxy[1]), url: `https://${host[1]}:${host[2]}` });
  }
  return slots.sort((a, b) => a.port - b.port);
}

/** Without tailnet slots (the Mac): local ports, clear of the main checkout's 5173, 5180 and 5181. */
export const LOCAL_PORTS = Array.from({ length: 100 }, (_, i) => 5200 + i);
