import type { DatabaseSync } from "node:sqlite";
import type { MemoryLine, TriageAction, Urgency } from "@jarvis/core";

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
  memoryUsed: MemoryLine[];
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
