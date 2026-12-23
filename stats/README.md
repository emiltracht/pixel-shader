# Pixel Shader usage stats

A Cloudflare Worker that counts what the app is used for, and a dashboard
to read the counts, behind a password.

## What is counted

The app (`src/stats.ts`) sends an event name and a short label:

| Event      | Label                                   | Sent when                       |
| ---------- | --------------------------------------- | ------------------------------- |
| `visit`    | the referring site, e.g. `itch.io`      | the app opens                   |
| `mode`     | the mode, e.g. `rain`                   | a zone is made or changes mode  |
| `export`   | `gif`, `sheet`, `zip`, `aseprite`, `to-aseprite` | an export is saved, or added to Aseprite through the link (saving a project isn't an export) |
| `open`     | `image`, `aseprite`, `project`, `demo`  | a file or the demo is opened    |
| `aseprite` | none                                    | the Aseprite link connects      |
| `artwork`  | none                                    | a picture with no zones on any layer gets one (again after all are deleted) |
| `extension`| none                                    | a download link or button for the Aseprite extension is used (app and guide) |
| `session`  | `under-1m`, `1-5m`, `5-15m`, `15-60m`, `over-1h` | the page closes: how long it was open |

A visit is one opening of the app, phones included (they get the landing
page only). It also counts the country Cloudflare puts on the request (Tor
and unknown are both `XX`). The worker
keeps one number per day, event and label (a D1 table, `counts`), nothing
else: no IP address, no ID, no cookie, no art, no file or layer names.
The worker accepts only each event's own labels (`LABELS` in
`src/index.ts`): a fixed list, or a mode from `MODES` in `src/labels.ts`
(anything else counts as `other`), so a file name can't get in; a
forged visit could still carry domain-shaped text such as `sprite.png`. The app
cuts a referrer to its site before sending it (`fromSite` in
`src/labels.ts`, `name.itch.io` → `itch.io`, since a subdomain can name
an account), and the worker cuts it again; one that isn't a domain name
counts as `other`. The counts are kept with no end date. A new mode needs
adding to `MODES` (`npm test` says so). Browsers with Global Privacy Control or Do Not
Track on send nothing. The privacy page (`public/datenschutz.html`,
section 6) says the same. Change both together.

Abuse limits: 60 events a minute per address (IPv6: per /64), and only
from `ALLOWED_ORIGINS`. The dashboard answers 30 requests a minute per
address, right password or not, and only over HTTPS.

## Deploy

```bash
cd stats
npm install
npx wrangler login                        # once
npx wrangler d1 create pixel-shader-stats --jurisdiction eu # kept in the EU; prints a database_id
```

Put that id in `wrangler.jsonc` (`database_id`; this repo has the live one), then:

```bash
npx wrangler secret put DASHBOARD_PASSWORD   # the dashboard's password
npx wrangler deploy
```

The table is created on the first request. `deploy` prints the address,
e.g. `https://pixel-shader-stats.<you>.workers.dev`. In Vercel (Project ›
Settings › Environment Variables) add `VITE_STATS_URL` = that address and
redeploy the app. Without it the app sends nothing.

## Dashboard

Open the worker's address. The browser asks for a user name (anything)
and the password. `?days=7`, `30` (default) or `90` picks the range.

## Local development

```bash
printf 'DASHBOARD_PASSWORD="test"\nALLOWED_ORIGINS="http://localhost:5173"\n' > .dev.vars
npm run dev    # on http://127.0.0.1:8787, with a local database
```

and `VITE_STATS_URL=http://127.0.0.1:8787` in the app's `.env.local`.
