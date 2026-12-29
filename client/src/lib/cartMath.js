import { TAX1_RATE } from '@/config/products'
import { priceBreakdown } from '@/lib/priceMath'
import { LOW_STOCK_THRESHOLD } from '@/lib/constants'
import i18n from '@/i18n'

// Build a cart line from a catalog product
export function lineFromProduct(p, qty = 1) {
  const discountPct = p.discountPct || 0
  const actualPrice = p.price
  const discountAmt = (actualPrice * discountPct) / 100
  return {
    lineId: `${p.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    productId: p.id,
    name: p.name,
    sku: p.sku,
    emoji: p.emoji,
    actualPrice,
    discountPct,
    discountAmt,
    unitPrice: actualPrice - discountAmt,
    tax1Rate: p.tax1Rate ?? TAX1_RATE,
    tax2Rate: p.tax2Rate || 0,
    qty,
    returned: false,
  }
}

// Bill totals — Tax 1 / Tax 2 (N taxes later via taxRates[])
export function cartTotals(items) {
  const active = (items || []).filter((i) => !i.returned && i.qty > 0)
  const actual = active.reduce((s, i) => s + i.actualPrice * i.qty, 0)
  let afterCents = 0
  let taxCents = 0
  let tax1Cents = 0
  for (const item of active) {
    const pct = item.actualPrice > 0 ? ((item.discountAmt || 0) / item.actualPrice) * 100 : 0
    const rate1 = (item.tax1Rate || 0) * 100
    const rate2 = (item.tax2Rate || 0) * 100
    const { discounted, taxAmount } = priceBreakdown(item.actualPrice, pct, rate1 + rate2)
    afterCents += Math.round(discounted * 100) * item.qty
    taxCents += Math.round(taxAmount * 100) * item.qty
    tax1Cents += Math.round(priceBreakdown(item.actualPrice, pct, rate1).taxAmount * 100) * item.qty
  }
  const after = afterCents / 100
  const discount = (Math.round(actual * 100) - afterCents) / 100
  const tax1 = tax1Cents / 100
  const tax2 = (taxCents - tax1Cents) / 100
  const tax = taxCents / 100
  const total = Math.floor((afterCents + taxCents + 50) / 100)
  return {
    actual,
    discount,
    after,
    tax1,
    tax2,
    tax,
    total,
    active,
    subtotal: after,
  }
}

// Per-unit Final price shown to the admin: selling → −discount% → +tax% (matches cloud Tax & Profit)
export function finalUnitPrice(p) {
  return unitBreakdown(p).final
}

// Per-unit breakdown for the admin item table: discounted, taxAmount, taxPct, final, rounding
export function unitBreakdown(p) {
  const taxPct = Math.round(((p.tax1Rate || 0) + (p.tax2Rate || 0)) * 10000) / 100
  return { taxPct, ...priceBreakdown(p.price, p.discountPct, taxPct) }
}

/** Stock tone only — translate display text in UI with useTranslation. */
export function stockTone(stock) {
  if (stock <= 0) return 'out'
  if (stock < LOW_STOCK_THRESHOLD) return 'low'
  return 'in'
}

// Stock label (uses current i18n language)
export function stockLabel(stock) {
  const tone = stockTone(stock)
  if (tone === 'out') return { text: i18n.t('pos.noStock'), tone }
  if (tone === 'low') return { text: i18n.t('pos.lowStock', { stock }), tone }
  return { text: i18n.t('pos.inStock'), tone }
}

export function stockOutMessage(stock) {
  return i18n.t('cart.stockOut', { stock })
}

export function stockLowMessage(stock) {
  return i18n.t('cart.stockLow', { stock })
}

// Find by SKU or barcode
export function findBySkuOrBarcode(products, query) {
  const q = query.trim()
  if (!q) return null
  return (
    products.find(
      (p) => p.barcode === q || p.sku.toLowerCase() === q.toLowerCase(),
    ) || null
  )
}

// Stable fingerprint for exchange “unchanged cart” check (Phase 3 wires error fully)
export function cartFingerprint(items) {
  return (items || [])
    .filter((i) => !i.returned && i.qty > 0)
    .map((i) => `${i.productId}:${i.qty}:${i.unitPrice}`)
    .sort()
    .join('|')
}

// Filter catalog products  
export function filterCatalogProducts(products, { query, categoryId, sub }) {
  const q = (query || '').trim().toLowerCase()
  if (q) {
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.includes(q)),
    )
  }
  if (categoryId === 'all' || categoryId === 'popular') {
    return categoryId === 'popular' ? products.filter((p) => p.popular) : products
  }
  let list = products.filter((p) => p.category === categoryId)
  if (sub) list = list.filter((p) => p.subCategory === sub)
  return list
}
