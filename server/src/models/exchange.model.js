/**
 * Exchange events � previous-exchange popup + checkout audit rows.
 */
import { connectDb } from '../config/database.js';

export function insertEvent(row) {
  const db = connectDb();
  db.prepare(
    `
    INSERT INTO exchange_events (
      id, invoice_id, tab_id, exchanged_fingerprint, replacement_fingerprint,
      exchanged_credit, replacement_total, net_due, items_json
    ) VALUES (
      @id, @invoiceId, @tabId, @exchangedFingerprint, @replacementFingerprint,
      @exchangedCredit, @replacementTotal, @netDue, @itemsJson
    )
  `
  ).run(row);
}

export function listByInvoice(invoiceId, { branchId }) {
  const db = connectDb();
  const productById = db.prepare(`SELECT NULLIF(TRIM(display_id), '') AS displayId FROM products WHERE id = ?`);
  const withDisplayId = (line) => ({
    ...line,
    productDisplayId: line.productDisplayId ?? productById.get(line.productId ?? line.product_id ?? null)?.displayId ?? null,
  });
  return db
    .prepare(
      `
    SELECT ee.id, i.invoice_uid AS invoiceId, i.sale_number AS saleNumber, ee.tab_id AS tabId,
           ee.exchanged_fingerprint AS exchangedFingerprint,
           ee.replacement_fingerprint AS replacementFingerprint,
           ee.exchanged_credit AS exchangedCredit,
           ee.replacement_total AS replacementTotal,
           ee.net_due AS netDue, ee.items_json AS itemsJson,
           ee.created_at AS createdAt
    FROM exchange_events ee JOIN invoices i ON i.id = ee.invoice_id
    JOIN invoices requested ON requested.id = ?
    WHERE requested.branch_id = ? AND i.branch_id = requested.branch_id
      AND (i.id = requested.id OR i.original_invoice_id = requested.id
       OR i.parent_invoice_uid = requested.invoice_uid)
    ORDER BY ee.created_at ASC, ee.id ASC
  `
    )
    .all(invoiceId, branchId)
    .map((row) => {
      let given = [];
      let received = [];
      try {
        const parsed = JSON.parse(row.itemsJson || '{}');
        given = Array.isArray(parsed.given) ? parsed.given.map(withDisplayId) : [];
        received = Array.isArray(parsed.received) ? parsed.received.map(withDisplayId) : [];
      } catch {
        given = [];
        received = [];
      }
      return {
        id: row.id,
        invoiceId: row.invoiceId,
        saleNumber: row.saleNumber,
        tabId: row.tabId,
        exchangedCredit: row.exchangedCredit,
        replacementTotal: row.replacementTotal,
        netDue: row.netDue,
        given,
        received,
        createdAt: row.createdAt,
      };
    });
}
