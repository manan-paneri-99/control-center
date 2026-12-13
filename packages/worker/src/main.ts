import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { inspect } from "node:util";
import { calendar } from "@googleapis/calendar";
import {
  createAgent,
  promptTraced,
  reviewCall,
  startTracing,
  triageEvent,
  writeBriefing,
} from "@jarvis/agents";
import { listUpcoming } from "@jarvis/calendar";
import { type Button, loadConfig, requireEnv } from "@jarvis/core";
import { createGoogleClient, readRefreshToken } from "@jarvis/gmail";
import { ensureMemoryFiles, loadMemory, remember } from "@jarvis/memory";
import {
  applyEdit,
  cancelEdit,
  decisionMemory,
  getCursor,
  lastCompletedCall,
  lastEventReceivedAt,
  logMemoryOp,
  openDb,
  openDecisions,
  recentNotices,
  triageStats,
  type Via,
} from "@jarvis/store";
import { createTelegramChannel } from "@jarvis/telegram";
import { Bot } from "grammy";
import { startCallApi } from "./call-api";
import { createCallLink, createCalls } from "./calls";
import { createCommandHandler } from "./commands";
import { buildConnector, REGISTRY } from "./connectors";
import { createHeartbeat } from "./heartbeat";
import {
  deliverDecisions,
  deliverPending,
  handleDecisionAction,
  handleFeedbackAction,
} from "./notify";
import { applyMemoryProposal, createReviewJob } from "./review";
import {
  CALL_API_PORT,
  CALL_SLOTS,
  createModelRegistry,
  DB_PATH,
  MEMORY_DIR,
  TIME_ZONE,
} from "./runtime";
import { createScheduler, type Job } from "./scheduler";
import { createSyncRunner, watchRenewalJob } from "./sync";
import { createTriageJob } from "./triage";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const config = loadConfig(process.env);

const redact = (text: string) =>
  text
    .replaceAll(config.telegramBotToken, "<telegram-token>")
    .replace(/bot\d+:[\w-]{30,}/g, "bot<redacted>");
const stamp = () => new Date().toISOString();
const rawLog = console.log;
const rawWarn = console.warn;
const rawError = console.error;
console.log = (...args: unknown[]) => rawLog(stamp(), ...args);
console.warn = (...args: unknown[]) => rawWarn(stamp(), ...args);
console.error = (...args: unknown[]) =>
  rawError(
    stamp(),
    ...args.map((a) => redact(typeof a === "string" ? a : inspect(a, { depth: 4 }))),
  );
process.on("uncaughtException", (err) => {
  console.error("uncaught exception", err);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.error("unhandled rejection", err);
  process.exit(1);
});
const stopTracing = startTracing(config.langfuse);

mkdirSync(dirname(DB_PATH), { recursive: true });
const db = openDb(DB_PATH);
ensureMemoryFiles(MEMORY_DIR);
const { models, roles } = createModelRegistry(process.env);

const channel = createTelegramChannel(new Bot(config.telegramBotToken), config.telegramOwnerChatId);
const send = (text: string, buttons?: Button[]) =>
  channel.send(config.telegramOwnerChatId, text, buttons);

const googleAuth = createGoogleClient(config.google, readRefreshToken());
const connectors = REGISTRY.map((row) =>
  buildConnector(row, { env: process.env, googleAuth, googleProjectId: config.google.projectId }),
);
const sources = new Map(connectors.map((c) => [c.source.id, c.source]));
const calendarEvents = calendar({ version: "v3", auth: googleAuth }).events;
const describe = (source: string, payload: unknown) =>
  sources.get(source)?.describe(payload) ?? [`(${source})`];

const livekit = requireEnv(process.env, [
  "LIVEKIT_URL",
  "LIVEKIT_API_KEY",
  "LIVEKIT_API_SECRET",
  "CALL_PAGE_URL",
]);
const calls = createCalls({
  db,
  slots: [...CALL_SLOTS],
  timeZone: TIME_ZONE,
  brief: async (kind, now) => {
    const previous = lastCompletedCall(db, new Date(now.getTime() - 16 * HOUR));
    const { briefing } = await writeBriefing(models, roles.briefing, {
      kind,
      now,
      timeZone: TIME_ZONE,
      memory: loadMemory(MEMORY_DIR).lines,
      calendar: await listUpcoming(calendarEvents, now, new Date(now.getTime() + DAY)),
      items: recentNotices(db, new Date(now.getTime() - DAY))
        .filter((n) => n.event.source !== "calendar")
        .map((n) => ({
          action: n.action,
          reason: n.reason,
          details: describe(n.event.source, n.event.payload),
        })),
      openDecisions: openDecisions(db),
      previousCall: previous && {
        kind: previous.kind,
        transcript: previous.transcript
          .map((l) => `${l.role === "user" ? "you" : "Jarvis"}: ${l.text}`)
          .join("\n"),
      },
    });
    return briefing;
  },
  link: (id) =>
    createCallLink(
      {
        url: livekit.LIVEKIT_URL,
        apiKey: livekit.LIVEKIT_API_KEY,
        apiSecret: livekit.LIVEKIT_API_SECRET,
        pageUrl: livekit.CALL_PAGE_URL,
      },
      id,
    ),
  send,
});

channel.onReply(
  createCommandHandler({
    ask: (question) =>
      promptTraced(
        createAgent(models, roles.ask, "You are Jarvis. Answer briefly."),
        "ask",
        question,
      ),
    triageStats: () => triageStats(db, new Date(Date.now() - 7 * DAY)),
    remember: (fact) => {
      const line = remember(MEMORY_DIR, fact);
      logMemoryOp(db, {
        op: "write",
        file: line.file,
        memoryVersion: loadMemory(MEMORY_DIR).version,
        excerpt: `[${line.id}] ${line.text}`,
        byComponent: "telegram:/remember",
      });
      return line;
    },
    why: (decisionId) => decisionMemory(db, decisionId),
    call: () => calls.callNow(),
    applyEdit: (text) => {
      const item = applyEdit(db, text);
      if (item) applyMemoryProposal(db, MEMORY_DIR, item);
      return item;
    },
    cancelEdit: () => cancelEdit(db),
  }),
);
channel.onAction(
  async ({ action }) =>
    handleFeedbackAction(db, action) ??
    (await handleDecisionAction(db, action, send, (item) =>
      applyMemoryProposal(db, MEMORY_DIR, item),
    )) ??
    (await calls.handleAction(action)),
);

const heartbeat = createHeartbeat(
  connectors.map((c) => ({ id: c.source.id, silenceMs: c.row.silenceMs })),
  {
    maxFailures: 3,
    watchWarnMs: DAY,
    startedAt: new Date(),
    lastEventAt: (source) => lastEventReceivedAt(db, source),
    watchExpiresAt: (source) => getCursor(db, source)?.watchExpiresAt,
    notify: (text) => send(text),
  },
);

const triageNow = createTriageJob({
  db,
  harness: "pi",
  describe,
  notify: (text) => send(text),
  loadMemory: () => loadMemory(MEMORY_DIR),
  triage: (event, memory) => triageEvent(models, roles.triage, event, { memory }),
});

const reviewCalls = createReviewJob({
  db,
  memoryDir: MEMORY_DIR,
  timeZone: TIME_ZONE,
  loadMemory: () => loadMemory(MEMORY_DIR),
  review: (input) => reviewCall(models, roles.review, input),
  notify: (text) => send(text),
});

async function tracked(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    await heartbeat.succeeded(name);
  } catch (err) {
    await heartbeat.failed(name, err);
    throw err;
  }
}

const runTriage = () =>
  tracked("triage", async () => {
    try {
      await triageNow();
    } finally {
      await deliverPending(db, send, describe);
    }
  });

const syncs = connectors.map((connector) => {
  const id = connector.source.id;
  const syncSource = createSyncRunner(db, connector.source);
  const run = (via: Via) =>
    tracked(id, async () => {
      const inserted = await syncSource(via);
      if (inserted === 0) return;
      console.log(`${id}: ${inserted} new events (${via})`);
      runTriage().catch((err) => console.error("triage failed", err));
    });
  return { connector, run };
});

const jobs: Job[] = [
  { name: "triage", everyMs: MINUTE, run: runTriage },
  { name: "calls", everyMs: MINUTE, run: () => tracked("calls", calls.tick) },
  {
    name: "review",
    everyMs: MINUTE,
    run: () =>
      tracked("review", async () => {
        try {
          await reviewCalls();
        } finally {
          await deliverDecisions(db, send);
        }
      }),
  },
  { name: "heartbeat", everyMs: 5 * MINUTE, run: () => heartbeat.check(new Date()) },
];
for (const { connector, run } of syncs) {
  const id = connector.source.id;
  jobs.push({
    name: `${id}:catch-up-sync`,
    everyMs: connector.row.catchUpEveryMs,
    run: () => run("sync"),
  });
  if (connector.renewWatchWhenLeftMs) {
    jobs.push(
      watchRenewalJob(db, connector.source, {
        renewWhenLeftMs: connector.renewWatchWhenLeftMs,
        everyMs: HOUR,
      }),
    );
  }
}
const scheduler = createScheduler(jobs, {
  onError: (job, err) => console.error(`job ${job} failed`, err),
});

const callApi = await startCallApi(db, CALL_API_PORT);
await channel.start();
for (const { connector, run } of syncs) {
  await run("sync").catch((err) =>
    console.error(`initial ${connector.source.id} sync failed`, err),
  );
}
scheduler.start();
const stopListeners = syncs.flatMap(({ connector, run }) =>
  connector.listen ? [connector.listen(() => run("push"))] : [],
);
console.log("jarvis worker started");

async function shutdown() {
  scheduler.stop();
  await Promise.all(stopListeners.map((stop) => stop()));
  await channel.stop();
  await callApi.close();
  db.close();
  await stopTracing();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
