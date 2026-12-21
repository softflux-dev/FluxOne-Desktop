ALTER TABLE invoice_items ADD COLUMN product_display_id TEXT;

UPDATE invoice_items AS line
SET product_display_id = product.display_id
FROM products AS product
WHERE product.id = line.product_id AND NULLIF(TRIM(product.display_id), '') IS NOT NULL;

-- Refresh catalogs affected by older sync builds that lost their display IDs.
UPDATE sync_meta SET sync_version = '1970-01-01T00:00:00.000Z'
WHERE bootstrap_done = 1 AND EXISTS (
  SELECT 1 FROM products WHERE is_active = 1 AND NULLIF(TRIM(display_id), '') IS NULL
);
