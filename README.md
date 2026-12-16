# 🎅 Secret Santa

**Run your family's or office's Secret Santa in two minutes, on a server you control.**

Create a room (with a custom or random room code) and drop the link in the group chat. The first person to join becomes the room admin. Everyone signs up with their name, a secret PIN, a holiday icon, and a private wishlist, and can click `🚫` next to up to 3 people (family, partners, etc.) they shouldn't draw. When everyone is in, the admin draws Secret Santas — exclusions are respected, nobody gets themselves, and each person only ever sees their own match and that person's private wishlist.

![Admin view inside a Secret Santa room](docs/screenshots/admin-signed-in.png)

| The reveal | Signing up with Christmas icons |
|---|---|
| ![The reveal modal](docs/screenshots/secret-santa-modal.png) | ![Signing up for a room](docs/screenshots/user-signup.png) |
| **Home page** | **Participant view** |
| ![Home page](docs/screenshots/home.png) | ![Participant view inside a room](docs/screenshots/user-logged-in.png) |

## Features

- **No accounts.** People sign up with a name and a PIN (hashed with random-salted `scrypt`). Returning users just tap their name from the list and enter their PIN.
- **Admin controls.** The first registered user in a room is the admin — they can inspect (`🔍`) or remove other users' exclusions, remove participants before Secret Santas are drawn, generate 24-hour one-time PIN reset links (before or after), and trigger the draw when ready.
- **Family & partner exclusions.** Click `🚫` next to anyone in the roster to exclude them so you won't draw them (configurable per room, default 3 per person — opt-in per participant).
- **Private wishlists & anonymous nudges.** Wishlists are never shown publicly — only your assigned Secret Santa sees yours once Secret Santas are drawn, and they can send an anonymous nudge if your wishlist is still blank.
- **Christmas emoji icons** selectable at signup, with username-hashed accent colors and automatic text fallbacks on devices without emoji support.
- **Light & dark mode.** Follows your system theme by default with a top-right toggle.
- **Self-hosted & lightweight.** Runs locally with Node.js + Fastify + SQLite (or in Docker / Unraid) with zero external services.

## Configuration (`.env`)

All site customization and server flags are loaded from `.env` via `dotenv` (through [`santa.config.js`](santa.config.js)) so personal info stays out of Git.

```bash
cp .env.example .env
```

```dotenv
PORT=8787
DISABLE_NEW_ROOMS=false
DEFAULT_MAX_EXCLUSIONS=3
DEFAULT_MIN_PARTICIPANTS=3
SITE_NAME=The Smith Family Secret Santa
REVEAL_KICKER=🎄 The Elves Have Spoken! 🎄
```

- Set `DISABLE_NEW_ROOMS=true` after creating your room to block creating additional rooms.
- Set `DEFAULT_MAX_EXCLUSIONS` (default `3`) and `DEFAULT_MIN_PARTICIPANTS` (default & hard floor `3`) to set the initial defaults for new rooms; the room admin can edit both from **Room Settings** in the room banner while open.
- Every optional text override is listed in `DEFAULT_TEXT` in [`src/config.js`](src/config.js) and [`.env.example`](.env.example).

## Run Locally

Requires [Node.js](https://nodejs.org) 26 or newer.

```bash
npm install
cp .env.example .env   # Optional
npm run server         # Runs Fastify + static files at http://localhost:8787
```

Other scripts:

```bash
npm start                                       # Same as npm run server
npm run dev                                     # Runs with node --watch for auto-restart on server edits
npm test                                        # Runs unit and API tests
npm run smoke -- http://localhost:8787 --full   # End-to-end smoke test
npm run docker -- <registry> <tag>              # Build, tag, and push Docker image to your registry
```

The SQLite database is created automatically at `DB_PATH` (default `./santa.db` at the repo root, gitignored; overridden to `/data/santa.db` in Docker).

## Run With Docker / Unraid

### Build & Push To A Private Registry

```bash
npm run docker -- registry:5000 1.0.0
```

This runs [`docker.sh`](docker.sh) to build `secret-santa:<tag>`, tag it as `<registry>/secret-santa:<tag>`, and push it to your registry.

### Docker Compose (with Cloudflare Tunnel)

Pull the image you pushed with `npm run docker` and run it with a host bind mount (`./data` by default) and an internal `cloudflared` tunnel (no host ports exposed) — all variables in [`docker-compose.yml`](docker-compose.yml) read from host environment variables with sensible defaults:

```bash
REGISTRY=registry:5000 IMAGE_TAG=1.0.0 TUNNEL_TOKEN=<your-cloudflare-tunnel-token> docker compose up -d
```

In your Cloudflare Zero Trust tunnel settings, point your Public Hostname service URL to `http://secret-santa:8787`.

On Unraid (or any custom host path), set `REGISTRY`, `IMAGE_TAG`, `DATA_DIR`, `TUNNEL_TOKEN`, and any other overrides in your host/Compose environment (for example `DATA_DIR=/mnt/user/appdata/secret-santa`; `PUID`/`PGID` default to Unraid's `99:100`).

### Direct `docker run`

```bash
docker build -t secret-santa .
docker run -d \
  --name secret-santa \
  -p 8787:8787 \
  -e PUID=99 \
  -e PGID=100 \
  --env-file .env \
  -v /mnt/user/appdata/secret-santa:/data \
  secret-santa
```

Health check endpoint: `GET /healthz`.

## How It Works

| Part | File |
|---|---|
| Server entrypoint & lifecycle | [`src/server.js`](src/server.js) |
| Fastify API & static file serving | [`src/app.js`](src/app.js) |
| SQLite database (`node:sqlite`) | [`src/db.js`](src/db.js), [`schema.sql`](schema.sql) |
| The draw (constrained derangement solver) | [`src/solver.js`](src/solver.js) |
| Built-in Christmas icon set | [`src/icons.js`](src/icons.js) |
| `.env`-backed site text | [`santa.config.js`](santa.config.js), [`src/config.js`](src/config.js) |
| Front end (plain HTML, CSS and JS, no build step) | [`public/`](public) |
| Containerization | [`Dockerfile`](Dockerfile), [`docker-compose.yml`](docker-compose.yml), [`docker.sh`](docker.sh) |

## Fork & Changes

Forked from [MapleBudget/secret-santa](https://github.com/MapleBudget/secret-santa). Key changes in this fork:

- **Self-hosted Node.js + Fastify + SQLite:** Removed Cloudflare Workers / Wrangler / Durable Objects in favor of a standalone Fastify server (`src/app.js`, `src/server.js`) with filesystem SQLite (`node:sqlite`), `Dockerfile`, `docker-entrypoint.sh` (`PUID`/`PGID`), `docker.sh`, and a `docker-compose.yml` setup with `cloudflared`.
- **`.env` configuration:** Loaded site customization via `dotenv` so personal details stay out of Git, and added `DISABLE_NEW_ROOMS`, `DEFAULT_MAX_EXCLUSIONS`, and `DEFAULT_MIN_PARTICIPANTS` env vars.
- **Per-room settings & automatic DB migrations:** Stored `min_participants` (hard floor 3) and `max_exclusions` per room—editable by the room admin via the **Room Settings** modal in the room banner while open—and added versioned transactional SQLite migrations (`PRAGMA user_version`) that upgrade existing databases in place on startup.
- **Admin role & controls:** First user to join a room becomes admin; only the admin can edit room settings while open, trigger the draw (with confirmation), remove participants before the draw, inspect/remove other users' exclusions, and generate 24-hour one-time PIN reset links. Removed the `1/X Ready` / solo-confirmation workflow.
- **1-way family exclusions & bottleneck detection:** Replaced the single partner dropdown with per-user clickable `🚫` exclusions (configurable cap, default 3), Hall's Marriage Theorem bottleneck detection identifying overly-restricted users, and post-draw transactional integrity verification before SQLite commit.
- **Private wishlists & nudges:** Made wishlists private to each participant's Secret Santa after drawing, added blank-wishlist warnings, and added an anonymous wishlist nudge button in the reveal modal.
- **Auth & security:** Replaced username-derived SHA-256 PIN hashing with per-row random-salted `scrypt` (`3–20` char PINs), HMAC-SHA256 session tokens, and a Returning User participant picker (PIN-only login).
- **UI & theme:** Replaced character packs and audio/jingle features with 15 built-in Christmas emoji icons (with username+icon hashed accent colors and text fallbacks), custom room codes, an icy snowy blue/white theme with red/green accents, and system-default dark mode with a top-right toggle.

## License

[MIT](LICENSE) — preserves the original copyright and license notice from [MapleBudget/secret-santa](https://github.com/MapleBudget/secret-santa).
