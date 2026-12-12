import type { Button, Channel } from "@jarvis/core";
import { type Bot, GrammyError, InlineKeyboard } from "grammy";

function keyboard(buttons: Button[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const button of buttons) {
    if (button.url) kb.url(button.label, button.url);
    else kb.text(button.label, button.action ?? button.label);
  }
  return kb;
}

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
    onAction(handler) {
      bot.on("callback_query:data", async (ctx) => {
        const chatId = String(ctx.chat?.id);
        if (chatId !== ownerChatId) {
          console.warn(`ignored button tap from chat ${chatId}`);
          await ctx.answerCallbackQuery();
          return;
        }
        const result = await handler({ chatId, action: ctx.callbackQuery.data });
        await ctx.answerCallbackQuery(result?.toast);
        if (result?.buttons) {
          await ctx
            .editMessageReplyMarkup({ reply_markup: keyboard(result.buttons) })
            .catch((err) => {
              if (
                !(err instanceof GrammyError && err.description.includes("message is not modified"))
              ) {
                throw err;
              }
            });
        }
      });
    },
    async send(chatId, text, buttons) {
      const message = await bot.api.sendMessage(
        chatId,
        text,
        buttons ? { reply_markup: keyboard(buttons) } : undefined,
      );
      return message.message_id;
    },
    start() {
      return new Promise((resolve, reject) => {
        let started = false;
        bot
          .start({
            onStart: () => {
              started = true;
              resolve();
            },
          })
          .catch((err) => {
            if (!started) return reject(err);
            // Polling died after startup: rethrow so the process exits and launchd restarts it.
            throw err;
          });
      });
    },
    async stop() {
      await bot.stop();
    },
  };
}
