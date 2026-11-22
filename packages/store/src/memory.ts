import type { DatabaseSync } from "node:sqlite";
import type { StoredEvent, TriageAction, Urgency, UsedMemory, Verdict } from "./triage";

export interface MemoryOp {
  op: "read" | "write";
  file: string;
  memoryVersion: string;
  excerpt: string;
  byComponent: string;
  traceId?: string;
}

export interface DecisionMemory {
  decisionId: number;
  action: TriageAction;
  urgency: Urgency;
  reason: string;
  memoryVersion: string | undefined;
  memoryUsed: UsedMemory[];
}

export interface ExperimentRow {
  runId: string;
  variant: string;
  eventId: number;
  model: string;
  promptHash: string;
  memoryVersion?: string;
  urgency: Urgency;
  action: TriageAction;
  remindAt?: Date;
  reason: string;
  memoryUsed: UsedMemory[];
  traceId?: string;
}

export interface ExperimentResult {
  variant: string;
  action: TriageAction;
  urgency: Urgency;
  reason: string;
  memoryUsed: UsedMemory[];
}

export interface ExperimentComparison {
  eventId: number;
  payload: unknown;
  verdict: Verdict | undefined;
  liveAction: TriageAction | undefined;
  results: ExperimentResult[];
}

export function logMemoryOp(db: DatabaseSync, op: MemoryOp, now = new Date()): void {
  db.prepare(
    `INSERT INTO memory_ops (op, file, memory_version, excerpt, by_component, trace_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    op.op,
    op.file,
    op.memoryVersion,
    op.excerpt,
    op.byComponent,
    op.traceId ?? null,
    now.toISOString(),
  );
}

export function decisionMemory(db: DatabaseSync, decisionId: number): DecisionMemory | undefined {
  const row = db
    .prepare(
      "SELECT id, action, urgency, reason, memory_version, memory_used_json FROM triage_decisions WHERE id = ?",
    )
    .get(decisionId);
  if (!row) return undefined;
  return {
    decisionId: row.id as number,
    action: row.action as TriageAction,
    urgency: row.urgency as Urgency,
    reason: row.reason as string,
    memoryVersion: (row.memory_version as string | null) ?? undefined,
    memoryUsed: JSON.parse(row.memory_used_json as string),
  };
}

export function recentEvents(db: DatabaseSync, limit: number): StoredEvent[] {
  return db
    .prepare(
      "SELECT id, source, kind, occurred_at, payload_json FROM events ORDER BY id DESC LIMIT ?",
    )
    .all(limit)
    .map((row) => ({
      id: row.id as number,
      source: row.source as string,
      kind: row.kind as string,
      occurredAt: new Date(row.occurred_at as string),
      payload: JSON.parse(row.payload_json as string),
    }))
    .reverse();
}

export function recordExperiment(db: DatabaseSync, row: ExperimentRow, now = new Date()): void {
  db.prepare(
    `INSERT INTO triage_experiments
     (run_id, variant, event_id, model, prompt_hash, memory_version, urgency, action, remind_at,
      reason, memory_used_json, trace_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.runId,
    row.variant,
    row.eventId,
    row.model,
    row.promptHash,
    row.memoryVersion ?? null,
    row.urgency,
    row.action,
    row.remindAt?.toISOString() ?? null,
    row.reason,
    JSON.stringify(row.memoryUsed),
    row.traceId ?? null,
    now.toISOString(),
  );
}

export function compareExperiment(db: DatabaseSync, runId: string): ExperimentComparison[] {
  const rows = db
    .prepare(
      `SELECT x.event_id, x.variant, x.action, x.urgency, x.reason, x.memory_used_json,
              e.payload_json, d.action AS live_action, f.verdict
       FROM triage_experiments x
       JOIN events e ON e.id = x.event_id
       LEFT JOIN triage_decisions d ON d.event_id = x.event_id
       LEFT JOIN feedback f ON f.decision_id = d.id
       WHERE x.run_id = ? ORDER BY x.event_id, x.variant`,
    )
    .all(runId);
  const byEvent = new Map<number, ExperimentComparison>();
  for (const row of rows) {
    const eventId = row.event_id as number;
    let entry = byEvent.get(eventId);
    if (!entry) {
      entry = {
        eventId,
        payload: JSON.parse(row.payload_json as string),
        verdict: (row.verdict as Verdict | null) ?? undefined,
        liveAction: (row.live_action as TriageAction | null) ?? undefined,
        results: [],
      };
      byEvent.set(eventId, entry);
    }
    entry.results.push({
      variant: row.variant as string,
      action: row.action as TriageAction,
      urgency: row.urgency as Urgency,
      reason: row.reason as string,
      memoryUsed: JSON.parse(row.memory_used_json as string),
    });
  }
  return [...byEvent.values()];
}
