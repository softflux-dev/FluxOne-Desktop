// Invoices created on this POS have created_at "YYYY-MM-DD HH:MM:SS"; ones restored from the cloud have
// ISO "YYYY-MM-DDTHH:MM:SS.sssZ". Compared as text ' ' < 'T', so newer local invoices sorted BELOW older cloud ones.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const dbFile = path.join(os.tmpdir(), `pos-order-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile
const { migrate } = await import('../src/database/migrate.js')
const { connectDb, closeDb } = await import('../src/config/database.js')
const { listInvoices } = await import('../src/models/invoice.model.js')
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
test.after(() => { closeDb(); fs.rmSync(dbFile, { force: true }) })
