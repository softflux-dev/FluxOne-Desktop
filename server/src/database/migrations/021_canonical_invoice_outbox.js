import { createHash } from 'node:crypto';
import { migrateInvoiceUid } from './020_unify_invoice_uids.js';

export function canonicalizeInvoiceOutbox(db) {
  const events = db.prepare(`
    SELECT id, client_event_id AS eventId, payload FROM sync_outbox WHERE event_type IN ('sale', 'refund')
  `).all();
  const update = db.prepare('UPDATE sync_outbox SET client_event_id = ?, payload = ? WHERE id = ?');
  for (const event of events) {
    const { id, saleId, sale_id, saleNumber, sale_number, invoiceId, invoice_id, localSaleId,
      originalInvoiceId, originalSaleNumber, original_invoice_id, original_sale_number,
      displayId, display_id, ...rest } = JSON.parse(event.payload);
    const uid = migrateInvoiceUid(saleNumber ?? sale_number ?? invoiceId ?? invoice_id ?? localSaleId);
    const original = originalInvoiceId ?? originalSaleNumber ?? original_invoice_id ?? original_sale_number;
    const originalUid = original == null ? null : migrateInvoiceUid(original);
    if (!uid || (original != null && !originalUid)) {
      throw new Error(`Outbox row ${event.id} has an invalid invoice reference`);
    }
    // PostgreSQL applies the same transform to previously received events at cutover.
    const eventId = /^pos-(INV-\d+|FLX-SAL-\d{5})-/.test(event.eventId)
      ? `pos-event-${createHash('sha256').update(event.eventId).digest('hex')}`
      : event.eventId;
    const payload = { ...rest, saleNumber: uid,
      ...(originalUid && originalUid !== uid ? { originalInvoiceId: originalUid } : {}) };
    update.run(eventId, JSON.stringify(payload), event.id);
  }
}
