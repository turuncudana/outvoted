-- Reports per network address and day (BN-10 (4)). The reporter hash covers IP and user agent, so
-- one address could change its user agent, send thousands of reports and use up the daily total
-- for everyone. address_day_hash is sha-256 of the IP and the daily salt (never the IP); it caps
-- reports per address, while people behind one shared address can still report.
ALTER TABLE reports ADD COLUMN address_day_hash TEXT;
CREATE INDEX IF NOT EXISTS reports_address ON reports (address_day_hash, created_at);
