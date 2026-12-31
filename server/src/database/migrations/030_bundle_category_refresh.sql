-- Legacy sync assigned the first category to uncategorized bundles.
-- Wait for authoritative cloud data before changing any existing assignment.
ALTER TABLE sync_meta ADD COLUMN bundle_category_refresh INTEGER NOT NULL DEFAULT 0;
UPDATE sync_meta SET bundle_category_refresh = 1
WHERE bootstrap_done = 1 AND EXISTS (
  SELECT 1 FROM products WHERE product_type = 'bundle' AND category_id <> ''
);
