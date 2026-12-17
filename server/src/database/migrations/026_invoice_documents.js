import { withFreshInvoiceUid } from '../../shared/utils/invoiceUid.js';

export function addInvoiceDocuments(db) {
  db.exec(`
    ALTER TABLE invoices ADD COLUMN invoice_uid TEXT
      CHECK (length(invoice_uid) = 8 AND invoice_uid NOT GLOB '*[^A-Z0-9]*');
    ALTER TABLE invoices ADD COLUMN sale_number TEXT;
    CREATE UNIQUE INDEX idx_invoices_invoice_uid ON invoices(invoice_uid);
    ALTER TABLE invoices ADD COLUMN parent_invoice_uid TEXT REFERENCES invoices(invoice_uid);
    ALTER TABLE invoices ADD COLUMN document_kind TEXT GENERATED ALWAYS AS (lower(type)) VIRTUAL;
    CREATE INDEX idx_invoices_parent_uid ON invoices(parent_invoice_uid);
    CREATE INDEX idx_invoice_items_return_source ON invoice_items(original_item_id)
      WHERE is_returned = 1 AND original_item_id IS NOT NULL;
  `);

  const setUid = db.prepare(`
    UPDATE invoices SET invoice_uid = @uid, sale_number = id
    WHERE id = @id AND NOT EXISTS (SELECT 1 FROM invoices WHERE invoice_uid = @uid)
    RETURNING invoice_uid
  `);
  for (const { id } of db.prepare('SELECT id FROM invoices').all()) {
    withFreshInvoiceUid((uid) => setUid.get({ id, uid }));
  }

  db.exec(`
    UPDATE invoices SET parent_invoice_uid = (
      SELECT parent.invoice_uid FROM invoices parent WHERE parent.id = invoices.original_invoice_id
    ) WHERE original_invoice_id IS NOT NULL;

    CREATE TRIGGER invoices_require_uid BEFORE INSERT ON invoices
      WHEN NEW.invoice_uid IS NULL
      BEGIN SELECT RAISE(ABORT, 'Invoice ID is required'); END;
    CREATE TRIGGER invoices_protect_uid BEFORE UPDATE OF invoice_uid ON invoices
      WHEN OLD.invoice_uid IS NOT NEW.invoice_uid
      BEGIN SELECT RAISE(ABORT, 'Invoice ID is immutable'); END;
  `);

  const violation = db.pragma('foreign_key_check')[0];
  if (violation) throw new Error(`Invoice document migration found an invalid reference in ${violation.table}`);
}
