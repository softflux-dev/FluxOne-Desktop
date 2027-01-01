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
const { default: config } = await import('../src/config/index.js');
const invoiceModel = await import('../src/models/invoice.model.js');
const saleModel = await import('../src/models/sale.model.js');
const catalog = await import('../src/models/catalog.model.js');
const admin = await import('../src/models/admin.model.js');
const { getById, list, print } = await import('../src/controllers/invoice.controller.js');
const { create: createReturn } = await import('../src/controllers/return.controller.js');
const { start: startExchange, listByInvoice } = await import('../src/controllers/exchange.controller.js');
const { addItem, checkout, listTabs, totals } = await import('../src/controllers/sale.controller.js');
const { applyCatalogSnapshot, applyCloudSales } = await import('../src/modules/sync/syncApply.js');
const { getSyncMeta, updateSyncMeta } = await import('../src/models/syncMeta.model.js');
const { findByClientEventId, insertOutboxEvent, listFailedSummaries, markRejected } = await import('../src/models/syncOutbox.model.js');
const { pullDelta, pushOutbox, runSyncCycle } = await import('../src/modules/sync/syncService.js');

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

const fixtureBranchId = randomUUID();
test('invoice branch migration preserves stored creators and hides rows without branch evidence', () => {
  const oldDb = new Database(':memory:');
  try {
    oldDb.exec(`
      CREATE TABLE employees (id TEXT PRIMARY KEY, branch_id TEXT);
      CREATE TABLE sync_meta (id INTEGER PRIMARY KEY, branch_id TEXT, bootstrap_done INTEGER);
      CREATE TABLE invoices (
        id TEXT PRIMARY KEY, invoice_uid TEXT UNIQUE, employee_id TEXT,
        parent_invoice_uid TEXT, original_invoice_id TEXT, cash_drawer_id TEXT, cloud_synced_at TEXT
      );
      INSERT INTO employees VALUES ('first', 'branch-a'), ('second', 'branch-b');
      INSERT INTO sync_meta VALUES (1, 'branch-a', 1);
      INSERT INTO invoices VALUES
        ('local', 'LOCAL009', 'first', NULL, NULL, 'drawer', NULL),
        ('restored', 'CLOUD009', 'second', NULL, NULL, NULL, 'synced'),
        ('return', 'CHILD009', 'second', 'LOCAL009', 'local', 'drawer', NULL),
        ('unknown', 'UNKNW009', NULL, NULL, NULL, NULL, NULL);
    `);
    const sql = readFileSync(new URL('../src/database/migrations/029_invoice_branch_scope.sql', import.meta.url), 'utf8');
    oldDb.exec(sql);
    assert.deepEqual(oldDb.prepare('SELECT id, employee_id, branch_id FROM invoices ORDER BY id').all(), [
      { id: 'local', employee_id: 'first', branch_id: 'branch-a' },
      { id: 'restored', employee_id: 'second', branch_id: 'branch-a' },
      { id: 'return', employee_id: 'second', branch_id: 'branch-a' },
      { id: 'unknown', employee_id: null, branch_id: null },
    ]);
  } finally {
    oldDb.close();
  }
});

const auth = { employeeId: randomUUID(), sessionId: null };
const otherCashier = { employeeId: randomUUID(), sessionId: null };

function call(handler, id, body = {}, caller = auth) {
  const res = {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  handler({ params: { id }, auth: caller, body, validatedQuery: body }, res);
  return res;
}

function addCartLine(tabId, productId, unitPrice) {
  saleModel.addItem({ id: randomUUID(), tabId, productId, sku: productId, name: productId,
    qty: 1, unitPrice, discount: 0 });
}

const queuedDocuments = () => db.prepare(`SELECT client_event_id AS clientEventId, event_type AS eventType,
  payload, sync_status AS status FROM sync_outbox ORDER BY id`).all()
  .map((row) => ({ ...row, payload: JSON.parse(row.payload) }));

test('Product ID migration backfills only matching product UUIDs and refreshes missing catalog IDs', () => {
  const oldDb = new Database(':memory:');
  try {
    for (const name of ['001_identity_till.sql', '002_catalog.sql', '003_sales.sql', '004_admin_ops.sql', '010_sync.sql', '013_product_variants.sql', '019_product_display_id.sql']) {
      oldDb.exec(readFileSync(new URL(`../src/database/migrations/${name}`, import.meta.url), 'utf8'));
    }
    oldDb.exec(`
      UPDATE sync_meta SET bootstrap_done = 1, sync_version = 'current' WHERE id = 1;
      INSERT INTO categories (id, name) VALUES ('cat', 'Goods');
      INSERT INTO products (id, sku, name, category_id, price, display_id) VALUES
        ('verified', 'OLD', 'Verified', 'cat', 1, 'CCC-ITM-00001'),
        ('missing', 'UNKNOWN', 'Missing', 'cat', 1, NULL);
      INSERT INTO invoices (id, type, payment_status) VALUES ('sale', 'Sale', 'Paid');
      INSERT INTO invoice_items (id, invoice_id, product_id, sku, name, qty, unit_price, line_total) VALUES
        ('1', 'sale', 'verified', 'OLD', 'Verified', 1, 1, 1),
        ('2', 'sale', NULL, 'OLD', 'Unmatched', 1, 1, 1);
    `);
    const sql = readFileSync(new URL('../src/database/migrations/028_invoice_item_product_display_id.sql', import.meta.url), 'utf8');
    oldDb.exec(sql);
    assert.deepEqual(oldDb.prepare('SELECT product_display_id FROM invoice_items ORDER BY id').pluck().all(), ['CCC-ITM-00001', null]);
    assert.equal(oldDb.prepare('SELECT sync_version FROM sync_meta').pluck().get(), '1970-01-01T00:00:00.000Z');
  } finally {
    oldDb.close();
  }
});

test('checkout, return and exchange produce independent documents and match retries by Invoice ID', async () => {
  const tenantId = randomUUID();
  applyCatalogSnapshot({ tenant: { id: tenantId }, branch: { id: fixtureBranchId }, company: { companyPrefix: 'CCC' } });
  db.exec(`
    INSERT INTO employees (id, user_id, name, role, password_hash, branch_id) VALUES ('${auth.employeeId}', 'user', 'Cashier', 'cashier', 'test', '${fixtureBranchId}');
    INSERT INTO cash_drawer_sessions (id, employee_id) VALUES ('drawer', '${auth.employeeId}');
    INSERT INTO categories (id, name) VALUES ('cat', 'Goods');
    INSERT INTO products (id, sku, name, category_id, price, stock, display_id) VALUES
      ('A', 'A', 'A', 'cat', 100, 5, 'CCC-ITM-00001'),
      ('B', 'B', 'B', 'cat', 0, 5, 'CCC-ITM-00002'),
      ('C', 'C', 'C', 'cat', 150, 5, 'CCC-ITM-00003');
  `);
  const tab = saleModel.createTab({ id: randomUUID(), cashDrawerId: 'drawer', employeeId: auth.employeeId, authSessionId: null });
  addCartLine(tab.id, 'A', 100);
  addCartLine(tab.id, 'B', 0);
  const sale = call(checkout, tab.id, { tendered: 100 });
  assert.equal(sale.statusCode, 201, sale.payload.error);
  const { invoice, items } = sale.payload.data;
  assert.equal(items.find(line => line.productId === 'A').productDisplayId, 'CCC-ITM-00001');
  assert.equal(sale.payload.data.print.items.find(line => line.productId === 'B').productDisplayId, 'CCC-ITM-00002');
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
  assert.equal(returned.payload.data.returnedItems[0].productDisplayId, 'CCC-ITM-00001');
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
  const exchangePrint = call(print, exchangeInvoice.id).payload.data.print;
  assert.equal(exchangePrint.given[0].originalItemId, b.id);
  assert.equal(exchangePrint.given[0].productDisplayId, 'CCC-ITM-00002');
  assert.equal(exchangePrint.received[0].productDisplayId, 'CCC-ITM-00003');
  assert.equal(call(listByInvoice, invoice.id).payload.data.events[0].given[0].productDisplayId, 'CCC-ITM-00002');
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
    updateSyncMeta({ branchId: fixtureBranchId, deviceId: randomUUID(), accessToken: 'fixture',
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
  const row = { cashDrawerId: null, employeeId: auth.employeeId, type: 'Sale', paymentStatus: 'Paid',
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
  const root = { invoiceId: 'RESTORE1', saleId: randomUUID(), documentKind: 'sale',
    saleNumber: 'CCC-SAL-00301', cashierUserId: auth.employeeId };
  const child = { invoiceId: 'RESTORE2', saleId: randomUUID(), documentKind: 'return',
    originalInvoiceId: root.invoiceId, saleNumber: 'CCC-SAL-00302', cashierUserId: auth.employeeId };
  assert.equal(applyCloudSales([child, root]).applied, 2);
  assert.equal(invoiceModel.findByUid(child.invoiceId).saleNumber, root.saleNumber);
  const finalSaleNumber = 'CCC-SAL-00303';
  assert.equal(applyCloudSales([{ ...root, saleNumber: finalSaleNumber }]).applied, 1);
  assert.equal(call(print, child.invoiceId).payload.data.print.saleNumber, finalSaleNumber);
});

test('a rejected invoice and its children adopt the final Sale ID only when history identity matches', () => {
  const root = { invoiceId: 'REJECTD1', saleId: randomUUID(), documentKind: 'sale', saleNumber: 'CCC-SAL-00304' };
  const child = { invoiceId: 'REJECTD2', saleId: randomUUID(), documentKind: 'return',
    originalInvoiceId: root.invoiceId, saleNumber: root.saleNumber };
  assert.equal(applyCloudSales([root, child]).applied, 2);
  const clientEventId = randomUUID();
  insertOutboxEvent({ clientEventId, eventType: 'sale', deviceId: randomUUID(), payload: root });
  markRejected(clientEventId, { code: 'TEST_FAILURE', retryable: false });
  const rejected = findByClientEventId(clientEventId);
  const finalRoot = { ...root, saleNumber: 'CCC-SAL-00305' };

  assert.equal(applyCloudSales([{ ...finalRoot, invoiceId: 'REJECTD3' }]).skippedInvalid, 1);
  assert.equal(applyCloudSales([{ ...finalRoot, saleId: randomUUID() }]).skippedInvalid, 1);
  assert.equal(invoiceModel.findByUid(root.invoiceId).saleNumber, root.saleNumber);
  assert.equal(applyCloudSales([finalRoot]).skippedPending, 1);
  assert.equal(invoiceModel.findByUid(root.invoiceId).saleNumber, finalRoot.saleNumber);
  assert.equal(invoiceModel.findByUid(child.invoiceId).saleNumber, finalRoot.saleNumber);
  assert.deepEqual(findByClientEventId(clientEventId), rejected);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('cashiers can find, reprint, return and exchange any invoice in their branch', () => {
  updateSyncMeta({ tenantId: db.prepare('SELECT company_prefix_tenant_id FROM store_profile').pluck().get() });
  const outsider = { employeeId: randomUUID(), sessionId: null };
  const unassigned = { employeeId: randomUUID(), sessionId: null };
  const addCashier = db.prepare(`INSERT INTO employees
    (id, user_id, name, role, password_hash, branch_id) VALUES (?, ?, ?, 'cashier', 'test', ?)`);
  addCashier.run(otherCashier.employeeId, 'same-branch', 'Second cashier', fixtureBranchId);
  addCashier.run(outsider.employeeId, 'other-branch', 'Outside cashier', 'other-branch');
  addCashier.run(unassigned.employeeId, 'unassigned', 'Unassigned cashier', null);

  const startDrawer = db.prepare('INSERT INTO cash_drawer_sessions (id, employee_id) VALUES (?, ?)');
  const secondDrawer = randomUUID();
  const outsideDrawer = randomUUID();
  startDrawer.run(secondDrawer, otherCashier.employeeId);
  startDrawer.run(outsideDrawer, outsider.employeeId);
  const createTabFor = (actor, drawerId) => saleModel.createTab({
    id: randomUUID(), employeeId: actor.employeeId, cashDrawerId: drawerId, authSessionId: null,
  });
  const tab = createTabFor(auth, 'drawer');
  addCartLine(tab.id, 'A', 100);
  addCartLine(tab.id, 'B', 0);
  const result = call(checkout, tab.id, { tendered: 100 });
  assert.equal(result.statusCode, 201, result.payload.error);
  const { invoice, items } = result.payload.data;
  const findAs = (actor, q) => call(list, null, { q }, actor).payload.data;
  assert.ok(findAs(otherCashier).invoices.some((row) => row.id === invoice.id));
  assert.equal(findAs(otherCashier, invoice.id).count, 1);
  assert.equal(findAs(otherCashier, invoice.id.slice(0, 5)).count, 1);
  assert.ok(findAs(otherCashier, invoice.saleNumber).invoices.some((row) => row.id === invoice.id));
  assert.equal(call(getById, invoice.id.toLowerCase(), {}, otherCashier).payload.data.invoice.employeeName, 'Cashier');
  assert.equal(call(print, invoice.id, {}, otherCashier).payload.data.print.employeeName, 'Cashier');

  for (const actor of [outsider, unassigned]) {
    assert.equal(findAs(actor, invoice.id).count, 0);
    assert.equal(findAs(actor, invoice.saleNumber).count, 0);
    for (const handler of [getById, print, createReturn, startExchange, listByInvoice]) {
      assert.equal(call(handler, invoice.id, { itemIds: [items[0].id] }, actor).statusCode, 404);
    }
  }

  const returned = call(createReturn, invoice.id, { itemIds: [items[0].id] }, otherCashier);
  assert.equal(returned.statusCode, 200, returned.payload.error);
  const returnedId = returned.payload.data.invoice.id;
  assert.equal(returned.payload.data.invoice.employeeName, 'Second cashier');
  assert.equal(returned.payload.data.invoice.originalInvoiceId, invoice.id);
  assert.equal(call(getById, returnedId, {}, auth).payload.data.items[0].originalItemId, items[0].id);

  const draft = call(startExchange, invoice.id, { itemIds: [items[1].id] }, otherCashier);
  assert.equal(draft.statusCode, 201, draft.payload.error);
  const draftId = draft.payload.data.tab.id;
  assert.ok(call(listTabs, null, {}, otherCashier).payload.data.tabs.some((row) => row.id === draftId));
  addCartLine(draftId, 'C', 150);
  assert.equal(call(totals, draftId, {}, otherCashier).statusCode, 200);
  const exchanged = call(checkout, draftId, { tendered: 150 }, otherCashier);
  assert.equal(exchanged.statusCode, 201, exchanged.payload.error);
  const exchangedId = exchanged.payload.data.invoice.id;
  assert.equal(call(listByInvoice, invoice.id, {}, auth).payload.data.events[0].invoiceId, exchangedId);
  assert.equal(call(getById, invoice.id, {}, otherCashier).payload.data.invoice.exchangeCount, 1);
  assert.equal(call(getById, exchangedId, {}, otherCashier).payload.data.parentInvoice.id, invoice.id);
  assert.equal(call(print, exchangedId, {}, outsider).statusCode, 404);

  const stale = saleModel.createExchangeTab({ id: randomUUID(), cashDrawerId: outsideDrawer,
    employeeId: outsider.employeeId, authSessionId: null, exchangeInvoiceId: invoiceModel.findByUid(invoice.id).id,
    exchangedCredit: 0, exchangedFingerprint: 'old', exchangedItemIds: JSON.stringify([items[1].id]) });
  addCartLine(stale.id, 'C', 150);
  assert.deepEqual(call(listTabs, null, {}, outsider).payload.data.tabs, []);
  assert.equal(call(totals, stale.id, {}, outsider).statusCode, 404);
  assert.equal(call(checkout, stale.id, { tendered: 150 }, outsider).statusCode, 404);

  db.prepare('UPDATE employees SET branch_id = ? WHERE id = ?').run('other-branch', auth.employeeId);
  try {
    assert.equal(call(getById, invoice.id, {}, auth).statusCode, 404);
    assert.equal(call(print, invoice.id, {}, otherCashier).payload.data.print.employeeName, 'Cashier');
  } finally {
    db.prepare('UPDATE employees SET branch_id = ? WHERE id = ?').run(fixtureBranchId, auth.employeeId);
  }

  const restored = { invoiceId: 'RESTNOBR', saleId: randomUUID(), documentKind: 'sale', saleNumber: 'CCC-SAL-00888' };
  assert.equal(applyCloudSales([restored]).applied, 1);
  assert.equal(invoiceModel.findByUid(restored.invoiceId).employeeId, null);
  assert.equal(call(getById, restored.invoiceId, {}, otherCashier).statusCode, 200);
  assert.equal(call(getById, restored.invoiceId, {}, outsider).statusCode, 404);
});

test('partial return and exchange credits use the rounded payment allocation', () => {
  const cashier = { employeeId: randomUUID(), sessionId: null };
  const drawerId = randomUUID();
  db.prepare(`INSERT INTO employees (id, user_id, name, role, password_hash, branch_id)
    VALUES (?, 'rounding-test', 'Rounding test', 'cashier', 'stub', ?)`).run(cashier.employeeId, fixtureBranchId);
  db.prepare('INSERT INTO cash_drawer_sessions (id, employee_id) VALUES (?, ?)').run(drawerId, cashier.employeeId);
  db.exec(`
    INSERT INTO products (id, sku, name, category_id, price, stock) VALUES
      ('ROUND-A', 'ROUND-A', 'Single', 'cat', 10.21, 5),
      ('ROUND-B', 'ROUND-B', 'Variant child', 'cat', 20.49, 5),
      ('ROUND-C', 'ROUND-C', 'Replacement', 'cat', 25.25, 5);
    UPDATE products SET product_type = 'bundle' WHERE id = 'ROUND-C';
  `);
  const tab = saleModel.createTab({ id: randomUUID(), cashDrawerId: drawerId, employeeId: cashier.employeeId });
  addCartLine(tab.id, 'ROUND-A', 10.21);
  addCartLine(tab.id, 'ROUND-B', 20.49);
  const before = call(totals, tab.id, {}, cashier);
  assert.equal(before.statusCode, 200, before.payload.error);
  assert.equal(before.payload.data.total, 31);
  assert.equal(call(checkout, tab.id, { tendered: 30.99 }, cashier).statusCode, 400);
  const sale = call(checkout, tab.id, { tendered: 31 }, cashier);
  assert.equal(sale.statusCode, 201, sale.payload.error);
  const { invoice, items } = sale.payload.data;
  assert.equal(invoice.total, 31);
  const [first, second] = ['ROUND-A', 'ROUND-B'].map(id => items.find(item => item.productId === id));
  assert.equal(Math.round(first.lineTotal * 100) + Math.round(second.lineTotal * 100), 3100);
  const reprint = call(print, invoice.id, {}, cashier).payload.data.print;
  assert.equal(reprint.total, 31);
  assert.deepEqual(reprint.items.map(item => item.lineTotal), items.map(item => item.lineTotal));

  const returned = call(createReturn, invoice.id, { itemIds: [first.id] }, cashier);
  assert.equal(returned.statusCode, 200, returned.payload.error);
  assert.equal(returned.payload.data.refundAmount, first.lineTotal);
  assert.equal(call(createReturn, invoice.id, { itemIds: [first.id] }, cashier).statusCode, 400);

  const draft = call(startExchange, invoice.id, { itemIds: [second.id] }, cashier);
  assert.equal(draft.statusCode, 201, draft.payload.error);
  const exchangeTabId = draft.payload.data.tab.id;
  addCartLine(exchangeTabId, 'ROUND-C', 25.25);
  const quote = call(totals, exchangeTabId, {}, cashier).payload.data;
  assert.equal(quote.total, 25);
  assert.equal(quote.exchangedCredit, second.lineTotal);
  assert.equal(quote.netDue, (2500 - Math.round(second.lineTotal * 100)) / 100);
  const exchange = call(checkout, exchangeTabId, { tendered: quote.netDue }, cashier);
  assert.equal(exchange.statusCode, 201, exchange.payload.error);
  assert.equal(exchange.payload.data.netDue, quote.netDue);
  assert.equal(exchange.payload.data.changeDue, 0);
  assert.equal(exchange.payload.data.exchangedCredit, second.lineTotal);
  assert.equal(Math.round((returned.payload.data.refundAmount + exchange.payload.data.exchangedCredit) * 100), 3100);
  assert.equal(call(print, invoice.id, {}, cashier).payload.data.print.total, 31);
});

test('ordinary sync shares Web Sale IDs across tills and recovers a lost acknowledgment without clearing the outbox', async () => {
  const tenantId = randomUUID();
  const branchId = randomUUID();
  const tillA = randomUUID();
  const tillB = randomUUID();
  const snapshot = {
    tenant: { id: tenantId }, company: { companyPrefix: 'CCC' },
    categories: [{ id: 'cat', name: 'Goods' }],
    products: [
      { id: 'A', name: 'Single', itemCode: 'A', barcode: 'OLD-BARCODE', categoryId: 'cat',
        sellingPrice: 100, stock: 5, display_id: 'CCC-ITM-00001' },
      { id: 'parent', name: 'Variant', type: 'variant', categoryId: 'cat', display_id: 'CCC-ITM-00002' },
      { id: 'child', name: 'Variant child', parentId: 'parent', categoryId: 'cat',
        displayId: 'CCC-ITM-00003', stock: 6 },
      { id: 'bundle', name: 'Bundle', type: 'bundle', categoryId: 'cat', display_id: 'CCC-ITM-00004',
        stock: 3, bundleItems: [{ productId: 'A', sku: 'A', name: 'Single', unitPrice: 100, imageUrl: 'image' },
          { productId: 'unknown', sku: 'A' }] },
    ],
  };
  let omitProductId = false;
  const history = [];
  const acknowledgments = new Map();
  const pushes = [];
  const historyQueries = [];
  let advertiseV2 = true;
  let loseAcknowledgment = false;
  const receiver = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let data;
    switch (url.pathname) {
      case '/api/sync/push': {
        let body = '';
        for await (const chunk of req) body += chunk;
        const request = JSON.parse(body);
        pushes.push(request);
        const events = request.events.map(({ clientEventId, payload }) => {
          if (!acknowledgments.has(clientEventId)) {
            const parent = history.find((doc) => doc.invoiceId === payload.originalInvoiceId);
            const saleNumber = parent?.saleNumber ?? `CCC-SAL-00${901 + history.length}`;
            const ack = { clientEventId, invoiceId: payload.invoiceId, saleId: randomUUID(), saleNumber };
            acknowledgments.set(clientEventId, ack);
            history.push({ ...payload, ...ack, cashierUserId: payload.staffUserId, items: payload.lines });
          }
          return acknowledgments.get(clientEventId);
        });
        data = { accepted: events.map(({ clientEventId }) => clientEventId), events: loseAcknowledgment ? [] : events };
        break;
      }
      case '/api/sync/delta':
        data = { ...snapshot, capabilities: advertiseV2 ? { invoiceDocumentVersion: 2 } : {} };
        if (omitProductId) {
          data.products = [{ ...snapshot.products[0], display_id: undefined, displayId: '  ' }];
        }
        break;
      case '/api/branch/staff':
        data = { items: [] };
        break;
      case '/api/sync/sales': {
        const page = Number(url.searchParams.get('page'));
        historyQueries.push([url.searchParams.get('branchId'), url.searchParams.get('invoiceContractVersion'), page]);
        data = { invoiceContractVersion: 2, items: history.slice(page - 1, page),
          pagination: { total: history.length, pageCount: history.length } };
        break;
      }
      default:
        res.writeHead(404).end();
        return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, data }));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');

  const originalPath = config.sqlitePath;
  const originalFlag = process.env.CLOUD_INVOICE_DOCUMENT_SYNC;
  const originalOnline = config.isOnline;
  function openTill(deviceId) {
    closeDb();
    config.sqlitePath = join(directory, `${deviceId}.db`);
    migrate();
    return connectDb();
  }
  function configureTill(deviceId) {
    updateSyncMeta({ tenantId, branchId, deviceId, accessToken: 'fixture', bootstrapDone: true,
      syncVersion: new Date().toISOString(), cloudApiUrl: `http://127.0.0.1:${receiver.address().port}` });
    applyCatalogSnapshot(snapshot);
    connectDb().prepare(`INSERT OR IGNORE INTO employees (id, user_id, name, role, password_hash, branch_id)
      VALUES (?, 'user', 'Cashier', 'cashier', 'test', ?)`).run(auth.employeeId, branchId);
    connectDb().prepare(`INSERT OR IGNORE INTO employees (id, user_id, name, role, password_hash, branch_id)
      VALUES (?, 'other-user', 'Second cashier', 'cashier', 'test', ?)`).run(otherCashier.employeeId, branchId);
  }
  function sell() {
    const tab = saleModel.createTab({ id: randomUUID(), cashDrawerId: 'drawer', employeeId: auth.employeeId });
    addCartLine(tab.id, 'A', 100);
    const result = call(checkout, tab.id, { tendered: 100 });
    assert.equal(result.statusCode, 201, result.payload.error);
    return result.payload.data;
  }

  try {
    process.env.CLOUD_INVOICE_DOCUMENT_SYNC = 'true';
    config.isOnline = true;
    const firstDb = openTill(tillA);
    configureTill(tillA);
    firstDb.exec(`
      INSERT INTO cash_drawer_sessions (id, employee_id) VALUES ('drawer', '${auth.employeeId}');
    `);
    const sale = sell();
    const syncedSale = await runSyncCycle();
    assert.equal(syncedSale.push.accepted, 1);
    assert.equal(syncedSale.pull.pulled, true, syncedSale.pull.error);
    const finalNumber = history[0].saleNumber;
    assert.notEqual(finalNumber, sale.invoice.saleNumber);
    const returned = call(createReturn, sale.invoice.id, { itemIds: [sale.items[0].id] });
    assert.equal(returned.statusCode, 200, returned.payload.error);
    const childId = returned.payload.data.invoice.id;
    const syncedReturn = await runSyncCycle();
    assert.equal(syncedReturn.push.accepted, 1);
    assert.equal(syncedReturn.pendingOutbox, 0);
    assert.equal(history[1].saleNumber, finalNumber);
    assert.equal(history[1].originalInvoiceId, sale.invoice.id);

    function checkHistoryView() {
      assert.equal(catalog.findBySkuOrBarcode('OLD-BARCODE').displayId, 'CCC-ITM-00001');
      assert.equal(catalog.findBySkuOrBarcode('A').displayId, 'CCC-ITM-00001');
      assert.equal(catalog.findBySkuOrBarcode('ccc-itm-00003').id, 'child');
      const search = { q: 'ITM-00003', page: 1, pageSize: 10 };
      assert.equal(catalog.listProducts(search).items[0].id, 'child');
      assert.equal(admin.listProducts(search).items[0].id, 'parent');
      assert.deepEqual(catalog.findProductById('bundle').bundleItems.map(item => item.displayId), ['CCC-ITM-00001', null]);
      const result = call(list);
      assert.equal(result.statusCode, 200, result.payload.error);
      assert.deepEqual(result.payload.data.latestInvoices.map(({ id, saleNumber }) => [id, saleNumber]), [[childId, finalNumber]]);
      const child = call(getById, childId).payload.data;
      assert.equal(child.invoice.saleNumber, finalNumber);
      assert.equal(child.parentInvoice.id, sale.invoice.id);
      const parent = call(getById, sale.invoice.id).payload.data;
      assert.equal(parent.invoice.saleNumber, finalNumber);
      assert.equal(parent.childInvoices[0].id, childId);
      assert.equal(parent.items[0].productDisplayId, 'CCC-ITM-00001');
      assert.equal(child.items[0].productDisplayId, 'CCC-ITM-00001');
      assert.deepEqual(connectDb().pragma('foreign_key_check'), []);
    }
    checkHistoryView();

    openTill(tillB);
    configureTill(tillB);
    historyQueries.length = 0;
    process.env.CLOUD_INVOICE_DOCUMENT_SYNC = 'false';
    assert.equal((await runSyncCycle()).pull.pulled, true);
    process.env.CLOUD_INVOICE_DOCUMENT_SYNC = 'true';
    advertiseV2 = false;
    assert.equal((await runSyncCycle()).pull.pulled, true);
    assert.deepEqual(historyQueries, []);
    assert.deepEqual(call(list).payload.data.latestInvoices, []);

    advertiseV2 = true;
    const imported = await runSyncCycle();
    assert.equal(imported.push.reason, 'empty');
    assert.equal(imported.pull.pulled, true, imported.pull.error);
    assert.equal(imported.pull.sales.applied, 2);
    assert.deepEqual(historyQueries, [[branchId, '2', 1], [branchId, '2', 2]]);
    assert.deepEqual(pushes.map(({ deviceId }) => deviceId), [tillA, tillA]);
    checkHistoryView();
    omitProductId = true;
    assert.equal((await runSyncCycle()).pull.pulled, true);
    assert.equal(catalog.findProductById('A').displayId, 'CCC-ITM-00001');
    omitProductId = false;
    connectDb().prepare(`UPDATE products SET sku = 'OLD-BARCODE' WHERE id = 'child'`).run();
    assert.throws(() => catalog.findBySkuOrBarcode('OLD-BARCODE'), { code: 'AMBIGUOUS_PRODUCT_CODE' });
    assert.deepEqual(call(list, null, {}, otherCashier).payload.data.latestInvoices.map(row => row.id), [childId]);
    assert.equal(call(getById, sale.invoice.id, {}, otherCashier).statusCode, 200);

    const local = openTill(tillA);
    const unacknowledged = sell().invoice;
    const stored = invoiceModel.findByUid(unacknowledged.id);
    local.prepare(`INSERT INTO invoice_taxes (id, invoice_id, name, rate, amount) VALUES (?, ?, 'Test', 5, 5)`)
      .run(randomUUID(), stored.id);
    const getInvoice = () => local.prepare('SELECT * FROM invoices WHERE id = ?').get(stored.id);
    const getLines = () => local.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(stored.id);
    const getTaxes = () => local.prepare('SELECT * FROM invoice_taxes WHERE invoice_id = ?').all(stored.id);
    const getEvent = () => local.prepare('SELECT * FROM sync_outbox ORDER BY id DESC LIMIT 1').get();
    const before = { invoice: getInvoice(), lines: getLines(), taxes: getTaxes(), event: getEvent() };

    loseAcknowledgment = true;
    const lost = await runSyncCycle();
    assert.equal(lost.push.accepted, 0);
    assert.equal(lost.pendingOutbox, 1);
    assert.equal(lost.pull.pulled, true, lost.pull.error);
    assert.equal(lost.pull.sales.skippedPending, 1);
    const recoveredNumber = history[2].saleNumber;
    assert.notEqual(recoveredNumber, before.invoice.sale_number);
    assert.deepEqual(getInvoice(), { ...before.invoice, sale_number: recoveredNumber });
    assert.deepEqual(getLines(), before.lines);
    assert.deepEqual(getTaxes(), before.taxes);
    assert.deepEqual(getEvent(), before.event);
    assert.equal(call(getById, unacknowledged.id).payload.data.invoice.saleNumber, recoveredNumber);

    loseAcknowledgment = false;
    const replay = await runSyncCycle();
    assert.equal(replay.push.accepted, 1);
    assert.equal(replay.pendingOutbox, 0);
    assert.equal(replay.failedOutbox, 0);
    assert.equal(getEvent().sync_status, 'accepted');
    assert.deepEqual(pushes.at(-1), pushes.at(-2));
  } finally {
    closeDb();
    config.sqlitePath = originalPath;
    config.isOnline = originalOnline;
    if (originalFlag === undefined) delete process.env.CLOUD_INVOICE_DOCUMENT_SYNC;
    else process.env.CLOUD_INVOICE_DOCUMENT_SYNC = originalFlag;
    await new Promise((resolve) => receiver.close(resolve));
  }
});

test('catalog replay repairs stale discounts and offer-only deltas preserve product overrides', async () => {
  const originalPath = config.sqlitePath;
  const branchId = randomUUID();
  const offer = { id: randomUUID(), name: 'Offer', percent: 100 };
  const products = [
    { id: 'override', type: 'single', discountPercent: '50.00' },
    { id: 'inherited', type: 'bundle', discountPercent: null },
    { id: 'parent', type: 'variant', discountPercent: 100 },
    { id: 'child', type: 'single', parentId: 'parent', discountPercent: 0 },
  ].map(product => ({ name: product.id, itemCode: product.id, sellingPrice: 400,
    categoryId: 'catalog', offerId: offer.id, stock: 5, ...product }));
  const rewind = '1970-01-01T00:00:00.000Z';
  const later = '2027-01-01T00:00:00.000Z';
  let requestedSince;
  const receiver = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const data = { items: [] };
    if (url.pathname === '/api/sync/delta') {
      requestedSince = url.searchParams.get('since');
      Object.assign(data, { syncVersion: later, offers: [offer],
        products: requestedSince === rewind ? products : [] });
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: true, data }));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    closeDb();
    config.sqlitePath = join(directory, 'catalog-discounts.db');
    migrate();
    const local = connectDb();
    applyCatalogSnapshot({ categories: [{ id: 'catalog', name: 'Catalog' }], products, offers: [offer] });
    const discounts = () => products.map(({ id }) => catalog.findProductById(id).discount);
    assert.deepEqual(discounts(), [50, 100, 100, 0]);
    updateSyncMeta({ branchId, bootstrapDone: true, syncVersion: later, accessToken: 'fixture',
      cloudApiUrl: `http://127.0.0.1:${receiver.address().port}` });

    const eventId = randomUUID();
    insertOutboxEvent({ clientEventId: eventId, eventType: 'cashier_log', deviceId: randomUUID(), payload: {} });
    const getEvent = () => findByClientEventId(eventId);
    const beforeEvent = getEvent();
    local.exec(`INSERT INTO invoices (id, invoice_uid, type, payment_status, total)
      VALUES ('history', 'OLDINV01', 'Sale', 'Paid', 60);
      UPDATE products SET discount = 100;
      ALTER TABLE products DROP COLUMN discount_override;
      DELETE FROM schema_migrations WHERE id = '031_product_discount_overrides.sql';`);
    const getHistory = () => local.prepare("SELECT * FROM invoices WHERE id = 'history'").get();
    const beforeHistory = getHistory();
    assert.equal(getSyncMeta().syncVersion, later);
    migrate();
    assert.deepEqual(discounts(), [100, 100, 100, 100]);
    assert.equal((await pullDelta()).pulled, true);
    assert.equal(requestedSince, rewind);
    assert.equal(getSyncMeta().syncVersion, later);
    assert.deepEqual(discounts(), [50, 100, 100, 0]);

    offer.percent = 25;
    assert.equal((await pullDelta()).pulled, true);
    assert.equal(requestedSince, later);
    assert.deepEqual(discounts(), [50, 25, 100, 0]);
    applyCatalogSnapshot({ offers: [offer], products: [{ ...products[0], offerId: null }] });
    assert.equal(catalog.findProductById('override').discount, 50);
    assert.equal(catalog.findProductById('override').offerId, null);
    applyCatalogSnapshot({ offers: [] });
    assert.deepEqual(discounts(), [50, 0, 100, 0]);
    assert.equal(catalog.findProductById('inherited').offerId, null);
    assert.deepEqual(getHistory(), beforeHistory);
    assert.deepEqual(getEvent(), beforeEvent);

    local.prepare(`INSERT INTO employees (id, user_id, name, role, password_hash, branch_id)
      VALUES (?, 'cashier', 'Cashier', 'cashier', 'test', ?)`).run(auth.employeeId, branchId);
    local.prepare("INSERT INTO cash_drawer_sessions (id, employee_id) VALUES ('drawer', ?)").run(auth.employeeId);
    const tab = saleModel.createTab({ id: randomUUID(), cashDrawerId: 'drawer', employeeId: auth.employeeId });
    const fresh = call(addItem, tab.id, { productId: 'override', qty: 1 });
    assert.equal(fresh.statusCode, 201, fresh.payload.error);
    assert.equal(fresh.payload.data.item.discount, 200);
    assert.equal(saleModel.computeTotals([fresh.payload.data.item]).total, 200);

    // A till upgraded before the rebase already has the column under the old migration name.
    const originalAppliedAt = '2027-01-01 00:00:00';
    local.prepare(`UPDATE schema_migrations SET id = '030_product_discount_overrides.sql', applied_at = ?
      WHERE id = '031_product_discount_overrides.sql'`).run(originalAppliedAt);
    const beforeAlias = getSyncMeta().syncVersion;
    migrate();
    assert.equal(local.prepare(`SELECT applied_at FROM schema_migrations
      WHERE id = '031_product_discount_overrides.sql'`).pluck().get(), originalAppliedAt);
    assert.equal(getSyncMeta().syncVersion, beforeAlias);
    assert.deepEqual(discounts(), [50, 0, 100, 0]);
  } finally {
    closeDb();
    config.sqlitePath = originalPath;
    await new Promise(resolve => receiver.close(resolve));
  }
});
