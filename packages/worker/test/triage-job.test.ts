import type { DatabaseSync } from "node:sqlite";
import type { TriageInput, TriageResult } from "@jarvis/agents";
import type { Button } from "@jarvis/core";
import type { MemoryLine } from "@jarvis/memory";
import { openDb, pendingBriefItems, recordSync } from "@jarvis/store";
import { describe, expect, it } from "vitest";
import { createReminderJob } from "../src/reminders";
import { createScheduler } from "../src/scheduler";
import { createTriageJob, handleFeedbackAction } from "../src/triage-job";

function seed(subjects: string[]): DatabaseSync {
  const db = openDb(":memory:");
  recordSync(
    db,
    "gmail",
    subjects.map((subject) => ({
      sourceId: subject,
      kind: "email",
      occurredAt: new Date("2026-11-22T09:00:00Z"),
      payload: { from: "a@example.com", subject },
    })),
    "push",
    "1",
  );
  return db;
}

type Decide = (subject: string) => TriageResult["decision"];

const MEMORY: MemoryLine[] = [
  { id: "aaa111", file: "semantic", text: "Card problems are urgent" },
  { id: "bbb222", file: "procedural", text: "Never alert for promotions" },
];
const loadMemory = () => ({ lines: MEMORY, version: "v1" });

function fakeTriage(decide: Decide) {
  const seen: string[] = [];
  const memorySeen: MemoryLine[][] = [];
  const triage = async (input: TriageInput, memory: MemoryLine[]): Promise<TriageResult> => {
    const subject = (input.payload as { subject: string }).subject;
    seen.push(subject);
    memorySeen.push(memory);
    return { decision: decide(subject), traceId: `t-${subject}`, model: "m", promptHash: "h" };
  };
  return { triage, seen, memorySeen };
}

function outbox() {
  const sent: { text: string; buttons: Button[] }[] = [];
  return {
    sent,
    notify: async (text: string, buttons: Button[]) => void sent.push({ text, buttons }),
  };
}

const decisions: Record<string, TriageResult["decision"]> = {
  urgent: {
    urgency: "high",
    action: "alert_now",
    reason: "Card payment failed.",
    memoryUsed: [MEMORY[0] as MemoryLine],
  },
  later: {
    urgency: "normal",
    action: "remind_at",
    remindAt: new Date("2026-11-23T09:00:00Z"),
    reason: "Invoice due.",
    memoryUsed: [],
  },
  fyi: { urgency: "low", action: "brief", reason: "Shipping update.", memoryUsed: [] },
  promo: {
    urgency: "low",
    action: "ignore",
    reason: "Promotion.",
    memoryUsed: [MEMORY[1] as MemoryLine],
  },
};

describe("triage job", () => {
  it("records one decision per event and alerts only on alert_now, with feedback buttons", async () => {
    const db = seed(["urgent", "later", "fyi", "promo"]);
    const { triage, seen } = fakeTriage((s) => decisions[s] as TriageResult["decision"]);
    const { sent, notify } = outbox();
    const run = createTriageJob({ db, harness: "pi", loadMemory, triage, notify });

    await run();
    await run();

    expect(seen).toEqual(["urgent", "later", "fyi", "promo"]);
    const rows = db
      .prepare("SELECT action, trace_id, harness FROM triage_decisions ORDER BY id")
      .all();
    expect(rows.map((r) => [r.action, r.trace_id, r.harness])).toEqual([
      ["alert_now", "t-urgent", "pi"],
      ["remind_at", "t-later", "pi"],
      ["brief", "t-fyi", "pi"],
      ["ignore", "t-promo", "pi"],
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe(
      "🔴 Needs you now\nFrom: a@example.com\nSubject: urgent\n\nCard payment failed.\n\n#1",
    );
    expect(sent[0]?.buttons.map((b) => b.action)).toEqual(["fb:1:up", "fb:1:down"]);
    expect(pendingBriefItems(db).map((n) => n.reason)).toEqual(["Shipping update."]);
  });

  it("gives triage the memory, stores the lines each decision used, and logs the reads", async () => {
    const db = seed(["urgent", "promo"]);
    const { triage, memorySeen } = fakeTriage((s) => decisions[s] as TriageResult["decision"]);
    await createTriageJob({ db, harness: "pi", loadMemory, triage, notify: outbox().notify })();

    expect(memorySeen).toEqual([MEMORY, MEMORY]);
    const rows = db
      .prepare("SELECT memory_used_json, memory_version FROM triage_decisions ORDER BY id")
      .all();
    expect(rows.map((r) => [JSON.parse(r.memory_used_json as string), r.memory_version])).toEqual([
      [[MEMORY[0]], "v1"],
      [[MEMORY[1]], "v1"],
    ]);
    const ops = db.prepare("SELECT op, file, excerpt, trace_id FROM memory_ops ORDER BY id").all();
    expect(ops.map((o) => [o.op, o.file, o.excerpt, o.trace_id])).toEqual([
      ["read", "semantic", '["aaa111"]', "t-urgent"],
      ["read", "procedural", "[]", "t-urgent"],
      ["read", "semantic", "[]", "t-promo"],
      ["read", "procedural", '["bbb222"]', "t-promo"],
    ]);
  });

  it("keeps going past a failing event, retries it next run, and reports the failure", async () => {
    const db = seed(["flaky", "promo"]);
    let fail = true;
    const { triage, seen } = fakeTriage((s) => {
      if (s === "flaky" && fail) throw new Error("model timeout");
      return decisions.promo as TriageResult["decision"];
    });
    const run = createTriageJob({ db, harness: "pi", loadMemory, triage, notify: outbox().notify });

    await expect(run()).rejects.toThrow("1 event(s) failed triage");
    fail = false;
    await run();

    expect(seen).toEqual(["flaky", "promo", "flaky"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM triage_decisions").get()?.n).toBe(2);
  });

  it("does not triage the same event twice when runs overlap", async () => {
    const db = seed(["urgent"]);
    const { triage, seen } = fakeTriage((s) => decisions[s] as TriageResult["decision"]);
    const run = createTriageJob({ db, harness: "pi", loadMemory, triage, notify: outbox().notify });
    await Promise.all([run(), run(), run()]);
    expect(seen).toEqual(["urgent"]);
  });

  it("retries an alert whose Telegram send failed", async () => {
    const db = seed(["urgent"]);
    const { triage } = fakeTriage((s) => decisions[s] as TriageResult["decision"]);
    let down = true;
    const sent: string[] = [];
    const run = createTriageJob({
      db,
      harness: "pi",
      loadMemory,
      triage,
      notify: async (text) => {
        if (down) throw new Error("telegram down");
        sent.push(text);
      },
    });
    await expect(run()).rejects.toThrow("telegram down");
    down = false;
    await run();
    expect(sent).toHaveLength(1);
  });

  it("stores feedback taps and marks the chosen button", () => {
    const db = seed(["urgent"]);
    db.prepare(
      `INSERT INTO triage_decisions (event_id, model, harness, prompt_hash, urgency, action, reason, created_at)
       VALUES (1, 'm', 'pi', 'h', 'high', 'alert_now', 'r', '2026-11-22T10:00:00Z')`,
    ).run();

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

describe("reminder job", () => {
  it("sends a reminder at its time, or on the first tick after a long sleep, exactly once", async () => {
    const db = seed(["later"]);
    const { triage } = fakeTriage((s) => decisions[s] as TriageResult["decision"]);
    await createTriageJob({ db, harness: "pi", loadMemory, triage, notify: outbox().notify })();

    let t = new Date("2026-11-23T08:59:00Z").getTime();
    const { sent, notify } = outbox();
    const job = createReminderJob({ db, notify, now: () => new Date(t) });
    const scheduler = createScheduler([{ name: "reminders", everyMs: 60_000, run: job }], {
      now: () => t,
      onError: () => {},
    });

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
