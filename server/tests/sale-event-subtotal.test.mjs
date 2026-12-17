import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const dbFile = path.join(os.tmpdir(), `pos-subtotal-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile
const { mapInvoiceToSaleEvent } = await import('../src/modules/sync/eventMappers.js')

test('sale event sent to the cloud carries the invoice subtotal', () => {
  const invoice = { id: 'FLX-SAL-00001', type: 'Sale', subtotal: 1080, discount: 120, tax: 108, total: 1188, tendered: 1188, changeDue: 0 }
  const payload = mapInvoiceToSaleEvent(invoice, [], { id: 'e1', name: 'A' })
  assert.equal(payload.subtotal, 1080)
  assert.equal(payload.finalAmount, 1188)
})
test.after(() => fs.rmSync(dbFile, { force: true }))
