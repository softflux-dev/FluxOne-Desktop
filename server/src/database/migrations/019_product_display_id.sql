-- Items carry the company-issued Item ID (e.g. ALP-ITM-00001) from the backend. Additive only.
ALTER TABLE products ADD COLUMN display_id TEXT;

-- Re-pull the catalog once so products already on this device receive their Item ID.
UPDATE sync_meta SET sync_version = '1970-01-01T00:00:00.000Z' WHERE bootstrap_done = 1;
