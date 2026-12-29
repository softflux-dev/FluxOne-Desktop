// Display currency comes from the company setting (B2B Admin Settings) via the session.
// Nothing set / PKR → the original "Rs." so existing installs look exactly as before.
const SYMBOLS = { USD: '$', EUR: '€', GBP: '£', SAR: '﷼' }
let displayCurrency = 'PKR'

export function setDisplayCurrency(code) {
  displayCurrency = String(code || '').trim().toUpperCase() || 'PKR'
}

/** Prefix for money text, e.g. "Rs. ", "$", "AED ". */
export function currencyPrefix() {
  if (displayCurrency === 'PKR') return 'Rs. '
  return SYMBOLS[displayCurrency] || `${displayCurrency} `
}

/** Short label for field captions, e.g. "Rs." or "$". */
export function currencyLabel() {
  return currencyPrefix().trim()
}

const groupingLocale = () => (displayCurrency === 'PKR' ? 'en-PK' : 'en-US')

// Round to 2 decimal places (matches server money() when needed).
export function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100
}

// Whole PKR for till cash — no paisa (avoids 0.01 change leftovers).
export function roundMoneyInt(n) {
  return Math.round(Number(n) || 0)
}

/** Exact amount with 2 decimal places for intermediate display (subtotal, discount, tax). */
export function formatMoneyExact(n) {
  const value = roundMoney(n)
  return `${currencyPrefix()}${value.toLocaleString(groupingLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Amount the customer must pay in whole rupees.
 * Ceil after 2dp round so we never under-collect vs the bill.
 */
export function ceilMoneyInt(n) {
  const precise = roundMoney(n)
  if (precise <= 0) return 0
  return Math.ceil(precise - 1e-9)
}

// Format PKR as whole rupees (Rs. 15) — cashier cash has no decimal coins in UX.
export function formatMoney(n) {
  const value = roundMoneyInt(n)
  return `${currencyPrefix()}${value.toLocaleString(groupingLocale())}`
}

/** Show the recorded amount, including fractional allocations when present. */
export function formatRecordedMoney(n) {
  const amount = roundMoney(n)
  return Number.isInteger(amount) ? formatMoney(amount) : formatMoneyExact(amount)
}

/** Exact-amount / tender field value — integer string, never "126.5". */
export function formatMoneyInput(n) {
  return String(roundMoneyInt(n))
}

// Parse money typed with grouping commas (e.g. "5,000" → 5000).
// Returns NaN when empty or invalid.
export function parseMoneyInput(raw) {
  if (raw == null) return NaN
  const cleaned = String(raw).replace(/,/g, '').trim()
  if (cleaned === '') return NaN
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : NaN
}
