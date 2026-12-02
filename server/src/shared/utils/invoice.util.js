/** Safe invoice line for API / print. */
export function publicItem(row) {
  return {
    id: row.id,
    productId: row.productId,
    sku: row.sku,
    name: row.name,
    variantLabel: row.variantLabel || null,
    qty: row.qty,
    unitPrice: row.unitPrice,
    discount: row.discount,
    tax: row.tax,
    lineTotal: row.lineTotal,
    isReturned: Boolean(row.isReturned),
  };
}

/** Safe invoice row for list / table UI. */
export function publicInvoiceRow(row) {
  const exchangeCount = Number(row.exchangeCount) || 0;
  return {
    id: row.id,
    createdAt: row.createdAt,
    itemCount: row.itemCount,
    // Table "Items" column — comma-separated names
    items: row.items || '',
    subtotal: row.subtotal,
    discount: row.discount,
    tax: row.tax,
    total: row.total,
    type: row.type,
    paymentStatus: row.paymentStatus,
    exchangeCount,
    hasExchange: Boolean(row.hasExchange ?? (exchangeCount > 0 || row.type === 'Exchange')),
  };
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Sum subtotal, discount, tax, and total from invoice line items. */
export function sumInvoiceLineTotals(lines = []) {
  const subtotal = r2(
    lines.reduce(
      (s, i) => s + (Number(i.unitPrice || 0) - Number(i.discount || 0)) * Number(i.qty || 0),
      0
    )
  );
  const discount = r2(
    lines.reduce((s, i) => s + Number(i.discount || 0) * Number(i.qty || 0), 0)
  );
  const tax = r2(lines.reduce((s, i) => s + Number(i.tax || 0), 0));
  const total = r2(
    lines.reduce(
      (s, i) =>
        s +
        (i.lineTotal != null && Number.isFinite(Number(i.lineTotal))
          ? Number(i.lineTotal)
          : Number(i.unitPrice || 0) * Number(i.qty || 0)),
      0
    )
  );
  return { subtotal, discount, tax, total };
}

/** Print / reprint slip payload (also used by return & exchange). */
export function printPayload(bundle, extras = {}) {
  const invoice = bundle.invoice;
  const items = bundle.items.map(publicItem);
  const returnedItems = Array.isArray(extras.returnedItems)
    ? extras.returnedItems.map(publicItem)
    : items.filter((i) => i.isReturned);

  const isReturn = invoice.type === 'Return';
  const headerZeroed = Number(invoice.total || 0) === 0 && Number(invoice.subtotal || 0) === 0;
  const returnTotals =
    isReturn && headerZeroed && returnedItems.length > 0
      ? sumInvoiceLineTotals(returnedItems)
      : null;

  const subtotal = returnTotals ? returnTotals.subtotal : invoice.subtotal;
  const discount = returnTotals ? returnTotals.discount : invoice.discount;
  const tax = returnTotals ? returnTotals.tax : invoice.tax;
  const total = returnTotals ? returnTotals.total : invoice.total;

  return {
    invoiceId: invoice.id,
    type: invoice.type,
    paymentStatus: invoice.paymentStatus,
    createdAt: invoice.createdAt,
    items,
    returnedItems,
    subtotal,
    discount,
    tax,
    total,
    tendered: isReturn ? 0 : invoice.tendered,
    changeDue: isReturn ? 0 : invoice.changeDue,
    netDue: invoice.netDue,
    ...(isReturn && extras.refundAmount == null ? { refundAmount: total } : {}),
    store: bundle.store,
    ...extras,
  };
}
