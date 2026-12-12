import { describe, expect, it } from "vitest";
import { openDb } from "../src/db";
import { recordSync } from "../src/events";
import {
  dueReminders,
  MAX_TRIAGE_ATTEMPTS,
  markAlertSent,
  markReminderSent,
  type NewDecision,
  pendingAlerts,
  pendingBriefItems,
  recentNotices,
  recordDecision,
  recordFeedback,
  recordTriageFailure,
  triageStats,
  untriagedEvents,
} from "../src/triage";

function setup(ids: string[]) {
  const db = openDb(":memory:");
  recordSync(
    db,
    "gmail",
    ids.map((id) => ({
      sourceId: id,
      kind: "email",
      occurredAt: new Date("2026-11-22T08:00:00Z"),
      payload: { subject: id },
    })),
    "push",
    "1",
  );
  const [first, second, third] = untriagedEvents(db, 10).map((e) => e.id);
  return { db, eventIds: [first, second, third] as number[] };
}

const decision = (eventId: number, extra: Partial<NewDecision> = {}): NewDecision => ({
  eventId,
  model: "m",
  harness: "pi",
  promptHash: "h",
  urgency: "normal",
  action: "ignore",
  reason: "noise",
  memoryUsed: [],
  ...extra,
});

describe("triage store", () => {
  it("lists only events without a decision, in order", () => {
    const { db, eventIds } = setup(["a", "b", "c"]);
    recordDecision(db, decision(eventIds[1] as number));
    expect(untriagedEvents(db, 10).map((e) => e.payload)).toEqual([
      { subject: "a" },
      { subject: "c" },
    ]);
  });

  it("allows exactly one decision per event", () => {
    const { db, eventIds } = setup(["a"]);
    recordDecision(db, decision(eventIds[0] as number));
    expect(() => recordDecision(db, decision(eventIds[0] as number))).toThrow(/UNIQUE/);
  });

  it("rejects remind_at without a time, and a time on other actions", () => {
    const { db, eventIds } = setup(["a", "b"]);
    expect(() =>
      recordDecision(db, decision(eventIds[0] as number, { action: "remind_at" })),
    ).toThrow(/CHECK/);
    expect(() =>
      recordDecision(db, decision(eventIds[1] as number, { remindAt: new Date() })),
    ).toThrow(/CHECK/);
    expect(untriagedEvents(db, 10)).toHaveLength(2);
  });

  it("keeps alerts pending until marked sent", () => {
    const { db, eventIds } = setup(["a", "b"]);
    const id = recordDecision(db, decision(eventIds[0] as number, { action: "alert_now" }));
    recordDecision(db, decision(eventIds[1] as number));
    expect(pendingAlerts(db).map((n) => [n.decisionId, n.event.payload])).toEqual([
      [id, { subject: "a" }],
    ]);
    markAlertSent(db, id);
    expect(pendingAlerts(db)).toEqual([]);
  });

  it("returns reminders once due, including long-overdue ones, until sent", () => {
    const { db, eventIds } = setup(["a", "b"]);
    recordDecision(
      db,
      decision(eventIds[0] as number, {
        action: "remind_at",
        remindAt: new Date("2026-11-23T09:00:00Z"),
      }),
    );
    recordDecision(
      db,
      decision(eventIds[1] as number, {
        action: "remind_at",
        remindAt: new Date("2026-11-24T09:00:00Z"),
      }),
    );
    expect(dueReminders(db, new Date("2026-11-23T08:59:00Z"))).toEqual([]);
    const due = dueReminders(db, new Date("2026-11-25T00:00:00Z"));
    expect(due.map((r) => r.event.payload)).toEqual([{ subject: "a" }, { subject: "b" }]);
    markReminderSent(db, due[0]?.reminderId as number);
    expect(dueReminders(db, new Date("2026-11-25T00:00:00Z"))).toHaveLength(1);
  });

  it("lists brief items for the next call", () => {
    const { db, eventIds } = setup(["a", "b"]);
    recordDecision(db, decision(eventIds[0] as number, { action: "brief" }));
    recordDecision(db, decision(eventIds[1] as number));
    expect(pendingBriefItems(db).map((n) => n.event.payload)).toEqual([{ subject: "a" }]);
  });

  it("lists recent non-ignored decisions with their action", () => {
    const { db, eventIds } = setup(["a", "b", "c"]);
    recordDecision(
      db,
      decision(eventIds[0] as number, { action: "brief" }),
      new Date("2026-11-22T10:00:00Z"),
    );
    recordDecision(db, decision(eventIds[1] as number), new Date("2026-11-22T10:00:00Z"));
    recordDecision(
      db,
      decision(eventIds[2] as number, { action: "alert_now" }),
      new Date("2026-11-20T10:00:00Z"),
    );
    expect(
      recentNotices(db, new Date("2026-11-21T10:00:00Z")).map((n) => [n.action, n.event.payload]),
    ).toEqual([["brief", { subject: "a" }]]);
  });

  it("counts actions and the latest verdict per decision since a date", () => {
    const { db, eventIds } = setup(["a", "b", "c"]);
    const now = new Date("2026-11-22T10:00:00Z");
    const a = recordDecision(db, decision(eventIds[0] as number, { action: "alert_now" }), now);
    const b = recordDecision(db, decision(eventIds[1] as number, { action: "alert_now" }), now);
    recordDecision(db, decision(eventIds[2] as number), new Date("2026-11-01T00:00:00Z"));
    recordFeedback(db, a, "down");
    recordFeedback(db, a, "up");
    recordFeedback(db, b, "down");

    expect(triageStats(db, new Date("2026-11-15T00:00:00Z"))).toEqual({
      byAction: { alert_now: 2, remind_at: 0, brief: 0, ignore: 0 },
      up: 1,
      down: 1,
    });
  });

  it("counts failures per event and leaves an event out once it reaches the limit", () => {
    const { db, eventIds } = setup(["a", "b"]);
    const [a] = eventIds as [number];
    expect(recordTriageFailure(db, a, "x")).toBe(1);
    expect(recordTriageFailure(db, a, "y")).toBe(2);
    expect(untriagedEvents(db, 10)).toHaveLength(2);
    expect(recordTriageFailure(db, a, "z")).toBe(MAX_TRIAGE_ATTEMPTS);
    expect(untriagedEvents(db, 10).map((e) => e.payload)).toEqual([{ subject: "b" }]);
    expect(db.prepare("SELECT last_error FROM triage_failures").get()?.last_error).toBe("z");
  });
});
