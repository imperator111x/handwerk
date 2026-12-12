-- Bot-Gate A/B: Dauer und Ergebnis der Sicherheitsprüfung.
CREATE TABLE IF NOT EXISTS bot_gate_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  variant    TEXT    NOT NULL,
  ok         INTEGER NOT NULL DEFAULT 0,
  total_ms   INTEGER,
  check_id   TEXT
);

CREATE INDEX IF NOT EXISTS idx_bot_gate_events_created
  ON bot_gate_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_gate_events_variant
  ON bot_gate_events(variant, created_at DESC);
