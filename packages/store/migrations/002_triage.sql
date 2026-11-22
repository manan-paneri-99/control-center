CREATE TABLE triage_decisions (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL UNIQUE REFERENCES events (id),
  model TEXT NOT NULL,
  harness TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  urgency TEXT NOT NULL CHECK (urgency IN ('high', 'normal', 'low')),
  action TEXT NOT NULL CHECK (action IN ('alert_now', 'remind_at', 'brief', 'ignore')),
  remind_at TEXT,
  reason TEXT NOT NULL,
  trace_id TEXT,
  notified_at TEXT,
  created_at TEXT NOT NULL,
  CHECK ((action = 'remind_at') = (remind_at IS NOT NULL))
);

CREATE TABLE feedback (
  id INTEGER PRIMARY KEY,
  decision_id INTEGER NOT NULL UNIQUE REFERENCES triage_decisions (id),
  verdict TEXT NOT NULL CHECK (verdict IN ('up', 'down')),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY,
  decision_id INTEGER NOT NULL UNIQUE REFERENCES triage_decisions (id),
  due_at TEXT NOT NULL,
  sent_at TEXT
);
