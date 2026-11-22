# jarvis

Personal chief-of-staff agent. Spec and decisions: `docs/SPEC.md`. Phase notes: `docs/progress/`.

## Layout

- `packages/core` — config, `Channel` interface
- `packages/telegram` — Telegram channel (grammY, long polling)
- `packages/agents` — pi agents + Langfuse tracing from pi events
- `packages/store` — SQLite event store (`data/jarvis.db`), migrations in `packages/store/migrations`
- `packages/gmail` — Gmail source (history sync, watch) and Google OAuth / Keychain helpers
- `packages/calendar` — Google Calendar source (sync token, watch channel)
- `packages/mcp` — generic MCP poll source + Keychain OAuth (used by the Wispr Flow connector)
- `packages/edge` — Cloudflare Worker that receives Calendar pushes into a Queue
- `packages/memory` — memory files (`memory/semantic.md`, `memory/procedural.md`, gitignored)
- `packages/worker` — the long-running process; connectors are rows in `packages/worker/src/connectors.ts`
- `voice/` — thin Python voice worker (P5)
- `ops/launchd/` — launchd job that keeps the worker running

## Setup

Requires Node ≥ 22.19, pnpm, and [uv](https://docs.astral.sh/uv/) (`~/.local/bin/uv`).

```sh
pnpm install
(cd voice && uv sync)
cp .env.example .env   # fill in the values
```

## Google setup (once)

1. Create a Google Cloud project. Enable **Gmail API**, **Google Calendar API** and **Cloud Pub/Sub API**.
2. OAuth consent screen: User type **External**, add yourself as a test user, then **Publish app**
   (status "In production"). In testing status, refresh tokens expire after 7 days.
3. Credentials → Create OAuth client ID → **Desktop app**. Put the client id/secret in `.env`.
4. Pub/Sub → create topic (e.g. `gmail`). On the topic, grant
   `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role.
5. Create a **pull** subscription on that topic (e.g. `gmail-worker`), retention 7 days.
6. Fill `GOOGLE_PROJECT_ID`, `GMAIL_PUBSUB_TOPIC` (`projects/<id>/topics/gmail`),
   `GMAIL_PUBSUB_SUBSCRIPTION` (`gmail-worker`) in `.env`.
7. `pnpm google:auth` — signs in (browser shows an "unverified app" warning; continue) and stores the
   refresh token in the macOS Keychain under `jarvis-google-refresh-token`.

## Cloudflare edge (once)

```sh
cd packages/edge   # with CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID exported
npx wrangler queues create jarvis-calendar --message-retention-period-secs 86400
npx wrangler queues consumer http add jarvis-calendar
npx wrangler deploy
printf '%s' "$CALENDAR_CHANNEL_TOKEN" | npx wrangler secret put CALENDAR_CHANNEL_TOKEN
```

Put the Worker URL + `/google/calendar` in `CALENDAR_WEBHOOK_URL` and the queue id
(`npx wrangler queues info jarvis-calendar`) in `CLOUDFLARE_QUEUE_ID`.

## MCP connectors (once per connector)

`pnpm mcp:auth wispr` — browser sign-in; credentials are stored in the Keychain as `jarvis-mcp-wispr`.

## Run

```sh
pnpm start             # foreground; Ctrl-C to stop
```

In Telegram:

- `/ping` → `pong`; `/ask <question>` → answer + Langfuse trace id
- `/triage stats` → last 7 days of triage decisions and feedback
- `/remember <fact>` → appends to `memory/semantic.md`
- `/why <decision id>` → the memory lines that decision used (ids shown as `#n` on alerts)

Memory: edit `memory/semantic.md` (facts about you) and `memory/procedural.md` (how you want things
handled) directly; one item per line starting with `- `. Triage reads both on every run.

Eval: `pnpm eval:memory [n]` re-triages the last n events (default 20) with and without memory and
prints which decisions changed (stored in `triage_experiments`).

## Run under launchd (starts at login, restarts on crash)

```sh
ops/worker.sh install   # write the plist with this repo + node path, then start
ops/worker.sh start | stop | restart | status | logs
```

Re-run `install` after moving the repo or changing Node versions.

## Look inside

- `pnpm logs` — follow `logs/worker.log`
- `pnpm db` — browse `data/jarvis.db` in Datasette (opens the browser; needs `uvx` on PATH)
Re-run the `sed` + `bootstrap` steps after moving the repo or changing Node versions.

## Checks

```sh
pnpm lint && pnpm typecheck && pnpm test
(cd voice && uv run ruff check && uv run pytest)
```
