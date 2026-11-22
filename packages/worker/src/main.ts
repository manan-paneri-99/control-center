import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { gmail } from "@googleapis/gmail";
import { createAgent, promptTraced, startTracing, triageEvent } from "@jarvis/agents";
import { type Button, loadConfig } from "@jarvis/core";
import { createGmailSource, createGoogleClient, readRefreshToken } from "@jarvis/gmail";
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
import { createHeartbeat } from "./heartbeat";
import { deliverPending, handleFeedbackAction } from "./notify";
import { listenForPushes } from "./pubsub";
import { ASK_MODEL, createModelRegistry, DB_PATH, MEMORY_DIR, TRIAGE_MODEL } from "./runtime";
import { createScheduler } from "./scheduler";
import { createSyncRunner, watchRenewalJob } from "./sync";
import { createTriageJob } from "./triage";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const config = loadConfig(process.env);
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
const gmailSource = createGmailSource(
  gmail({ version: "v1", auth: googleAuth }).users,
  config.google.gmailTopic,
);
const syncGmail = createSyncRunner(db, gmailSource);

const heartbeat = createHeartbeat([gmailSource.id], {
  silenceMs: 12 * HOUR,
  maxFailures: 3,
  watchWarnMs: DAY,
  startedAt: new Date(),
  lastEventAt: (source) => lastEventReceivedAt(db, source),
  watchExpiresAt: (source) => getCursor(db, source)?.watchExpiresAt,
  notify: (text) => send(text),
});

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
      await deliverPending(db, send);
    }
  });

const runGmailSync = (via: Via) =>
  tracked(gmailSource.id, async () => {
    const inserted = await syncGmail(via);
    if (inserted === 0) return;
    console.log(`gmail: ${inserted} new events (${via})`);
    runTriage().catch((err) => console.error("triage failed", err));
  });

const scheduler = createScheduler(
  [
    { name: "gmail:catch-up-sync", everyMs: 15 * MINUTE, run: () => runGmailSync("sync") },
    watchRenewalJob(db, gmailSource, { renewWhenLeftMs: 6 * DAY, everyMs: HOUR }),
    { name: "triage", everyMs: MINUTE, run: runTriage },
    { name: "heartbeat", everyMs: 5 * MINUTE, run: () => heartbeat.check(new Date()) },
  ],
  { onError: (job, err) => console.error(`job ${job} failed`, err) },
);

await channel.start();
await runGmailSync("sync").catch((err) => console.error("initial gmail sync failed", err));
scheduler.start();
const stopPushes = listenForPushes({
  projectId: config.google.projectId,
  subscription: config.google.gmailSubscription,
  authClient: googleAuth,
  onPush: () => runGmailSync("push"),
});
console.log("jarvis worker started");

async function shutdown() {
  scheduler.stop();
  await stopPushes();
  await channel.stop();
  db.close();
  await stopTracing();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
