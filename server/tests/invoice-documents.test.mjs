import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import Database from 'better-sqlite3';
import { addInvoiceDocuments } from '../src/database/migrations/026_invoice_documents.js';

const directory = mkdtempSync(join(tmpdir(), 'fluxone-documents-'));
process.env.SQLITE_PATH = join(directory, 'test.db');
const { migrate } = await import('../src/database/migrate.js');
const { connectDb, closeDb } = await import('../src/config/database.js');
const invoiceModel = await import('../src/models/invoice.model.js');
const saleModel = await import('../src/models/sale.model.js');
const { getById, list, print } = await import('../src/controllers/invoice.controller.js');
const { create: createReturn } = await import('../src/controllers/return.controller.js');
const { start: startExchange, listByInvoice } = await import('../src/controllers/exchange.controller.js');
const { checkout } = await import('../src/controllers/sale.controller.js');
const { applyCatalogSnapshot, applyCloudSales } = await import('../src/modules/sync/syncApply.js');
const { updateSyncMeta } = await import('../src/models/syncMeta.model.js');
const { listFailedSummaries, markRejected } = await import('../src/models/syncOutbox.model.js');
const { pushOutbox } = await import('../src/modules/sync/syncService.js');

migrate();
const db = connectDb();
after(() => {
  closeDb();
  rmSync(directory, { recursive: true, force: true });
});

test('migration preserves internal IDs, existing line references, and translates parent IDs', () => {
  const oldDb = new Database(':memory:');
  try {
    for (const migration of ['001_identity_till.sql', '002_catalog.sql', '003_sales.sql']) {
      oldDb.exec(readFileSync(new URL(`../src/database/migrations/${migration}`, import.meta.url), 'utf8'));
    }
    oldDb.exec(`
      INSERT INTO invoices (id, type, payment_status, original_invoice_id) VALUES
        ('FLX-SAL-00001', 'Sale', 'Paid', NULL),
        ('FLX-SAL-00002', 'Exchange', 'Paid', 'FLX-SAL-00001'),
        ('FLX-SAL-00003', 'Return', 'Return', 'FLX-SAL-00002');
      INSERT INTO invoice_items (id, invoice_id, sku, name, qty, unit_price, line_total)
        VALUES ('legacy-line', 'FLX-SAL-00002', 'A', 'Item', 1, 1, 1);
    `);
    oldDb.transaction(() => addInvoiceDocuments(oldDb)).immediate();
    const repair = readFileSync(new URL('../src/database/migrations/027_shared_sale_numbers.sql', import.meta.url), 'utf8');
    oldDb.transaction(() => oldDb.exec(repair)).immediate();
    const [parent, child, grandchild] = oldDb.prepare('SELECT * FROM invoices ORDER BY id').all();
    assert.equal(parent.id, 'FLX-SAL-00001');
    assert.equal(child.id, 'FLX-SAL-00002');
    assert.equal(child.sale_number, parent.id);
    assert.equal(grandchild.sale_number, parent.id);
    assert.equal(grandchild.parent_invoice_uid, parent.invoice_uid);
    assert.equal(child.original_invoice_id, parent.id);
    assert.equal(child.parent_invoice_uid, parent.invoice_uid);
    assert.match(parent.invoice_uid, /^[A-Z0-9]{8}$/);
    assert.match(child.invoice_uid, /^[A-Z0-9]{8}$/);
    assert.notEqual(parent.invoice_uid, child.invoice_uid);
    assert.equal(oldDb.prepare('SELECT invoice_id FROM invoice_items').get().invoice_id, child.id);
    assert.deepEqual(oldDb.pragma('foreign_key_check'), []);
  } finally {
    oldDb.close();
  }
});

const auth = { employeeId: 'employee', sessionId: null };

function call(handler, id, body = {}) {
  const res = {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  handler({ params: { id }, auth, body, validatedQuery: body }, res);
  return res;
}

function addCartLine(tabId, productId, unitPrice) {
  saleModel.addItem({ id: randomUUID(), tabId, productId, sku: productId, name: productId,
    qty: 1, unitPrice, discount: 0 });
}

const queuedDocuments = () => db.prepare(`SELECT client_event_id AS clientEventId, event_type AS eventType,
  payload, sync_status AS status FROM sync_outbox ORDER BY id`).all()
  .map((row) => ({ ...row, payload: JSON.parse(row.payload) }));

test('checkout, return and exchange produce independent documents and match retries by Invoice ID', async () => {
  const tenantId = randomUUID();
  applyCatalogSnapshot({ tenant: { id: tenantId }, company: { companyPrefix: 'CCC' } });
  db.exec(`
    INSERT INTO employees (id, user_id, name, role, password_hash) VALUES ('employee', 'user', 'Cashier', 'cashier', 'test');
    INSERT INTO cash_drawer_sessions (id, employee_id) VALUES ('drawer', 'employee');
    INSERT INTO categories (id, name) VALUES ('cat', 'Goods');
    INSERT INTO products (id, sku, name, category_id, price, stock) VALUES
      ('A', 'A', 'A', 'cat', 100, 5), ('B', 'B', 'B', 'cat', 0, 5), ('C', 'C', 'C', 'cat', 150, 5);
  `);
  const tab = saleModel.createTab({ id: randomUUID(), cashDrawerId: 'drawer', employeeId: auth.employeeId, authSessionId: null });
  addCartLine(tab.id, 'A', 100);
  addCartLine(tab.id, 'B', 0);
  const sale = call(checkout, tab.id, { tendered: 100 });
  assert.equal(sale.statusCode, 201, sale.payload.error);
  const { invoice, items } = sale.payload.data;
  assert.match(invoice.id, /^[A-Z0-9]{8}$/);
  assert.equal(invoice.saleNumber, 'CCC-SAL-00001');
  const parentInternalId = invoiceModel.findByUid(invoice.id).id;
  const before = db.prepare('SELECT * FROM invoices WHERE id = ?').get(parentInternalId);
  assert.notEqual(parentInternalId, invoice.id);
  assert.equal(call(getById, parentInternalId).statusCode, 404);
  assert.equal(call(getById, invoice.id.toLowerCase()).payload.data.invoice.id, invoice.id);
  assert.equal(call(list, null, { q: invoice.id }).payload.data.invoices[0].id, invoice.id);

  const [a, b] = ['A', 'B'].map((productId) => items.find((line) => line.productId === productId));
  const returned = call(createReturn, invoice.id, { itemIds: [a.id] });
  assert.equal(returned.statusCode, 200, returned.payload.error);
  const returnInvoice = returned.payload.data.invoice;
  assert.equal(returnInvoice.documentKind, 'return');
  assert.equal(returnInvoice.originalInvoiceId, invoice.id);
  assert.equal(returnInvoice.saleNumber, invoice.saleNumber);
  assert.equal(returned.payload.data.print.saleNumber, invoice.saleNumber);
  assert.equal(returned.payload.data.refundAmount, 100);
  assert.equal(call(createReturn, invoice.id, { itemIds: [a.id] }).statusCode, 400);
  assert.equal(call(startExchange, invoice.id, { itemIds: [a.id] }).statusCode, 400);
  assert.equal(call(print, returnInvoice.id).payload.data.print.invoiceId, returnInvoice.id);

  const draft = call(startExchange, invoice.id, { itemIds: [b.id] });
  assert.equal(draft.statusCode, 201, draft.payload.error);
  assert.equal(draft.payload.data.tab.exchangeInvoiceId, invoice.id);
  addCartLine(draft.payload.data.tab.id, 'C', 150);
  db.exec(`CREATE TEMP TRIGGER fail_invoice_outbox BEFORE INSERT ON sync_outbox
    BEGIN SELECT RAISE(ABORT, 'test outbox failure'); END`);
  try {
    assert.equal(call(checkout, draft.payload.data.tab.id, { tendered: 150 }).statusCode, 500);
    assert.equal(invoiceModel.listInvoices().length, 2);
    assert.equal(invoiceModel.listItems(parentInternalId).find((line) => line.id === b.id).isReturned, false);
    assert.deepEqual(db.prepare('SELECT stock FROM products ORDER BY id').pluck().all(), [5, 4, 5]);
    assert.deepEqual(db.prepare('SELECT amount FROM cash_movements ORDER BY rowid').pluck().all(), [100, 100]);
    assert.equal(queuedDocuments().length, 2);
  } finally {
    db.exec('DROP TRIGGER fail_invoice_outbox');
  }
  const exchange = call(checkout, draft.payload.data.tab.id, { tendered: 150 });
  assert.equal(exchange.statusCode, 201, exchange.payload.error);
  const exchangeInvoice = exchange.payload.data.invoice;
  assert.equal(exchangeInvoice.documentKind, 'exchange');
  assert.equal(exchangeInvoice.originalInvoiceId, invoice.id);
  assert.equal(exchangeInvoice.saleNumber, invoice.saleNumber);
  assert.equal(exchange.payload.data.print.saleNumber, invoice.saleNumber);
  assert.equal(db.prepare("SELECT last_value FROM id_counters WHERE name = 'invoice'").pluck().get(), 1);
  assert.equal(exchange.payload.data.netDue, 150);
  assert.equal(call(listByInvoice, invoice.id).payload.data.events[0].invoiceId, exchangeInvoice.id);
  assert.equal(call(listByInvoice, invoice.id).payload.data.events[0].saleNumber, exchangeInvoice.saleNumber);
  assert.equal(call(getById, exchangeInvoice.id).payload.data.parentInvoice.saleNumber, invoice.saleNumber);
  assert.deepEqual(new Set(call(getById, invoice.id).payload.data.childInvoices.map((child) => child.invoiceId)),
    new Set([returnInvoice.id, exchangeInvoice.id]));
  assert.deepEqual(call(getById, exchangeInvoice.id).payload.data.childInvoices.map((row) => row.id), [returnInvoice.id]);
  const history = call(list, null, { q: invoice.saleNumber }).payload.data;
  assert.equal(history.invoices.length, 3);
  assert.deepEqual(history.latestInvoices.map((row) => row.id), [exchangeInvoice.id]);
  assert.deepEqual(call(list, null, { q: returnInvoice.id }).payload.data.latestInvoices.map((row) => row.id), [exchangeInvoice.id]);
  assert.equal(call(print, exchangeInvoice.id).payload.data.print.given[0].originalItemId, b.id);
  assert.equal(call(checkout, draft.payload.data.tab.id, { tendered: 150 }).statusCode, 404);
  assert.equal(call(createReturn, invoice.id, { itemIds: [b.id] }).statusCode, 400);
  assert.deepEqual(db.prepare('SELECT * FROM invoices WHERE id = ?').get(parentInternalId), before);
  assert.deepEqual(db.prepare('SELECT is_returned FROM invoice_items WHERE invoice_id = ?').pluck().all(parentInternalId), [0, 0]);
  assert.equal(call(print, invoice.id).payload.data.print.returnedItems.length, 0);
  assert.ok(call(getById, invoice.id).payload.data.items.every((line) => line.isReturned));
  assert.deepEqual(db.prepare('SELECT stock FROM products ORDER BY id').pluck().all(), [5, 5, 4]);
  assert.deepEqual(db.prepare('SELECT amount FROM cash_movements ORDER BY rowid').pluck().all(), [100, 100, 150]);
  assert.deepEqual(db.pragma('foreign_key_check'), []);

  const documents = queuedDocuments();
  assert.equal(documents.length, 3);
  assert.equal(new Set(documents.map((row) => row.payload.invoiceId)).size, 3);
  assert.equal(documents[0].payload.originalInvoiceId, null);
  assert.equal(documents[1].payload.lines[0].originalItemId, a.id);
  assert.equal(documents[2].payload.returnedLines[0].originalItemId, b.id);
  assert.equal(documents[2].payload.exchangedCredit, 0);
  for (const [position, document] of documents.entries()) {
    assert.equal(document.payload.invoiceId, [invoice.id, returnInvoice.id, exchangeInvoice.id][position]);
    assert.equal(document.payload.saleNumber, invoice.saleNumber);
    if (position > 0) assert.equal(document.payload.originalInvoiceId, invoice.id);
    assert.notEqual(document.clientEventId, document.payload.invoiceId);
  }

  delete process.env.CLOUD_INVOICE_DOCUMENT_SYNC;
  assert.equal((await pushOutbox()).reason, 'invoice_document_sync_disabled');
  assert.deepEqual(queuedDocuments(), documents);

  const received = [];
  const acks = documents.map((document, index) => ({ clientEventId: document.clientEventId,
    invoiceId: document.payload.invoiceId, saleId: randomUUID(), saleNumber: `CCC-SAL-0010${index + 1}` }));
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push(JSON.parse(body));
    const events = received.length === 1 ? [] : acks;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, data: { accepted: acks.map((ack) => ack.clientEventId), events } }));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    process.env.CLOUD_INVOICE_DOCUMENT_SYNC = 'true';
    updateSyncMeta({ branchId: randomUUID(), deviceId: randomUUID(), accessToken: 'fixture',
      cloudApiUrl: `http://127.0.0.1:${receiver.address().port}` });
    assert.equal((await pushOutbox()).hasFailures, true);
    assert.deepEqual(queuedDocuments(), documents);
    assert.equal((await pushOutbox()).accepted, 3);
    assert.deepEqual(received[0], received[1]);
    for (const ack of acks) assert.equal(invoiceModel.findByUid(ack.invoiceId).saleNumber, acks[0].saleNumber);
    assert.equal(call(print, exchangeInvoice.id).payload.data.print.saleNumber, acks[0].saleNumber);
    assert.ok(queuedDocuments().every((document) => document.status === 'accepted'));
    assert.equal(applyCloudSales([{ ...acks[0], documentKind: 'sale', items: [] }]).applied, 1);
    assert.equal(invoiceModel.getBundleByUid(invoice.id).items.length, 2);
    const replacement = exchange.payload.data.items.find((line) => line.productId === 'C');
    const replacementReturn = call(createReturn, exchangeInvoice.id, { itemIds: [replacement.id] });
    assert.equal(replacementReturn.statusCode, 200, replacementReturn.payload.error);
    assert.equal(replacementReturn.payload.data.invoice.originalInvoiceId, invoice.id);
    assert.equal(replacementReturn.payload.data.invoice.saleNumber, acks[0].saleNumber);
    assert.equal(queuedDocuments().at(-1).payload.lines[0].originalItemId, replacement.id);
    const failed = queuedDocuments().at(-1);
    markRejected(failed.clientEventId, { code: 'TEST_FAILURE' });
    assert.equal(listFailedSummaries()[0].invoiceId, failed.payload.invoiceId);
    assert.equal(listFailedSummaries()[0].saleNumber, failed.payload.saleNumber);
  } finally {
    delete process.env.CLOUD_INVOICE_DOCUMENT_SYNC;
    await new Promise((resolve) => receiver.close(resolve));
  }
});

test('sales with identical or pending numbers stay separate and a pending child inherits null', () => {
  const row = { cashDrawerId: null, employeeId: null, type: 'Sale', paymentStatus: 'Paid',
    itemCount: 0, subtotal: 0, discount: 0, tax: 0, total: 0, tendered: 0, changeDue: 0, netDue: 0 };
  const next = invoiceModel.runTx(() => invoiceModel.insertInvoice(row));
  assert.equal(next.saleNumber, 'CCC-SAL-00102');
  db.prepare('UPDATE invoices SET sale_number = ? WHERE id = ?').run('CCC-SAL-00101', next.id);
  assert.equal(call(list, null, { q: 'CCC-SAL-00101' }).payload.data.latestInvoices.length, 2);
  updateSyncMeta({ tenantId: randomUUID() });
  const first = invoiceModel.runTx(() => invoiceModel.insertInvoice(row));
  const second = invoiceModel.runTx(() => invoiceModel.insertInvoice(row));
  const child = invoiceModel.runTx(() => invoiceModel.insertInvoice({ ...row, type: 'Return', paymentStatus: 'Return',
    parentInvoiceUid: first.invoiceUid, originalInvoiceId: first.id }));
  assert.equal(child.saleNumber, null);
  const pending = call(list).payload.data.latestInvoices.filter((invoice) => invoice.saleNumber === null);
  assert.deepEqual(pending.map((invoice) => invoice.id), [child.invoiceUid, second.invoiceUid]);
});

test('history restore also inherits the root number and follows a new root number', () => {
  const root = { invoiceId: 'RESTORE1', saleId: randomUUID(), documentKind: 'sale', saleNumber: 'CCC-SAL-00301' };
  const child = { invoiceId: 'RESTORE2', saleId: randomUUID(), documentKind: 'return',
    originalInvoiceId: root.invoiceId, saleNumber: 'CCC-SAL-00302' };
  assert.equal(applyCloudSales([child, root]).applied, 2);
  assert.equal(invoiceModel.findByUid(child.invoiceId).saleNumber, root.saleNumber);
  const finalSaleNumber = 'CCC-SAL-00303';
  assert.equal(applyCloudSales([{ ...root, saleNumber: finalSaleNumber }]).applied, 1);
  assert.equal(call(print, child.invoiceId).payload.data.print.saleNumber, finalSaleNumber);
});
