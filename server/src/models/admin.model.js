/**
 * Admin item rates + activity helpers
 */
import { connectDb } from '../config/database.js';
import { resolveBundleItems } from '../shared/utils/bundleItems.js';

const PRODUCT_DETAIL_FIELDS = `
  p.id, p.sku, p.display_id AS displayId, p.barcode, p.name, p.image_url AS imageUrl,
  p.category_id AS categoryId, p.subcategory_id AS subcategoryId,
  p.price, p.discount, p.offer_id AS offerId,
  o.name AS offerName, o.percent AS offerPercent,
  p.stock, p.is_popular AS isPopular,
  p.is_active AS isActive, p.updated_at AS updatedAt,
  p.product_type AS productType, p.parent_id AS parentId,
  p.variant_label AS variantLabel, p.bundle_items AS bundleItems,
  c.name AS categoryName, s.name AS subcategoryName
`;

export function runTx(fn) {
  return connectDb().transaction(fn)();
}

export function findProduct(id) {
  const db = connectDb();
  const row = db
    .prepare(
      `
    SELECT ${PRODUCT_DETAIL_FIELDS}
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN subcategories s ON s.id = p.subcategory_id
    LEFT JOIN offers o ON o.id = p.offer_id AND o.is_active = 1
    WHERE p.id = ? AND p.is_active = 1
    LIMIT 1
  `
    )
    .get(id);
  if (!row) return null;
  return {
    ...row,
    bundleItems: resolveBundleItems(row.bundleItems),
    isPopular: Boolean(row.isPopular),
    isActive: Boolean(row.isActive),
    offerId: row.offerId || null,
    offerName: row.offerName || null,
    offerPercent:
      row.offerPercent !== undefined && row.offerPercent !== null
        ? Number(row.offerPercent)
        : null,
  };
}

export function getProductTaxes(productId) {
  const db = connectDb();
  return db
    .prepare(
      `
    SELECT tr.id, tr.name, tr.rate
    FROM product_taxes pt
    JOIN tax_rules tr ON tr.id = pt.tax_rule_id
    WHERE pt.product_id = ?
    ORDER BY tr.name ASC
  `
    )
    .all(productId);
}

export function getTaxesForProducts(productIds) {
  if (!productIds.length) return new Map();
  const db = connectDb();
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `
      SELECT pt.product_id AS productId, tr.id, tr.name, tr.rate
      FROM product_taxes pt
      JOIN tax_rules tr ON tr.id = pt.tax_rule_id
      WHERE pt.product_id IN (${placeholders})
      ORDER BY tr.name ASC
    `
    )
    .all(...productIds);
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.productId)) map.set(row.productId, []);
    map.get(row.productId).push({ id: row.id, name: row.name, rate: row.rate });
  }
  return map;
}

export function listProductChildren(parentId) {
  const db = connectDb();
  return db
    .prepare(
      `
      SELECT ${PRODUCT_DETAIL_FIELDS}
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN subcategories s ON s.id = p.subcategory_id
      LEFT JOIN offers o ON o.id = p.offer_id AND o.is_active = 1
      WHERE p.is_active = 1 AND p.parent_id = ?
      ORDER BY p.variant_label ASC, p.name ASC, p.sku ASC
    `
    )
    .all(parentId)
    .map((row) => ({ ...row, bundleItems: resolveBundleItems(row.bundleItems) }));
}

export function listTaxRules() {
  const db = connectDb();
  return db
    .prepare(
      `
    SELECT id, name, rate FROM tax_rules
    WHERE is_active = 1
    ORDER BY name ASC
  `
    )
    .all();
}

export function findTaxRule(id) {
  const db = connectDb();
  return (
    db
      .prepare(
        `
      SELECT id, name, rate FROM tax_rules
      WHERE id = ? AND is_active = 1
    `
      )
      .get(id) || null
  );
}

/** Find an active tax rule with this percentage rate (e.g. 17 = 17%). */
export function findTaxRuleByRate(rate) {
  const pct = Math.round(Number(rate) * 100) / 100;
  if (!pct) return null;
  const db = connectDb();
  return (
    db
      .prepare(
        `
      SELECT id, name, rate FROM tax_rules
      WHERE is_active = 1 AND ABS(rate - ?) < 0.001
      LIMIT 1
    `
      )
      .get(pct) || null
  );
}

/** Reuse an existing rule for this rate, or create one (admin typed %). */
export function ensureTaxRuleForRate(rate) {
  const pct = Math.round(Number(rate) * 100) / 100;
  if (pct <= 0 || pct > 100) return null;
  const existing = findTaxRuleByRate(pct);
  if (existing) return existing;
  const db = connectDb();
  const id = `tax_${String(pct).replace('.', '_')}`;
  const name = `Tax ${pct}%`;
  db.prepare(
    `
    INSERT INTO tax_rules (id, name, rate)
    VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET rate = excluded.rate, is_active = 1
  `
  ).run(id, name, pct);
  return findTaxRule(id);
}

/** Map admin-entered percentages (0–100) to tax rule ids. */
export function resolveTaxRuleIdsFromRates(rates = []) {
  const ids = [];
  for (const raw of rates) {
    const pct = Number(raw);
    if (!pct) continue;
    const rule = ensureTaxRuleForRate(pct);
    if (rule?.id) ids.push(rule.id);
  }
  return ids;
}

export function updateProduct({ id, price, discount }) {
  const db = connectDb();
  db.prepare(
    `
    UPDATE products SET
      price = COALESCE(@price, price),
      discount = COALESCE(@discount, discount),
      discount_override = COALESCE(@discount, discount_override),
      updated_at = datetime('now')
    WHERE id = @id
  `
  ).run({
    id,
    price: price ?? null,
    discount: discount ?? null,
  });
  return findProduct(id);
}

export function replaceProductTaxes(productId, taxRuleIds) {
  const db = connectDb();
  db.prepare(`DELETE FROM product_taxes WHERE product_id = ?`).run(productId);
  const insert = db.prepare(
    `INSERT INTO product_taxes (product_id, tax_rule_id) VALUES (?, ?)`
  );
  for (const taxRuleId of taxRuleIds) {
    insert.run(productId, taxRuleId);
  }
}

export function listProducts({ categoryId, subcategoryId, q, page, pageSize }) {
  const where = ['p.is_active = 1', 'p.parent_id IS NULL'];
  const params = {};
  if (categoryId) {
    where.push('p.category_id = @categoryId');
    params.categoryId = categoryId;
  }
  if (subcategoryId) {
    where.push('p.subcategory_id = @subcategoryId');
    params.subcategoryId = subcategoryId;
  }
  if (q) {
    where.push(
      `(
        p.id LIKE @q OR p.sku LIKE @q OR p.display_id LIKE @q OR p.name LIKE @q
        OR IFNULL(p.barcode, '') LIKE @q
        OR EXISTS (
          SELECT 1
          FROM products child
          WHERE child.parent_id = p.id AND child.is_active = 1
            AND (
              child.id LIKE @q OR child.sku LIKE @q OR child.display_id LIKE @q OR child.name LIKE @q
              OR IFNULL(child.barcode, '') LIKE @q
              OR IFNULL(child.variant_label, '') LIKE @q
              OR IFNULL(child.variant_options, '') LIKE @q
            )
        )
      )`
    );
    params.q = `%${q}%`;
  }
  const whereSql = where.join(' AND ');
  const db = connectDb();
  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM products p WHERE ${whereSql}`)
    .get(params).n;
  params.limit = pageSize;
  params.offset = (page - 1) * pageSize;
  const items = db
    .prepare(
      `
      SELECT p.id, p.sku, p.display_id AS displayId, p.barcode, p.name, p.image_url AS imageUrl,
             p.price, p.discount, p.stock,
             p.offer_id AS offerId, o.name AS offerName, o.percent AS offerPercent,
             p.category_id AS categoryId, p.subcategory_id AS subcategoryId,
             p.product_type AS productType, p.parent_id AS parentId,
             p.variant_label AS variantLabel,
             p.bundle_items AS bundleItems,
             c.name AS categoryName, s.name AS subcategoryName
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN subcategories s ON s.id = p.subcategory_id
      LEFT JOIN offers o ON o.id = p.offer_id AND o.is_active = 1
      WHERE ${whereSql}
      ORDER BY c.sort_order ASC, p.name ASC
      LIMIT @limit OFFSET @offset
    `
    )
    .all(params)
    .map((row) => ({
      ...row,
      bundleItems: resolveBundleItems(row.bundleItems),
      offerId: row.offerId || null,
      offerName: row.offerName || null,
      offerPercent:
        row.offerPercent !== undefined && row.offerPercent !== null
          ? Number(row.offerPercent)
          : null,
    }));
  const taxes = getTaxesForProducts(items.map((item) => item.id));
  return {
    items: items.map((item) => ({ ...item, taxes: taxes.get(item.id) || [] })),
    total,
    page,
    pageSize,
  };
}
