import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluxone-admin-rates-'))
process.env.SQLITE_PATH = path.join(tempDir, 'test.sqlite')

const { migrate } = await import('../src/database/migrate.js')
const { closeDb, connectDb } = await import('../src/config/database.js')
const adminModel = await import('../src/models/admin.model.js')
const catalogModel = await import('../src/models/catalog.model.js')
const { resolveBundleItems } = await import('../src/shared/utils/bundleItems.js')
const adminController = await import('../src/controllers/admin.controller.js')

before(() => {
  migrate()
  const db = connectDb()
  db.prepare('INSERT INTO categories (id, name) VALUES (?, ?)').run(
    'test-category',
    'Test category',
  )
  db.prepare(
    `INSERT INTO tax_rules (id, name, rate) VALUES ('tax-17', 'GST', 17)`,
  ).run()

  const insertProduct = db.prepare(`
    INSERT INTO products (
      id, sku, name, category_id, price, discount, stock, image_url,
      product_type, parent_id, variant_label, variant_options, bundle_items,
      is_active
    ) VALUES (
      @id, @sku, @name, 'test-category', @price, @discount, @stock, @imageUrl,
      @productType, @parentId, @variantLabel, @variantOptions, @bundleItems,
      @isActive
    )
  `)
  insertProduct.run({
    id: 'single',
    sku: 'SINGLE',
    name: 'Single item',
    price: 10,
    discount: 0,
    stock: 5,
    imageUrl: null,
    productType: 'single',
    parentId: null,
    variantLabel: null,
    variantOptions: '[]',
    bundleItems: '[]',
    isActive: 1,
  })
  insertProduct.run({
    id: 'bundle',
    sku: 'BUNDLE',
    name: 'Bundle item',
    price: 20,
    discount: 0,
    stock: 5,
    imageUrl: null,
    productType: 'bundle',
    parentId: null,
    variantLabel: null,
    variantOptions: '[]',
    bundleItems: '[{"itemId":"variant-child","qty":2}]',
    isActive: 1,
  })
  insertProduct.run({
    id: 'variant-parent',
    sku: 'VARIANT',
    name: 'Snack pack',
    price: 0,
    discount: 0,
    stock: 0,
    imageUrl: null,
    productType: 'variant',
    parentId: null,
    variantLabel: null,
    variantOptions: '[]',
    bundleItems: '[]',
    isActive: 1,
  })
  insertProduct.run({
    id: 'variant-child',
    sku: 'CHILD-SLANTY',
    name: 'Slanty',
    price: 12,
    discount: 5,
    stock: 10,
    imageUrl: 'https://example.test/child.png',
    productType: 'single',
    parentId: 'variant-parent',
    variantLabel: 'Slanty',
    variantOptions: '[]',
    bundleItems: '[]',
    isActive: 1,
  })
  db.prepare(
    'INSERT INTO product_taxes (product_id, tax_rule_id) VALUES (?, ?)',
  ).run('variant-child', 'tax-17')
  db.prepare(
    'INSERT INTO product_taxes (product_id, tax_rule_id) VALUES (?, ?)',
  ).run('single', 'tax-17')
})

after(() => {
  closeDb()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

test('admin rate list contains parent products and includes their taxes', () => {
  const result = adminModel.listProducts({
    page: 1,
    pageSize: 10,
  })
  assert.equal(result.total, 3)
  assert.deepEqual(
    result.items.map((item) => item.productType).sort(),
    ['bundle', 'single', 'variant'],
  )
  assert.ok(result.items.every((item) => item.parentId === null))
  assert.equal(
    result.items.find((item) => item.id === 'single').taxes[0].rate,
    17,
  )
  assert.deepEqual(result.items.find((item) => item.id === 'bundle').bundleItems, [
    {
      itemId: 'variant-child',
      qty: 2,
      name: 'Slanty',
      sku: 'CHILD-SLANTY',
      unitPrice: 12,
      imageUrl: 'https://example.test/child.png',
    },
  ])
})

test('cashier bundle components resolve by itemId even when absent from the top-level catalog', () => {
  const bundle = catalogModel.findProductById('bundle')
  assert.deepEqual(bundle.bundleItems, [
    {
      itemId: 'variant-child',
      qty: 2,
      name: 'Slanty',
      sku: 'CHILD-SLANTY',
      unitPrice: 12,
      imageUrl: 'https://example.test/child.png',
    },
  ])
})

test('bundle component resolver supports alternate IDs and SKU fallback', () => {
  const resolved = resolveBundleItems([
    { productId: 'single' },
    { componentId: 'single' },
    { id: 'single' },
    { productId: 'missing-id', sku: 'CHILD-SLANTY' },
    { productId: 'missing-id' },
  ])
  for (const component of resolved.slice(0, 4)) {
    assert.equal(component.name, component.sku === 'CHILD-SLANTY' ? 'Slanty' : 'Single item')
    assert.equal(component.unitPrice, component.sku === 'CHILD-SLANTY' ? 12 : 10)
  }
  assert.deepEqual(resolved[4], { productId: 'missing-id' })
})

test('searching a child SKU returns its parent, with child rates and taxes available', () => {
  const result = adminModel.listProducts({
    q: 'CHILD-SLANTY',
    page: 1,
    pageSize: 10,
  })
  assert.equal(result.total, 1)
  assert.equal(result.items[0].id, 'variant-parent')

  const children = adminModel.listProductChildren('variant-parent')
  assert.equal(children.length, 1)
  assert.equal(children[0].sku, 'CHILD-SLANTY')
  assert.equal(children[0].price, 12)
  assert.equal(children[0].discount, 5)
  assert.equal(
    adminModel.getTaxesForProducts(children.map((child) => child.id)).get(
      'variant-child',
    )[0].rate,
    17,
  )
})

test('admin variant details handler returns child rates and tax rules', () => {
  let response
  let statusCode
  const res = {
    status(code) {
      statusCode = code
      return this
    },
    json(body) {
      response = body
      return body
    },
  }

  adminController.listProductChildren(
    { params: { id: 'variant-parent' } },
    res,
  )

  assert.equal(statusCode, 200)
  assert.equal(response.success, true)
  assert.equal(response.data.children[0].price, 12)
  assert.equal(response.data.children[0].taxes[0].rate, 17)
})
