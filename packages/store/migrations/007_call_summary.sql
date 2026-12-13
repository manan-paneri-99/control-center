-- The review's summary; the next briefing reads it instead of the raw transcript.
ALTER TABLE calls ADD COLUMN summary TEXT;
