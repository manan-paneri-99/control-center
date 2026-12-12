import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallReview, ReviewInput } from "@jarvis/agents";
import { ensureMemoryFiles, loadMemory as readMemory } from "@jarvis/memory";
import { createCall, openDb, recordCallTranscript, unreviewedCalls } from "@jarvis/store";
import { describe, expect, it } from "vitest";
import { applyMemoryProposal, createReviewJob } from "../src/review";
import { loadMemory, MEMORY } from "./fixtures";

const ended = new Date("2026-12-13T15:30:00Z");
const REVIEW: CallReview = {
  decisions: ["Prep for the interview from 2:15 to 2:45."],
  memory: [{ file: "procedural", text: "Prefers 30-minute prep blocks" }],
  summary: "Planned interview prep.",
};

function setup(review: (input: ReviewInput) => Promise<{ review: CallReview; traceId: string }>) {
  const db = openDb(":memory:");
  const callId = createCall(db, {
    kind: "evening",
    localDate: "2026-12-13",
    scheduledAt: ended,
    status: "link_sent",
  });
  recordCallTranscript(db, callId, [{ role: "user", text: "Yes, 2:15." }], [], ended);
  const memoryDir = mkdtempSync(join(tmpdir(), "jarvis-review-"));
  const run = createReviewJob({ db, memoryDir, timeZone: "Asia/Kolkata", loadMemory, review });
  return { db, callId, memoryDir, run };
}

describe("review job", () => {
  it("stores decisions and memory proposals, marks the call reviewed and writes the day's episode", async () => {
    const inputs: ReviewInput[] = [];
    const { db, memoryDir, run } = setup(async (input) => {
      inputs.push(input);
      return { review: REVIEW, traceId: "t1" };
    });

    await run();
    await run();

    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      kind: "evening",
      endedAt: ended,
      memory: MEMORY,
      transcript: [{ role: "user", text: "Yes, 2:15." }],
    });
    expect(unreviewedCalls(db)).toEqual([]);
    const rows = db.prepare("SELECT kind, text, status FROM decisions ORDER BY id").all();
    expect(rows.map((r) => [r.kind, r.text, r.status])).toEqual([
      ["decision", "Prep for the interview from 2:15 to 2:45.", "proposed"],
      ["procedural", "Prefers 30-minute prep blocks", "proposed"],
    ]);
    expect(readFileSync(join(memoryDir, "episodes", "2026-12-13.md"), "utf8")).toBe(
      [
        "# Episodes: 2026-12-13",
        "",
        "## Evening call, ended 21:00",
        "",
        "Planned interview prep.",
        "",
        "Proposed decisions:",
        "- Prep for the interview from 2:15 to 2:45.",
        "",
        "Proposed memory:",
        "- (procedural) Prefers 30-minute prep blocks",
        "",
      ].join("\n"),
    );
    const ops = db.prepare("SELECT op, file, by_component FROM memory_ops ORDER BY id").all();
    expect(ops.map((o) => [o.op, o.file, o.by_component])).toEqual([
      ["read", "semantic", "review"],
      ["read", "procedural", "review"],
      ["write", "episodes/2026-12-13.md", "review"],
    ]);
  });

  it("leaves the call unreviewed when the review fails, so the next run retries", async () => {
    let fail = true;
    const { db, callId, run } = setup(async () => {
      if (fail) throw new Error("model timeout");
      return { review: REVIEW, traceId: "t" };
    });
    await expect(run()).rejects.toThrow("model timeout");
    expect(unreviewedCalls(db).map((c) => c.id)).toEqual([callId]);
    fail = false;
    await run();
    expect(unreviewedCalls(db)).toEqual([]);
  });
});

describe("applyMemoryProposal", () => {
  it("writes accepted facts and rules once each, logs only real writes, and ignores decisions", () => {
    const db = openDb(":memory:");
    const dir = mkdtempSync(join(tmpdir(), "jarvis-apply-"));
    ensureMemoryFiles(dir);

    expect(applyMemoryProposal(db, dir, { id: 1, kind: "decision", text: "Prep at 2:15." })).toBe(
      undefined,
    );
    applyMemoryProposal(db, dir, { id: 2, kind: "semantic", text: "Has an interview on Monday" });
    applyMemoryProposal(db, dir, { id: 3, kind: "procedural", text: "No calls before 9" });
    applyMemoryProposal(db, dir, { id: 3, kind: "procedural", text: "No calls before 9" });

    expect(readMemory(dir).lines.map((l) => [l.file, l.text])).toEqual([
      ["semantic", "Has an interview on Monday"],
      ["procedural", "No calls before 9"],
    ]);
    const ops = db
      .prepare("SELECT op, file, excerpt, by_component FROM memory_ops ORDER BY id")
      .all();
    expect(ops.map((o) => [o.op, o.file, o.by_component])).toEqual([
      ["write", "semantic", "telegram:decision"],
      ["write", "procedural", "telegram:decision"],
    ]);
    expect(ops[0]?.excerpt).toMatch(/^\[[0-9a-f]{6}\] Has an interview on Monday \(decision 2\)$/);
  });
});
