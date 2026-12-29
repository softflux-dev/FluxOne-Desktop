// Keep catalog price breakdowns compatible with Web, and verify cart-level rounding on SQLite.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const dbFile = path.join(os.tmpdir(), `pos-pricing-${process.pid}.db`)
fs.rmSync(dbFile, { force: true })
process.env.SQLITE_PATH = dbFile

const { migrate } = await import('../src/database/migrate.js')
const { connectDb, closeDb } = await import('../src/config/database.js')
const { computeTotals } = await import('../src/models/sale.model.js')
const cloudPricingFile = [
  new URL('../../../fluxone-backend/src/utils/priceMath.js', import.meta.url),
  new URL('../../../FluxOne_Web/fluxone-backend/src/utils/priceMath.js', import.meta.url),
].find((file) => fs.existsSync(file))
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

test('POS unit priceMath copy is identical to the Cloud copy', { skip: !cloudPricingFile }, () => {
  const a = fs.readFileSync(cloudPricingFile, 'utf8')
  const b = fs.readFileSync(new URL('../src/lib/priceMath.js', import.meta.url), 'utf8')
  assert.equal(a.replace(/\r\n/g, '\n'), b.replace(/\r\n/g, '\n'))
})

test('computeTotals rounds net plus tax once for 3000 single-line carts', () => {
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
    const unit = pos(price, pct, totalRate)
    const lineOut = bill.lineDetails[0]
    const netCents = Math.round(unit.discounted * 100) * qty
    const taxCents = Math.round(unit.taxAmount * 100) * qty
    assert.equal(bill.total, Math.round((netCents + taxCents) / 100))
    assert.equal(bill.taxTotal, taxCents / 100, `tax ${price} ${pct} ${totalRate}`)
    assert.equal(bill.afterDiscount, netCents / 100)
    assert.equal(Math.round(bill.taxes.reduce((s, t) => s + t.amount, 0) * 100) / 100, bill.taxTotal, 'per-rule split sums to total')
    assert.equal(Math.round((bill.afterDiscount + bill.taxTotal + bill.rounding) * 100) / 100, bill.total, 'bill reconciles')
    assert.equal(lineOut.lineTotal, bill.total, 'refunding the line returns what was charged')
  }
})

test('the reported mixed cart rounds only once, and line allocations sum to the receipt', () => {
  db.exec(`
    INSERT INTO products (id, sku, name, category_id, price, product_type, parent_id, stock) VALUES
      ('single', 'SINGLE', 'Single', 'c1', 1000.50, 'single', NULL, 100),
      ('parent', 'PARENT', 'Variant parent', 'c1', 101562.50, 'variant', NULL, 0),
      ('child', 'CHILD', 'Variant child', 'c1', 101562.50, 'single', 'parent', 100),
      ('bundle', 'BUNDLE', 'Bundle', 'c1', 100580.60, 'bundle', NULL, 100);
    INSERT INTO tax_rules (id, name, rate) VALUES ('t20', 'Tax 20', 20);
    INSERT INTO product_taxes (product_id, tax_rule_id) VALUES ('child', 't20');
  `)
  const cart = [
    { productId: 'single', qty: 2, unitPrice: 1000.50 },
    { productId: 'child', qty: 1, unitPrice: 101562.50 },
    { productId: 'bundle', qty: 1, unitPrice: 100580.60 },
  ]
  const bill = computeTotals(cart)
  assert.equal(bill.afterDiscount, 204144.10)
  assert.equal(bill.taxTotal, 20312.50)
  assert.equal(bill.total, 224457)
  assert.equal(bill.rounding, 0.40)
  assert.equal(bill.lineDetails.reduce((sum, line) => sum + Math.round(line.lineTotal * 100), 0), 22445700)
  assert.deepEqual(computeTotals(cart), bill)
})

test('allocation remains nonnegative and exact across the half-rupee boundary', () => {
  for (const [parts, expected] of [
    [[0.20, 0.29, 0], 0],
    [[0.20, 0.30, 0], 1],
    [[100.21, 150.28, 0], 250],
    [[0, 0], 0],
  ]) {
    const bill = computeTotals(parts.map(unitPrice => ({ productId: 'single', unitPrice, qty: 1 })))
    assert.equal(bill.total, expected)
    assert.ok(bill.lineDetails.every(line => line.lineTotal >= 0))
    assert.equal(bill.lineDetails.at(-1).lineTotal, 0)
    assert.equal(bill.lineDetails.reduce((sum, line) => sum + Math.round(line.lineTotal * 100), 0), expected * 100)
  }
})

test.after(() => {
  closeDb()
  fs.rmSync(dbFile, { force: true })
})
