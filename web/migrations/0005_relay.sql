-- The relay (docs/relay-design.md): on a network with fees the Worker sends visitors' writes and
-- pays the fee deposit. A pair of contracts (checks and promises) shares one generation.

ALTER TABLE generations ADD COLUMN address_p TEXT;   -- promises contract of a pair; NULL: one contract
CREATE TABLE IF NOT EXISTS relay (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,            -- UTC date the request counts against, YYYY-MM-DD
  created_at TEXT NOT NULL,     -- ISO 8601 UTC
  visitor TEXT NOT NULL,        -- metrics.js visitorHash (address, user agent, daily salt); never the IP
  address_hash TEXT NOT NULL,   -- metrics.js lineHash: the address, or the /64 of an IPv6 address
  maker TEXT,                   -- lowercase address from the maker proof, else NULL
  method TEXT NOT NULL,
  contract TEXT NOT NULL,
  args_hash TEXT NOT NULL,      -- sha256Hex(JSON.stringify([method, args])): double clicks
  state TEXT NOT NULL,          -- reserved | sent | failed | unknown (a send nobody saw the end of; it counts)
  hash TEXT,                    -- GenLayer transaction id once sent, lowercase
  fee_wei TEXT,                 -- the deposit attached, decimal
  error TEXT
);
CREATE INDEX IF NOT EXISTS relay_day ON relay (day, state);
CREATE INDEX IF NOT EXISTS relay_visitor ON relay (visitor, day);
CREATE INDEX IF NOT EXISTS relay_hash ON relay (hash);
