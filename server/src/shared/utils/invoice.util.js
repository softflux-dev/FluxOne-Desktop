/** Safe invoice line for API / print. */
export function publicItem(row) {
  return {
    id: row.id,
    productId: row.productId,
    sku: row.sku,
    productDisplayId: row.productDisplayId ?? null,
    name: row.name,
    variantLabel: row.variantLabel || null,
    qty: row.qty,
    unitPrice: row.unitPrice,
    discount: row.discount,
    tax: row.tax,
    lineTotal: row.lineTotal,
    isReturned: Boolean(row.isReturned),
    originalItemId: row.originalItemId ?? null,
  };
}

/** Safe invoice row for list / table UI. */
export function publicInvoiceRow(row) {
  const exchangeCount = Number(row.exchangeCount) || 0;
  const { visibleParentInvoiceUid = row.parentInvoiceUid } = row;
  return {
    id: row.invoiceUid ?? row.id,
    invoiceId: row.invoiceUid ?? row.id,
    saleNumber: row.saleNumber ?? null,
    originalInvoiceId: visibleParentInvoiceUid ?? null,
    documentKind: row.documentKind ?? null,
    createdAt: row.createdAt,
    itemCount: row.itemCount,
    // Table "Items" column — comma-separated names
    items: row.items || '',
    subtotal: row.subtotal,
    discount: row.discount,
    tax: row.tax,
    total: row.total,
    exchangeNetDue: row.type === 'Exchange' && row.parentInvoiceUid ? row.netDue ?? null : null,
    type: row.type,
    paymentStatus: row.paymentStatus,
    exchangeCount,
    hasExchange: Boolean(row.hasExchange ?? (exchangeCount > 0 || row.type === 'Exchange')),
  };
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function publicInvoiceDetail(row) {
  return {
    ...publicInvoiceRow(row),
    cashDrawerId: row.cashDrawerId,
    employeeId: row.employeeId,
    employeeName: row.employeeName || null,
    tendered: row.tendered,
    changeDue: row.changeDue,
    netDue: row.netDue,
  };
}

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
  const { returnedItems: providedReturns, ...printExtras } = extras;
  const invoice = bundle.invoice;
  const { visibleParentInvoiceUid = invoice.parentInvoiceUid } = invoice;
  const items = bundle.items.map(publicItem);
  const returnedItems = Array.isArray(providedReturns)
    ? providedReturns.map(publicItem)
    : items.filter((i) => i.isReturned);

  const isReturn = invoice.type === 'Return';
  const isChildExchange = invoice.type === 'Exchange' && invoice.parentInvoiceUid;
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
    invoiceId: invoice.invoiceUid ?? invoice.id,
    saleNumber: invoice.saleNumber ?? null,
    originalInvoiceId: visibleParentInvoiceUid ?? null,
    employeeId: invoice.employeeId ?? null,
    employeeName: invoice.employeeName ?? null,
    documentKind: invoice.documentKind ?? null,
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
    ...(isChildExchange && {
      slipType: 'exchange',
      exchangedCredit: sumInvoiceLineTotals(returnedItems).total,
      replacementTotal: total,
      given: returnedItems,
      received: items.filter((line) => !line.isReturned),
    }),
    store: bundle.store,
    ...printExtras,
  };
}
