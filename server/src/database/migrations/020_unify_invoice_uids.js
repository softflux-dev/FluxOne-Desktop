import { formatInvoiceUid, isInvoiceUid } from '../../shared/utils/invoiceUid.js';

export function migrateInvoiceUid(value) {
  if (isInvoiceUid(value)) return value;
  return formatInvoiceUid(Number(/^INV-(\d+)$/.exec(String(value ?? ''))?.[1]));
}

const REFERENCES = [
  ['invoices', 'original_invoice_id'],
  ['invoice_items', 'invoice_id'],
  ['invoice_taxes', 'invoice_id'],
  ['invoice_history', 'invoice_id'],
  ['exchange_events', 'invoice_id'],
  ['cash_movements', 'invoice_id'],
  ['inventory_movements', 'invoice_id'],
  ['sale_tabs', 'exchange_invoice_id'],
];

export function unifyInvoiceUids(db) {
  const idMap = new Map();
  const targets = new Set();
  let lastValue = 0;
  for (const { id } of db.prepare('SELECT id FROM invoices').iterate()) {
    const uid = migrateInvoiceUid(id);
    if (!uid || targets.has(uid)) {
      throw new Error(`Cannot migrate invoice ${id}: invalid or duplicate invoice UID`);
    }
    targets.add(uid);
    lastValue = Math.max(lastValue, Number(uid.slice(-5)));
    if (uid !== id) idMap.set(id, uid);
  }

  // Most invoice foreign keys do not cascade on UPDATE. Defer them until all links are moved.
  db.pragma('defer_foreign_keys = ON');
  db.exec('CREATE TEMP TABLE invoice_uid_map (old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL)');
  const addPair = db.prepare('INSERT INTO invoice_uid_map VALUES (?, ?)');
  for (const [id, uid] of idMap) addPair.run(id, uid);
  for (const [table, column] of [...REFERENCES, ['invoices', 'id']]) {
    db.exec(`UPDATE ${table} SET ${column} = m.new_id FROM invoice_uid_map m WHERE ${table}.${column} = m.old_id`);
  }
  db.exec(`
    UPDATE activity_logs SET entity_id = m.new_id FROM invoice_uid_map m
    WHERE entity_type = 'invoice' AND entity_id = m.old_id;
    DROP TABLE invoice_uid_map;
  `);

  const rewriteText = (value) => value?.replace(/\bINV-\d+\b/g, id => idMap.get(id) ?? id);
  const writeNotification = db.prepare('UPDATE notifications SET body = ? WHERE id = ?');
  const notifications = db.prepare("SELECT id, body FROM notifications WHERE source = 'system' AND body LIKE 'Invoice INV-%'").all();
  for (const { id, body } of notifications) writeNotification.run(rewriteText(body), id);

  const events = db.prepare(`
    SELECT id, event_type, payload, last_error, last_error_hint, last_error_details
    FROM sync_outbox WHERE event_type IN ('sale', 'refund', 'cashier_log')
  `).all();
  const writeEvent = db.prepare(`
    UPDATE sync_outbox SET payload = ?, last_error = ?, last_error_hint = ?, last_error_details = ? WHERE id = ?
  `);
  for (const event of events) {
    const payload = JSON.parse(event.payload);
    if (event.event_type === 'cashier_log' && payload.entityType !== 'invoice') continue;
    for (const key of ['saleNumber', 'sale_number', 'invoiceId', 'invoice_id', 'originalSaleNumber', 'originalInvoiceId', 'localSaleId', 'entityId']) {
      if (idMap.has(payload[key])) payload[key] = idMap.get(payload[key]);
    }
    // The event's idempotency key and delivery status survive the invoice rekey.
    writeEvent.run(JSON.stringify(payload), rewriteText(event.last_error) ?? null,
      rewriteText(event.last_error_hint) ?? null, rewriteText(event.last_error_details) ?? null, event.id);
  }

  const counters = db.prepare("SELECT name, last_value FROM id_counters WHERE name IN ('invoice', 'invoice_display')").all();
  for (const counter of counters) {
    // The old generator used 999 as its initial floor before any invoice was issued.
    if (counter.name === 'invoice' && counter.last_value === 999) continue;
    lastValue = Math.max(lastValue, counter.last_value);
  }
  db.prepare("DELETE FROM id_counters WHERE name = 'invoice_display'").run();
  db.prepare(`
    INSERT INTO id_counters (name, last_value) VALUES ('invoice', ?)
    ON CONFLICT(name) DO UPDATE SET last_value = excluded.last_value
  `).run(lastValue);

  // Earlier builds could have shipped a separate provisional display ID.
  if (db.pragma('table_info(invoices)').some(column => column.name === 'display_id')) {
    db.exec('DROP INDEX IF EXISTS idx_invoices_display_id; ALTER TABLE invoices DROP COLUMN display_id');
  }
  const violation = db.pragma('foreign_key_check')[0];
  if (violation) throw new Error(`Invoice UID migration would leave an invalid reference in ${violation.table}`);
}
