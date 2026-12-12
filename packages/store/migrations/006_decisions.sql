CREATE TABLE decisions (
  id INTEGER PRIMARY KEY,
  call_id INTEGER NOT NULL REFERENCES calls (id),
  kind TEXT NOT NULL CHECK (kind IN ('decision', 'semantic', 'procedural')),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'confirmed', 'edited', 'rejected', 'awaiting_edit')),
  telegram_msg_id INTEGER,
  trace_id TEXT,
  created_at TEXT NOT NULL,
  answered_at TEXT
);

ALTER TABLE calls ADD COLUMN reviewed_at TEXT;

-- Calls before P6 are not reviewed; review starts with the next call.
UPDATE calls SET reviewed_at = COALESCE(ended_at, created_at) WHERE transcript_json IS NOT NULL;
