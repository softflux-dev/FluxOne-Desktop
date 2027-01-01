ALTER TABLE products ADD COLUMN discount_override REAL;

-- Refresh all catalog rows once. Cached effective discounts cannot identify overrides.
UPDATE sync_meta SET sync_version = '1970-01-01T00:00:00.000Z' WHERE bootstrap_done = 1;
