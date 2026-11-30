import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const dbFile = path.join(os.tmpdir(), `pos-currency-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile
const { migrate } = await import('../src/database/migrate.js')
const { connectDb, closeDb } = await import('../src/config/database.js')
const { moneyText } = await import('../src/lib/currencyText.js')
migrate()
const db = connectDb()
const set = (c) => db.prepare(`UPDATE store_profile SET currency = ? WHERE id = 'store'`).run(c)

test('server-generated money text follows the company currency, Rs. by default', () => {
  assert.equal(moneyText(12.5), 'Rs. 12.50') // no profile row yet / default PKR
  set('USD'); assert.equal(moneyText(12.5), '$12.50')
  set('AED'); assert.equal(moneyText(12.5), 'AED 12.50')
  set(''); assert.equal(moneyText(12.5), 'Rs. 12.50')
  set('PKR'); assert.equal(moneyText(12.5), 'Rs. 12.50')
})
test.after(() => { closeDb(); fs.rmSync(dbFile, { force: true }) })
