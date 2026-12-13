import type { DatabaseSync } from "node:sqlite";
import type { CallKind, TranscriptLine } from "./calls";

export type DecisionKind = "decision" | "semantic" | "procedural";

export interface ReviewableCall {
  id: number;
  kind: CallKind;
  localDate: string;
  endedAt: Date;
  transcript: TranscriptLine[];
}

export interface ReviewItem {
  kind: DecisionKind;
  text: string;
}

export interface OpenDecision {
  id: number;
  callId: number;
  text: string;
  createdAt: Date;
}

export function unreviewedCalls(db: DatabaseSync): ReviewableCall[] {
  return db
    .prepare(
      `SELECT id, kind, local_date, ended_at, transcript_json FROM calls
       WHERE status = 'completed' AND transcript_json IS NOT NULL AND reviewed_at IS NULL
       ORDER BY id`,
    )
    .all()
    .map((row) => ({
      id: row.id as number,
      kind: row.kind as CallKind,
      localDate: row.local_date as string,
      endedAt: new Date(row.ended_at as string),
      transcript: JSON.parse(row.transcript_json as string),
    }));
}

/** How a later conversation settled an unanswered decision. */
export interface Closure {
  id: number;
  status: "confirmed" | "edited" | "rejected";
  text?: string;
}

/**
 * Stores a review's new items and summary, closes earlier decisions that are still unanswered, and
 * marks the call reviewed, in one transaction. Returns the new item ids and the closures applied.
 */
export function recordReview(
  db: DatabaseSync,
  callId: number,
  items: ReviewItem[],
  closures: Closure[],
  summary: string,
  traceId: string | undefined,
  now = new Date(),
): { ids: number[]; closed: Closure[] } {
  const insert = db.prepare(
    "INSERT INTO decisions (call_id, kind, text, trace_id, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const close = db.prepare(
    `UPDATE decisions SET status = ?, text = COALESCE(?, text), answered_at = ?
     WHERE id = ? AND kind = 'decision' AND status = 'proposed'`,
  );
  db.exec("BEGIN");
  try {
    const ids = items.map((item) =>
      Number(
        insert.run(callId, item.kind, item.text, traceId ?? null, now.toISOString())
          .lastInsertRowid,
      ),
    );
    const closed = closures.filter(
      (c) => close.run(c.status, c.text ?? null, now.toISOString(), c.id).changes > 0,
    );
    db.prepare("UPDATE calls SET reviewed_at = ?, summary = ? WHERE id = ?").run(
      now.toISOString(),
      summary,
      callId,
    );
    db.exec("COMMIT");
    return { ids, closed };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export interface ProposedItem {
  id: number;
  kind: DecisionKind;
  text: string;
}

function toItem(row: Record<string, unknown> | undefined): ProposedItem | undefined {
  return row && { id: row.id as number, kind: row.kind as DecisionKind, text: row.text as string };
}

/** Proposed items not yet sent to the owner. */
export function unsentDecisions(db: DatabaseSync): ProposedItem[] {
  return db
    .prepare(
      `SELECT id, kind, text FROM decisions
       WHERE telegram_msg_id IS NULL AND status = 'proposed' ORDER BY id`,
    )
    .all()
    .map((row) => toItem(row) as ProposedItem);
}

export function markDecisionSent(db: DatabaseSync, id: number, messageId: number): void {
  db.prepare("UPDATE decisions SET telegram_msg_id = ? WHERE id = ?").run(messageId, id);
}

export function answerDecision(
  db: DatabaseSync,
  id: number,
  status: "confirmed" | "rejected",
  now = new Date(),
): ProposedItem | undefined {
  return toItem(
    db
      .prepare(
        "UPDATE decisions SET status = ?, answered_at = ? WHERE id = ? RETURNING id, kind, text",
      )
      .get(status, now.toISOString(), id),
  );
}

/** Marks one item as waiting for corrected text; any other waiting item goes back to proposed. */
export function startEdit(db: DatabaseSync, id: number): ProposedItem | undefined {
  cancelEdit(db);
  return toItem(
    db
      .prepare(
        "UPDATE decisions SET status = 'awaiting_edit' WHERE id = ? RETURNING id, kind, text",
      )
      .get(id),
  );
}

export function applyEdit(
  db: DatabaseSync,
  text: string,
  now = new Date(),
): ProposedItem | undefined {
  return toItem(
    db
      .prepare(
        `UPDATE decisions SET text = ?, status = 'edited', answered_at = ?
         WHERE status = 'awaiting_edit' RETURNING id, kind, text`,
      )
      .get(text, now.toISOString()),
  );
}

export function cancelEdit(db: DatabaseSync): ProposedItem | undefined {
  return toItem(
    db
      .prepare(
        "UPDATE decisions SET status = 'proposed' WHERE status = 'awaiting_edit' RETURNING id, kind, text",
      )
      .get(),
  );
}

/** Decisions the owner has not answered yet; these go into the next briefing. */
export function openDecisions(db: DatabaseSync): OpenDecision[] {
  return db
    .prepare(
      `SELECT id, call_id, text, created_at FROM decisions
       WHERE kind = 'decision' AND status = 'proposed' ORDER BY id`,
    )
    .all()
    .map((row) => ({
      id: row.id as number,
      callId: row.call_id as number,
      text: row.text as string,
      createdAt: new Date(row.created_at as string),
    }));
}

export interface ReviewedCall {
  kind: CallKind;
  summary: string | undefined;
  decisions: { text: string; status: string }[];
}

/** The most recent reviewed call that ended since a time: its summary and decisions with status. */
export function lastReviewedCall(db: DatabaseSync, since: Date): ReviewedCall | undefined {
  const row = db
    .prepare(
      `SELECT id, kind, summary FROM calls
       WHERE reviewed_at IS NOT NULL AND ended_at >= ? ORDER BY ended_at DESC LIMIT 1`,
    )
    .get(since.toISOString());
  if (!row) return undefined;
  const decisions = db
    .prepare(
      `SELECT text, status FROM decisions WHERE call_id = ? AND kind = 'decision' ORDER BY id`,
    )
    .all(row.id as number)
    .map((d) => ({
      text: d.text as string,
      status:
        d.status === "proposed" || d.status === "awaiting_edit"
          ? "unanswered"
          : (d.status as string),
    }));
  return {
    kind: row.kind as CallKind,
    summary: (row.summary as string | null) ?? undefined,
    decisions,
  };
}
