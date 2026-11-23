-- Automatic listing (web/shared/listing.js): which items appear in the feed and the sitemap.
-- listed is the automatic rule's answer for the row (1 listed, 0 not), written by the mirror
-- whenever it stores the row. listed_rule is the number of the rule that computed it
-- (LISTING_RULE); rows that carry an older number, which is every row mirrored before this
-- migration, are recomputed by the cron (mirror.js refreshListing), 500 per run.
-- items.reviewed now holds the owner's decision: 1 approved (always listed), 0 undecided (the
-- automatic rule decides), -1 unlisted (off the lists, the page stays reachable).
ALTER TABLE items ADD COLUMN listed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN listed_rule INTEGER NOT NULL DEFAULT 0;
