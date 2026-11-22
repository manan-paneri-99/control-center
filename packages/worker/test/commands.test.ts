import { describe, expect, it } from "vitest";
import { createCommandHandler } from "../src/commands";

const message = (text: string) => ({ chatId: "1", text });

describe("command handler", () => {
  const asked: string[] = [];
  const handle = createCommandHandler({
    ask: async (question) => {
      asked.push(question);
      return { text: "42", traceId: "abc" };
    },
    triageStats: () => ({
      byAction: { alert_now: 2, remind_at: 1, brief: 5, ignore: 12 },
      up: 3,
      down: 1,
    }),
  });

  it("answers /ping with pong", async () => {
    expect(await handle(message("/ping"))).toBe("pong");
  });

  it("sends /ask questions to the agent and includes the trace id", async () => {
    expect(await handle(message("/ask  meaning of life "))).toBe("42\n\ntrace: abc");
    expect(asked).toEqual(["meaning of life"]);
  });

  it("reports triage stats with the thumbs-up ratio", async () => {
    expect(await handle(message("/triage stats"))).toBe(
      [
        "Triage, last 7 days:",
        "alert_now 2 · remind_at 1 · brief 5 · ignore 12",
        "Feedback: 👍 3 / 👎 1 (75% 👍)",
      ].join("\n"),
    );
  });

  it("ignores other text", async () => {
    expect(await handle(message("hello"))).toBeUndefined();
  });
});
