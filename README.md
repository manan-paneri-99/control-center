# jarvis

Personal chief-of-staff agent. Spec and decisions: `docs/SPEC.md`. Phase notes: `docs/progress/`.

## Layout

- `packages/core` — config, `Channel` interface
- `packages/telegram` — Telegram channel (grammY, long polling)
- `packages/agents` — pi agents + Langfuse tracing from pi events
- `packages/worker` — the long-running process that wires everything together
- `voice/` — thin Python voice worker (P5)
- `ops/launchd/` — launchd job that keeps the worker running

## Setup

Requires Node ≥ 22.19, pnpm, and [uv](https://docs.astral.sh/uv/) (`~/.local/bin/uv`).

```sh
pnpm install
(cd voice && uv sync)
cp .env.example .env   # fill in the values
```

## Run

```sh
pnpm start             # foreground; Ctrl-C to stop
```

In Telegram: `/ping` → `pong`; `/ask <question>` → answer + Langfuse trace id.

## Run under launchd (starts at login, restarts on crash)

```sh
mkdir -p logs
sed -e "s|__NODE__|$(which node)|" -e "s|__REPO__|$PWD|g" ops/launchd/com.jarvis.worker.plist \
  > ~/Library/LaunchAgents/com.jarvis.worker.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.jarvis.worker.plist
```

Stop: `launchctl bootout gui/$(id -u)/com.jarvis.worker`. Logs: `logs/worker.log`.
Re-run the `sed` + `bootstrap` steps after moving the repo or changing Node versions.

## Checks

```sh
pnpm lint && pnpm typecheck && pnpm test
(cd voice && uv run ruff check && uv run pytest)
```
