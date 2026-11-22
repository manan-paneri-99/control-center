CREATE TABLE calls (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('morning', 'evening', 'adhoc')),
  local_date TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('link_sent', 'started', 'completed', 'missed')),
  briefing TEXT,
  link_sent_at TEXT,
  started_at TEXT,
  ended_at TEXT,
  transcript_json TEXT,
  turn_latencies_json TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX calls_one_scheduled_per_day ON calls (kind, local_date) WHERE kind != 'adhoc';
