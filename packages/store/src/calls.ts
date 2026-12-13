import type { DatabaseSync } from "node:sqlite";

export type CallKind = "morning" | "evening" | "adhoc";
export type CallStatus = "link_sent" | "started" | "completed" | "missed";

export interface TranscriptLine {
  role: "user" | "assistant";
  text: string;
}

export interface TurnLatency {
  e2e: number;
  end_of_turn: number | null;
  llm_ttft: number | null;
  tts_ttfb: number | null;
}

export interface Call {
  id: number;
  kind: CallKind;
  localDate: string;
  status: CallStatus;
  briefing: string | undefined;
  linkSentAt: Date | undefined;
  startedAt: Date | undefined;
}

const iso = (value: unknown) => (value ? new Date(value as string) : undefined);

function toCall(row: Record<string, unknown>): Call {
  return {
    id: row.id as number,
    kind: row.kind as CallKind,
    localDate: row.local_date as string,
    status: row.status as CallStatus,
    briefing: (row.briefing as string | null) ?? undefined,
    linkSentAt: iso(row.link_sent_at),
    startedAt: iso(row.started_at),
  };
}

export function createCall(
  db: DatabaseSync,
  call: {
    kind: CallKind;
    localDate: string;
    scheduledAt: Date;
    status: "link_sent" | "missed";
    briefing?: string;
  },
  now = new Date(),
): number {
  const result = db
    .prepare(
      `INSERT INTO calls (kind, local_date, scheduled_at, status, briefing, link_sent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      call.kind,
      call.localDate,
      call.scheduledAt.toISOString(),
      call.status,
      call.briefing ?? null,
      call.status === "link_sent" ? now.toISOString() : null,
      now.toISOString(),
    );
  return Number(result.lastInsertRowid);
}

export function getCall(db: DatabaseSync, id: number): Call | undefined {
  const row = db.prepare("SELECT * FROM calls WHERE id = ?").get(id);
  return row ? toCall(row) : undefined;
}

export function hasCall(db: DatabaseSync, kind: CallKind, localDate: string): boolean {
  return (
    db.prepare("SELECT 1 FROM calls WHERE kind = ? AND local_date = ?").get(kind, localDate) !==
    undefined
  );
}

export function markCallStarted(db: DatabaseSync, id: number, now = new Date()): void {
  db.prepare(
    "UPDATE calls SET status = 'started', started_at = COALESCE(started_at, ?) WHERE id = ? AND status IN ('link_sent', 'missed')",
  ).run(now.toISOString(), id);
}

export function recordCallTranscript(
  db: DatabaseSync,
  id: number,
  transcript: TranscriptLine[],
  turnLatencies: TurnLatency[],
  now = new Date(),
): void {
  db.prepare(
    `UPDATE calls SET status = 'completed', ended_at = ?, transcript_json = ?, turn_latencies_json = ?,
       started_at = COALESCE(started_at, ?)
     WHERE id = ?`,
  ).run(
    now.toISOString(),
    JSON.stringify(transcript),
    JSON.stringify(turnLatencies),
    now.toISOString(),
    id,
  );
}

export function unjoinedCalls(db: DatabaseSync, sentBefore: Date): Call[] {
  return db
    .prepare("SELECT * FROM calls WHERE status = 'link_sent' AND link_sent_at < ? ORDER BY id")
    .all(sentBefore.toISOString())
    .map(toCall);
}

export function openCallSince(db: DatabaseSync, linkSentSince: Date): Call | undefined {
  const row = db
    .prepare(
      `SELECT * FROM calls WHERE status IN ('link_sent', 'started') AND link_sent_at >= ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(linkSentSince.toISOString());
  return row ? toCall(row) : undefined;
}

export function markCallMissed(db: DatabaseSync, id: number): void {
  db.prepare("UPDATE calls SET status = 'missed' WHERE id = ? AND status = 'link_sent'").run(id);
}

export function lastCompletedCall(
  db: DatabaseSync,
  since: Date,
): { kind: CallKind; transcript: TranscriptLine[] } | undefined {
  const row = db
    .prepare(
      `SELECT kind, transcript_json FROM calls
       WHERE status = 'completed' AND ended_at >= ? ORDER BY ended_at DESC LIMIT 1`,
    )
    .get(since.toISOString());
  if (!row) return undefined;
  return { kind: row.kind as CallKind, transcript: JSON.parse(row.transcript_json as string) };
}
