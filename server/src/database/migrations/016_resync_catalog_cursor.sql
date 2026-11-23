-- One-time: earlier delta pulls silently dropped products (category missing from the delta payload)
-- and ignored inventory-only changes. Reset the delta cursor so the next cycle re-pulls everything.
UPDATE sync_meta SET sync_version = '1970-01-01T00:00:00.000Z' WHERE bootstrap_done = 1;
