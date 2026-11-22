import type { MemoryLine } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db";
import { recentEvents, recordSync } from "../src/events";
import { compareExperiment, recordExperiment } from "../src/experiments";
import { decisionMemory, logMemoryOp } from "../src/memory";
import { recordDecision, recordFeedback } from "../src/triage";

function seed(n: number) {
  const db = openDb(":memory:");
  recordSync(
    db,
    "gmail",
    Array.from({ length: n }, (_, i) => ({
      sourceId: `m${i}`,
      kind: "email",
      occurredAt: new Date("2026-11-22T08:00:00Z"),
      payload: { subject: `s${i}` },
    })),
    "push",
    "1",
  );
  return db;
}

const used: MemoryLine[] = [{ id: "abc123", file: "semantic", text: "Sumit is a close friend" }];

describe("memory, experiments and recent events", () => {
  it("returns the memory lines a decision used, as they were at decision time", () => {
    const db = seed(1);
    const id = recordDecision(db, {
      eventId: 1,
      model: "m",
      harness: "pi",
      promptHash: "h",
      urgency: "high",
      action: "alert_now",
      reason: "Sumit asked for a call.",
      memoryUsed: used,
      memoryVersion: "v1",
    });
    expect(decisionMemory(db, id)).toEqual({
      decisionId: id,
      action: "alert_now",
      urgency: "high",
      reason: "Sumit asked for a call.",
      memoryVersion: "v1",
      memoryUsed: used,
    });
    expect(decisionMemory(db, 999)).toBeUndefined();
  });

  it("logs memory reads and writes", () => {
    const db = seed(0);
    logMemoryOp(db, {
      op: "read",
      file: "semantic",
      memoryVersion: "v1",
      excerpt: '["abc123"]',
      byComponent: "triage",
      traceId: "t1",
    });
    const rows = db
      .prepare("SELECT op, file, excerpt, by_component, trace_id FROM memory_ops")
      .all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
      {
        op: "read",
        file: "semantic",
        excerpt: '["abc123"]',
        by_component: "triage",
        trace_id: "t1",
      },
    ]);
  });

  it("returns the most recent events, oldest first", () => {
    const db = seed(5);
    expect(recentEvents(db, 3).map((e) => (e.payload as { subject: string }).subject)).toEqual([
      "s2",
      "s3",
      "s4",
    ]);
  });

  it("groups experiment results per event with the live decision and feedback", () => {
    const db = seed(2);
    const live = recordDecision(db, {
      eventId: 1,
      model: "m",
      harness: "pi",
      promptHash: "h",
      urgency: "normal",
      action: "brief",
      reason: "r",
      memoryUsed: [],
    });
    recordFeedback(db, live, "down");
    const base = {
      runId: "run1",
      model: "m",
      promptHash: "h",
      urgency: "normal" as const,
      reason: "r",
    };
    recordExperiment(db, {
      ...base,
      variant: "with_memory",
      eventId: 1,
      action: "alert_now",
      memoryUsed: used,
    });
    recordExperiment(db, {
      ...base,
      variant: "without_memory",
      eventId: 1,
      action: "brief",
      memoryUsed: [],
    });
    recordExperiment(db, {
      ...base,
      variant: "with_memory",
      eventId: 2,
      action: "ignore",
      memoryUsed: [],
    });
    recordExperiment(db, {
      ...base,
      variant: "without_memory",
      eventId: 2,
      action: "ignore",
      memoryUsed: [],
    });
    expect(() =>
      recordExperiment(db, {
        ...base,
        variant: "with_memory",
        eventId: 2,
        action: "ignore",
        memoryUsed: [],
      }),
    ).toThrow(/UNIQUE/);

    const result = compareExperiment(db, "run1");
    expect(
      result.map((r) => [
        r.eventId,
        r.liveAction,
        r.verdict,
        r.results.map((x) => `${x.variant}:${x.action}`),
      ]),
    ).toEqual([
      [1, "brief", "down", ["with_memory:alert_now", "without_memory:brief"]],
      [2, undefined, undefined, ["with_memory:ignore", "without_memory:ignore"]],
    ]);
  });
});
