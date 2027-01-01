// Invoices created on this POS have created_at "YYYY-MM-DD HH:MM:SS"; ones restored from the cloud have
// ISO "YYYY-MM-DDTHH:MM:SS.sssZ". Compared as text ' ' < 'T', so newer local invoices sorted BELOW older cloud ones.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { registerHooks } from 'node:module'

const dbFile = path.join(os.tmpdir(), `pos-order-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile
const { migrate } = await import('../src/database/migrate.js')
const { connectDb, closeDb } = await import('../src/config/database.js')
const { listInvoices } = await import('../src/models/invoice.model.js')
const { publicInvoiceRow } = await import('../src/shared/utils/invoice.util.js')
migrate()
const db = connectDb()
db.pragma('foreign_keys = OFF')

const add = (id, createdAt) =>
  db.prepare(`INSERT INTO invoices (id, invoice_uid, type, payment_status, created_at) VALUES (?, ?, 'Sale', 'Paid', ?)`).run(id, `TEST${id.slice(-4)}`, createdAt)

test('newest invoice is first even when created_at formats are mixed', () => {
  add('INV-1053', '2026-11-30T12:05:54.521Z') // restored from cloud (ISO)
  add('INV-1052', '2026-11-30T11:57:46.428Z')
  add('INV-1054', '2026-11-30 12:26:37') // created on this till (SQLite format) — newer
  add('INV-1055', '2026-11-30 12:45:10') // newest
  add('INV-1040', '2026-11-29T09:00:00.000Z')
  assert.deepEqual(listInvoices().map((i) => i.id), ['INV-1055', 'INV-1054', 'INV-1053', 'INV-1052', 'INV-1040'])
})

test('invoice revenue uses signed exchange adjustments and preserves legacy totals', async () => {
  // Resolve the renderer aliases in the Node test runner without booting the UI.
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === '@/api/result') {
      return nextResolve(new URL('../../client/src/api/result.js', import.meta.url).href, context)
    }
    if (specifier === '@/i18n') return { url: 'data:text/javascript,export default {}', shortCircuit: true }
    return nextResolve(specifier, context)
  } })
  let renderer
  try {
    renderer = await import('../../client/src/lib/mapInvoice.js')
  } finally {
    hooks.deregister()
  }

  const rows = [
    ['REVSALE1', 'Sale', 1425, 0, null, 1425],
    ['REVRET01', 'Return', 200, 0, 'REVSALE1', -200],
    ['PYRSZOCL', 'Exchange', 825, -600, 'REVSALE1', -600],
    ['REVPOS01', 'Exchange', 425, 100, 'REVSALE1', 100],
    ['REVZERO1', 'Exchange', 825, 0, 'REVSALE1', 0],
    ['REVLEG01', 'Exchange', 300, 25, null, 300],
  ]
  const insert = db.prepare(`INSERT INTO invoices (id, invoice_uid, type, payment_status, total,
    net_due, parent_invoice_uid, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, '2026-12-23 12:00:00')`)
  for (const [uid, type, total, netDue, parent] of rows) {
    insert.run(uid, uid, type, type === 'Return' ? 'Return' : 'Paid', total, netDue, parent)
  }
  const invoices = listInvoices({ date: '2026-12-23' })
    .map(publicInvoiceRow).map(renderer.mapInvoiceListRow)
  for (const [uid, , , , , expected] of rows) {
    const invoice = invoices.find((row) => row.invoiceUid === uid)
    assert.equal(renderer.invoiceStatsFromList([invoice]).totalRevenue, expected, uid)
  }
  assert.equal(renderer.invoiceStatsFromList(invoices).totalRevenue, 1025)
  const latest = ['REVZERO1', 'REVLEG01'].map(uid => invoices.find(i => i.invoiceUid === uid))
  const grouped = renderer.invoiceRevenueRows(invoices, latest)
  assert.deepEqual(grouped.map(i => i.netRevenue), [725, 300])
  assert.equal(grouped[0].total, 825)
  assert.equal(grouped.reduce((sum, i) => sum + i.netRevenue, 0), renderer.invoiceStatsFromList(invoices).totalRevenue)
  // A date or type filter can exclude the original sale and include only the refund.
  const refund = invoices.filter(i => i.type === 'Return')
  assert.deepEqual(renderer.invoiceRevenueRows(refund, latest).map(i => i.netRevenue), [-200])
  const sale = { invoiceUid: 'TEST0001', total: 50.55 }
  const returned = { invoiceUid: 'TEST0002', originalInvoiceId: sale.invoiceUid, type: 'Return', total: 50.55 }
  assert.equal(renderer.invoiceRevenueRows([sale, returned], [returned])[0].netRevenue, 0)
  assert.equal(renderer.invoiceRevenueRows([sale], [returned])[0].netRevenue, 50.55)
})
test('invoice ranges include both shop dates and apply hours per day', async () => {
  const { listInvoicesQuerySchema } = await import('../src/validators/invoice.validator.js')
  const from = '2027-01-01'
  const to = '2027-01-02'
  add('INV-7000', '2026-12-31 18:59:59')
  add('INV-7001', '2026-12-31 19:00:00')
  add('INV-7002', '2027-01-01 05:00:00')
  add('INV-7003', '2027-01-01 12:00:00')
  add('INV-7004', '2027-01-02 05:00:00')
  add('INV-7005', '2027-01-02T18:59:59.999Z')
  add('INV-7006', '2027-01-02 19:00:00')
  const ids = query => listInvoices(listInvoicesQuerySchema.parse(query))
    .filter(row => row.id.startsWith('INV-7')).map(row => Number(row.id.slice(-1)))
  assert.deepEqual(ids({ from, to }), [5, 4, 3, 2, 1])
  assert.deepEqual(ids({ from }), [6, 5, 4, 3, 2, 1])
  assert.deepEqual(ids({ to }), [5, 4, 3, 2, 1, 0])
  assert.deepEqual(ids({ from, to: from }), ids({ date: from }))
  assert.deepEqual(ids({ from, to, timeFrom: '09:00', timeTo: '11:00' }), [4, 2])
})

test.after(() => { closeDb(); fs.rmSync(dbFile, { force: true }) })
