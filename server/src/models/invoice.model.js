/**
 * Invoices � list, detail, print payload, header updates, history
 */
import { randomUUID } from 'node:crypto';
import { connectDb } from '../config/database.js';
import { getCompanyPrefix } from './store.model.js';
import { formatSaleNumber, isPublicInvoiceId, isSaleNumber, MAX_INVOICE_SEQUENCE, withFreshInvoiceUid } from '../shared/utils/invoiceUid.js';
import {
  invoiceShopWindow,
  auditShopWindow,
  shopLocalCreatedAt,
} from '../shared/utils/shopTime.util.js';

const INVOICE_FIELDS = `
  i.id,
  i.invoice_uid AS invoiceUid,
  i.sale_number AS saleNumber,
  i.parent_invoice_uid AS parentInvoiceUid,
  i.document_kind AS documentKind,
  i.cash_drawer_id AS cashDrawerId,
  i.employee_id AS employeeId,
  i.type,
  i.payment_status AS paymentStatus,
  i.item_count AS itemCount,
  i.subtotal,
  i.discount,
  i.tax,
  i.total,
  i.tendered,
  i.change_due AS changeDue,
  i.net_due AS netDue,
  i.original_invoice_id AS originalInvoiceId,
  i.counter_id AS counterId,
  i.payment_method AS paymentMethod,
  i.created_at AS createdAt
`;

const exchangeCount = (scoped) => `(
  SELECT COUNT(*) FROM exchange_events ee JOIN invoices adjusted ON adjusted.id = ee.invoice_id
  WHERE (adjusted.id = i.id OR adjusted.original_invoice_id = i.id
     OR adjusted.parent_invoice_uid = i.invoice_uid)
  ${scoped ? 'AND adjusted.branch_id = @branchId' : ''}
)`;

const VISIBLE_PARENT = `CASE WHEN EXISTS (
  SELECT 1 FROM invoices parent WHERE parent.invoice_uid = i.parent_invoice_uid
    AND parent.branch_id = @branchId
) THEN i.parent_invoice_uid END`;

export function runTx(fn) {
  return connectDb().transaction(fn).immediate();
}

export function cashierInvoiceScope(employeeId) {
  const employee = connectDb().prepare('SELECT branch_id AS branchId FROM employees WHERE id = ?')
    .get(employeeId);
  return { branchId: employee?.branchId || null };
}

export function findById(id, { branchId } = {}) {
  return findInvoice('id', id, branchId);
}

export function findByUid(uid, { branchId } = {}) {
  const normalized = typeof uid === 'string' ? uid.trim().toUpperCase() : '';
  return isPublicInvoiceId(normalized) ? findInvoice('invoice_uid', normalized, branchId) : null;
}

function findInvoice(column, value, branchId) {
  const db = connectDb();
  const scoped = branchId !== undefined;
  const params = scoped ? { value, branchId } : { value };
  return (
    db
      .prepare(
        `
      SELECT ${INVOICE_FIELDS},
             e.name AS employeeName,
             ${exchangeCount(scoped)} AS exchangeCount
             ${scoped ? `, ${VISIBLE_PARENT} AS visibleParentInvoiceUid` : ''}
      FROM invoices i
      LEFT JOIN employees e ON e.id = i.employee_id
      WHERE i.${column} = @value ${scoped ? 'AND i.branch_id = @branchId' : ''}
    `
      )
      .get(params) || null
  );
}

export function listItems(invoiceId, { includeAllocations = true, branchId } = {}) {
  const db = connectDb();
  const scoped = branchId !== undefined;
  const originalItem = scoped ? `CASE WHEN EXISTS (
    SELECT 1 FROM invoice_items source JOIN invoices owner ON owner.id = source.invoice_id
    WHERE source.id = line.original_item_id AND owner.branch_id = @branchId
  ) THEN original_item_id END` : 'original_item_id';
  const params = { includeAllocations: Number(includeAllocations), invoiceId };
  if (scoped) params.branchId = branchId;
  return db
    .prepare(
      `
    SELECT line.id, line.invoice_id AS invoiceId, line.product_id AS productId, line.sku, line.name,
           COALESCE(line.product_display_id, NULLIF(TRIM(p.display_id), '')) AS productDisplayId,
           line.variant_label AS variantLabel, qty,
           unit_price AS unitPrice, line.discount, tax, line_total AS lineTotal,
           CASE WHEN is_returned = 1 OR (@includeAllocations AND EXISTS (
             SELECT 1 FROM invoice_items allocation
             WHERE allocation.original_item_id = line.id AND allocation.is_returned = 1
               ${scoped ? 'AND EXISTS (SELECT 1 FROM invoices document WHERE document.id = allocation.invoice_id AND document.branch_id = @branchId)' : ''}
           )) THEN 1 ELSE 0 END AS isReturned, ${originalItem} AS originalItemId
    FROM invoice_items line
    LEFT JOIN products p ON p.id = line.product_id
    WHERE line.invoice_id = @invoiceId
      ${scoped ? 'AND line.invoice_id IN (SELECT id FROM invoices WHERE branch_id = @branchId)' : ''}
    ORDER BY line.rowid ASC
  `
    )
    .all(params)
    .map((row) => ({
      ...row,
      isReturned: Boolean(row.isReturned),
    }));
}

export function listTaxes(invoiceId) {
  const db = connectDb();
  return db
    .prepare(
      `
    SELECT id, tax_rule_id AS taxRuleId, name, rate, amount
    FROM invoice_taxes
    WHERE invoice_id = ?
  `
    )
    .all(invoiceId);
}

export function getStoreProfile() {
  const db = connectDb();
  return (
    db
      .prepare(
        `
      SELECT name, contact_phone AS contactPhone, contact_email AS contactEmail,
             address, logo_url AS logoUrl, warning_message AS warningMessage,
             return_instructions AS returnInstructions, currency
      FROM store_profile
      WHERE id = 'store'
    `
      )
      .get() || null
  );
}

export function listHistory(invoiceId) {
  const db = connectDb();
  return db
    .prepare(
      `
    SELECT id, invoice_id AS invoiceId, actor_id AS actorId, text,
           created_at AS createdAt
    FROM invoice_history
    WHERE invoice_id = ?
    ORDER BY created_at ASC
  `
    )
    .all(invoiceId);
}

export function insertHistory(row) {
  const db = connectDb();
  db.prepare(
    `
    INSERT INTO invoice_history (id, invoice_id, actor_id, text)
    VALUES (@id, @invoiceId, @actorId, @text)
  `
  ).run(row);
}

function nextSaleNumber(db) {
  const prefix = getCompanyPrefix();
  // Unlinked stores can issue a receipt by Invoice ID while the Sale ID is pending.
  if (!prefix) return null;
  const counter = db.prepare(`
    UPDATE id_counters SET last_value = last_value + 1
    WHERE name = 'invoice' AND last_value >= 0 AND last_value < ?
    RETURNING last_value AS sequence
  `).get(MAX_INVOICE_SEQUENCE);
  if (!counter) throw Object.assign(new Error('Sale ID counter is missing or exhausted.'), { statusCode: 409 });
  return formatSaleNumber(prefix, counter.sequence);
}

export function insertInvoice(row, generateUid) {
  const db = connectDb();
  const id = randomUUID();
  let saleNumber;
  if (row.type === 'Sale' && !row.parentInvoiceUid) {
    saleNumber = nextSaleNumber(db);
  } else {
    const parent = db.prepare(`SELECT sale_number AS saleNumber FROM invoices
      WHERE invoice_uid = ? AND parent_invoice_uid IS NULL`).get(row.parentInvoiceUid ?? null);
    if (!parent) throw Object.assign(new Error('Original sale not found'), { statusCode: 409 });
    saleNumber = parent.saleNumber;
  }
  const insert = db.prepare(`
    INSERT INTO invoices (
      id, invoice_uid, sale_number, parent_invoice_uid, original_invoice_id,
      cash_drawer_id, employee_id, counter_id, type, payment_status,
      item_count, subtotal, discount, tax, total, tendered, change_due, net_due
    ) VALUES (
      @id, @invoiceUid, @saleNumber, @parentInvoiceUid, @originalInvoiceId,
      @cashDrawerId, @employeeId, @counterId, @type, @paymentStatus,
      @itemCount, @subtotal, @discount, @tax, @total, @tendered, @changeDue, @netDue
    ) ON CONFLICT(invoice_uid) DO NOTHING RETURNING invoice_uid
  `);
  const params = { parentInvoiceUid: null, originalInvoiceId: null, counterId: null, ...row, id, saleNumber };
  withFreshInvoiceUid((invoiceUid) => insert.get({ ...params, invoiceUid }), generateUid);
  return findById(id);
}

export function insertItem(row) {
  const db = connectDb();
  db.prepare(
    `
    INSERT INTO invoice_items (
      id, invoice_id, product_id, product_display_id, sku, name, variant_label, qty,
      unit_price, discount, tax, line_total, is_returned, original_item_id
    ) VALUES (
      @id, @invoiceId, @productId,
      COALESCE(@productDisplayId, (SELECT NULLIF(TRIM(display_id), '') FROM products WHERE id = @productId)),
      @sku, @name, @variantLabel, @qty,
      @unitPrice, @discount, @tax, @lineTotal, @isReturned, @originalItemId
    )
  `
  ).run({ variantLabel: null, isReturned: 0, originalItemId: null, ...row,
    productDisplayId: row.productDisplayId ?? null });
}

export function insertTax(row) {
  const db = connectDb();
  db.prepare(
    `
    INSERT INTO invoice_taxes (id, invoice_id, tax_rule_id, name, rate, amount)
    VALUES (@id, @invoiceId, @taxRuleId, @name, @rate, @amount)
  `
  ).run(row);
}

export function getBundleByUid(uid, options) {
  return invoiceBundle(findByUid(uid, options), options);
}

export function getBundle(invoiceId, options) {
  return invoiceBundle(findById(invoiceId, options), options);
}

function invoiceBundle(invoice, options) {
  if (!invoice) return null;
  const { id } = invoice;
  return {
    invoice,
    items: listItems(id, options),
    taxes: listTaxes(id),
    store: getStoreProfile(),
    history: listHistory(id).map((row) => ({ ...row, invoiceId: invoice.invoiceUid })),
  };
}

export function listChildInvoices(invoice, { branchId }) {
  return connectDb().prepare(`
    SELECT ${INVOICE_FIELDS}, ${VISIBLE_PARENT} AS visibleParentInvoiceUid
    FROM invoices i
    WHERE i.id <> @id AND i.parent_invoice_uid = @rootUid AND i.branch_id = @branchId
    ORDER BY julianday(i.created_at) DESC, i.rowid DESC
  `).all({ id: invoice.id, rootUid: invoice.visibleParentInvoiceUid ?? invoice.invoiceUid, branchId });
}

export function listInvoices({ date, from, to, timeFrom, timeTo, q } = {}, { includeHistory = false, branchId } = {}) {
  const clauses = [];
  const params = {};
  const scoped = branchId !== undefined;
  const branchFilter = scoped ? 'i.branch_id = @branchId' : '';
  if (scoped) params.branchId = branchId;
  const localAt = shopLocalCreatedAt('i');
  // Apply the same time filter on each shop day in the range.
  const range = !date && auditShopWindow({ from, to });
  if (range?.from) {
    clauses.push(`${localAt} >= @rangeStart`);
    params.rangeStart = range.from;
  }
  if (range?.to) {
    clauses.push(`${localAt} <= @rangeEnd`);
    params.rangeEnd = range.to;
  }
  const window = invoiceShopWindow({ date, timeFrom, timeTo });

  if (window?.kind === 'datetime') {
    clauses.push(`${localAt} >= @from AND ${localAt} <= @to`);
    params.from = window.from;
    params.to = window.to;
  } else if (window?.kind === 'time') {
    params.tf = window.from;
    params.tt = window.to;
    clauses.push(`time(${localAt}) >= time(@tf) AND time(${localAt}) <= time(@tt)`);
  }

  if (q && isSaleNumber(q.toUpperCase())) {
    clauses.push('(i.sale_number = @reference OR i.id = @reference)');
    params.reference = q.toUpperCase();
  } else if (q) {
    clauses.push('(i.invoice_uid LIKE @q OR i.sale_number LIKE @q)');
    params.q = `%${q}%`;
  }

  const filters = [...clauses, ...(scoped ? [branchFilter] : [])];
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const familyKey = `COALESCE(${scoped ? VISIBLE_PARENT : 'i.parent_invoice_uid'}, i.invoice_uid)`;
  const history = includeHistory && clauses.length > 0;
  const db = connectDb();
  return db
    .prepare(
      `
      ${history ? `WITH matching AS (
        SELECT i.id, ${familyKey} AS familyUid FROM invoices i ${where}
      ), families AS (SELECT DISTINCT familyUid FROM matching)` : ''}
      SELECT i.id, i.invoice_uid AS invoiceUid, i.sale_number AS saleNumber,
             i.parent_invoice_uid AS parentInvoiceUid, i.document_kind AS documentKind,
             ${scoped ? `${VISIBLE_PARENT} AS visibleParentInvoiceUid,` : ''}
             i.created_at AS createdAt,
             i.item_count - (
               SELECT COUNT(*) FROM invoice_items line
               WHERE line.invoice_id = i.id AND line.is_returned = 0 AND EXISTS (
                 SELECT 1 FROM invoice_items allocation
                 WHERE allocation.original_item_id = line.id AND allocation.is_returned = 1
               ${scoped ? 'AND EXISTS (SELECT 1 FROM invoices document WHERE document.id = allocation.invoice_id AND document.branch_id = @branchId)' : ''}
               )
             ) AS itemCount,
             i.subtotal, i.discount, i.tax, i.total, i.type,
             i.net_due AS netDue,
             i.payment_status AS paymentStatus,
             ${history ? 'matching.id IS NOT NULL' : '1'} AS matchesFilters,
             ${exchangeCount(scoped)} AS exchangeCount,
             (
               SELECT GROUP_CONCAT(
                 CASE 
                   WHEN ii.variant_label IS NOT NULL AND ii.variant_label != '' 
                   THEN ii.name || ' (' || ii.variant_label || ')'
                   ELSE ii.name
                 END, ', '
               )
               FROM invoice_items ii
               WHERE ii.invoice_id = i.id AND (i.type = 'Return' OR ii.is_returned = 0)
             ) AS items
      FROM invoices i
      ${history ? `JOIN families ON families.familyUid = ${familyKey}
        LEFT JOIN matching ON matching.id = i.id ${scoped ? `WHERE ${branchFilter}` : ''}` : where}
      -- created_at mixes 'YYYY-MM-DD HH:MM:SS' (this till) and ISO 'T…Z' (restored from cloud): sort by time, not text
      ORDER BY julianday(i.created_at) DESC, i.rowid DESC
    `
    )
    .all(params)
    .map((row) => ({
      ...row,
      items: row.items || '',
    }));
}
