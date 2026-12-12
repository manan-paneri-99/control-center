import type { DatabaseSync } from "node:sqlite";
import type { TriageInput, TriageResult } from "@jarvis/agents";
import type { MemoryLine } from "@jarvis/core";
import { openDb, recordSync } from "@jarvis/store";
import { createTriageJob } from "../src/triage";

export const MEMORY: MemoryLine[] = [
  { id: "aaa111", file: "semantic", text: "Card problems are urgent" },
  { id: "bbb222", file: "procedural", text: "Never alert for promotions" },
];
export const loadMemory = () => ({ lines: MEMORY, version: "v1" });

export function seed(subjects: string[]): DatabaseSync {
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

export const DECISIONS: Record<string, TriageResult["decision"]> = {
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

export function fakeTriage(fail: (subject: string) => boolean = () => false) {
  const seen: string[] = [];
  const memorySeen: MemoryLine[][] = [];
  const triage = async (input: TriageInput, memory: MemoryLine[]): Promise<TriageResult> => {
    const subject = (input.payload as { subject: string }).subject;
    seen.push(subject);
    memorySeen.push(memory);
    if (fail(subject)) throw new Error("model timeout");
    return {
      decision: DECISIONS[subject] as TriageResult["decision"],
      traceId: `t-${subject}`,
      model: "m",
      promptHash: "h",
    };
  };
  return { triage, seen, memorySeen };
}

export const triageAll = (db: DatabaseSync) =>
  createTriageJob({ db, ...jobDeps, triage: fakeTriage().triage })();

export const jobDeps = {
  harness: "pi",
  loadMemory,
  describe: (_source: string, payload: unknown) => [(payload as { subject: string }).subject],
  notify: async () => {},
};
