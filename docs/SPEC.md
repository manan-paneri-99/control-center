# jarvis — Spec

Status: **LOCKED v1 (2026-11-22).** Changes after this go through the decision log (section 9).
One phase at a time; each phase ends with its acceptance criteria checked and a short progress
note in `docs/progress/Pn.md`.

## 1. Goal

A personal chief-of-staff agent that:

- **calls me twice a day** (morning plan, evening review) as a browser voice call
  (Telegram link → LiveKit web page). Real phone calls are deferred.
- **listens all the time** to email, calendar and meeting transcripts, and pings me on Telegram
  when something needs me,
- **records every decision** in Telegram so there is a written log,
- **remembers** across days, with memory I can inspect.

Learning goals (the reason this exists, not side effects):

1. Agent architecture: loop, tools, context assembly, fast path vs slow path.
2. Harness choice: same tasks run through several harnesses, compared with data.
3. Memory in action: see what was stored, retrieved, and whether it changed the answer.
4. Data and observation: every event, decision and piece of feedback kept and traced, turned into evals.

## 2. Principles

- **P1. Never lose an event.** Receiving is separate from processing; push + catch-up sync + dedupe.
- **P2. Read-only by default.** Jarvis reads sources and messages me. Any action on my behalf
  (reply to email, accept invite) needs an explicit Telegram approval, and none exist in v1.
- **P3. Everything is traced.** Every LLM call goes to Langfuse. Every triage decision, memory
  read and memory write is a row I can query.
- **P4. Memory is inspectable.** v1 memory is plain files I can open and edit.
- **P5. Sources and channels are plugins.** Adding a source or channel = one adapter, no core changes.
- **P6. Secrets are referenced, never stored** in the DB, logs, traces or fixtures.

## 3. Architecture

```
SOURCES                         BUFFER (always up)                MAC WORKER (TypeScript, pi)                    OUTPUTS
───────                         ──────────────────                ───────────────────────────                    ───────
Gmail ── push ────────────────► Google Pub/Sub (pull sub) ──┐
Calendar ── watch ping ───────► Cloudflare Worker ─► CF Queue ┼─► consumer ─► event store (SQLite, append-only)
Wispr Flow ── poll (MCP) ───────────────────────────────────┘         │
catch-up sync (15 min): Gmail historyId, Calendar syncToken ──────────┤
                                                                      ▼
                                                    triage agent ─► alert / reminder / next briefing / ignore ─► Telegram
                                                    (cheap model)                                                  (alerts,
                                                                                                                   decisions,
                                                    scheduler ─► prep agent ─► briefing ─┐                         feedback)
                                                                                          ▼
                                     VOICE WORKER (Python, thin: LiveKit + smallest.ai) ─► LiveKit room ◄─ browser (Telegram link)
                                                                                          │
                                                    review agent ◄─ transcript ───────────┘
                                                      └─► memory update + decision log ─► Telegram

Memory: markdown files (v1).   Tracing: Langfuse.   Feedback (👍/👎) ─► labels ─► eval dataset.
```

Fast path vs slow path: the voice worker only talks (sub-second turns, no heavy tool use).
All slow work — gathering context, triage, memory writes — happens in TypeScript before or after the call.

## 4. Components

| Component          | Tech                                                                                 | Responsibility                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gmail buffer       | Google Pub/Sub pull subscription                                                     | Gmail `watch` publishes `{historyId}` notifications; Google holds them until the worker pulls. No public endpoint.                                                                               |
| Edge receiver      | Cloudflare Worker + Cloudflare Queue (free plan)                                     | Calendar push: check channel token, enqueue, return 200. Also serves the call page and mints LiveKit tokens. No business logic.                                                                  |
| Consumer           | TS, on Mac                                                                           | Pull from Pub/Sub and CF Queue (HTTP pull consumer). Notifications are "something changed" pings → run that source's incremental sync → insert `Event`s with dedupe → ack.                       |
| Source adapters    | TS                                                                                   | `Source { id; sync(cursor) → { events, nextCursor }; renewWatch?() }`. Gmail, Calendar, Wispr Flow in v1.                                                                                        |
| Catch-up sync      | TS                                                                                   | Every 15 min per source, `sync(cursor)` regardless of pushes. Catches dropped or expired pushes and anything older than queue retention.                                                         |
| Event store        | SQLite (one file)                                                                    | Append-only `events`; unique `(source, source_id)`.                                                                                                                                              |
| Triage agent       | pi, cheap model                                                                      | Per event: `{ urgency, action, remind_at?, reason, memory_used[] }`. Logged to `triage_decisions`.                                                                                               |
| Scheduler          | Inside the Node worker process                                                       | Fires reminders, call jobs, watch renewals and catch-up syncs from SQLite. On start/wake, runs anything overdue.                                                                                 |
| Process supervisor | launchd (one plist)                                                                  | Starts the worker at login, restarts it on crash. No pmset; the Mac is not woken for jobs.                                                                                                       |
| Memory (v1)        | Markdown files                                                                       | `memory/semantic.md` (facts about me), `memory/procedural.md` (how I like things), `memory/episodes/YYYY-MM-DD.md` (what happened). All reads/writes logged.                                     |
| Channel            | Telegram (long polling)                                                              | `Channel { send(msg, buttons?); onReply(handler) }`. WhatsApp later behind the same interface.                                                                                                   |
| Prep agent         | pi                                                                                   | Before a call: memory + today's events + open items → briefing (system prompt for the voice agent).                                                                                              |
| Voice worker       | Python (uv), LiveKit Agents, `livekit-plugins-smallestai` (Pulse STT, Lightning TTS) | Thin: joins the call room, talks from the briefing, posts the transcript back to the TS worker on localhost. No memory, no triage, no DB access. Connects out to LiveKit Cloud; no inbound port. |
| Call page          | Static page on the Cloudflare Worker, `livekit-client`                               | Opened from Telegram in the normal browser. Big **Join** button (unlocks mobile audio), mic in, agent audio out. Token valid only for that call's room, short TTL.                               |
| Review agent       | pi                                                                                   | After a call: transcript → decisions, tasks, memory updates; posts decision log to Telegram for ✅/✏️/❌.                                                                                        |
| Heartbeat          | TS                                                                                   | Telegram alert if: a source silent > N hours, a watch near expiry, queue backlog growing, sync failing.                                                                                          |
| Tracing            | Langfuse                                                                             | All LLM calls from TS and Python, tagged by component and run id.                                                                                                                                |

TS ↔ Python boundary (the only one): TS creates the room and dispatches the agent with
`{ call_id, briefing }`; Python returns `{ call_id, transcript, turn_latencies }` to
`POST http://localhost:<port>/calls/:id/transcript`.

Default models (pi is model-agnostic, so these are config): triage `claude-haiku-5-5`,
prep/review `claude-sonnet-5-5`, voice LLM chosen in P5 by measured latency.

## 5. Data model (SQLite)

- `events(id, source, source_id, kind, occurred_at, received_at, via[push|sync|poll], payload_json)` — unique `(source, source_id)`
- `source_cursors(source, cursor, watch_expires_at, updated_at)`
- `triage_decisions(id, event_id, model, harness, urgency, action, remind_at, reason, memory_used_json, trace_id, created_at)`
- `feedback(id, decision_id, verdict[up|down], note, created_at)`
- `reminders(id, decision_id, due_at, status, sent_at)`
- `calls(id, kind[morning|evening], scheduled_at, link_sent_at, started_at, ended_at, briefing, transcript, turn_latencies_json, status)`
- `decisions(id, call_id, text, status[proposed|confirmed|edited|rejected], telegram_msg_id, created_at)`
- `memory_ops(id, op[read|write], file, excerpt, by_component, trace_id, created_at)`

## 6. Mac as the worker (for now)

Accepted trade-off: free and simple; nothing runs while the Mac sleeps.

- **No event is lost while asleep:** Gmail notifications wait in Pub/Sub, Calendar pings in the CF
  Queue (24 h on the free plan). Beyond that, catch-up sync from the stored cursor on wake recovers
  everything.
- **Late, not lost:** alerts, reminders and call links due while asleep fire on wake. A call more
  than 60 min overdue becomes a Telegram "missed morning call — call now?" message instead.
- Worker = one Node process, kept alive by launchd. No pmset.
- Moving to a VPS later = run the same worker elsewhere; nothing else changes.

## 7. Phases

Each criterion is binary. "Verify" = the evidence the phase note must contain.

### P0 — Foundation

- C1. Repo: pnpm workspace (TS, strict, Biome, Vitest) + `voice/` Python project (uv, ruff, pytest).
- C2. `pnpm lint`, `pnpm typecheck`, `pnpm test`, `uv run ruff check`, `uv run pytest` exit 0.
- C3. Telegram bot replies `pong` to `/ping` via long polling from the Mac.
- C4. One LLM call through pi shows up as a trace in Langfuse.
- C5. `.env.example` lists every secret name; `.env` is gitignored; no secret in the repo.
- C6. Worker runs under launchd: killed with `kill -9`, it is back within 30 s.
- Verify: command outputs, bot log, Langfuse trace id, `launchctl print` output.

### P1 — Listener (Gmail end to end)

- C1. Google Cloud project + OAuth client in **production** publishing status (not testing), so the refresh token does not expire after 7 days. Gmail scope read-only.
- C2. Gmail `watch` → Pub/Sub topic → pull subscription; worker pulls, runs `history.list` from the stored `historyId`, stores `Event`s.
- C3. New mail reaches `events` within 1 min while the Mac is awake.
- C4. A redelivered notification or overlapping sync creates no duplicate (test).
- C5. Catch-up sync finds mail that arrived while Pub/Sub pulling was disabled (test + manual check).
- C6. Mac asleep ≥ 30 min, then wake: event count matches Gmail for that window.
- C7. Watch is renewed automatically before expiry (scheduler test with a fake clock).
- C8. Heartbeat alerts on Telegram when a source is silent beyond threshold (test with a short threshold).

### P2 — Triage + alerts + feedback

- C1. Every new event gets exactly one `triage_decisions` row with a reason.
- C2. Urgent → Telegram message within 1 min of ingest, with 👍/👎 buttons; taps stored in `feedback`.
- C3. `remind_at` decisions fire at the right time, and fire on wake if overdue (scheduler test with a fake clock).
- C4. Non-urgent items are queued for the next call briefing.
- C5. `/triage stats` on Telegram: counts by action, 👍/👎 ratio for the last 7 days.

### P3 — Memory v1 + inspector

- C1. Triage reads `semantic.md` / `procedural.md`; every read logged in `memory_ops`.
- C2. I can add a fact from Telegram (`/remember ...`); it appears in `semantic.md`.
- C3. Each triage decision lists which memory lines it used; `/why <decision>` shows them.
- C4. A before/after check: the same 20 recorded events triaged with and without memory, results stored and compared.

### P4 — More sources (and the webhook receiver)

- C1. Cloudflare Worker receives Calendar push pings, rejects a wrong channel token (test), enqueues, returns 200.
- C2. Worker pulls from the CF Queue; each ping triggers a Calendar `syncToken` sync; dedupe holds (test).
- C3. Calendar watch channels renewed before expiry; catch-up sync every 15 min; heartbeat covers Calendar.
- C4. Wispr Flow source: polls new meetings/transcripts over its MCP server (OAuth, refresh token stored by reference), stores them as events.
- C5. Adding each source touched only its adapter + config (checked in the diff).

### P5 — Voice calls (browser)

- C1. At configured times the scheduler creates a call and sends a Telegram message with a join link.
- C2. The link opens the call page in the phone's normal browser; Join starts audio; the agent joins and greets me. Tested on my actual phone.
- C3. Voice worker (Python) uses smallest.ai Pulse (STT) and Lightning (TTS) through LiveKit; conversation follows the briefing.
- C4. Join links expire (token TTL) and only work for that call's room (test).
- C5. Median response latency per turn measured and recorded per call (target < 1.5 s, measured, not assumed).
- C6. Full transcript stored in `calls`.
- C7. Missed call flow: link not opened in 30 min, or > 60 min overdue on wake → Telegram "call now?" prompt.

### P6 — Review agent + decision log

- C1. After each call, decisions are extracted and posted to Telegram, one message each with ✅ / ✏️ / ❌.
- C2. Taps update `decisions.status`; ✏️ accepts a corrected text reply.
- C3. Episodic memory file for the day is written; semantic/procedural updates are proposed on Telegram, applied only on ✅.
- C4. Next prep briefing includes open items from previous decisions.

### P7 — Harness comparison

- C1. A replay runner feeds recorded events (and transcripts) through triage/review implemented on:
  pi, Claude Agent SDK, OpenCode (`opencode serve`).
- C2. Eval set built from `feedback` + confirmed/edited `decisions` (≥ 50 labelled items).
- C3. Report per harness: accuracy vs labels, cost, latency, tool-call count, lines of glue code.
- C4. Written conclusion in `docs/harness-comparison.md`: which harness for which component, and why.

### Deferred (not scheduled)

- Real phone call via SIP: Plivo (Indian numbers, LiveKit guide), LiveKit region pinning to India.
  Agent code must stay unchanged.
- TODO (connectors): registry-driven connectors, as in Sortment. Each connector is a data row
  (id, kind, config/secret refs, schedule, enabled); a factory keyed by `kind` builds the `Source`.
  Replaces the Gmail-specific wiring in `packages/worker/src/main.ts` and the flat env list in
  `packages/core/src/config.ts`. Start simple, optimise later.
- WhatsApp channel; memory strategies compared (files vs vector vs summaries); approved write
  actions (draft replies); worker on a VPS; more sources (Strava, Slack, ...).

## 8. Research log (resolved 2026-11-22)

| Question                       | Finding                                                                                                                                                                                       | Effect                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Composio Gmail trigger latency | Polling with 15-min minimum interval since Mar 2026 ([changelog](https://docs.composio.dev/docs/changelog/2026/03/11))                                                                        | Gmail goes direct via Pub/Sub (D7)                            |
| Composio webhook signing       | HMAC-SHA256 over `id.timestamp.body`, at-least-once, stable `webhook-id` ([docs](https://docs.composio.dev/docs/webhook-verification))                                                        | Not used in v1; pattern reused for any future Composio source |
| Cloudflare Queue retention     | Free plan max 24 h; paid up to 14 days, default 4 ([limits](https://developers.cloudflare.com/queues/platform/limits))                                                                        | Free plan + catch-up sync (D15)                               |
| CF pull consumer limits        | ~5,000 msg/s per queue ([changelog](https://developers.cloudflare.com/changelog/2025-04-17-pull-consumer-limits/))                                                                            | No concern                                                    |
| Wispr Flow webhooks            | None found; remote MCP with account-wide OAuth ([docs](https://docs.wisprflow.ai/articles/9551372685-connect-an-mcp-client-to-wispr-flow-remote-mcp-server))                                  | Poll over MCP (P4)                                            |
| LiveKit Cloud free tier        | Build plan: 1,000 agent-session min/month (hard cap), 5 concurrent; limits for self-hosted agents to confirm in dashboard ([quotas](https://docs.livekit.io/deploy/admin/quotas-and-limits/)) | ~600 min/month expected; fits                                 |
| Telegram Mini App mic          | No official docs; reports of iOS in-app webview mic failures                                                                                                                                  | Plain link to normal browser + Join button (P5)               |
| smallest.ai in LiveKit TS      | Plugin is Python-only ([docs](https://docs.livekit.io/agents/models/tts/smallestai.md))                                                                                                       | Thin Python voice worker (D6)                                 |
| India outbound SIP             | Region pinning required; Twilio restricts India-to-India; Plivo has LiveKit guide ([pinning](https://docs.livekit.io/telephony/features/region-pinning/))                                     | Phone deferred; Plivo when revisited (D16)                    |
| pmset wake                     | Not needed                                                                                                                                                                                    | Dropped; late-not-lost scheduler (D17)                        |

Remaining "verify during build" items (not blockers): Google OAuth unverified-app behavior with
Gmail read-only scope for a single user (P1); Calendar watch channel max lifetime (P4); LiveKit
dispatch metadata size limit for the briefing (P5); iOS Safari mic behavior on my phone (P5).

## 9. Decision log

| #   | Decision                                                                         | Why                                                        | Trade-off                                  |
| --- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| D1  | Fresh start in this directory; old work archived to `../control-center-archive/` | Clean scope                                                | Previous gateway code not reused           |
| D2  | Voice calls (morning/evening) as the main interface                              | Lowest effort to use daily                                 | Hardest part to build                      |
| D3  | Telegram for alerts, decisions, feedback; WhatsApp later                         | Fastest bot setup, no public URL, buttons                  | Not where I already chat                   |
| D4  | pi for slow-path agents                                                          | Small, readable, model-agnostic harness                    | Less polish than Agent SDK                 |
| D5  | LiveKit Agents + smallest.ai for voice                                           | Official smallest.ai plugin; existing credits; open source | —                                          |
| D6  | TS for everything except a thin Python voice worker                              | smallest.ai plugin is Python-only; one narrow boundary     | Two toolchains                             |
| D7  | Gmail via Gmail API push → Pub/Sub pull subscription (replaces Composio)         | Near real time; Google buffers; no public endpoint         | GCP project + OAuth setup                  |
| D8  | Calendar via watch → Cloudflare Worker + Queue                                   | Real time; keeps the HA webhook pattern in the build       | One more platform                          |
| D9  | Push + 15-min catch-up sync + dedupe                                             | Pushes drop and expire; sync guarantees completeness       | Extra API calls                            |
| D10 | SQLite + scheduler inside the worker                                             | One inspectable file, no infra                             | Not multi-machine                          |
| D11 | Mac as worker for now                                                            | Free, no ops                                               | Nothing runs while asleep                  |
| D12 | Memory v1 as markdown files                                                      | Fully inspectable, shows its limits                        | Won't scale; replaced in later experiments |
| D13 | Listener → triage → Telegram before voice                                        | Useful + labelled data from week 1; voice is riskiest      | Calls arrive later                         |
| D14 | Browser call (Telegram link → LiveKit page)                                      | No telephony setup or number regulations                   | I tap a link instead of the phone ringing  |
| D15 | Cloudflare free plan                                                             | Catch-up sync covers > 24 h gaps                           | Relies on sync for long outages            |
| D16 | Phone calls deferred; Plivo when revisited                                       | Avoid India SIP regulation work now                        | No ringing phone in v1                     |
| D17 | Plain Node worker + launchd, no pmset                                            | Simplest; built-in supervisor only                         | Jobs due while asleep run late, on wake    |
