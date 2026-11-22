import type { DatabaseSync } from "node:sqlite";

export type Urgency = "high" | "normal" | "low";
export type TriageAction = "alert_now" | "remind_at" | "brief" | "ignore";
export type Verdict = "up" | "down";

export interface StoredEvent {
  id: number;
  source: string;
  kind: string;
  occurredAt: Date;
  payload: unknown;
}

export interface UsedMemory {
  id: string;
  file: string;
  text: string;
}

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
  memoryUsed: UsedMemory[];
  memoryVersion?: string;
}

export interface Notice {
  decisionId: number;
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

type Row = Record<string, unknown>;

function toEvent(row: Row): StoredEvent {
  return {
    id: row.event_id as number,
    source: row.source as string,
    kind: row.kind as string,
    occurredAt: new Date(row.occurred_at as string),
    payload: JSON.parse(row.payload_json as string),
  };
}

function toNotice(row: Row): Notice {
  return {
    decisionId: row.decision_id as number,
    urgency: row.urgency as Urgency,
    reason: row.reason as string,
    event: toEvent(row),
  };
}

const NOTICE_COLUMNS = `d.id AS decision_id, d.urgency, d.reason,
  e.id AS event_id, e.source, e.kind, e.occurred_at, e.payload_json`;

export function untriagedEvents(db: DatabaseSync, limit: number): StoredEvent[] {
  return db
    .prepare(
      `SELECT e.id AS event_id, e.source, e.kind, e.occurred_at, e.payload_json
       FROM events e LEFT JOIN triage_decisions d ON d.event_id = e.id
       WHERE d.id IS NULL ORDER BY e.id LIMIT ?`,
    )
    .all(limit)
    .map(toEvent);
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
