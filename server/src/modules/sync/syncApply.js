import { randomUUID } from 'node:crypto';
import { connectDb } from '../../config/database.js';
import * as syncMetaModel from '../../models/syncMeta.model.js';
import {
  buildInventoryMap,
  buildOffersMap,
  mapCloudCategoryRow,
  mapCloudCounterRow,
  mapCloudOfferRow,
  mapCloudProductRow,
  mapCloudSubcategoryRow,
  mapCloudTaxRow,
  mapCloudUserToEmployee,
  mapCompanyToStoreProfile,
  mapProductTaxLinks,
  normalizeSnapshot,
  resolveProductCategoryIds,
  splitCloudCategories,
} from './mappers.js';
import { isBcryptPasswordHash } from '../../shared/utils/passwordHash.js';
import { isInvoiceUid, isPublicInvoiceId, isSaleNumber, withFreshInvoiceUid } from '../../shared/utils/invoiceUid.js';
import { isUuid } from './syncErrorCodes.js';
import { getCompanyPrefix } from '../../models/store.model.js';

export function runApplyTransaction(fn) {
  return connectDb().transaction(fn)();
}

function renameLegacyUniqueConflict(db, { table, uniqueColumn, uniqueValue, newId }) {
  if (!uniqueValue || !newId) return;
  const existing = db
    .prepare(`SELECT id FROM ${table} WHERE ${uniqueColumn} = ? LIMIT 1`)
    .get(uniqueValue);
  if (!existing || existing.id === newId) return;

  db.prepare(
    `
    UPDATE ${table}
    SET ${uniqueColumn} = @legacyValue
    WHERE id = @id
  `
  ).run({
    id: existing.id,
    legacyValue: `${uniqueValue}__legacy_${existing.id}`,
  });
}

function retireLegacyEmployeeLogin(db, userId, newId) {
  const existing = db
    .prepare(`SELECT id FROM employees WHERE user_id = ? LIMIT 1`)
    .get(userId);
  if (!existing || existing.id === newId) return;
  db.prepare(
    `
    UPDATE employees
    SET user_id = @legacyUserId, is_active = 0, updated_at = datetime('now')
    WHERE id = @id
  `
  ).run({
    id: existing.id,
    legacyUserId: `${userId}__legacy_${existing.id}`,
  });
}

function purgeLegacySeedData(db) {
  db.prepare(
    `
    UPDATE employees
    SET is_active = 0, updated_at = datetime('now')
    WHERE role = 'supervisor'
       OR id LIKE 'ADM-%'
       OR id LIKE 'CSH-%'
       OR id LIKE 'SUP-%'
       OR user_id IN ('admin01', 'cashier01', 'supervisor01')
  `
  ).run();

  db.prepare(`DELETE FROM product_taxes WHERE product_id LIKE 'prd_%'`).run();

  db.prepare(
    `
    UPDATE products
    SET is_active = 0, updated_at = datetime('now')
    WHERE id LIKE 'prd_%'
  `
  ).run();

  db.prepare(`UPDATE categories SET is_active = 0 WHERE id LIKE 'cat_%'`).run();
  db.prepare(`UPDATE subcategories SET is_active = 0 WHERE id LIKE 'sub_%'`).run();
  db.prepare(`UPDATE tax_rules SET is_active = 0 WHERE id LIKE 'tax_%'`).run();
}

export function needsBundleCategoryRefresh() {
  return Boolean(connectDb().prepare(
    'SELECT bundle_category_refresh FROM sync_meta WHERE id = 1'
  ).pluck().get());
}

// A delta omits unchanged products. Repair only explicitly uncategorized bundles
// from the branch snapshot without replaying prices, inventory or pending sales.
export function repairBundleCategories(snapshot, branchId) {
  if (!branchId || snapshot?.branch?.id !== branchId || !Array.isArray(snapshot.products)) return;
  const db = connectDb();
  db.transaction(() => {
    const meta = syncMetaModel.getSyncMeta();
    if (meta?.branchId !== branchId || !needsBundleCategoryRefresh()) return;
    const clear = db.prepare(`
      UPDATE products SET category_id = '', subcategory_id = NULL
      WHERE id = ? AND product_type = 'bundle'
    `);
    for (const product of snapshot.products) {
      if (product.type !== 'bundle' || !product.id) continue;
      const category = Object.hasOwn(product, 'categoryId') ? product.categoryId : product.category_id;
      if (category !== null && category !== '') continue;
      ensureEmptyCategory(db);
      clear.run(product.id);
    }
    db.prepare('UPDATE sync_meta SET bundle_category_refresh = 0 WHERE id = 1').run();
  })();
}

function ensureEmptyCategory(db) {
  db.prepare("INSERT INTO categories (id, name, is_active) VALUES ('', '', 0) ON CONFLICT(id) DO NOTHING").run();
}

export function applyCatalogSnapshot(data = {}, { isBootstrap = false, deferBootstrapDone = false } = {}) {
  const snapshot = normalizeSnapshot(data);
  const counts = {
    users: 0,
    categories: 0,
    subcategories: 0,
    products: 0,
    taxes: 0,
    productTaxes: 0,
    counters: 0,
    offers: 0,
    notifications: 0,
  };

  runApplyTransaction(() => {
    const db = connectDb();
    if (isBootstrap) {
      purgeLegacySeedData(db);
    }
    counts.users = applyUsers(db, snapshot.users, {
      usersProvided: snapshot.usersProvided,
      branchId: snapshot.branch?.id ?? syncMetaModel.getSyncMeta()?.branchId,
    });
    if (data.branchStaffRoster) {
      const { branchId, staff } = data.branchStaffRoster;
      db.prepare(`
        INSERT INTO branch_staff_roster (branch_id, staff_json) VALUES (?, ?)
        ON CONFLICT(branch_id) DO UPDATE SET staff_json = excluded.staff_json
      `).run(branchId, JSON.stringify(staff));
    }
    const categoryCounts = applyCategories(db, snapshot.categories);
    counts.categories = categoryCounts.categories;
    counts.subcategories = categoryCounts.subcategories;
    counts.taxes = applyTaxes(db, snapshot.taxes);
    // Offers before products so offer_id FKs and discount fallback resolve.
    counts.offers = applyOffers(db, snapshot.offers, {
      offersProvided: snapshot.offersProvided,
    });

    const inventoryMap = buildInventoryMap(snapshot.branchInventory);
    // Prefer snapshot offers; if key omitted, resolve discount from already-local offers.
    const offersMap = snapshot.offersProvided
      ? buildOffersMap(snapshot.offers)
      : loadLocalOffersMap(db);
    const productResult = applyProducts(db, snapshot.products, {
      inventoryMap,
      categories: snapshot.categories,
      offersMap,
    });
    counts.products = productResult.count;
    if (counts.products) {
      db.exec(`
        UPDATE invoice_items AS line
        SET product_display_id = product.display_id
        FROM products AS product
        WHERE line.product_display_id IS NULL AND line.product_id = product.id
          AND NULLIF(TRIM(product.display_id), '') IS NOT NULL
      `);
    }
    // Restock/stock-out changes arrive as inventory rows without a product row change.
    const pendingStock = collectPendingStockDeltas(db);
    const setStock = db.prepare(`UPDATE products SET stock = ?, updated_at = datetime('now') WHERE id = ?`);
    for (const [productId, qty] of inventoryMap) {
      if (productResult.insertedIds.has(productId)) continue;
      setStock.run(Math.max(0, qty + (pendingStock.get(productId) || 0)), productId);
    }
    counts.productTaxes = applyProductTaxes(
      db,
      mapProductTaxLinks(snapshot.productTaxes, snapshot.products),
      productResult.insertedIds,
      snapshot.products
    );
    counts.counters = applyCounters(db, snapshot.counters);
    const tenantId = snapshot.tenant?.id ?? snapshot.tenant?.tenantId ?? null;
    applyStoreProfile(db, snapshot.company, snapshot.branch, snapshot.policies, tenantId);
    counts.notifications = applyCloudNotifications(db, snapshot.notifications);

    const branchId = snapshot.branch?.id ?? snapshot.branch?.branchId ?? null;
    const pullAt = new Date().toISOString();
    // Prefer cloud syncVersion as delta cursor
    const syncVersion =
      data.syncVersion ?? data.sync_version ?? pullAt;
    const branchStatusRaw = snapshot.branch?.status ?? snapshot.branch?.branchStatus;
    const branchStatus = branchStatusRaw
      ? String(branchStatusRaw).toLowerCase()
      : undefined;

    const shouldMarkBootstrapDone = isBootstrap && !deferBootstrapDone;
    syncMetaModel.updateSyncMeta({
      tenantId: tenantId ?? undefined,
      branchId: branchId ?? undefined,
      lastPullAt: pullAt,
      syncVersion,
      branchStatus,
      bootstrapDone: shouldMarkBootstrapDone ? true : undefined,
    });

    db.prepare(
      `
      INSERT INTO sync_state (id, last_synced_at, source)
      VALUES (1, datetime('now'), 'cloud')
      ON CONFLICT(id) DO UPDATE SET
        last_synced_at = excluded.last_synced_at,
        source = excluded.source
    `
    ).run();
  });

  return counts;
}

function applyUsers(db, users = [], { usersProvided = false, branchId } = {}) {
  const stmt = db.prepare(
    `
    INSERT INTO employees (
      id, user_id, name, role, email, password_hash, picture_url, is_active, branch_name, branch_id, cashier_profile
    ) VALUES (
      @id, @userId, @name, @role, @email, @passwordHash, @pictureUrl, @isActive, @branchName, @branchId, COALESCE(@profile, '{}')
    )
    ON CONFLICT(id) DO UPDATE SET
      user_id = excluded.user_id,
      name = excluded.name,
      role = excluded.role,
      email = excluded.email,
      password_hash = CASE
        WHEN excluded.password_hash IS NOT NULL AND excluded.password_hash != ''
        THEN excluded.password_hash
        ELSE employees.password_hash
      END,
      picture_url = COALESCE(excluded.picture_url, employees.picture_url),
      is_active = excluded.is_active,
      branch_name = COALESCE(excluded.branch_name, employees.branch_name),
      branch_id = COALESCE(excluded.branch_id, employees.branch_id),
      cashier_profile = COALESCE(@profile, employees.cashier_profile),
      updated_at = datetime('now')
  `
  );

  const keepActiveIds = [];
  let count = 0;
  for (const user of users) {
    const row = mapCloudUserToEmployee(user);
    if (!row) continue;
    if (branchId && row.branchId && row.branchId !== branchId) continue;
    keepActiveIds.push(row.id);

    const incomingHash = isBcryptPasswordHash(row.passwordHash)
      ? row.passwordHash
      : null;
    const existing = db
      .prepare(`SELECT id, password_hash AS passwordHash FROM employees WHERE id = ?`)
      .get(row.id);
    const existingHash = isBcryptPasswordHash(existing?.passwordHash)
      ? existing.passwordHash
      : null;

    if (!existing && !incomingHash) continue;

    retireLegacyEmployeeLogin(db, row.userId, row.id);
    stmt.run({
      ...row,
      passwordHash: incomingHash ?? existingHash ?? existing?.passwordHash ?? '',
      pictureUrl: row.pictureUrl ?? null,
      branchName: row.branchName ?? null,
      branchId: row.branchId ?? branchId ?? null,
      profile: row.role === 'cashier' && user.cashierProfile ? JSON.stringify(user.cashierProfile) : null,
    });
    count += 1;
  }

  if (usersProvided) {
    deactivateMissingSyncedEmployees(db, keepActiveIds, branchId ?? null);
  }

  return count;
}

function deactivateMissingSyncedEmployees(db, syncedIds, branchId) {
  // Require a non-empty active cloud list so a buggy/partial empty payload
  // cannot wipe every local BM/cashier.
  if (!Array.isArray(syncedIds) || syncedIds.length === 0) {
    return;
  }

  const placeholders = syncedIds.map(() => '?').join(', ');
  db.prepare(
    `
    UPDATE employees
    SET is_active = 0, updated_at = datetime('now')
    WHERE is_active = 1
      AND (? IS NULL OR branch_id = ? OR branch_id IS NULL)
      AND role IN ('admin', 'cashier')
      AND id NOT LIKE 'ADM-%'
      AND id NOT LIKE 'CSH-%'
      AND id NOT LIKE 'SUP-%'
      AND id NOT IN (${placeholders})
  `
  ).run(branchId, branchId, ...syncedIds);
}

function applyCategories(db, categories = []) {
  const { roots, children, childParentMap, childCountByRoot } = splitCloudCategories(categories);

  const upsertCategory = db.prepare(
    `
    INSERT INTO categories (id, name, has_subcategories, sort_order, is_active)
    VALUES (@id, @name, @hasSubcategories, @sortOrder, @isActive)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      has_subcategories = excluded.has_subcategories,
      sort_order = excluded.sort_order,
      is_active = excluded.is_active
  `
  );

  const upsertSubcategory = db.prepare(
    `
    INSERT INTO subcategories (id, category_id, name, sort_order, is_active)
    VALUES (@id, @categoryId, @name, @sortOrder, @isActive)
    ON CONFLICT(id) DO UPDATE SET
      category_id = excluded.category_id,
      name = excluded.name,
      sort_order = excluded.sort_order,
      is_active = excluded.is_active
  `
  );

  let categoryCount = 0;
  for (const category of roots) {
    const row = mapCloudCategoryRow(category, childCountByRoot);
    if (!row) continue;
    renameLegacyUniqueConflict(db, {
      table: 'categories',
      uniqueColumn: 'name',
      uniqueValue: row.name,
      newId: row.id,
    });
    upsertCategory.run(row);
    categoryCount += 1;
  }

  let subcategoryCount = 0;
  const rootIdSet = new Set(roots.map((category) => category.id).filter(Boolean));
  for (const subcategory of children) {
    const row = mapCloudSubcategoryRow(subcategory, childParentMap);
    if (!row || !rootIdSet.has(row.categoryId)) continue;
    upsertSubcategory.run(row);
    subcategoryCount += 1;
  }

  return { categories: categoryCount, subcategories: subcategoryCount };
}

function applyTaxes(db, taxes = []) {
  const stmt = db.prepare(
    `
    INSERT INTO tax_rules (id, name, rate, is_active)
    VALUES (@id, @name, @rate, @isActive)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      rate = excluded.rate,
      is_active = excluded.is_active
  `
  );

  let count = 0;
  for (const tax of taxes) {
    const row = mapCloudTaxRow(tax);
    if (!row) continue;
    renameLegacyUniqueConflict(db, {
      table: 'tax_rules',
      uniqueColumn: 'name',
      uniqueValue: row.name,
      newId: row.id,
    });
    stmt.run(row);
    count += 1;
  }
  return count;
}

function applyProducts(db, products = [], { inventoryMap, categories, offersMap = null }) {
  const split = splitCloudCategories(categories);
  const { childParentMap, roots, children } = split;
  const rootIds = new Set(roots.map((category) => category.id).filter(Boolean));
  const subcategoryIds = new Set(children.map((category) => category.id).filter(Boolean));
  const fallbackCategoryId =
    roots[0]?.id ?? db.prepare('SELECT id FROM categories WHERE is_active = 1 ORDER BY sort_order LIMIT 1').get()?.id ?? null;
  // Delta payloads carry only *changed* categories; known local ones are just as valid.
  for (const r of db.prepare('SELECT id FROM categories').all()) rootIds.add(r.id);
  for (const r of db.prepare('SELECT id FROM subcategories').all()) subcategoryIds.add(r.id);

  // Pre-map category hints from products that already carry categoryId (for children)
  const categoryByProductId = new Map();
  for (const product of products) {
    if (!product?.id) continue;
    const resolved = resolveProductCategoryIds(product, childParentMap);
    if (resolved.categoryId) {
      categoryByProductId.set(product.id, resolved);
    }
  }

  const mapOpts = {
    childParentMap,
    inventoryMap,
    fallbackCategoryId,
    categoryByProductId,
    offersMap,
  };

  const offerExists = db.prepare(`SELECT 1 AS ok FROM offers WHERE id = ? LIMIT 1`);
  const pendingStock = collectPendingStockDeltas(db);

  const stmt = db.prepare(
    `
    INSERT INTO products (
      id, sku, display_id, barcode, name, category_id, subcategory_id,
      price, discount, discount_override, offer_id, stock, is_popular, image_url, is_active,
      product_type, parent_id, variant_label, variant_options, bundle_items
    ) VALUES (
      @id, @sku, @displayId, @barcode, @name, @categoryId, @subcategoryId,
      @price, @discount, @discountOverride, @offerId, @stock, @isPopular, @imageUrl, @isActive,
      @productType, @parentId, @variantLabel, @variantOptions, @bundleItems
    )
    ON CONFLICT(id) DO UPDATE SET
      sku = excluded.sku,
      display_id = COALESCE(NULLIF(TRIM(excluded.display_id), ''), products.display_id),
      barcode = excluded.barcode,
      name = excluded.name,
      category_id = excluded.category_id,
      subcategory_id = excluded.subcategory_id,
      price = excluded.price,
      discount = excluded.discount,
      discount_override = excluded.discount_override,
      offer_id = excluded.offer_id,
      stock = excluded.stock,
      is_popular = excluded.is_popular,
      image_url = excluded.image_url,
      is_active = excluded.is_active,
      product_type = excluded.product_type,
      parent_id = excluded.parent_id,
      variant_label = excluded.variant_label,
      variant_options = excluded.variant_options,
      bundle_items = excluded.bundle_items,
      updated_at = datetime('now')
  `
  );

  const linkParent = db.prepare(
    `
    UPDATE products
    SET parent_id = @parentId, updated_at = datetime('now')
    WHERE id = @id
  `
  );

  let count = 0;
  const insertedIds = new Set();
  const pendingParentLinks = [];

  // Parents before children (best-effort); FK-safe because parent_id is linked in pass 2
  const ordered = [...products].sort((a, b) => {
    const aParent = a.parentId ?? a.parent_id;
    const bParent = b.parentId ?? b.parent_id;
    if (!aParent && bParent) return -1;
    if (aParent && !bParent) return 1;
    return 0;
  });

  // Pass 1: upsert rows with parent_id NULL so missing/out-of-order parents never FK-fail
  for (const product of ordered) {
    const row = mapCloudProductRow(product, mapOpts);
    if (!row) continue;
    if (row.subcategoryId && !subcategoryIds.has(row.subcategoryId)) {
      row.subcategoryId = null;
    }
    if (!rootIds.has(row.categoryId)) {
      if (row.productType === 'bundle') {
        // products.category_id is a required FK. Reserve the inactive empty key
        // for uncategorized bundles so no real category filter matches them.
        if (!rootIds.has('')) {
          ensureEmptyCategory(db);
          rootIds.add('');
        }
        row.categoryId = '';
        row.subcategoryId = null;
      } else if (fallbackCategoryId && rootIds.has(fallbackCategoryId)) {
        row.categoryId = fallbackCategoryId;
        row.subcategoryId = null;
      } else {
        continue;
      }
    }
    renameLegacyUniqueConflict(db, {
      table: 'products',
      uniqueColumn: 'sku',
      uniqueValue: row.sku,
      newId: row.id,
    });
    const offerId =
      row.offerId && offerExists.get(row.offerId)?.ok ? row.offerId : null;
    stmt.run({
      id: row.id,
      sku: row.sku,
      displayId: row.displayId,
      barcode: row.barcode,
      name: row.name,
      categoryId: row.categoryId,
      subcategoryId: row.subcategoryId,
      price: row.price,
      discount: row.discount,
      discountOverride: row.discountOverride,
      offerId,
      stock: Math.max(0, row.stock + (pendingStock.get(row.id) || 0)),
      isPopular: row.isPopular,
      imageUrl: row.imageUrl,
      isActive: row.isActive,
      productType: row.productType,
      parentId: null,
      variantLabel: row.variantLabel,
      variantOptions: row.variantOptions,
      bundleItems: row.bundleItems,
    });
    insertedIds.add(row.id);
    if (row.parentId) {
      pendingParentLinks.push({ id: row.id, parentId: row.parentId });
    }
    count += 1;
  }

  // Pass 2: attach parent_id only when parent row exists (avoids FOREIGN KEY constraint failed)
  const productExists = db.prepare(`SELECT 1 AS ok FROM products WHERE id = ? LIMIT 1`);
  for (const link of pendingParentLinks) {
    if (!insertedIds.has(link.parentId) && !productExists.get(link.parentId)?.ok) {
      continue;
    }
    linkParent.run({ id: link.id, parentId: link.parentId });
  }

  return { count, insertedIds };
}

function applyProductTaxes(db, links = [], insertedProductIds = null, products = []) {
  const deleteForProduct = db.prepare(`DELETE FROM product_taxes WHERE product_id = ?`);
  // Cloud sends taxIds: [] for a tax-exempt product — that is authoritative, so clear stale local links.
  for (const p of products) {
    if (!p?.id || (insertedProductIds && !insertedProductIds.has(p.id))) continue;
    if (Array.isArray(p.taxIds ?? p.tax_ids)) deleteForProduct.run(p.id);
  }
  const insert = db.prepare(
    `INSERT INTO product_taxes (product_id, tax_rule_id) VALUES (?, ?)`
  );
  const productExistsStmt = db.prepare(`SELECT 1 AS ok FROM products WHERE id = ? LIMIT 1`);
  const taxExistsStmt = db.prepare(`SELECT 1 AS ok FROM tax_rules WHERE id = ? LIMIT 1`);
  const touched = new Set();
  let count = 0;

  for (const link of links) {
    if (!link.productId || !link.taxRuleId) continue;
    // Cloud may send productTaxes for products skipped locally (e.g. missing categoryId).
    if (insertedProductIds && !insertedProductIds.has(link.productId)) continue;
    if (!productExistsStmt.get(link.productId)?.ok) continue;
    if (!taxExistsStmt.get(link.taxRuleId)?.ok) continue;
    if (!touched.has(link.productId)) {
      deleteForProduct.run(link.productId);
      touched.add(link.productId);
    }
    insert.run(link.productId, link.taxRuleId);
    count += 1;
  }

  return count;
}

function applyCounters(db, counters = []) {
  const stmt = db.prepare(
    `
    INSERT INTO pos_counters (id, code, name, is_active)
    VALUES (@id, @code, @name, @isActive)
    ON CONFLICT(id) DO UPDATE SET
      code = excluded.code,
      name = excluded.name,
      is_active = excluded.is_active
  `
  );

  let count = 0;
  for (const counter of counters) {
    const row = mapCloudCounterRow(counter);
    if (!row) continue;
    stmt.run(row);
    count += 1;
  }
  return count;
}

function loadLocalOffersMap(db) {
  const rows = db
    .prepare(
      `
      SELECT id, name, percent, category_id AS categoryId, is_active AS isActive
      FROM offers
      WHERE is_active = 1
    `
    )
    .all();
  return buildOffersMap(rows);
}

/**
 * Cloud always sends the full offers list on bootstrap/delta.
 * Upsert present rows; deactivate + unlink products for offers no longer listed.
 */
function applyOffers(db, offers = [], { offersProvided = false } = {}) {
  if (!offersProvided) return 0;

  const list = Array.isArray(offers) ? offers : [];
  const upsert = db.prepare(
    `
    INSERT INTO offers (id, name, percent, category_id, is_active, updated_at)
    VALUES (@id, @name, @percent, @categoryId, @isActive, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      percent = excluded.percent,
      category_id = excluded.category_id,
      is_active = excluded.is_active,
      updated_at = datetime('now')
  `
  );

  const categoryExists = db.prepare(
    `SELECT 1 AS ok FROM categories WHERE id = ? LIMIT 1`
  );
  const syncLinkedDiscount = db.prepare(
    `
    UPDATE products
    SET discount = COALESCE(discount_override, @fallback), updated_at = datetime('now')
    WHERE offer_id = @id AND discount IS NOT COALESCE(discount_override, @fallback)
  `
  );

  const keepIds = [];
  let count = 0;
  for (const offer of list) {
    const row = mapCloudOfferRow(offer);
    if (!row) continue;
    const categoryId =
      row.categoryId && categoryExists.get(row.categoryId)?.ok
        ? row.categoryId
        : null;
    upsert.run({
      id: row.id,
      name: row.name,
      percent: row.percent,
      categoryId,
      isActive: row.isActive,
    });
    syncLinkedDiscount.run({ id: row.id, fallback: row.isActive ? row.percent : 0 });
    keepIds.push(row.id);
    count += 1;
  }

  // Full list semantics: drop offers cloud no longer returns.
  if (keepIds.length > 0) {
    const placeholders = keepIds.map(() => '?').join(', ');
    db.prepare(
      `
      UPDATE products
      SET offer_id = NULL, discount = COALESCE(discount_override, 0), updated_at = datetime('now')
      WHERE offer_id IS NOT NULL
        AND offer_id NOT IN (${placeholders})
    `
    ).run(...keepIds);
    db.prepare(
      `
      UPDATE offers
      SET is_active = 0, updated_at = datetime('now')
      WHERE is_active = 1
        AND id NOT IN (${placeholders})
    `
    ).run(...keepIds);
  } else {
    // Explicit empty offers[] → clear all local cloud offers + product links.
    db.prepare(
      `
      UPDATE products
      SET offer_id = NULL, discount = COALESCE(discount_override, 0), updated_at = datetime('now')
      WHERE offer_id IS NOT NULL
    `
    ).run();
    db.prepare(
      `
      UPDATE offers
      SET is_active = 0, updated_at = datetime('now')
      WHERE is_active = 1
    `
    ).run();
  }

  return count;
}

function applyStoreProfile(db, company, branch, policies, tenantId) {
  const companyWithPolicies =
    company && typeof company === 'object'
      ? {
          ...company,
          slipPolicies:
            company.slipPolicies ??
            company.slip_policies ??
            company.policies ??
            policies,
        }
      : policies
        ? { slipPolicies: policies }
        : company;
  const profile = mapCompanyToStoreProfile(companyWithPolicies, branch);
  if (!profile) return;

  const applyFooter = profile.applyFooterText ? 1 : 0;

  // Cloud-only boot has no seed row — upsert so Invoice Details / slip work.
  db.prepare(
    `
    INSERT INTO store_profile (
      id, name, branch, contact_phone, contact_email, address,
      warning_message, return_instructions,
      shop_open_time, shop_close_time, currency, logo_url, updated_at
    ) VALUES (
      'store',
      COALESCE(@name, ''),
      @branch,
      @contactPhone,
      @contactEmail,
      @address,
      @warningMessage,
      @returnInstructions,
      COALESCE(@shopOpenTime, '09:00'),
      COALESCE(@shopCloseTime, '18:00'),
      COALESCE(@currency, 'PKR'),
      @logoUrl,
      datetime('now')
    )
    ON CONFLICT(id) DO UPDATE SET
      name = COALESCE(NULLIF(excluded.name, ''), store_profile.name),
      branch = COALESCE(excluded.branch, store_profile.branch),
      contact_phone = COALESCE(excluded.contact_phone, store_profile.contact_phone),
      contact_email = COALESCE(excluded.contact_email, store_profile.contact_email),
      address = COALESCE(excluded.address, store_profile.address),
      warning_message = CASE
        WHEN @applyFooter = 1 THEN excluded.warning_message
        ELSE store_profile.warning_message
      END,
      return_instructions = CASE
        WHEN @applyFooter = 1 THEN excluded.return_instructions
        ELSE store_profile.return_instructions
      END,
      shop_open_time = COALESCE(excluded.shop_open_time, store_profile.shop_open_time),
      shop_close_time = COALESCE(excluded.shop_close_time, store_profile.shop_close_time),
      currency = COALESCE(excluded.currency, store_profile.currency),
      logo_url = COALESCE(excluded.logo_url, store_profile.logo_url),
      updated_at = datetime('now')
  `
  ).run({
    name: profile.name,
    branch: profile.branch, // <--- ADD THIS LINE
    contactPhone: profile.contactPhone,
    contactEmail: profile.contactEmail,
    address: profile.address,
    warningMessage: profile.warningMessage ?? null,
    returnInstructions: profile.returnInstructions ?? null,
    shopOpenTime: profile.shopOpenTime,
    shopCloseTime: profile.shopCloseTime,
    currency: profile.currency,
    logoUrl: profile.logoUrl ?? null,
    applyFooter,
  });

  if (!profile.companyPrefix || !isUuid(tenantId)) return;
  const prefixTenantId = tenantId.trim().toLowerCase();
  const configuredTenantId = syncMetaModel.getSyncMeta()?.tenantId;
  if (configuredTenantId && configuredTenantId.trim().toLowerCase() !== prefixTenantId) return;

  db.prepare(`
    UPDATE store_profile
    SET company_prefix = @companyPrefix, company_prefix_tenant_id = @tenantId
    WHERE id = 'store' AND company_prefix_tenant_id IS NOT @tenantId
  `).run({ companyPrefix: profile.companyPrefix, tenantId: prefixTenantId });
}

const INVOICE_TYPES = new Set(['Sale', 'Return', 'Exchange']);
const PAYMENT_STATUSES = new Set(['Paid', 'Return', 'Adjust']);

function normalizeInvoiceType(value) {
  if (!value) return 'Sale';
  const raw = String(value).trim();
  if (INVOICE_TYPES.has(raw)) return raw;
  const lower = raw.toLowerCase();
  if (lower === 'sale') return 'Sale';
  if (lower === 'return') return 'Return';
  if (lower === 'exchange') return 'Exchange';
  return 'Sale';
}

function normalizePaymentStatus(value, type) {
  if (value) {
    const raw = String(value).trim();
    if (PAYMENT_STATUSES.has(raw)) return raw;
    const lower = raw.toLowerCase();
    if (lower === 'paid') return 'Paid';
    if (lower === 'return') return 'Return';
    if (lower === 'adjust') return 'Adjust';
  }
  if (type === 'Return') return 'Return';
  if (type === 'Exchange') return 'Adjust';
  return 'Paid';
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function readOutboxInvoiceKey(payloadText) {
  try {
    const payload = typeof payloadText === 'string' ? JSON.parse(payloadText) : payloadText;
    return payload?.invoiceId ?? payload?.saleNumber ?? null;
  } catch {
    return null;
  }
}

// Cloud stock excludes sales still in the outbox; re-apply them so a pull never "restores" sold units.
function collectPendingStockDeltas(db) {
  const rows = db
    .prepare(
      `SELECT event_type AS eventType, payload FROM sync_outbox
       WHERE sync_status IN ('pending', 'rejected') AND event_type IN ('sale', 'refund')`
    )
    .all();
  const deltas = new Map();
  for (const row of rows) {
    let payload;
    try {
      payload = JSON.parse(row.payload);
    } catch {
      continue;
    }
    const sign = row.eventType === 'refund' ? 1 : -1;
    for (const [lines, direction] of [[payload?.lines ?? payload?.items, sign], [payload?.returnedLines, 1]]) {
      for (const line of Array.isArray(lines) ? lines : []) {
        const id = line?.productId ?? line?.product_id;
        const qty = Number(line?.quantity ?? line?.qty) || 0;
        if (id && qty) deltas.set(id, (deltas.get(id) || 0) + direction * qty);
      }
    }
  }
  return deltas;
}

function collectPendingOutboxInvoiceKeys(db) {
  const rows = db
    .prepare(
      `
      SELECT payload
      FROM sync_outbox
      WHERE sync_status IN ('pending', 'rejected')
    `
    )
    .all();

  const keys = new Set();
  for (const row of rows) {
    const key = readOutboxInvoiceKey(row.payload);
    if (key) keys.add(String(key));
  }
  return keys;
}

function findLocalInvoice(db, invoiceUid, legacyNumber, saleId) {
  const publicOrLegacyId = invoiceUid ?? legacyNumber;
  if (publicOrLegacyId) {
    const byId = db
      .prepare(
        `
        SELECT id, invoice_uid AS invoiceUid, cloud_sale_id AS cloudSaleId,
               parent_invoice_uid AS parentInvoiceUid, sale_number AS saleNumber
        FROM invoices
        WHERE ${invoiceUid ? 'invoice_uid' : 'id'} = ?
        LIMIT 1
      `
      )
      .get(publicOrLegacyId);
    if (byId) return byId;
  }
  if (saleId) {
    return (
      db
        .prepare(
          `
          SELECT id, invoice_uid AS invoiceUid, cloud_sale_id AS cloudSaleId
          FROM invoices
          WHERE cloud_sale_id = ?
          LIMIT 1
        `
        )
        .get(saleId) || null
    );
  }
  return null;
}

function resolveEmployeeId(db, cashierUserId) {
  if (!isUuid(cashierUserId)) return null;
  // Synced employee IDs are Web user UUIDs. Older profiles may store the UUID in user_id.
  const row = db
    .prepare(`SELECT id FROM employees WHERE id = @userId OR user_id = @userId
      ORDER BY (id = @userId) DESC LIMIT 1`)
    .get({ userId: cashierUserId });
  return row?.id ?? null;
}

function resolveProductId(db, productId) {
  if (!productId) return null;
  const row = db.prepare(`SELECT id FROM products WHERE id = ? LIMIT 1`).get(productId);
  return row?.id ?? null;
}

function upsertInvoiceFromCloud(db, sale, local, isDocument) {
  const saleId = sale.saleId ?? sale.sale_id ?? null;
  const id = local?.id ?? (isDocument ? randomUUID() : sale.saleNumber);
  const originalKey = isDocument ? sale.originalInvoiceId : sale.originalSaleNumber;
  const original = originalKey
    ? findLocalInvoice(db, isDocument ? originalKey : null, isDocument ? null : originalKey, null)
    : null;
  if (isDocument && originalKey && !original) return false;
  const root = original?.parentInvoiceUid
    ? findLocalInvoice(db, original.parentInvoiceUid, null, null)
    : original;
  const saleNumber = root ? root.saleNumber : sale.saleNumber ?? null;

  if (isDocument && local) {
    // The body of an issued invoice is historical. A matching pull can finalize its display number.
    const employeeId = resolveEmployeeId(db, sale.cashierUserId ?? sale.cashier_user_id);
    db.prepare(`UPDATE invoices SET sale_number = CASE
        WHEN document_kind = 'sale' AND parent_invoice_uid IS NULL THEN COALESCE(?, sale_number)
        ELSE sale_number END,
      employee_id = COALESCE(employee_id, ?),
      cloud_sale_id = COALESCE(?, cloud_sale_id), cloud_synced_at = datetime('now') WHERE id = ?`)
      .run(saleNumber, employeeId, saleId, id);
    return true;
  }

  const type = normalizeInvoiceType(sale.documentKind ?? sale.type);
  const paymentStatus = normalizePaymentStatus(sale.paymentStatus ?? sale.payment_status, type);
  const items = Array.isArray(sale.items) ? [...sale.items] : [];
  if (isDocument && type === 'Exchange' && Array.isArray(sale.returnedLines)) {
    const itemIds = new Set(items.map((line) => line.invoiceItemId ?? line.id).filter(Boolean));
    items.push(...sale.returnedLines.filter((line) => !itemIds.has(line.invoiceItemId ?? line.id))
      .map((line) => ({ ...line, isReturned: true })));
  }
  const remainingLines = items.filter((item) => !(item.isReturned || item.is_returned));
  const itemCount = type === 'Return' && isDocument ? items.length : remainingLines.length;

  const discount = num(sale.discount);
  const tax = num(sale.tax);
  const total = num(sale.total);
  // Older cloud rows carry subtotal 0 — never let that wipe a real subtotal (rebuild it from total − tax)
  const subtotal = num(sale.subtotal) || (total > 0 ? Math.round((total - tax) * 100) / 100 : 0);
  const tendered = num(sale.paidAmount ?? sale.paid_amount ?? sale.tendered, total);
  const netDue = num(sale.netDue ?? sale.net_due, total);
  const changeDue = num(sale.changeDue ?? sale.change_due, 0);
  // same text format as invoices created on this till (datetime('now')), so ordering/filters stay consistent
  const soldDate = new Date(sale.soldAt ?? sale.sold_at ?? sale.createdAt ?? Date.now());
  const createdAt = (Number.isNaN(soldDate.getTime()) ? new Date() : soldDate)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  const employeeId = resolveEmployeeId(db, sale.cashierUserId ?? sale.cashier_user_id ?? null);
  const insertInvoice = db.prepare(
    `
    INSERT INTO invoices (
      id, invoice_uid, sale_number, parent_invoice_uid, employee_id, type, payment_status,
      item_count, subtotal, discount, tax, total,
      tendered, change_due, net_due, original_invoice_id,
      created_at, cloud_synced_at, cloud_sale_id, payment_method
    ) VALUES (
      @id, @invoiceUid, @saleNumber, @parentInvoiceUid, @employeeId, @type, @paymentStatus,
      @itemCount, @subtotal, @discount, @tax, @total,
      @tendered, @changeDue, @netDue, @originalInvoiceId,
      @createdAt, datetime('now'), @cloudSaleId, 'cash'
    )
    ON CONFLICT(id) DO UPDATE SET
      sale_number = CASE WHEN excluded.parent_invoice_uid IS NOT NULL
        THEN excluded.sale_number ELSE invoices.sale_number END,
      parent_invoice_uid = COALESCE(excluded.parent_invoice_uid, invoices.parent_invoice_uid),
      employee_id = COALESCE(invoices.employee_id, excluded.employee_id),
      type = excluded.type,
      payment_status = excluded.payment_status,
      item_count = excluded.item_count,
      subtotal = CASE WHEN excluded.subtotal = 0 AND invoices.subtotal > 0 AND excluded.total > 0
                      THEN invoices.subtotal ELSE excluded.subtotal END,
      discount = excluded.discount,
      tax = excluded.tax,
      total = excluded.total,
      tendered = excluded.tendered,
      change_due = excluded.change_due,
      net_due = excluded.net_due,
      original_invoice_id = COALESCE(excluded.original_invoice_id, invoices.original_invoice_id),
      created_at = excluded.created_at,
      cloud_synced_at = datetime('now'),
      cloud_sale_id = COALESCE(excluded.cloud_sale_id, invoices.cloud_sale_id)
    ON CONFLICT(invoice_uid) DO NOTHING
    RETURNING id
  `
  );
  const row = {
    id,
    saleNumber,
    parentInvoiceUid: root?.invoiceUid ?? null,
    employeeId,
    type,
    paymentStatus,
    itemCount,
    subtotal,
    discount,
    tax,
    total,
    tendered,
    changeDue,
    netDue,
    originalInvoiceId: original?.id ?? null,
    createdAt,
    cloudSaleId: saleId,
  };
  const knownUid = sale.invoiceId ?? local?.invoiceUid;
  if (knownUid) {
    if (!insertInvoice.get({ ...row, invoiceUid: knownUid })) return false;
  } else {
    withFreshInvoiceUid((invoiceUid) => insertInvoice.get({ ...row, invoiceUid }));
  }

  const previousItems = new Map(db.prepare(`
    SELECT id, product_id AS productId, product_display_id AS productDisplayId
    FROM invoice_items WHERE invoice_id = ?
  `).all(id).map((line) => [line.id, line]));
  db.prepare(`DELETE FROM invoice_items WHERE invoice_id = ?`).run(id);
  db.prepare(`DELETE FROM invoice_taxes WHERE invoice_id = ?`).run(id);

  const insertItem = db.prepare(
    `
    INSERT INTO invoice_items (
      id, invoice_id, product_id, product_display_id, sku, name, qty,
      unit_price, discount, tax, line_total, is_returned, original_item_id
    ) VALUES (
      @id, @invoiceId, @productId,
      COALESCE(@productDisplayId, (SELECT NULLIF(TRIM(display_id), '') FROM products WHERE id = @productId)),
      @sku, @name, @qty,
      @unitPrice, @discount, @tax, @lineTotal, @isReturned, @originalItemId
    )
  `
  );

  for (const line of items) {
    const qty = num(line.quantity ?? line.qty, 0);
    const unitPrice = num(line.unitPrice ?? line.unit_price);
    const lineDiscount = num(line.discount ?? line.discountAmount);
    const lineTax = num(line.tax ?? line.taxAmount);
    const lineTotal = num(line.lineTotal ?? line.line_total, qty * unitPrice - lineDiscount + lineTax);
    const isReturned = (isDocument && type === 'Return') || line.isReturned || line.is_returned ? 1 : 0;
    const productId = resolveProductId(db, line.productId ?? line.product_id ?? null);
    const sku = String(line.sku ?? '');
    const name = String(line.name ?? sku ?? 'Item');
    if (!sku && !name) continue;

    const lineId = line.invoiceItemId ?? line.id ?? randomUUID();
    const previous = previousItems.get(lineId);
    insertItem.run({
      id: lineId,
      invoiceId: id,
      productId,
      productDisplayId: productId && previous?.productId === productId ? previous.productDisplayId : null,
      sku: sku || name,
      name,
      qty,
      unitPrice,
      discount: lineDiscount,
      tax: lineTax,
      lineTotal,
      isReturned,
      originalItemId: line.originalItemId ?? null,
    });
  }

  return true;
}

/**
 * Restore cloud sales history into local invoices.
 * Does not adjust stock. Pending/failed outbox rows protect local invoice contents.
 */
export function applyCloudSales(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  const stats = { applied: 0, skippedPending: 0, skippedInvalid: 0 };

  if (!list.length) return stats;

  // Sales before returns/exchanges so original_invoice_id FK can resolve
  const ordered = [...list].sort((a, b) => {
    const rank = (sale) => {
      const type = String(sale?.documentKind ?? sale?.type ?? 'sale').toLowerCase();
      if (type === 'sale') return 0;
      if (type === 'exchange') return 1;
      return 2;
    };
    return rank(a) - rank(b);
  });

  runApplyTransaction(() => {
    const db = connectDb();
    const pendingKeys = collectPendingOutboxInvoiceKeys(db);
    const observeSequence = db.prepare(`
      UPDATE id_counters SET last_value = MAX(last_value, ?) WHERE name = 'invoice'
    `);
    const adoptFinalSaleNumber = db.prepare(`
      UPDATE invoices SET sale_number = ?
      WHERE id = ? AND document_kind = 'sale' AND parent_invoice_uid IS NULL
    `);
    const prefix = getCompanyPrefix();
    const hasAdjustments = db.prepare('SELECT 1 FROM invoices WHERE original_invoice_id = ? LIMIT 1');

    for (const sale of ordered) {
      const saleNumber = sale?.saleNumber;
      const saleId = sale?.saleId ?? sale?.sale_id ?? null;
      const invoiceUid = sale?.invoiceId ?? null;
      const isDocument = invoiceUid != null;
      const documentKind = String(sale?.documentKind ?? sale?.type ?? 'sale').toLowerCase();
      const validIdentity = isDocument
        ? isPublicInvoiceId(invoiceUid) && (saleNumber == null || isSaleNumber(saleNumber)) &&
          (documentKind === 'sale' ? sale.originalInvoiceId == null
            : ['return', 'exchange'].includes(documentKind) && isPublicInvoiceId(sale.originalInvoiceId) && sale.originalInvoiceId !== invoiceUid)
        : isInvoiceUid(saleNumber) && (sale.originalSaleNumber == null || isInvoiceUid(sale.originalSaleNumber));
      if (!validIdentity) {
        stats.skippedInvalid += 1;
        continue;
      }
      const local = findLocalInvoice(db, invoiceUid, isDocument ? null : saleNumber, saleId);
      if (local && ((isDocument ? local.invoiceUid !== invoiceUid : local.id !== saleNumber) ||
        (saleId && local.cloudSaleId && saleId !== local.cloudSaleId))) {
        stats.skippedInvalid += 1;
        continue;
      }
      const pendingHit =
        pendingKeys.has(isDocument ? invoiceUid : saleNumber) ||
        (saleId && pendingKeys.has(String(saleId))) ||
        (local?.invoiceUid && pendingKeys.has(local.invoiceUid)) ||
        (local?.id && pendingKeys.has(local.id)) ||
        (local?.cloudSaleId && pendingKeys.has(String(local.cloudSaleId)));

      const isBranchSaleNumber = documentKind === 'sale' && !sale.originalSaleNumber &&
        saleNumber?.startsWith(`${prefix}-SAL-`);
      if (local && (pendingHit || (!isDocument && hasAdjustments.get(local.id)))) {
        if (pendingHit && isDocument && documentKind === 'sale' && saleNumber) {
          // The identity checks above allow history to finalize the display number while
          // the outbox still waits for a verified push acknowledgment.
          const { changes } = adoptFinalSaleNumber.run(saleNumber, local.id);
          if (changes && isBranchSaleNumber) observeSequence.run(Number(saleNumber.slice(-5)));
        }
        stats.skippedPending += 1;
        continue;
      }

      if (upsertInvoiceFromCloud(db, sale, local, isDocument)) {
        if (isBranchSaleNumber) {
          observeSequence.run(Number(saleNumber.slice(-5)));
        }
        stats.applied += 1;
      } else {
        stats.skippedInvalid += 1;
      }
    }
  });

  return stats;
}

export function markBootstrapDone() {
  return syncMetaModel.updateSyncMeta({ bootstrapDone: true });
}

// Cloud → POS notices (e.g. holiday announced). Idempotent via id "cloud:<cloudId>"; local read state is never overwritten.
function applyCloudNotifications(db, notifications = []) {
  const findEmployee = db.prepare(`SELECT id, role FROM employees WHERE id = ? OR user_id = ? LIMIT 1`);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO notifications (id, employee_id, source, audience, title, body, is_read, created_at)
     VALUES (@id, @employeeId, 'admin', @audience, @title, @body, @isRead, @createdAt)`
  );
  let count = 0;
  for (const n of notifications) {
    if (!n?.id || !n.title) continue;
    const employee = findEmployee.get(n.recipientUserId, n.recipientUserId);
    if (!employee) continue;
    const createdAt = Number.isFinite(Date.parse(n.createdAt))
      ? new Date(n.createdAt).toISOString().slice(0, 19).replace('T', ' ')
      : new Date().toISOString().slice(0, 19).replace('T', ' ');
    count += insert.run({
      id: `cloud:${n.id}`,
      employeeId: employee.id,
      audience: employee.role === 'admin' ? 'admin' : 'cashier',
      title: String(n.title).slice(0, 200),
      body: n.body ? String(n.body).slice(0, 2000) : null,
      isRead: n.isRead ? 1 : 0,
      createdAt,
    }).changes;
  }
  return count;
}
