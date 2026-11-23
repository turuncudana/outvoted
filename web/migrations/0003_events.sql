-- Launch metrics (BN-12). No raw IPs: visitor_day_hash is sha-256 of IP, user agent and a salt
-- that rotates daily (the old salt is deleted, so old hashes cannot be reversed).
CREATE TABLE IF NOT EXISTS events (
  ts TEXT NOT NULL,               -- ISO 8601 UTC
  type TEXT NOT NULL,             -- page_view, share_click, check_submitted, check_accepted,
                                  -- check_no_majority, check_error, card_fetch
  channel TEXT,                   -- ?r= code (xr, xp, wa, tg, cp), referrer domain, or crawler
  gen TEXT,
  kind TEXT,
  item_id INTEGER,
  lang TEXT,
  country TEXT,
  visitor_day_hash TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_type_ts ON events (type, ts);
CREATE INDEX IF NOT EXISTS events_visitor ON events (visitor_day_hash, ts);
