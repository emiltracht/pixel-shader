# Pixel Shader relay

A Cloudflare Worker that passes messages between the Aseprite extension
and the web app. Both sides connect to `/s/<session id>`; it forwards what
one sends to the other. Everything is end-to-end encrypted before it gets
here, so the relay can't read it, and it stores nothing (no logs either:
`observability` is off).

Runs on the free Workers plan (Durable Objects with SQLite storage, which
the free plan includes).

## Limits

So nobody can burn through the free plan's Durable Object quota:

- **Joins per address:** 20 a minute per IP address (IPv6: per /64), using
  Cloudflare's [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  (`ratelimits` in `wrangler.jsonc`). Past that, joining answers `429` with
  `Retry-After: 60`. Opening the link, reloading and reconnecting stay well
  below it. It's counted per Cloudflare location and forgets the address
  after the minute, so it caps bursts rather than keeping an exact count.
- **Sockets per session:** one live socket per side (`web`, `aseprite`). A
  new one for the same side takes over and the old one is closed with code
  `4000`, which is how a reloaded tab or a reconnect gets back in. A session
  holding 4 sockets (live plus replaced ones whose close hasn't been
  answered) refuses more with `429`.
- **Quiet sockets:** both sides ping every 30 s. A socket that has sent
  nothing, not even a ping, for 3 minutes is closed with code `4001`. Pings
  are answered without waking the session, and only the next check time is
  stored (a Durable Object alarm), never anything the peers send.
- **Traffic per address:** 2000 messages a minute over all of an address's
  sockets (a second rate limiting binding). The largest message the peers
  send (320 MiB in 192 KiB chunks) fits; a client holding many sessions open
  can't add them up to a flood.
- **Traffic per socket:** a budget that refills (`relay/src/index.ts`):
  room for two of the largest messages back to back, then 20 messages and
  4 MiB a second. Past it the socket is closed with `1008`.
- **Age:** a socket is closed after a day; both sides reconnect on their own.
- **Size:** 1 MB per message.

These keep one address from using up the quota on its own. If you host a
relay for many people, use the Workers Paid plan and set a usage alert under
Notifications.

## Deploy

```bash
cd relay
npm install
npx wrangler login     # opens the browser once to connect your Cloudflare account
npx wrangler deploy
```

`deploy` prints the address, e.g. `https://pixel-shader-relay.<you>.workers.dev`.
Use the `workers.dev` address (Aseprite's side connects without TLS, which a
custom domain with "Always Use HTTPS" would refuse).

Then in Vercel (Project › Settings › Environment Variables) add
`VITE_RELAY_URL` = that address and redeploy the app, so the app and the
extension it offers for download both know it.

`ALLOWED_ORIGINS` in `wrangler.jsonc` lists the sites that may join as the
app; add others (a preview deployment, a custom domain) there and deploy
again.

## Local development

```bash
echo 'ALLOWED_ORIGINS="http://localhost:5173"' > .dev.vars   # once: lets the local app join
npm run dev            # relay on http://127.0.0.1:8787
```

and `VITE_RELAY_URL=http://127.0.0.1:8787` in the app's `.env.local`. The
extension straight from `aseprite/pixel-shader/` uses
`http://localhost:5173` and `http://127.0.0.1:8787` (its `config.lua`); pick
*Browser* in *Edit › FX › Pixel Shader Settings…*.
