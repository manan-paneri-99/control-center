import type { Button } from "@jarvis/core";
import { applyEdit, createCall, openDb, recordCallTranscript, recordReview } from "@jarvis/store";
import { describe, expect, it } from "vitest";
import {
  deliverDecisions,
  deliverPending,
  handleDecisionAction,
  handleFeedbackAction,
} from "../src/notify";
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

describe("decision approval", () => {
  function reviewed() {
    const db = openDb(":memory:");
    const callId = createCall(db, {
      kind: "evening",
      localDate: "2026-12-13",
      scheduledAt: new Date("2026-12-13T15:00:00Z"),
      status: "link_sent",
    });
    recordCallTranscript(db, callId, [{ role: "user", text: "ok" }], []);
    const [decision, memory] = recordReview(
      db,
      callId,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "procedural", text: "Prefers 30-minute prep blocks" },
      ],
      [],
      "Talked about prep.",
      "t",
    ).ids as [number, number];
    return { db, decision, memory };
  }

  it("sends each proposed item once with ✅ ✏️ ❌ and stores the message id", async () => {
    const { db, decision } = reviewed();
    const sent: { text: string; buttons: Button[] }[] = [];
    const send = async (text: string, buttons: Button[]) => sent.push({ text, buttons }) + 100;

    await deliverDecisions(db, send);
    await deliverDecisions(db, send);

    expect(sent).toEqual([
      {
        text: "📌 Decision\n\nPrep at 2:15.",
        buttons: [
          { label: "✅", action: `dec:${decision}:ok` },
          { label: "✏️", action: `dec:${decision}:edit` },
          { label: "❌", action: `dec:${decision}:no` },
        ],
      },
      {
        text: "🧠 Remember (how you like things)\n\nPrefers 30-minute prep blocks",
        buttons: expect.any(Array),
      },
    ]);
    const ids = db.prepare("SELECT telegram_msg_id FROM decisions ORDER BY id").all();
    expect(ids.map((r) => r.telegram_msg_id)).toEqual([101, 102]);
  });

  it("records ✅ and ❌ taps, marks the chosen button, and hands only ✅ items on", async () => {
    const { db, decision, memory } = reviewed();
    const send = async () => {};
    const accepted: number[] = [];
    const onAccepted = (item: { id: number }) => void accepted.push(item.id);

    const ok = await handleDecisionAction(db, `dec:${decision}:ok`, send, onAccepted);
    const no = await handleDecisionAction(db, `dec:${memory}:no`, send, onAccepted);

    expect(ok?.toast).toBe("Confirmed.");
    expect(ok?.buttons?.map((b) => b.label)).toEqual(["✅ ✓", "✏️", "❌"]);
    expect(no?.toast).toBe("Dropped.");
    const rows = db.prepare("SELECT status FROM decisions ORDER BY id").all();
    expect(rows.map((r) => r.status)).toEqual(["confirmed", "rejected"]);
    expect(accepted).toEqual([decision]);
    expect(await handleDecisionAction(db, "dec:999:ok", send, onAccepted)).toEqual({
      toast: "Not found.",
    });
    expect(await handleDecisionAction(db, "fb:1:up", send, onAccepted)).toBeUndefined();
  });

  it("on ✏️ asks for the corrected text and waits for it", async () => {
    const { db, decision } = reviewed();
    const asked: string[] = [];

    const result = await handleDecisionAction(
      db,
      `dec:${decision}:edit`,
      async (text) => asked.push(text),
      () => {},
    );

    expect(result?.buttons?.map((b) => b.label)).toEqual(["✅", "✏️ ✓", "❌"]);
    expect(asked).toEqual([
      "Send the corrected text for:\nPrep at 2:15.\n\n/cancel to keep it as it is.",
    ]);
    expect(applyEdit(db, "Prep at 2:30.")?.text).toBe("Prep at 2:30.");
  });
});
