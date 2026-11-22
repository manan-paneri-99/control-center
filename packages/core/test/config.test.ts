import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

const full = {
  TELEGRAM_BOT_TOKEN: "t",
  TELEGRAM_OWNER_CHAT_ID: "42",
  ANTHROPIC_API_KEY: "a",
  LANGFUSE_PUBLIC_KEY: "pk",
  LANGFUSE_SECRET_KEY: "sk",
  LANGFUSE_BASE_URL: "https://cloud.langfuse.com",
};

describe("loadConfig", () => {
  it("maps env vars to config", () => {
    expect(loadConfig(full)).toEqual({
      telegramBotToken: "t",
      telegramOwnerChatId: "42",
      langfuse: { publicKey: "pk", secretKey: "sk", baseUrl: "https://cloud.langfuse.com" },
    });
  });

  it("names every missing or empty variable", () => {
    expect(() =>
      loadConfig({ ...full, ANTHROPIC_API_KEY: "", LANGFUSE_SECRET_KEY: undefined }),
    ).toThrow("Missing environment variables: ANTHROPIC_API_KEY, LANGFUSE_SECRET_KEY");
  });
});
