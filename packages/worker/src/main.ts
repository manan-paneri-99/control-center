import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { inspect } from "node:util";
import { createAgent, promptTraced, startTracing, triageEvent } from "@jarvis/agents";
import { type Button, loadConfig } from "@jarvis/core";
import { createGoogleClient, readRefreshToken } from "@jarvis/gmail";
import { ensureMemoryFiles, loadMemory, remember } from "@jarvis/memory";
import {
  decisionMemory,
  getCursor,
  lastEventReceivedAt,
  logMemoryOp,
  openDb,
  triageStats,
  type Via,
} from "@jarvis/store";
import { createTelegramChannel } from "@jarvis/telegram";
import { Bot } from "grammy";
import { createCommandHandler } from "./commands";
import { buildConnector, REGISTRY } from "./connectors";
import { createHeartbeat } from "./heartbeat";
import { deliverPending, handleFeedbackAction } from "./notify";
import { ASK_MODEL, createModelRegistry, DB_PATH, MEMORY_DIR, TRIAGE_MODEL } from "./runtime";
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
const rawError = console.error;
console.error = (...args: unknown[]) =>
  rawError(...args.map((a) => redact(typeof a === "string" ? a : inspect(a, { depth: 4 }))));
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
const models = createModelRegistry();

const channel = createTelegramChannel(new Bot(config.telegramBotToken), config.telegramOwnerChatId);
const send = (text: string, buttons?: Button[]) =>
  channel.send(config.telegramOwnerChatId, text, buttons);

channel.onReply(
  createCommandHandler({
    ask: (question) =>
      promptTraced(
        createAgent(models, ASK_MODEL, "You are Jarvis. Answer briefly."),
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
  }),
);
channel.onAction(async ({ action }) => handleFeedbackAction(db, action));

const googleAuth = createGoogleClient(config.google, readRefreshToken());
const connectors = REGISTRY.map((row) =>
  buildConnector(row, { env: process.env, googleAuth, googleProjectId: config.google.projectId }),
);
const sources = new Map(connectors.map((c) => [c.source.id, c.source]));
const describe = (source: string, payload: unknown) =>
  sources.get(source)?.describe(payload) ?? [`(${source})`];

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
  loadMemory: () => loadMemory(MEMORY_DIR),
  triage: (event, memory) => triageEvent(models, TRIAGE_MODEL, event, { memory }),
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
  db.close();
  await stopTracing();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
