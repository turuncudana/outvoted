-- Takedowns and reports (BN-10). Hidden items answer 410 everywhere on this site; the record on
-- GenLayer's network is not controlled by the site.
CREATE TABLE IF NOT EXISTS hidden (
  gen TEXT NOT NULL,
  kind TEXT NOT NULL,
  id INTEGER NOT NULL,
  reason_code TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (gen, kind, id)
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gen TEXT,
  kind TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  category TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  reporter_day_hash TEXT NOT NULL  -- sha-256 of IP, user agent and a daily salt; never the IP
);
CREATE INDEX IF NOT EXISTS reports_reporter ON reports (reporter_day_hash, created_at);
CREATE INDEX IF NOT EXISTS reports_item ON reports (kind, item_id);

-- Global moderation revision: part of every image and API cache key, bumped by every hide,
-- unhide and review, because cache.delete only clears one data centre.
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('rev', '1', datetime('now'));
