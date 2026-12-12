import type { DatabaseSync } from "node:sqlite";
import type { MemoryLine, TriageAction, Urgency } from "@jarvis/core";
import { type StoredEvent, toStoredEvent } from "./events";

export type Verdict = "up" | "down";

export interface NewDecision {
  eventId: number;
  model: string;
  harness: string;
  promptHash: string;
  urgency: Urgency;
  action: TriageAction;
  remindAt?: Date;
  reason: string;
  traceId?: string;
  memoryUsed: MemoryLine[];
  memoryVersion?: string;
}

export interface Notice {
  decisionId: number;
  action: TriageAction;
  urgency: Urgency;
  reason: string;
  event: StoredEvent;
}

export interface DueReminder extends Notice {
  reminderId: number;
}

export interface TriageStats {
  byAction: Record<TriageAction, number>;
  up: number;
  down: number;
}

function toNotice(row: Record<string, unknown>): Notice {
  return {
    decisionId: row.decision_id as number,
    action: row.action as TriageAction,
    urgency: row.urgency as Urgency,
    reason: row.reason as string,
    event: toStoredEvent(row),
  };
}

const NOTICE_COLUMNS = `d.id AS decision_id, d.action, d.urgency, d.reason,
  e.id AS event_id, e.source, e.kind, e.occurred_at, e.payload_json`;

export const MAX_TRIAGE_ATTEMPTS = 3;

export function untriagedEvents(db: DatabaseSync, limit: number): StoredEvent[] {
  return db
    .prepare(
      `SELECT e.id AS event_id, e.source, e.kind, e.occurred_at, e.payload_json
       FROM events e
       LEFT JOIN triage_decisions d ON d.event_id = e.id
       LEFT JOIN triage_failures f ON f.event_id = e.id
       WHERE d.id IS NULL AND (f.attempts IS NULL OR f.attempts < ?)
       ORDER BY e.id LIMIT ?`,
    )
    .all(MAX_TRIAGE_ATTEMPTS, limit)
    .map(toStoredEvent);
}

export function recordTriageFailure(
  db: DatabaseSync,
  eventId: number,
  error: string,
  now = new Date(),
): number {
  const row = db
    .prepare(
      `INSERT INTO triage_failures (event_id, attempts, last_error, last_attempt_at)
       VALUES (?, 1, ?, ?)
       ON CONFLICT (event_id) DO UPDATE SET attempts = attempts + 1,
         last_error = excluded.last_error, last_attempt_at = excluded.last_attempt_at
       RETURNING attempts`,
    )
    .get(eventId, error, now.toISOString());
  return row?.attempts as number;
}

export function recordDecision(db: DatabaseSync, decision: NewDecision, now = new Date()): number {
  db.exec("BEGIN");
  try {
    const result = db
      .prepare(
        `INSERT INTO triage_decisions
         (event_id, model, harness, prompt_hash, urgency, action, remind_at, reason, trace_id,
          memory_used_json, memory_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.eventId,
        decision.model,
        decision.harness,
        decision.promptHash,
        decision.urgency,
        decision.action,
        decision.remindAt?.toISOString() ?? null,
        decision.reason,
        decision.traceId ?? null,
        JSON.stringify(decision.memoryUsed),
        decision.memoryVersion ?? null,
        now.toISOString(),
      );
    const id = Number(result.lastInsertRowid);
    if (decision.remindAt) {
      db.prepare("INSERT INTO reminders (decision_id, due_at) VALUES (?, ?)").run(
        id,
        decision.remindAt.toISOString(),
      );
    }
    db.exec("COMMIT");
    return id;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function pendingAlerts(db: DatabaseSync): Notice[] {
  return db
    .prepare(
      `SELECT ${NOTICE_COLUMNS} FROM triage_decisions d JOIN events e ON e.id = d.event_id
       WHERE d.action = 'alert_now' AND d.notified_at IS NULL ORDER BY d.id`,
    )
    .all()
    .map(toNotice);
}

export function markAlertSent(db: DatabaseSync, decisionId: number, now = new Date()): void {
  db.prepare("UPDATE triage_decisions SET notified_at = ? WHERE id = ?").run(
    now.toISOString(),
    decisionId,
  );
}

export function dueReminders(db: DatabaseSync, now: Date): DueReminder[] {
  return db
    .prepare(
      `SELECT r.id AS reminder_id, ${NOTICE_COLUMNS}
       FROM reminders r JOIN triage_decisions d ON d.id = r.decision_id JOIN events e ON e.id = d.event_id
       WHERE r.sent_at IS NULL AND r.due_at <= ? ORDER BY r.due_at`,
    )
    .all(now.toISOString())
    .map((row) => ({ ...toNotice(row), reminderId: row.reminder_id as number }));
}

export function markReminderSent(db: DatabaseSync, reminderId: number, now = new Date()): void {
  db.prepare("UPDATE reminders SET sent_at = ? WHERE id = ?").run(now.toISOString(), reminderId);
}

export function recordFeedback(
  db: DatabaseSync,
  decisionId: number,
  verdict: Verdict,
  now = new Date(),
): void {
  db.prepare(
    `INSERT INTO feedback (decision_id, verdict, created_at) VALUES (?, ?, ?)
     ON CONFLICT (decision_id) DO UPDATE SET verdict = excluded.verdict, created_at = excluded.created_at`,
  ).run(decisionId, verdict, now.toISOString());
}

export function pendingBriefItems(db: DatabaseSync): Notice[] {
  return db
    .prepare(
      `SELECT ${NOTICE_COLUMNS} FROM triage_decisions d JOIN events e ON e.id = d.event_id
       WHERE d.action = 'brief' ORDER BY d.id`,
    )
    .all()
    .map(toNotice);
}

export function triageStats(db: DatabaseSync, since: Date): TriageStats {
  const byAction: Record<TriageAction, number> = {
    alert_now: 0,
    remind_at: 0,
    brief: 0,
    ignore: 0,
  };
  const counts = db
    .prepare(
      "SELECT action, COUNT(*) AS n FROM triage_decisions WHERE created_at >= ? GROUP BY action",
    )
    .all(since.toISOString());
  for (const row of counts) byAction[row.action as TriageAction] = row.n as number;
  const verdicts = db
    .prepare(
      `SELECT f.verdict, COUNT(*) AS n FROM feedback f JOIN triage_decisions d ON d.id = f.decision_id
       WHERE d.created_at >= ? GROUP BY f.verdict`,
    )
    .all(since.toISOString());
  const count = (v: Verdict) => (verdicts.find((row) => row.verdict === v)?.n as number) ?? 0;
  return { byAction, up: count("up"), down: count("down") };
}

export function recentNotices(db: DatabaseSync, since: Date): Notice[] {
  return db
    .prepare(
      `SELECT ${NOTICE_COLUMNS} FROM triage_decisions d JOIN events e ON e.id = d.event_id
       WHERE d.action != 'ignore' AND d.created_at >= ? ORDER BY d.id`,
    )
    .all(since.toISOString())
    .map(toNotice);
}
