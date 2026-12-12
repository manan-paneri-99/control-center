CREATE TABLE triage_failures (
  event_id INTEGER PRIMARY KEY REFERENCES events (id),
  attempts INTEGER NOT NULL,
  last_error TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL
);
