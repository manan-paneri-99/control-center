import type { DatabaseSync } from "node:sqlite";
import type { MemoryLine, TriageAction, Urgency } from "@jarvis/core";
import type { Verdict } from "./triage";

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
  memoryUsed: MemoryLine[];
  traceId?: string;
}

export interface ExperimentResult {
  variant: string;
  action: TriageAction;
  urgency: Urgency;
  reason: string;
  memoryUsed: MemoryLine[];
}

export interface ExperimentComparison {
  eventId: number;
  payload: unknown;
  verdict: Verdict | undefined;
  liveAction: TriageAction | undefined;
  results: ExperimentResult[];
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
