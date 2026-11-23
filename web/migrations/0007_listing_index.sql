-- The cron asks on every run for rows whose listed flag an older rule computed
-- (mirror.js refreshListing: listed_rule below or above LISTING_RULE) and walks the rows of the
-- current rule in rowid order (mirror.js auditListing). With this index neither reads the whole
-- items table, and a run that finds no row of an older rule reads no item row at all.
CREATE INDEX IF NOT EXISTS items_listed_rule ON items (listed_rule);
