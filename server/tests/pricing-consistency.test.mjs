// POS bill math must equal the cloud pricing rule for every product/qty — a single cent of drift
// between POS and web is a bug. Runs on a throwaway SQLite file with the real POS migrations.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const dbFile = path.join(os.tmpdir(), `pos-pricing-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile

const { migrate } = await import('../src/database/migrate.js')
const { connectDb, closeDb } = await import('../src/config/database.js')
const { computeTotals } = await import('../src/models/sale.model.js')
const cloudUrl = pathToFileURL(path.resolve('../../fluxone-backend/src/utils/priceMath.js')).href
const { priceBreakdown: cloud } = await import(cloudUrl)
const { priceBreakdown: pos } = await import('../src/lib/priceMath.js')

migrate()
const db = connectDb()
db.prepare(`INSERT INTO categories (id, name) VALUES ('c1','Cat')`).run()

const RATES = [0, 5, 7.5, 10, 12.5, 15, 17, 17.5]
const PCTS = [0, 5, 10, 12.5, 13, 13.5, 30]
const pick = (a) => a[Math.floor(Math.random() * a.length)]
const taxRules = RATES.filter(Boolean).map((r, i) => {
  db.prepare(`INSERT INTO tax_rules (id, name, rate) VALUES (?,?,?)`).run(`t${i}`, `Tax ${r}`, r)
  return { id: `t${i}`, rate: r }
})

test('POS priceMath copy is identical to the cloud copy', () => {
  const a = fs.readFileSync(path.resolve('../../fluxone-backend/src/utils/priceMath.js'), 'utf8')
  const b = fs.readFileSync(path.resolve('src/lib/priceMath.js'), 'utf8')
  assert.equal(a.replace(/\r\n/g, '\n'), b.replace(/\r\n/g, '\n'))
})

test('computeTotals == cloud rule for 3000 random lines; refunds return exactly what was paid', () => {
  for (let n = 0; n < 3000; n++) {
    const id = `p${n}`
    const price = Math.round(Math.random() * 500000) / 100
    const pct = pick(PCTS)
    const taxes = [pick(taxRules), pick(taxRules)].filter((t, i, arr) => Math.random() < 0.7 && arr.indexOf(t) === i)
    db.prepare(`INSERT INTO products (id, sku, name, category_id, price, discount, stock) VALUES (?,?,?,?,?,?,100)`).run(id, `S${n}`, id, 'c1', price, pct)
    for (const t of taxes) db.prepare(`INSERT INTO product_taxes (product_id, tax_rule_id) VALUES (?,?)`).run(id, t.id)
    const qty = 1 + Math.floor(Math.random() * 5)
    // exactly what sale.controller stores: per-unit discount AMOUNT
    const line = { productId: id, qty, unitPrice: price, discount: (price * pct) / 100 }
    const totalRate = taxes.reduce((s, t) => s + t.rate, 0)

    const bill = computeTotals([line])
    const c = cloud(price, pct, totalRate)
    assert.deepEqual(c, pos(price, pct, totalRate))
    const lineOut = bill.lineDetails[0]
    assert.equal(lineOut.lineTotal, c.final * qty, `final ${price} ${pct} ${totalRate}`)
    assert.equal(bill.total, c.final * qty)
    assert.equal(bill.taxTotal, Math.round(c.taxAmount * qty * 100) / 100, `tax ${price} ${pct} ${totalRate}`)
    assert.equal(bill.afterDiscount, Math.round(c.discounted * qty * 100) / 100)
    assert.equal(Math.round(bill.taxes.reduce((s, t) => s + t.amount, 0) * 100) / 100, bill.taxTotal, 'per-rule split sums to total')
    assert.equal(Math.round((bill.afterDiscount + bill.taxTotal + bill.rounding) * 100) / 100, bill.total, 'bill reconciles')
    assert.equal(lineOut.lineTotal, bill.total, 'refunding the line returns what was charged')
  }
})

test.after(() => {
  closeDb()
  fs.rmSync(dbFile, { force: true })
})
