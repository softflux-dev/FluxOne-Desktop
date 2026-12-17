import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluxone-invoice-uid-'));
process.env.SQLITE_PATH = path.join(directory, 'test.db');
const { migrate } = await import('../src/database/migrate.js');
const { connectDb, closeDb } = await import('../src/config/database.js');
const { nextInvoiceId } = await import('../src/models/sale.model.js');
const { mapInvoiceToSaleEvent, mapRefundEvent } = await import('../src/modules/sync/eventMappers.js');
const { pushEvents } = await import('../src/modules/sync/cloudClient.js');
const { applyCloudSales } = await import('../src/modules/sync/syncApply.js');
const { updateSyncMeta } = await import('../src/models/syncMeta.model.js');
const { canonicalizeInvoiceOutbox } = await import('../src/database/migrations/021_canonical_invoice_outbox.js');

migrate();
const db = connectDb();
after(() => {
  closeDb();
  for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file));
  fs.rmdirSync(directory);
});

test('a fresh database starts at 00001 and deleting an issued invoice does not rewind the counter', () => {
  const first = nextInvoiceId();
  assert.equal(first, 'FLX-SAL-00001');
  db.prepare("INSERT INTO invoices (id, type, payment_status) VALUES (?, 'Sale', 'Paid')").run(first);
  db.prepare('DELETE FROM invoices WHERE id = ?').run(first);
  assert.equal(nextInvoiceId(), 'FLX-SAL-00002');

  assert.equal(applyCloudSales([{ saleNumber: 'FLX-SAL-00079' }]).applied, 1);
  db.prepare('DELETE FROM invoices WHERE id = ?').run('FLX-SAL-00079');
  assert.equal(applyCloudSales([{ saleNumber: 'FLX-SAL-00003' }]).applied, 1);
  assert.equal(applyCloudSales([{ saleNumber: 'INV-9000' }]).skippedInvalid, 1);
  assert.equal(nextInvoiceId(), 'FLX-SAL-00080');
});

test('existing outbox retries keep their delivery status and get matching opaque cutover keys', () => {
  const legacyKey = 'pos-INV-1078-refund-100';
  db.prepare(`
    INSERT INTO sync_outbox (client_event_id, event_type, payload, device_id, sync_status, retry_count)
    VALUES (?, 'refund', ?, 'device', 'rejected', 2)
  `).run(legacyKey, JSON.stringify({ saleNumber: 'INV-1078', invoiceId: 'INV-1078', originalSaleNumber: 'INV-1078' }));
  db.transaction(() => canonicalizeInvoiceOutbox(db))();
  const event = db.prepare('SELECT client_event_id, payload, sync_status, retry_count FROM sync_outbox').get();
  assert.equal(event.client_event_id, `pos-event-${createHash('sha256').update(legacyKey).digest('hex')}`);
  assert.deepEqual(JSON.parse(event.payload), { saleNumber: 'FLX-SAL-01078' });
  assert.equal(event.sync_status, 'rejected');
  assert.equal(event.retry_count, 2);
});

test('the Cloud HTTP receiver gets one invoice identifier per sale or refund and legacy requests are blocked', async () => {
  const received = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, body: JSON.parse(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: { accepted: [] } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    updateSyncMeta({ deviceId: 'device', branchId: 'branch', accessToken: 'fixture',
      cloudApiUrl: `http://127.0.0.1:${server.address().port}` });
    const invoice = { id: 'FLX-SAL-00001', originalInvoiceId: 'FLX-SAL-00001' };
    const sale = mapInvoiceToSaleEvent(invoice, [], null);
    const refund = mapRefundEvent({ invoice, returnedItems: [], refundAmount: 0 });
    await pushEvents([
      { clientEventId: randomUUID(), eventType: 'sale', payload: sale },
      { clientEventId: randomUUID(), eventType: 'refund', payload: refund },
    ]);
    assert.equal(received[0].url, '/api/sync/push');
    for (const event of received[0].body.events) {
      assert.equal(event.payload.saleNumber, invoice.id);
      assert.equal(JSON.stringify(event).split(invoice.id).length - 1, 1);
    }
    for (const payload of [{ ...sale, invoiceId: invoice.id }, { ...sale, saleNumber: 'INV-1000' }]) {
      await assert.rejects(pushEvents([{ clientEventId: randomUUID(), eventType: 'sale', payload }]),
        { code: 'INVALID_INVOICE_UID' });
    }
    assert.equal(received.length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
