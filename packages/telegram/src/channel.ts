import type { Channel } from "@jarvis/core";
import type { Bot } from "grammy";

export function createTelegramChannel(bot: Bot, ownerChatId: string): Channel {
  bot.catch((err) => {
    console.error("telegram handler failed", err.error);
  });

  return {
    onReply(handler) {
      bot.on("message:text", async (ctx) => {
        if (String(ctx.chat.id) !== ownerChatId) {
          console.warn(`ignored message from chat ${ctx.chat.id}`);
          return;
        }
        const reply = await handler({ chatId: String(ctx.chat.id), text: ctx.message.text });
        if (reply) await ctx.reply(reply);
      });
    },
    async send(chatId, text) {
      await bot.api.sendMessage(chatId, text);
    },
    start() {
      return new Promise((resolve, reject) => {
        bot.start({ onStart: () => resolve() }).catch(reject);
      });
    },
    async stop() {
      await bot.stop();
    },
  };
}
