import type { DatabaseSync } from "node:sqlite";
import type { SourceEvent } from "@jarvis/core";

export type Via = "push" | "sync" | "poll";

export interface StoredEvent {
  id: number;
  source: string;
  kind: string;
  occurredAt: Date;
  payload: unknown;
}

export function toStoredEvent(row: Record<string, unknown>): StoredEvent {
  return {
    id: row.event_id as number,
    source: row.source as string,
    kind: row.kind as string,
    occurredAt: new Date(row.occurred_at as string),
    payload: JSON.parse(row.payload_json as string),
  };
}

export interface CursorRow {
  cursor: string;
  watchExpiresAt: Date | undefined;
}

export function getCursor(db: DatabaseSync, source: string): CursorRow | undefined {
  const row = db
    .prepare("SELECT cursor, watch_expires_at FROM source_cursors WHERE source = ?")
    .get(source);
  if (!row) return undefined;
  return {
    cursor: row.cursor as string,
    watchExpiresAt: row.watch_expires_at ? new Date(row.watch_expires_at as string) : undefined,
  };
}

export function recordSync(
  db: DatabaseSync,
  source: string,
  events: SourceEvent[],
  via: Via,
  nextCursor: string,
  now = new Date(),
): number {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO events (source, source_id, kind, occurred_at, received_at, via, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const upsertCursor = db.prepare(
    `INSERT INTO source_cursors (source, cursor, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
  );
  const latestHash = db.prepare(
    `SELECT json_extract(payload_json, '$.contentHash') AS hash FROM events
     WHERE source = ? AND json_extract(payload_json, '$.id') = ? ORDER BY id DESC LIMIT 1`,
  );
  db.exec("BEGIN");
  try {
    let inserted = 0;
    for (const event of events) {
      if (
        event.dedupeKey &&
        latestHash.get(source, event.dedupeKey.entity)?.hash === event.dedupeKey.hash
      ) {
        continue;
      }
      const result = insert.run(
        source,
        event.sourceId,
        event.kind,
        event.occurredAt.toISOString(),
        now.toISOString(),
        via,
        JSON.stringify(event.payload),
      );
      inserted += Number(result.changes);
    }
    upsertCursor.run(source, nextCursor, now.toISOString());
    db.exec("COMMIT");
    return inserted;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function setWatchExpiry(db: DatabaseSync, source: string, expiresAt: Date): void {
  db.prepare("UPDATE source_cursors SET watch_expires_at = ? WHERE source = ?").run(
    expiresAt.toISOString(),
    source,
  );
}

export function lastEventReceivedAt(db: DatabaseSync, source: string): Date | undefined {
  const row = db.prepare("SELECT MAX(received_at) AS at FROM events WHERE source = ?").get(source);
  return row?.at ? new Date(row.at as string) : undefined;
}

export function recentEvents(db: DatabaseSync, limit: number): StoredEvent[] {
  return db
    .prepare(
      `SELECT id AS event_id, source, kind, occurred_at, payload_json
       FROM events ORDER BY id DESC LIMIT ?`,
    )
    .all(limit)
    .map(toStoredEvent)
    .reverse();
}
