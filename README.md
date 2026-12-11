# Restaurant QR Ordering System — Vercel deployment package

Live deployment of the Muse fullstack artifact
`restaurant-qr-ordering-system` (Demo Dhaba). The artifact itself stays
the source of truth; this package is a **build snapshot** of it. If the
artifact changes later, rebuild the client (`bun ./build.mjs` in `src/`)
and redeploy.

## What it is

One app, three screens, one backend:

- **Customer** — scans a table QR, opens that table's menu, orders. No login.
- **Counter / Owner** — PIN login (demo `1234`). Approves/rejects orders,
  serves ready ones, and owns the dashboard: tables + QR codes, menu
  editing, settings, staff PINs.
- **Kitchen** — separate PIN login (demo `0000`). Orders only: accepts an
  approved order (cooking — Pending on both screens), then marks it ready
  (Ready on both screens).

Order flow: `placed → approved → cooking → ready → served`
(counter can also reject/cancel a placed order). Transitions are enforced
server-side; wrong-role or wrong-state moves are rejected.

Demo data (auto-seeded on first load, never overwritten): **Demo Dhaba**,
5 tables, 12-dish sample Indian menu. Table tokens are unchanged from the
artifact — Table 2 is `52q8f6sakv`.

## How the Vercel version differs from the artifact

- **Client** (`public/`, built with Bun from `src/`): the Space runtime
  client is replaced by plain `fetch` POSTs to `/api/actions`
  (`src/client/src/api.ts`) and a local `QueryClient`
  (`src/client/src/main.tsx`). No behaviour change.
- **Server** (`api/actions.js` + `api/_lib/`): the 15 actions from the
  artifact's `server/src/actions.ts`, ported 1:1 — same request/response
  shapes, validation, Hindi error messages, role and transition rules.
  Drizzle/SQLite is replaced by a small store (`api/_lib/store.js`).
- **Persistence**: a private **Vercel Blob** store — one `data/catalog.json`
  (settings + tables + menu) and one object per order
  (`data/orders/<tableId>/<id>.json`), so two customers ordering at the
  same time never clobber each other. (Serverless `/tmp` does not persist,
  so it is not used for data.)
- **Sessions**: self-contained HMAC-signed tokens (`api/_lib/session.js`),
  24 h expiry, instead of database session rows. Logout just discards the
  token on the screen.
- **QR codes need no code change**: `qrPayload()` builds the QR from
  `window.location.href` + `?table=<token>`, so once the app serves from
  its real `https://<name>.vercel.app` URL, every QR automatically encodes
  that live URL. **Old printed QR cards must still be re-printed** — they
  encode the old temporary URL.

## Deploy (Vercel dashboard — no CLI needed)

Prerequisites: the Vercel account that already hosts `all-channels-hub`
(Hobby plan). **Known blocker (2026-12-11):** Vercel write calls from the
connected account fail with `403 … scope "shiv95248-4746s-projects"`.
Before the steps below, the team-access authorization must be approved
(see "Blocker" at the end). Do not buy anything — free tiers only.

1. **Create the Blob store** (Vercel dashboard → Storage → Create Store →
   Blob), name `restaurant-qr-orders`. Copy its `BLOB_READ_WRITE_TOKEN`.
2. **Import this folder as a project**: dashboard → Add New → Project →
   Import this directory (or push it to a repo and import that). Framework
   preset: **Other**. Root directory: this folder. No build command is
   needed (`public/` is already built); `npm install` runs automatically.
   Project name: `restaurant-qr-ordering-system`.
3. **Environment variable**: `BLOB_READ_WRITE_TOKEN` = the token from
   step 1. (Production scope is enough; Preview too if preview deploys
   are used.) Optional: `SESSION_SECRET` — a random string for signing
   staff tokens; if unset, the Blob token is used as the signing secret.
4. **Disable Vercel Authentication** (deployment protection) on the
   project, otherwise customers without a Vercel login cannot open the
   menu: Project → Settings → Deployment Protection → Vercel
   Authentication → Disabled.
5. **Deploy** (Production). Note the URL, e.g.
   `https://restaurant-qr-ordering-system.vercel.app`.

## Verify on the live URL (do all of these before calling it live)

1. Open the URL — the staff login screen loads (Counter / Kitchen choice).
2. Open `<url>/?table=52q8f6sakv` — **"Menu · Table 2"** with all **12
   dishes** and Add buttons.
3. Place a test order from Table 2, then walk it through:
   Counter login (`1234`) → approve → Kitchen login (`0000`) → cooking →
   ready → Counter → served. The order status must update on the
   customer's Table 2 view at each step.
4. Scan a table QR with Google Lens/Camera on a real phone — it must open
   the live menu URL (not a temporary/session URL).
5. Confirm the counter dashboard plays the sound + shows the banner when
   a new order arrives (first tap unlocks audio).

## Local dev / test

```sh
npm install
npm run build:client   # rebuilds public/ from src/ (needs Bun)
node server.js         # http://localhost:3000/ (file-backed store in data-live/)
```

The local server uses the same handler as the Vercel function, backed by
local JSON files (`./data-live/`, created from `data/seed.json` on first
run) when `BLOB_READ_WRITE_TOKEN` is unset. If the token IS set, the local
server talks to the real Blob store — only do that deliberately.

Verified locally 2026-12-11: getState (Demo Dhaba, 5 tables, 12 dishes),
placeOrder on Table 2 (₹760), full flow placed → approved → cooking →
ready → served, wrong-PIN and wrong-role rejections, anonymous visitors
see no orders. One bug found and fixed in testing: the HMAC session token
is ~100 chars, longer than the artifact's 80-char token limit — the limit
is now 200 in `api/_lib/actions.js`.

## Files

```
public/                 built client (index.html + assets/) — what Vercel serves
api/actions.js          POST /api/actions {action, args} -> {data} | {error}
api/_lib/actions.js     the 15 ported actions
api/_lib/store.js       Blob store (+ file store for local dev)
api/_lib/session.js     HMAC staff sessions
api/_lib/handler.js     shared dispatcher (Vercel + local server)
data/seed.json          Demo Dhaba seed (exact table tokens, 12 dishes)
src/                    build inputs (client copy + build.mjs) — NOT deployed
server.js               local dev server — NOT deployed
vercel.json             framework: null (static + serverless functions)
.vercelignore           keeps src/, server.js, data-live/ out of the deploy
```

## Known limitations

- The catalog is one document: two staff edits landing in the same second
  can overwrite each other (last write wins). Orders are one object each,
  so customer ordering never collides. Fine for one restaurant; not for
  heavy concurrent dashboard editing.
- Staff sessions cannot be revoked server-side (HMAC tokens); changing a
  PIN does not log out an already-logged-in screen until its 24 h token
  expires.
- Blob free-tier allowance was not verified from Vercel's docs; the store
  holds only a few KB of JSON for this restaurant, far below any paid
  threshold. If Vercel ever asks for a paid tier, stop and ask Shiv —
  do not buy.

## Blocker (2026-12-11, still open)

Vercel MCP write calls fail with `403: Not authorized … scope
"shiv95248-4746s-projects"` (same scope that blocked the All Channels Hub
MCP deploy on 2026-11-13; that one went through the browser dashboard
instead). The recovery guidance is: authorize team access for that team
(`authorize_team_access` with teamId `shiv95248-4746s-projects`) and show
Shiv the returned link; after he approves it, retry Blob-store creation,
then project creation, then deployment. The dashboard import in "Deploy"
above is the fallback that needs no MCP write access.
