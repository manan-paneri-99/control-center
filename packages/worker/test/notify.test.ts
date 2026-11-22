import type { Button } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import { deliverPending, handleFeedbackAction } from "../src/notify";
import { createScheduler } from "../src/scheduler";
import { seed, triageAll } from "./fixtures";

const describeEmail = (_source: string, payload: unknown) => {
  const email = payload as { from: string; subject: string };
  return [`From: ${email.from}`, `Subject: ${email.subject}`];
};

function outbox() {
  const sent: { text: string; buttons: Button[] }[] = [];
  const send = async (text: string, buttons: Button[]) => void sent.push({ text, buttons });
  return { sent, send };
}

describe("deliverPending", () => {
  it("sends each alert once, with feedback buttons and the decision id", async () => {
    const db = seed(["urgent", "fyi", "promo"]);
    await triageAll(db);
    const { sent, send } = outbox();

    await deliverPending(db, send, describeEmail);
    await deliverPending(db, send, describeEmail);

    expect(sent).toEqual([
      {
        text: "🔴 Needs you now\nFrom: a@example.com\nSubject: urgent\n\nCard payment failed.\n\n#1",
        buttons: [
          { label: "👍", action: "fb:1:up" },
          { label: "👎", action: "fb:1:down" },
        ],
      },
    ]);
  });

  it("retries an alert whose send failed", async () => {
    const db = seed(["urgent"]);
    await triageAll(db);
    await expect(
      deliverPending(
        db,
        async () => {
          throw new Error("telegram down");
        },
        describeEmail,
      ),
    ).rejects.toThrow("telegram down");
    const { sent, send } = outbox();
    await deliverPending(db, send, describeEmail);
    expect(sent).toHaveLength(1);
  });

  it("sends a reminder at its time, or on the first tick after a long sleep, exactly once", async () => {
    const db = seed(["later"]);
    await triageAll(db);
    let t = new Date("2026-11-23T08:59:00Z").getTime();
    const { sent, send } = outbox();
    const scheduler = createScheduler(
      [
        {
          name: "deliver",
          everyMs: 60_000,
          run: () => deliverPending(db, send, describeEmail, new Date(t)),
        },
      ],
      { now: () => t, onError: () => {} },
    );

    await scheduler.tick();
    expect(sent).toHaveLength(0);
    t += 10 * 60 * 60 * 1000;
    await scheduler.tick();
    t += 60_000;
    await scheduler.tick();

    expect(sent.map((s) => s.text)).toEqual([
      "⏰ Reminder\nFrom: a@example.com\nSubject: later\n\nInvoice due.\n\n#1",
    ]);
  });
});

describe("handleFeedbackAction", () => {
  it("stores the latest verdict and marks the chosen button", async () => {
    const db = seed(["urgent"]);
    await triageAll(db);

    expect(handleFeedbackAction(db, "fb:1:down")?.buttons?.map((b) => b.label)).toEqual([
      "👍",
      "👎 ✓",
    ]);
    handleFeedbackAction(db, "fb:1:up");
    expect(
      db
        .prepare("SELECT verdict FROM feedback")
        .all()
        .map((r) => r.verdict),
    ).toEqual(["up"]);
    expect(handleFeedbackAction(db, "something-else")).toBeUndefined();
  });
});
