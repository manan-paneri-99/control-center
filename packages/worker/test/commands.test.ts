import { describe, expect, it } from "vitest";
import { createCommandHandler } from "../src/commands";

const message = (text: string) => ({ chatId: "1", text });

describe("command handler", () => {
  const asked: string[] = [];
  const handle = createCommandHandler(async (question) => {
    asked.push(question);
    return { text: "42", traceId: "abc" };
  });

  it("answers /ping with pong", async () => {
    expect(await handle(message("/ping"))).toBe("pong");
  });

  it("sends /ask questions to the agent and includes the trace id", async () => {
    expect(await handle(message("/ask  meaning of life "))).toBe("42\n\ntrace: abc");
    expect(asked).toEqual(["meaning of life"]);
  });

  it("ignores other text", async () => {
    expect(await handle(message("hello"))).toBeUndefined();
  });
});
