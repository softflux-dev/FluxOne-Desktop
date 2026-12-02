import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const dbFile = path.join(os.tmpdir(), `pos-invoice-actions-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile

const { migrate } = await import('../src/database/migrate.js')
const { connectDb, closeDb } = await import('../src/config/database.js')
const { listInvoices, findById } = await import('../src/models/invoice.model.js')
const { publicInvoiceRow } = await import('../src/shared/utils/invoice.util.js')
const { getInvoiceActions } = await import('../../client/src/lib/invoiceActions.js')

migrate()
const db = connectDb()
db.pragma('foreign_keys = OFF')

const insertInvoice = ({ id, type, paymentStatus, itemCount }) => {
  db.prepare(
    `INSERT INTO invoices (id, type, payment_status, item_count) VALUES (?, ?, ?, ?)`,
  ).run(id, type, paymentStatus, itemCount)
}

const insertExchange = (id, invoiceId) => {
  db.prepare(
    `INSERT INTO exchange_events (id, invoice_id) VALUES (?, ?)`,
  ).run(id, invoiceId)
}

insertInvoice({ id: 'INV-SALE', type: 'Sale', paymentStatus: 'Paid', itemCount: 2 })

insertInvoice({ id: 'INV-EXCH', type: 'Exchange', paymentStatus: 'Adjust', itemCount: 2 })
insertExchange('EX-1', 'INV-EXCH')

insertInvoice({ id: 'INV-RET', type: 'Return', paymentStatus: 'Return', itemCount: 0 })

insertInvoice({ id: 'INV-RET-EXCH', type: 'Return', paymentStatus: 'Return', itemCount: 0 })
insertExchange('EX-2', 'INV-RET-EXCH')

test('listInvoices and findById expose exchangeCount and hasExchange accurately', () => {
  const rows = new Map(listInvoices().map((r) => [r.id, publicInvoiceRow(r)]))

  assert.equal(rows.get('INV-SALE').exchangeCount, 0)
  assert.equal(rows.get('INV-SALE').hasExchange, false)

  assert.equal(rows.get('INV-EXCH').exchangeCount, 1)
  assert.equal(rows.get('INV-EXCH').hasExchange, true)

  assert.equal(rows.get('INV-RET').exchangeCount, 0)
  assert.equal(rows.get('INV-RET').hasExchange, false)

  assert.equal(rows.get('INV-RET-EXCH').exchangeCount, 1)
  assert.equal(rows.get('INV-RET-EXCH').hasExchange, true)

  const retExchDetail = publicInvoiceRow(findById('INV-RET-EXCH'))
  assert.equal(retExchDetail.exchangeCount, 1)
  assert.equal(retExchDetail.hasExchange, true)

  const saleDetail = publicInvoiceRow(findById('INV-SALE'))
  assert.equal(saleDetail.exchangeCount, 0)
  assert.equal(saleDetail.hasExchange, false)
})

test('getInvoiceActions follows all four transaction state rules for table rows', () => {
  const rows = new Map(listInvoices().map((r) => [r.id, publicInvoiceRow(r)]))

  assert.deepEqual(getInvoiceActions(rows.get('INV-SALE'), { assumeReturnable: true }), {
    view: true,
    print: true,
    exchange: true,
    prevExchange: false,
    return: true,
  })

  assert.deepEqual(getInvoiceActions(rows.get('INV-EXCH'), { assumeReturnable: true }), {
    view: true,
    print: true,
    exchange: true,
    prevExchange: true,
    return: true,
  })

  assert.deepEqual(getInvoiceActions(rows.get('INV-RET'), { assumeReturnable: true }), {
    view: true,
    print: true,
    exchange: false,
    prevExchange: false,
    return: false,
  })

  assert.deepEqual(getInvoiceActions(rows.get('INV-RET-EXCH'), { assumeReturnable: true }), {
    view: true,
    print: true,
    exchange: false,
    prevExchange: true,
    return: false,
  })
})

test('getInvoiceActions handles detail items array for all four states', () => {
  assert.deepEqual(
    getInvoiceActions({
      type: 'Sale',
      exchangeCount: 0,
      hasExchange: false,
      items: [{ qty: 1, returned: false }],
    }),
    { view: true, print: true, exchange: true, prevExchange: false, return: true },
  )

  assert.deepEqual(
    getInvoiceActions({
      type: 'Exchange',
      exchangeCount: 1,
      hasExchange: true,
      items: [{ qty: 1, returned: false }],
    }),
    { view: true, print: true, exchange: true, prevExchange: true, return: true },
  )

  assert.deepEqual(
    getInvoiceActions({
      type: 'Return',
      exchangeCount: 0,
      hasExchange: false,
      items: [{ qty: 1, returned: true }],
    }),
    { view: true, print: true, exchange: false, prevExchange: false, return: false },
  )

  assert.deepEqual(
    getInvoiceActions({
      type: 'Return',
      exchangeCount: 1,
      hasExchange: true,
      items: [{ qty: 1, returned: true }],
    }),
    { view: true, print: true, exchange: false, prevExchange: true, return: false },
  )
})

test.after(() => {
  closeDb()
  fs.rmSync(dbFile, { force: true })
})
