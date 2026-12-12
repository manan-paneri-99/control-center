import { describe, expect, it } from "vitest";
import { createCommandHandler } from "../src/commands";

const message = (text: string) => ({ chatId: "1", text });

describe("command handler", () => {
  const asked: string[] = [];
  const remembered: string[] = [];
  const calls: string[] = [];
  let editing = false;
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
    remember: (fact) => {
      remembered.push(fact);
      return { id: "abc123", file: "semantic", text: fact.trim() };
    },
    call: async () => void calls.push("call"),
    applyEdit: (text) => (editing ? { id: 3, kind: "decision", text } : undefined),
    cancelEdit: () => (editing ? { id: 3, kind: "decision", text: "Prep at 2:15." } : undefined),
    why: (id) =>
      id === 6
        ? {
            decisionId: 6,
            action: "alert_now",
            urgency: "high",
            reason: "Sumit asked for a call.",
            memoryVersion: "v1",
            memoryUsed: [{ id: "abc123", file: "semantic", text: "Sumit is a close friend" }],
          }
        : id === 7
          ? {
              decisionId: 7,
              action: "ignore",
              urgency: "low",
              reason: "Promo.",
              memoryVersion: "v1",
              memoryUsed: [],
            }
          : undefined,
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

  it("/remember stores the fact and confirms with its id", async () => {
    expect(await handle(message("/remember Sumit is a close friend"))).toBe(
      "Remembered [abc123] Sumit is a close friend",
    );
    expect(remembered).toEqual(["Sumit is a close friend"]);
  });

  it("/why shows the memory lines a decision used", async () => {
    expect(await handle(message("/why 6"))).toBe(
      "#6 alert_now (high): Sumit asked for a call.\n\nMemory used:\n[abc123] (semantic) Sumit is a close friend",
    );
    expect(await handle(message("/why #7"))).toBe(
      "#7 ignore (low): Promo.\n\nNo memory lines used.",
    );
    expect(await handle(message("/why 99"))).toBe("No decision #99.");
  });

  it("/call starts a call; the link arrives as its own message", async () => {
    expect(await handle(message("/call"))).toBeUndefined();
    expect(calls).toEqual(["call"]);
  });

  it("ignores other text", async () => {
    expect(await handle(message("hello"))).toBeUndefined();
  });

  it("takes plain text as the edit only while one is pending, and /cancel keeps the original", async () => {
    editing = false;
    expect(await handle(message("Prep at 2:30 instead."))).toBeUndefined();
    expect(await handle(message("/cancel"))).toBe("Nothing to cancel.");
    editing = true;
    expect(await handle(message("  Prep at 2:30 instead. "))).toBe(
      "Updated:\nPrep at 2:30 instead.",
    );
    expect(await handle(message("/cancel"))).toBe("Kept as it is:\nPrep at 2:15.");
    expect(await handle(message("/unknown"))).toBeUndefined();
    editing = false;
  });
});
