import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { createAgent, promptTraced, startTracing } from "@jarvis/agents";
import { loadConfig } from "@jarvis/core";
import { createTelegramChannel } from "@jarvis/telegram";
import { Bot } from "grammy";
import { createCommandHandler } from "./commands";

const ASK_MODEL = "claude-haiku-5-5";

const config = loadConfig(process.env);
const stopTracing = startTracing(config.langfuse);

const models = createModels();
models.setProvider(anthropicProvider());

const channel = createTelegramChannel(new Bot(config.telegramBotToken), config.telegramOwnerChatId);
channel.onReply(
  createCommandHandler((question) =>
    promptTraced(
      createAgent(models, "anthropic", ASK_MODEL, "You are Jarvis. Answer briefly."),
      "ask",
      question,
    ),
  ),
);

async function shutdown() {
  await channel.stop();
  await stopTracing();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await channel.start();
console.log("jarvis worker started");
