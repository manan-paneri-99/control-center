ALTER TABLE triage_decisions ADD COLUMN memory_used_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE triage_decisions ADD COLUMN memory_version TEXT;

CREATE TABLE memory_ops (
  id INTEGER PRIMARY KEY,
  op TEXT NOT NULL CHECK (op IN ('read', 'write')),
  file TEXT NOT NULL,
  memory_version TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  by_component TEXT NOT NULL,
  trace_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE triage_experiments (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL,
  variant TEXT NOT NULL,
  event_id INTEGER NOT NULL REFERENCES events (id),
  model TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  memory_version TEXT,
  urgency TEXT NOT NULL,
  action TEXT NOT NULL,
  remind_at TEXT,
  reason TEXT NOT NULL,
  memory_used_json TEXT NOT NULL,
  trace_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, variant, event_id)
);
