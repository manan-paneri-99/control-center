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

export function recordReview(
  db: DatabaseSync,
  callId: number,
  items: ReviewItem[],
  traceId: string | undefined,
  now = new Date(),
): number[] {
  const insert = db.prepare(
    "INSERT INTO decisions (call_id, kind, text, trace_id, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  db.exec("BEGIN");
  try {
    const ids = items.map((item) =>
      Number(
        insert.run(callId, item.kind, item.text, traceId ?? null, now.toISOString())
          .lastInsertRowid,
      ),
    );
    db.prepare("UPDATE calls SET reviewed_at = ? WHERE id = ?").run(now.toISOString(), callId);
    db.exec("COMMIT");
    return ids;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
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
