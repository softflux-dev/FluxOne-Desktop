import { toStoreTime } from '@/api/result'

export function normalizeInvoiceUid(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  return /^[A-Za-z0-9]{8}$/.test(id) ? id.toUpperCase() : null
}

export function legacyReceiptReference(value) {
  const reference = String(value ?? '').trim().toUpperCase()
  if (/^[A-Z]{3}-SAL-\d{5}$/.test(reference)) return reference
  const match = /^INV-0*([1-9]\d{0,4})$/.exec(reference)
  // Migration 020 converted older INV receipts to the historical FLX series.
  return match ? `FLX-SAL-${match[1].padStart(5, '0')}` : null
}

export function mapInvoiceIdentifiers(invoice = {}, print = {}) {
  const rawUid = invoice.invoiceUid ?? invoice.invoiceId ?? print.invoiceId ?? normalizeInvoiceUid(invoice.id)
  const invoiceUid = normalizeInvoiceUid(rawUid) ?? rawUid ?? null
  return {
    id: invoiceUid,
    invoiceUid,
    saleNumber: invoice.saleNumber ?? print.saleNumber ?? null,
    originalInvoiceId: normalizeInvoiceUid(invoice.originalInvoiceId ?? print.originalInvoiceId),
  }
}

// API store_profile → ReceiptSlip fields.
// Accepts either API keys (contactPhone, warningMessage) or UI keys (phone, warning).
export function normalizeStoreForSlip(store) {
  if (!store) return null
  return {
    name: store.name || '',
    branch: store.branch || store.contactEmail || '',
    address: store.address || '',
    logoUrl: store.logoUrl || '',
    phone: store.phone || store.contactPhone || '',
    warning: store.warning || store.warningMessage || '',
    returnInstructions: store.returnInstructions || '',
  }
}

// Per-policy word limit on slip (each policy truncated separately, not the whole mash)
export const SLIP_POLICY_MAX_WORDS = 60

export function truncateWords(text, maxWords = SLIP_POLICY_MAX_WORDS) {
  if (!text || typeof text !== 'string') return ''
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length <= maxWords) return words.join(' ')
  return `${words.slice(0, maxWords).join(' ')}...`
}

/**
 * Cloud / sync packs printable policies into return_instructions as:
 *   "Policy Name: body…\n\nNext Policy: …"
 * (blank line between policies). Older POS builds used a single \n join —
 * also split those so slips do not mash all policies into one truncated block.
 */
function splitPolicyBlocks(text) {
  const normalized = String(text).replace(/\r\n/g, '\n').trim()
  if (!normalized) return []

  let blocks = normalized
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)

  // Legacy single-newline join: "Name: detail\nNext Name: detail"
  if (blocks.length === 1 && /\n[^:\n]{1,120}:\s/.test(blocks[0])) {
    blocks = blocks[0]
      .split(/\n(?=[^:\n]{1,120}:\s)/)
      .map((block) => block.trim())
      .filter(Boolean)
  }

  return blocks
}

export function parsePoliciesFromReturnInstructions(text) {
  if (!text || typeof text !== 'string') return []
  return splitPolicyBlocks(text)
    .map((block) => {
      const idx = block.indexOf(':')
      if (idx <= 0) return { name: '', description: block }
      return {
        name: block.slice(0, idx).trim(),
        description: block
          .slice(idx + 1)
          .trim()
          .replace(/\s*\n\s*/g, ' '),
      }
    })
    .filter((p) => p.name || p.description)
}

// Slip display: parse + har policy description truncate (admin form pe full text rehti hai)
export function policiesForSlip(returnInstructions, maxWords = SLIP_POLICY_MAX_WORDS) {
  return parsePoliciesFromReturnInstructions(returnInstructions).map((policy) => ({
    name: policy.name || '',
    description: truncateWords(policy.description || '', maxWords),
  }))
}

/** Middot title list synced into warning_message when policies are printable. */
export function isPolicyTitleList(warning, policies = []) {
  if (!warning || !policies.length) return false
  return String(warning).includes(' · ')
}

// List row — items is a comma-separated name string from the server
export function mapInvoiceListRow(row) {
  if (!row) return null
  const itemsSummary =
    typeof row.items === 'string'
      ? row.items
      : Array.isArray(row.items)
        ? row.items.map((i) => i.name).filter(Boolean).join(', ')
        : ''
  return {
    ...mapInvoiceIdentifiers(row),
    createdAt: toStoreTime(row.createdAt),
    itemCount: Number(row.itemCount) || 0,
    itemsSummary,
    items: itemsSummary,
    subtotal: Number(row.subtotal) || 0,
    discount: Number(row.discount) || 0,
    tax: Number(row.tax) || 0,
    total: Number(row.total) || 0,
    exchangeNetDue: row.exchangeNetDue ?? null,
    type: row.type || 'Sale',
    paymentStatus: displayPaymentStatus(row.paymentStatus),
    exchangeCount: Number(row.exchangeCount) || 0,
    hasExchange: Boolean(
      row.hasExchange ??
        (Number(row.exchangeCount) > 0 || row.type === 'Exchange'),
    ),
  }
}

/** Table/UI: return invoices show Refund (type stays Return). Exchange stays Adjust. */
export function displayPaymentStatus(status) {
  if (status === 'Return') return 'Refund'
  return status || 'Paid'
}

export function mapInvoiceItem(item) {
  if (!item) return null
  return {
    id: item.id,
    lineId: item.id,
    productId: item.productId,
    sku: item.sku,
    productDisplayId: item.productDisplayId ?? null,
    name: item.name,
    variantLabel: item.variantLabel || null,
    qty: Number(item.qty) || 0,
    unitPrice: Number(item.unitPrice) || 0,
    discount: Number(item.discount) || 0,
    tax: Number(item.tax) || 0,
    lineTotal: Number(item.lineTotal) || 0,
    returned: Boolean(item.isReturned || item.returned),
    originalItemId: item.originalItemId ?? null,
  }
}

// GET /invoices/:id → UI detail shape
export function mapInvoiceDetail(data) {
  if (!data?.invoice) return null
  const invoice = data.invoice
  const items = (data.items || []).map(mapInvoiceItem).filter(Boolean)
  const taxes = data.taxes || []
  const history = (data.history || []).map((h) => ({
    id: h.id,
    at: toStoreTime(h.createdAt),
    text: h.text || '',
    actorId: h.actorId,
  }))

  return {
    ...mapInvoiceIdentifiers(invoice),
    parentInvoice: data.parentInvoice ? mapInvoiceListRow(data.parentInvoice) : null,
    childInvoices: (data.childInvoices || []).map(mapInvoiceListRow).filter(Boolean),
    createdAt: toStoreTime(invoice.createdAt),
    itemCount: Number(invoice.itemCount) || items.length,
    items,
    itemsSummary: items
      .filter((i) => !i.returned)
      .map((i) => i.name)
      .join(', '),
    subtotal: Number(invoice.subtotal) || 0,
    discount: Number(invoice.discount) || 0,
    tax: Number(invoice.tax) || 0,
    tax1: Number(taxes[0]?.amount) || 0,
    tax2: Number(taxes[1]?.amount) || 0,
    total: Number(invoice.total) || 0,
    type: invoice.type || 'Sale',
    paymentStatus: displayPaymentStatus(invoice.paymentStatus),
    status: displayPaymentStatus(invoice.paymentStatus),
    tendered: Number(invoice.tendered) || 0,
    change: Number(invoice.changeDue) || 0,
    netDue: Number(invoice.netDue) || 0,
    cashDrawerId: invoice.cashDrawerId || null,
    cashierId: invoice.employeeId || '',
    cashier: invoice.employeeName || invoice.employeeId || 'Cashier',
    customer: 'Walk-in Customer',
    payments: [
      {
        method: 'Cash',
        amount: Number(invoice.total) || 0,
      },
    ],
    history,
    store: normalizeStoreForSlip(data.store),
    cashRefunded: 0,
    exchangeCount: Number(invoice.exchangeCount) || 0,
    hasExchange: Boolean(
      invoice.hasExchange ??
        (Number(invoice.exchangeCount) > 0 || invoice.type === 'Exchange'),
    ),
    exchangeHistory: [],
  }
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100

/** Sum actual, discount, subtotal, tax, and total from mapped invoice line items. */
export function sumReturnLineTotals(lines = []) {
  const actual = round2(
    lines.reduce((s, i) => s + Number(i.unitPrice || 0) * Number(i.qty || 0), 0),
  )
  const discount = round2(
    lines.reduce((s, i) => s + Number(i.discount || 0) * Number(i.qty || 0), 0),
  )
  const subtotal = round2(
    lines.reduce(
      (s, i) =>
        s + (Number(i.unitPrice || 0) - Number(i.discount || 0)) * Number(i.qty || 0),
      0,
    ),
  )
  const tax = round2(lines.reduce((s, i) => s + Number(i.tax || 0), 0))
  const total = round2(
    lines.reduce(
      (s, i) =>
        s +
        (i.lineTotal != null && Number.isFinite(Number(i.lineTotal))
          ? Number(i.lineTotal)
          : Number(i.unitPrice || 0) * Number(i.qty || 0)),
      0,
    ),
  )
  return { actual, discount, subtotal, tax, total }
}

// Print / reprint payload → ReceiptSlip shape
export function mapInvoicePrint(data) {
  const print = data?.print || {}
  const invoice = data?.invoice || {}
  const items = (data?.items || print.items || []).map(mapInvoiceItem).filter(Boolean)
  const rawReturned = data?.returnedItems || print.returnedItems
  const returnedItems = Array.isArray(rawReturned)
    ? rawReturned.map(mapInvoiceItem).filter(Boolean)
    : items.filter((i) => i.returned)
  const taxes = data?.taxes || []
  const store = normalizeStoreForSlip(data?.store || print.store)

  const type = print.type || invoice.type || 'Sale'
  const isReturn = type === 'Return'
  const rawSubtotal = Number(print.subtotal ?? invoice.subtotal) || 0
  const rawDiscount = Number(print.discount ?? invoice.discount) || 0
  const rawTax = Number(print.tax ?? invoice.tax) || 0
  const rawTotal = Number(print.total ?? invoice.total) || 0

  const returnLines = returnedItems.length ? returnedItems : items
  const fallbackReturnTotals =
    isReturn && rawTotal === 0 && rawSubtotal === 0 && returnLines.length > 0
      ? sumReturnLineTotals(returnLines)
      : null

  const subtotal = fallbackReturnTotals ? fallbackReturnTotals.subtotal : rawSubtotal
  const discount = fallbackReturnTotals ? fallbackReturnTotals.discount : rawDiscount
  const tax = fallbackReturnTotals ? fallbackReturnTotals.tax : rawTax
  const total = fallbackReturnTotals ? fallbackReturnTotals.total : rawTotal
  const actual = fallbackReturnTotals
    ? fallbackReturnTotals.actual
    : round2(subtotal + discount)

  const taxesSum = round2(
    taxes.reduce((s, t) => s + (Number(t?.amount) || 0), 0),
  )
  const tax1 = taxesSum > 0 ? Number(taxes[0]?.amount) || 0 : tax
  const tax2 = taxesSum > 0 ? Number(taxes[1]?.amount) || 0 : 0

  const refundAmount = Number(
    print.refundAmount ?? data?.refundAmount ?? (isReturn ? total : 0),
  ) || 0

  return {
    ...mapInvoiceIdentifiers(invoice, print),
    createdAt: toStoreTime(print.createdAt || invoice.createdAt),
    cashier: print.employeeName || invoice.employeeName || 'Cashier',
    cashierId: print.employeeId || invoice.employeeId || '',
    customer: 'Walk-in Customer',
    items,
    returnedItems,
    actual,
    discount,
    subtotal,
    tax1,
    tax2,
    tax,
    total,
    payments: [
      {
        method: 'Cash',
        amount: isReturn ? refundAmount : total,
      },
    ],
    tendered: isReturn ? 0 : Number(print.tendered ?? invoice.tendered) || 0,
    change: isReturn ? 0 : Number(print.changeDue ?? invoice.changeDue) || 0,
    type,
    paymentStatus: displayPaymentStatus(
      print.paymentStatus || invoice.paymentStatus,
    ),
    status: displayPaymentStatus(print.paymentStatus || invoice.paymentStatus),
    history: [],
    exchangeHistory: [],
    cashRefunded: refundAmount,
    store,
  }
}

// Return API → ReturnSlipDialog shape
export function mapReturnSlip(data) {
  const refundAmount = Number(data?.refundAmount) || 0
  const returnedItems = (data?.returnedItems || []).map(mapInvoiceItem).filter(Boolean)
  const detail = mapInvoiceDetail({
    invoice: data?.invoice,
    items: data?.items,
    taxes: data?.taxes,
    store: data?.store,
    history: data?.history,
  })
  if (!detail) return null
  return {
    invoice: {
      ...detail,
      cashRefunded: refundAmount,
      store: normalizeStoreForSlip(detail.store) || detail.store,
    },
    lines: returnedItems,
    refundAmount,
  }
}

// GET .../exchanges events → previous-exchange dialog
export function mapExchangeEvents(events = []) {
  return events.map((e) => ({
    id: e.id,
    invoiceUid: normalizeInvoiceUid(e.invoiceId),
    saleNumber: e.saleNumber ?? null,
    at: toStoreTime(e.createdAt),
    net: Number(e.netDue) || 0,
    exchangedCredit: Number(e.exchangedCredit) || 0,
    replacementTotal: Number(e.replacementTotal) || 0,
    given: (e.given || []).map((line) => ({
      name: line.name,
      sku: line.sku,
      productDisplayId: line.productDisplayId ?? null,
      qty: Number(line.qty) || 0,
    })),
    received: (e.received || []).map((line) => ({
      name: line.name,
      sku: line.sku,
      productDisplayId: line.productDisplayId ?? null,
      qty: Number(line.qty) || 0,
    })),
  }))
}

// UI filters → GET /invoices query
export function buildInvoiceListParams({ q, from, to } = {}) {
  const params = {}
  const query = (q || '').trim()
  if (query) params.q = legacyReceiptReference(query) ?? query
  if (from) params.from = from
  if (to) params.to = to
  return params
}

// Legacy in-place exchanges keep the header total. Exchange children contribute only their adjustment.
function signedInvoiceTotal(inv) {
  const total = Number(inv.total) || 0
  if ((inv.type || 'Sale') === 'Return') return -total
  if (inv.type === 'Exchange' && inv.exchangeNetDue != null) {
    const adjustment = Number(inv.exchangeNetDue)
    if (Number.isFinite(adjustment)) return adjustment
  }
  return total
}

// Sum the same matching documents for both the KPI and the sale groups.
// Keep the latest document intact for viewing, printing and refunds.
function revenueCents(invoice) {
  return Math.round(signedInvoiceTotal(invoice) * 100)
}

export function invoiceRevenueRows(invoices, latestInvoices) {
  const saleKey = (invoice) => invoice.originalInvoiceId ?? invoice.invoiceUid
  const amounts = new Map()
  for (const invoice of invoices) {
    const key = saleKey(invoice)
    amounts.set(key, (amounts.get(key) ?? 0) + revenueCents(invoice))
  }
  return latestInvoices
    .filter((invoice) => amounts.has(saleKey(invoice)))
    .map((invoice) => ({ ...invoice, netRevenue: amounts.get(saleKey(invoice)) / 100 }))
}

export function invoiceStatsFromList(invoices) {
  const list = invoices || []
  const netRevenue = list.reduce((s, i) => s + revenueCents(i), 0) / 100
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const todaySales = list
    .filter((i) => {
      const at = i.createdAt instanceof Date ? i.createdAt : new Date(i.createdAt)
      return at >= start
    })
    .reduce((s, i) => s + revenueCents(i), 0) / 100
  return {
    totalRevenue: netRevenue,
    count: list.length,
    avgInvoice: list.length ? netRevenue / list.length : 0,
    todaySales,
  }
}
