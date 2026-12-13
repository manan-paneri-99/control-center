import { describe, expect, it } from "vitest";
import { createCall, recordCallTranscript } from "../src/calls";
import { openDb } from "../src/db";
import {
  answerDecision,
  applyEdit,
  cancelEdit,
  lastReviewedCall,
  markDecisionSent,
  openDecisions,
  recordReview,
  startEdit,
  unreviewedCalls,
  unsentDecisions,
} from "../src/decisions";

const ended = new Date("2026-12-13T15:30:00Z");

function setup() {
  const db = openDb(":memory:");
  const call = (kind: "evening" | "adhoc", status: "link_sent" | "missed") =>
    createCall(db, { kind, localDate: "2026-12-13", scheduledAt: ended, status });
  const done = call("evening", "link_sent");
  recordCallTranscript(db, done, [{ role: "user", text: "hi" }], [], ended);
  call("adhoc", "link_sent");
  call("adhoc", "missed");
  return { db, done };
}

describe("decisions store", () => {
  it("lists completed calls with a transcript that are not reviewed yet", () => {
    const { db, done } = setup();
    expect(unreviewedCalls(db)).toEqual([
      {
        id: done,
        kind: "evening",
        localDate: "2026-12-13",
        endedAt: ended,
        transcript: [{ role: "user", text: "hi" }],
      },
    ]);
  });

  it("stores the review and marks the call reviewed together", () => {
    const { db, done } = setup();
    const { ids } = recordReview(
      db,
      done,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "semantic", text: "Has an interview on Monday" },
      ],
      [],
      "Talked about prep.",
      "t1",
    );
    expect(ids).toHaveLength(2);
    expect(unreviewedCalls(db)).toEqual([]);
    const rows = db.prepare("SELECT kind, text, status, trace_id FROM decisions ORDER BY id").all();
    expect(rows.map((r) => [r.kind, r.text, r.status, r.trace_id])).toEqual([
      ["decision", "Prep at 2:15.", "proposed", "t1"],
      ["semantic", "Has an interview on Monday", "proposed", "t1"],
    ]);
  });

  it("rolls back when an item is invalid, leaving the call unreviewed", () => {
    const { db, done } = setup();
    expect(() =>
      recordReview(
        db,
        done,
        [
          { kind: "decision", text: "ok" },
          { kind: "bogus" as "decision", text: "x" },
        ],
        [],
        "Talked about prep.",
        "t",
      ),
    ).toThrow();
    expect(unreviewedCalls(db).map((c) => c.id)).toEqual([done]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM decisions").get()?.n).toBe(0);
  });

  it("open decisions are unanswered decisions only, not memory proposals or answered ones", () => {
    const { db, done } = setup();
    const {
      ids: [kept, confirmed],
    } = recordReview(
      db,
      done,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "decision", text: "Call Sumit." },
        { kind: "procedural", text: "No calls before 9" },
      ],
      [],
      "Talked about prep.",
      "t",
      ended,
    );
    db.prepare("UPDATE decisions SET status = 'confirmed' WHERE id = ?").run(confirmed as number);
    expect(openDecisions(db)).toEqual([
      { id: kept, callId: done, text: "Prep at 2:15.", createdAt: ended },
    ]);
  });

  it("tracks which proposed items were sent", () => {
    const { db, done } = setup();
    const [a, b] = recordReview(
      db,
      done,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "semantic", text: "Has an interview" },
      ],
      [],
      "Talked about prep.",
      "t",
    ).ids as [number, number];
    expect(unsentDecisions(db)).toEqual([
      { id: a, kind: "decision", text: "Prep at 2:15." },
      { id: b, kind: "semantic", text: "Has an interview" },
    ]);
    markDecisionSent(db, a, 7);
    expect(unsentDecisions(db).map((d) => d.id)).toEqual([b]);
    expect(
      db.prepare("SELECT telegram_msg_id FROM decisions WHERE id = ?").get(a)?.telegram_msg_id,
    ).toBe(7);
  });

  it("records answers, and edits one item at a time", () => {
    const { db, done } = setup();
    const [a, b] = recordReview(
      db,
      done,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "decision", text: "Call Sumit." },
      ],
      [],
      "Talked about prep.",
      "t",
    ).ids as [number, number];
    const status = (id: number) =>
      db.prepare("SELECT status, answered_at FROM decisions WHERE id = ?").get(id);

    expect(answerDecision(db, a, "rejected", ended)).toEqual({
      id: a,
      kind: "decision",
      text: "Prep at 2:15.",
    });
    expect(status(a)).toEqual({ status: "rejected", answered_at: ended.toISOString() });
    expect(answerDecision(db, 999, "confirmed")).toBeUndefined();

    expect(applyEdit(db, "nothing pending")).toBeUndefined();
    startEdit(db, a);
    startEdit(db, b);
    expect(status(a)?.status).toBe("proposed");
    expect(cancelEdit(db)).toEqual({ id: b, kind: "decision", text: "Call Sumit." });
    expect(status(b)?.status).toBe("proposed");

    startEdit(db, b);
    expect(applyEdit(db, "Call Sumit on Friday.", ended)).toEqual({
      id: b,
      kind: "decision",
      text: "Call Sumit on Friday.",
    });
    expect(status(b)).toEqual({ status: "edited", answered_at: ended.toISOString() });
    expect(cancelEdit(db)).toBeUndefined();
  });

  it("closes earlier decisions that are still unanswered, in the same transaction", () => {
    const { db, done } = setup();
    const [kept, changed, dropped, answered, memory] = recordReview(
      db,
      done,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "decision", text: "Call Sumit." },
        { kind: "decision", text: "Book a cab." },
        { kind: "decision", text: "Gym at 7." },
        { kind: "semantic", text: "Has a dog" },
      ],
      [],
      "Talked about prep.",
      "t",
    ).ids as [number, number, number, number, number];
    answerDecision(db, answered, "rejected");

    const next = createCall(db, {
      kind: "adhoc",
      localDate: "2026-12-14",
      scheduledAt: ended,
      status: "link_sent",
    });
    recordCallTranscript(db, next, [{ role: "user", text: "yes" }], [], ended);
    const { closed } = recordReview(
      db,
      next,
      [],
      [
        { id: kept, status: "confirmed" },
        { id: changed, status: "edited", text: "Call Sumit on Friday." },
        { id: dropped, status: "rejected" },
        { id: answered, status: "confirmed" },
        { id: memory, status: "confirmed" },
      ],
      "Talked about prep.",
      "t2",
      ended,
    );

    expect(closed.map((c) => c.id)).toEqual([kept, changed, dropped]);
    const rows = db.prepare("SELECT text, status, answered_at FROM decisions ORDER BY id").all();
    expect(rows.map((r) => [r.text, r.status, r.answered_at !== null])).toEqual([
      ["Prep at 2:15.", "confirmed", true],
      ["Call Sumit on Friday.", "edited", true],
      ["Book a cab.", "rejected", true],
      ["Gym at 7.", "rejected", true],
      ["Has a dog", "proposed", false],
    ]);
    expect(openDecisions(db)).toEqual([]);
  });

  it("returns the last reviewed call's summary and decisions with their status, not memory", () => {
    const { db, done } = setup();
    expect(lastReviewedCall(db, new Date("2026-12-13T00:00:00Z"))).toBeUndefined();
    const [kept, dropped, open] = recordReview(
      db,
      done,
      [
        { kind: "decision", text: "Prep at 2:15." },
        { kind: "decision", text: "Scenarios on Telegram." },
        { kind: "decision", text: "Call Sumit." },
        { kind: "semantic", text: "Has an interview on Monday" },
      ],
      [],
      "Planned prep.",
      "t",
    ).ids as [number, number, number];
    answerDecision(db, kept, "confirmed");
    answerDecision(db, dropped, "rejected");
    startEdit(db, open);
    expect(lastReviewedCall(db, new Date("2026-12-13T00:00:00Z"))).toEqual({
      kind: "evening",
      summary: "Planned prep.",
      decisions: [
        { text: "Prep at 2:15.", status: "confirmed" },
        { text: "Scenarios on Telegram.", status: "rejected" },
        { text: "Call Sumit.", status: "unanswered" },
      ],
    });
    expect(lastReviewedCall(db, new Date("2026-12-13T16:00:00Z"))).toBeUndefined();
  });
});
