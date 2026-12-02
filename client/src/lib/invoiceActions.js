/**
 * Which invoice row/detail actions to show — reusable by list + detail.
 *
 * Rules:
 * - Normal Sale (no history): View, Print, Exchange, Return.
 * - Sale with a previous Exchange: View, Print, Exchange, Prev. Exchange, Return.
 * - Fully Returned: View, Print.
 * - Returned + Exchanged: View, Print, Prev. Exchange.
 */

/**
 * @param {object} invoice
 * @param {{ assumeReturnable?: boolean }} [opts]
 *   List rows often omit line items — assumeReturnable=true for non-Return rows with items.
 */
export function getInvoiceActions(invoice, opts = {}) {
  const type = String(invoice?.type || 'Sale')
  const isReturn = type === 'Return'
  const items = invoice?.items

  let returnable = opts.assumeReturnable !== false
  if (Array.isArray(items)) {
    returnable = items.some((i) => !i.returned && Number(i.qty) > 0)
  } else if (isReturn) {
    returnable = false
  } else if (invoice?.itemCount != null && Number(invoice.itemCount) <= 0) {
    returnable = false
  }

  const canMutate = !isReturn && returnable
  const hasExchange = Boolean(
    invoice?.hasExchange ||
      Number(invoice?.exchangeCount) > 0 ||
      (Array.isArray(invoice?.exchangeHistory) &&
        invoice.exchangeHistory.length > 0) ||
      type === 'Exchange',
  )

  return {
    view: true,
    print: true,
    return: canMutate,
    exchange: canMutate,
    prevExchange: hasExchange,
  }
}
