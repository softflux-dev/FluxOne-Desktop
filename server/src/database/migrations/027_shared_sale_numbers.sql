-- Repair existing document families without renumbering sales or rewinding the counter.
WITH RECURSIVE family(invoice_uid, root_uid, sale_number) AS (
  SELECT invoice_uid, invoice_uid, sale_number
  FROM invoices WHERE parent_invoice_uid IS NULL
  UNION ALL
  SELECT child.invoice_uid, family.root_uid, family.sale_number
  FROM invoices child JOIN family ON child.parent_invoice_uid = family.invoice_uid
)
UPDATE invoices AS child
SET parent_invoice_uid = family.root_uid, sale_number = family.sale_number
FROM family
WHERE child.invoice_uid = family.invoice_uid AND family.invoice_uid <> family.root_uid;

-- Only a sale can adopt a new display number. Its children follow automatically.
CREATE TRIGGER invoices_share_sale_number AFTER UPDATE OF sale_number ON invoices
WHEN NEW.parent_invoice_uid IS NULL AND NEW.document_kind = 'sale'
  AND NEW.sale_number IS NOT OLD.sale_number
BEGIN
  UPDATE invoices SET sale_number = NEW.sale_number WHERE parent_invoice_uid = NEW.invoice_uid;
END;
