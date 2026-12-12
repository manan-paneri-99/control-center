import { Bot } from "grammy";
import type { Update, UserFromGetMe } from "grammy/types";
import { describe, expect, it } from "vitest";
import { createTelegramChannel } from "../src/channel";

const botInfo: UserFromGetMe = {
  id: 1,
  is_bot: true,
  first_name: "jarvis",
  username: "jarvis_test_bot",
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

function textUpdate(text: string, chatId = 42): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: chatId, type: "private", first_name: "me" },
      from: { id: chatId, is_bot: false, first_name: "me" },
      text,
    },
  };
}

function callbackUpdate(data: string, chatId: number): Update {
  return {
    update_id: 2,
    callback_query: {
      id: "cb1",
      chat_instance: "ci",
      data,
      from: { id: chatId, is_bot: false, first_name: "me" },
      message: {
        message_id: 5,
        date: 0,
        chat: { id: chatId, type: "private", first_name: "me" },
        text: "alert",
      },
    },
  };
}

function setup() {
  const bot = new Bot("test-token", { botInfo });
  const calls: { method: string; payload: unknown }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    const result = method === "sendMessage" ? { message_id: 7 } : true;
    return { ok: true, result } as never;
  });
  return { bot, calls, channel: createTelegramChannel(bot, "42") };
}

describe("telegram channel", () => {
  it("passes chat id and text to the handler and sends its reply", async () => {
    const { bot, calls, channel } = setup();
    const seen: unknown[] = [];
    channel.onReply(async (message) => {
      seen.push(message);
      return "pong";
    });

    await bot.handleUpdate(textUpdate("/ping"));

    expect(seen).toEqual([{ chatId: "42", text: "/ping" }]);
    expect(calls).toEqual([
      { method: "sendMessage", payload: expect.objectContaining({ chat_id: 42, text: "pong" }) },
    ]);
  });

  it("ignores messages from any chat other than the owner", async () => {
    const { bot, calls, channel } = setup();
    const seen: unknown[] = [];
    channel.onReply(async (message) => {
      seen.push(message);
      return "pong";
    });

    await bot.handleUpdate(textUpdate("/ping", 7));

    expect(seen).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("sends buttons as an inline keyboard and returns the message id", async () => {
    const { calls, channel } = setup();
    const messageId = await channel.send("42", "alert", [
      { label: "👍", action: "fb:1:up" },
      { label: "👎", action: "fb:1:down" },
    ]);
    expect(calls).toEqual([
      {
        method: "sendMessage",
        payload: expect.objectContaining({
          chat_id: "42",
          text: "alert",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "👍", callback_data: "fb:1:up" },
                { text: "👎", callback_data: "fb:1:down" },
              ],
            ],
          },
        }),
      },
    ]);
    expect(messageId).toBe(7);
  });

  it("sends url buttons as links", async () => {
    const { calls, channel } = setup();
    await channel.send("42", "call", [{ label: "📞 Join", url: "https://edge.example/call#t" }]);
    expect(calls[0]?.payload).toEqual(
      expect.objectContaining({
        reply_markup: {
          inline_keyboard: [[{ text: "📞 Join", url: "https://edge.example/call#t" }]],
        },
      }),
    );
  });

  it("passes owner button taps to the handler, answers them and updates the buttons", async () => {
    const { bot, calls, channel } = setup();
    const seen: unknown[] = [];
    channel.onAction(async (event) => {
      seen.push(event);
      return { toast: "Saved", buttons: [{ label: "👍 ✓", action: "fb:1:up" }] };
    });

    await bot.handleUpdate(callbackUpdate("fb:1:up", 42));

    expect(seen).toEqual([{ chatId: "42", action: "fb:1:up" }]);
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery", "editMessageReplyMarkup"]);
    expect(calls[0]?.payload).toEqual(expect.objectContaining({ text: "Saved" }));
  });

  it("treats tapping an already-chosen button as a no-op", async () => {
    const bot = new Bot("test-token", { botInfo });
    bot.api.config.use(async (_prev, method) => {
      if (method === "editMessageReplyMarkup") {
        return {
          ok: false,
          error_code: 400,
          description: "Bad Request: message is not modified",
        } as never;
      }
      return { ok: true, result: true } as never;
    });
    const errors: unknown[] = [];
    const channel = createTelegramChannel(bot, "42");
    bot.catch((err) => void errors.push(err));
    channel.onAction(async () => ({ buttons: [{ label: "👍 ✓", action: "fb:1:up" }] }));

    await bot.handleUpdate(callbackUpdate("fb:1:up", 42));

    expect(errors).toEqual([]);
  });

  it("ignores button taps from other chats", async () => {
    const { bot, calls, channel } = setup();
    const seen: unknown[] = [];
    channel.onAction(async (event) => {
      seen.push(event);
      return undefined;
    });

    await bot.handleUpdate(callbackUpdate("fb:1:up", 7));

    expect(seen).toEqual([]);
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });

  it("sends nothing when the handler has no reply", async () => {
    const { bot, calls, channel } = setup();
    channel.onReply(async () => undefined);

    await bot.handleUpdate(textUpdate("hello"));

    expect(calls).toEqual([]);
  });
});
