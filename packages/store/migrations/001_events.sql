CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('push', 'sync', 'poll')),
  payload_json TEXT NOT NULL,
  UNIQUE (source, source_id)
);

CREATE TABLE source_cursors (
  source TEXT PRIMARY KEY,
  cursor TEXT NOT NULL,
  watch_expires_at TEXT,
  updated_at TEXT NOT NULL
);
