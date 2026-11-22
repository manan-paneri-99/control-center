import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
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
import { ASK_MODEL, TRIAGE_MODEL } from "./models";
import { listenForPushes } from "./pubsub";
import { createReminderJob } from "./reminders";
import { createScheduler, watchRenewalJob } from "./scheduler";
import { createSyncRunner } from "./sync";
import { createTriageJob, handleFeedbackAction } from "./triage-job";

const MEMORY_DIR = fileURLToPath(new URL("../../../memory/", import.meta.url));
const DB_PATH = fileURLToPath(new URL("../../../data/jarvis.db", import.meta.url));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const config = loadConfig(process.env);
const stopTracing = startTracing(config.langfuse);

mkdirSync(dirname(DB_PATH), { recursive: true });
const db = openDb(DB_PATH);
ensureMemoryFiles(MEMORY_DIR);

const models = createModels();
models.setProvider(anthropicProvider());

const channel = createTelegramChannel(new Bot(config.telegramBotToken), config.telegramOwnerChatId);
channel.onReply(
  createCommandHandler({
    ask: (question) =>
      promptTraced(
        createAgent(models, "anthropic", ASK_MODEL, "You are Jarvis. Answer briefly."),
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
const notifyOwner = (text: string, buttons?: Button[]) =>
  channel.send(config.telegramOwnerChatId, text, buttons);

const googleAuth = createGoogleClient(config.google, readRefreshToken());
const gmailSource = createGmailSource(
  gmail({ version: "v1", auth: googleAuth }).users,
  config.google.gmailTopic,
);
const syncGmail = createSyncRunner(db, gmailSource);

const heartbeat = createHeartbeat([gmailSource.id], {
  silenceMs: 12 * HOUR,
  maxFailures: 3,
  watchWarnMs: 24 * HOUR,
  startedAt: new Date(),
  lastEventAt: (source) => lastEventReceivedAt(db, source),
  watchExpiresAt: (source) => getCursor(db, source)?.watchExpiresAt,
  notify: (text) => notifyOwner(text),
});

const triageNow = createTriageJob({
  db,
  harness: "pi",
  loadMemory: () => loadMemory(MEMORY_DIR),
  triage: (event, memory) => triageEvent(models, TRIAGE_MODEL, event, { memory }),
  notify: notifyOwner,
});
const sendDueReminders = createReminderJob({ db, notify: notifyOwner });

async function runTriage(): Promise<void> {
  try {
    await triageNow();
    await heartbeat.syncSucceeded("triage");
  } catch (err) {
    await heartbeat.syncFailed("triage", err);
    throw err;
  }
}

async function runGmailSync(via: Via): Promise<void> {
  try {
    const inserted = await syncGmail(via);
    if (inserted > 0) console.log(`gmail: ${inserted} new events (${via})`);
    await heartbeat.syncSucceeded(gmailSource.id);
    if (inserted > 0) runTriage().catch((err) => console.error("triage failed", err));
  } catch (err) {
    await heartbeat.syncFailed(gmailSource.id, err);
    throw err;
  }
}

const scheduler = createScheduler(
  [
    { name: "gmail:catch-up-sync", everyMs: 15 * MINUTE, run: () => runGmailSync("sync") },
    watchRenewalJob(db, gmailSource, { renewWhenLeftMs: 6 * 24 * HOUR, everyMs: HOUR }),
    { name: "triage", everyMs: MINUTE, run: runTriage },
    { name: "reminders", everyMs: MINUTE, run: sendDueReminders },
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
