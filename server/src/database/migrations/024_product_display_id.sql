ALTER TABLE products ADD COLUMN display_id TEXT;

-- Pull the existing catalog again so its Cloud display IDs are cached locally.
UPDATE sync_meta SET sync_version = '1970-01-01T00:00:00.000Z' WHERE bootstrap_done = 1;
