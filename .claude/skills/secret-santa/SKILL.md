---
name: secret-santa
description: Run, customize and containerize this self-hosted Secret Santa app locally or with Docker/Unraid. Use when the user wants to configure .env settings, change site text, or run/verify the server.
---

# Secret Santa: Run And Customize

This repo is a self-hosted Node.js app using Fastify (`src/app.js`, `src/server.js`), static files in `public/`, built-in Christmas emoji icons in `src/icons.js`, and a local SQLite database (`src/db.js`, `schema.sql`). Site customization is loaded from `.env` via `dotenv` in `santa.config.js`.

## 1. Check The Basics

```bash
node --version   # Needs Node 26+
npm install
npm test
```

## 2. Configure `.env` (or Host Env Vars for Compose)

Copy `.env.example` to `.env` for local runs (`.env` is gitignored):

- `SITE_NAME`, `REVEAL_KICKER`, etc.: optional text overrides (listed in `DEFAULT_TEXT` in `src/config.js`).
- `DISABLE_NEW_ROOMS=true`: block creating additional rooms once yours is created.
- `DEFAULT_MAX_EXCLUSIONS=3`: default max 1-way exclusions per participant for new rooms (editable per-room).
- `DEFAULT_MIN_PARTICIPANTS=3`: default minimum participants required before drawing for new rooms (hard floor `3`, editable per-room).
- `PORT` (default `8787`), `DB_PATH` (default `./santa.db`, `/data/santa.db` in Docker), `SESSION_SECRET` (optional; auto-generated and persisted in SQLite).
- Docker/Unraid Compose: `REGISTRY`, `IMAGE_TAG`, `DATA_DIR`, `PUID` (default `99`), `PGID` (default `100`), `TUNNEL_TOKEN`.

## 3. Run Locally Or With Docker

```bash
npm run server                      # Local Fastify server on http://localhost:8787
npm run dev                         # Auto-restart on server changes
npm run docker -- registry:5000 1.0 # Build, tag, and push Docker image
docker compose up -d                # Run app + cloudflared tunnel from registry image
```

Verify a running instance:

```bash
node scripts/smoke-test.mjs http://localhost:8787          # Read-only check
node scripts/smoke-test.mjs http://localhost:8787 --full   # Full room + draw check
```
