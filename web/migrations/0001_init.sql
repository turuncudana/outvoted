-- Off-chain mirror of the Outvoted contract (BN-06). Pages, cards and the API read from here;
-- the chain is read only on a miss, at ingest and by the cron (every 2 minutes).

-- One row per deployed contract. Ids never repeat across generations (each new contract starts
-- at FIRST_ID), so /v/<id> finds its generation by range. last_id is NULL for the live one (the
-- one web/config.js names); the Worker closes the others at the highest id they reached.
CREATE TABLE IF NOT EXISTS generations (
  gen TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  address TEXT NOT NULL,          -- as configured (checksummed: gen_call is case-sensitive)
  first_id INTEGER NOT NULL,
  last_id INTEGER,
  stats TEXT,                     -- last stats() answer, JSON
  stats_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  gen TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('v', 'p')),
  id INTEGER NOT NULL,
  data TEXT NOT NULL,             -- the contract dict as JSON (never X post text)
  status TEXT NOT NULL,           -- verdict for checks, status for promises
  lang TEXT,
  tx_hash TEXT,                   -- the creating transaction
  settle_tx_hash TEXT,            -- promises: latest settle or verify transaction
  jury TEXT,                      -- jury() summary, JSON: creating tx (checks), settling tx (promises)
  provisional INTEGER NOT NULL DEFAULT 1,
  hidden INTEGER NOT NULL DEFAULT 0,
  reviewed INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 1,
  post_id TEXT NOT NULL DEFAULT '', -- X status id; '' for typed claims and promises
  claim_key TEXT,                 -- sha-256 of the normalised typed claim (find_claim)
  actor TEXT,                     -- requested_by (checks) or maker (promises), lowercase
  created_at TEXT,
  tx_lookup_at TEXT,              -- last explorer search for a missing transaction
  checked_at TEXT,                -- last time the cron compared this row with the chain
  updated_at TEXT NOT NULL,
  PRIMARY KEY (gen, kind, id)
);
CREATE INDEX IF NOT EXISTS items_kind_id ON items (kind, id DESC);
CREATE INDEX IF NOT EXISTS items_post ON items (post_id) WHERE post_id != '';
CREATE INDEX IF NOT EXISTS items_claim ON items (claim_key) WHERE claim_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_provisional ON items (provisional) WHERE provisional = 1;

-- Every transaction the Worker has verified (ingest or backfill).
CREATE TABLE IF NOT EXISTS txs (
  hash TEXT PRIMARY KEY,          -- lowercase
  gen TEXT,
  kind TEXT,
  id INTEGER,
  method TEXT,
  status TEXT,                    -- last Studio status seen
  result TEXT,                    -- decoded return value, JSON
  error TEXT,                     -- contract error text for failed transactions
  queue_ms INTEGER,               -- time in line (BN-12)
  exec_ms INTEGER,                -- time the validators worked
  created_at TEXT,                -- when the transaction was submitted
  sender TEXT,                    -- from_address, lowercase: unique requesters (BN-12)
  checked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS txs_item ON txs (gen, kind, id);

-- Small key/value switches: rev counters for cache keys, writes_paused, the daily salt.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT
);
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('drev', '1', datetime('now'));
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('writes_paused', 'false', datetime('now'));
