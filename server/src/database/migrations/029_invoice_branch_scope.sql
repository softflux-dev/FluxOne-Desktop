ALTER TABLE invoices ADD COLUMN branch_id TEXT;

-- Restored history is pulled for the provisioned branch. For local sales, use
-- the creator's recorded branch when migrating rows without a branch snapshot.
UPDATE invoices
SET branch_id = COALESCE(
  CASE WHEN cloud_synced_at IS NOT NULL AND cash_drawer_id IS NULL THEN
    (SELECT branch_id FROM sync_meta WHERE id = 1 AND bootstrap_done = 1)
  END,
  (SELECT branch_id FROM employees WHERE id = invoices.employee_id)
)
WHERE parent_invoice_uid IS NULL AND original_invoice_id IS NULL;

-- Families belong to the root sale's branch, regardless of who handles a return.
WITH RECURSIVE invoice_branches(id, invoice_uid, branch_id) AS (
  SELECT id, invoice_uid, branch_id FROM invoices WHERE branch_id IS NOT NULL
  UNION
  SELECT child.id, child.invoice_uid, parent.branch_id
  FROM invoices child JOIN invoice_branches parent
    ON child.parent_invoice_uid = parent.invoice_uid
    OR (child.parent_invoice_uid IS NULL AND child.original_invoice_id = parent.id)
)
UPDATE invoices
SET branch_id = (SELECT branch_id FROM invoice_branches WHERE id = invoices.id)
WHERE parent_invoice_uid IS NOT NULL OR original_invoice_id IS NOT NULL;

CREATE INDEX idx_invoices_branch ON invoices (branch_id);

-- Stamp branch at insertion so later staff transfers do not move invoices.
CREATE TRIGGER invoices_set_branch AFTER INSERT ON invoices
WHEN NEW.branch_id IS NULL
BEGIN
  UPDATE invoices SET branch_id = CASE
    WHEN NEW.parent_invoice_uid IS NOT NULL THEN
      (SELECT branch_id FROM invoices WHERE invoice_uid = NEW.parent_invoice_uid)
    WHEN NEW.original_invoice_id IS NOT NULL THEN
      (SELECT branch_id FROM invoices WHERE id = NEW.original_invoice_id)
    WHEN NEW.cloud_synced_at IS NOT NULL THEN
      (SELECT branch_id FROM sync_meta WHERE id = 1)
    ELSE
      (SELECT branch_id FROM employees WHERE id = NEW.employee_id)
  END
  WHERE id = NEW.id;
END;
