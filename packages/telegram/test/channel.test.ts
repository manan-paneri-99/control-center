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

function setup() {
  const bot = new Bot("test-token", { botInfo });
  const calls: { method: string; payload: unknown }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: true } as never;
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

  it("sends nothing when the handler has no reply", async () => {
    const { bot, calls, channel } = setup();
    channel.onReply(async () => undefined);

    await bot.handleUpdate(textUpdate("hello"));

    expect(calls).toEqual([]);
  });
});
