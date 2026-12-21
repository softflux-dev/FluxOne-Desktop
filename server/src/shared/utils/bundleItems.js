import { connectDb } from '../../config/database.js';

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getNestedProduct(item) {
  const nested = item.product ?? item.component ?? item.item;
  return isRecord(nested) ? nested : {};
}

function getComponentName(item, nested) {
  return firstValue(
    item.productName,
    item.product_name,
    item.componentName,
    item.component_name,
    item.itemName,
    item.item_name,
    item.name,
    item.title,
    nested.name,
    nested.productName,
    nested.product_name,
    nested.title
  );
}

function getComponentSku(item, nested) {
  return firstValue(
    item.productSku,
    item.product_sku,
    item.componentSku,
    item.component_sku,
    item.itemSku,
    item.item_sku,
    item.sku,
    item.itemCode,
    item.item_code,
    nested.sku,
    nested.itemCode,
    nested.item_code
  );
}

function getComponentPrice(item, nested) {
  return firstValue(
    item.unitPrice,
    item.unit_price,
    item.price,
    item.sellingPrice,
    item.selling_price,
    nested.unitPrice,
    nested.unit_price,
    nested.price,
    nested.sellingPrice,
    nested.selling_price
  );
}

function getComponentIdentifier(item, nested) {
  const nestedReference =
    typeof item.product === 'string' || typeof item.product === 'number'
      ? item.product
      : undefined;
  return firstValue(
    item.productId,
    item.product_id,
    item.itemId,
    item.item_id,
    item.componentId,
    item.component_id,
    nested.productId,
    nested.product_id,
    nested.id,
    nestedReference,
    item.id
  );
}

function getComponentImageUrl(item, nested) {
  return firstValue(
    item.imageUrl,
    item.image_url,
    item.productImageUrl,
    item.product_image_url,
    nested.imageUrl,
    nested.image_url
  );
}

export function resolveBundleItems(value) {
  let items = value;
  if (typeof value === 'string') {
    try {
      items = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(items)) return [];
  if (!items.length) return items;

  const db = connectDb();
  const findById = db.prepare(
    `SELECT id, sku, name, price, image_url AS imageUrl, NULLIF(TRIM(display_id), '') AS displayId FROM products WHERE id = ? LIMIT 1`
  );
  const findBySku = db.prepare(
    'SELECT id, sku, name, price, image_url AS imageUrl FROM products WHERE sku = ? LIMIT 1'
  );
  const findByBarcode = db.prepare(
    'SELECT id, sku, name, price, image_url AS imageUrl FROM products WHERE barcode = ? LIMIT 1'
  );

  return items.map((entry) => {
    const item = isRecord(entry)
      ? entry
      : typeof entry === 'string' || typeof entry === 'number'
        ? { productId: String(entry) }
        : null;
    if (!item) return entry;

    const nested = getNestedProduct(item);
    const name = getComponentName(item, nested);
    const sku = getComponentSku(item, nested);
    const price = getComponentPrice(item, nested);
    const imageUrl = getComponentImageUrl(item, nested);

    const identifier = getComponentIdentifier(item, nested);
    const barcode = firstValue(
      item.barcode,
      item.productBarcode,
      item.product_barcode,
      nested.barcode
    );
    const verifiedProduct = identifier != null ? findById.get(String(identifier)) : null;
    if (name && sku && price !== undefined && imageUrl !== undefined) {
      return { ...item, displayId: verifiedProduct?.displayId ?? null };
    }
    const product =
      verifiedProduct ||
      (sku != null && findBySku.get(String(sku))) ||
      (barcode != null && findByBarcode.get(String(barcode))) ||
      (identifier != null && findBySku.get(String(identifier))) ||
      (identifier != null && findByBarcode.get(String(identifier)));
    if (!product) return { ...item, displayId: null };

    return {
      ...item,
      name: name ?? product.name,
      sku: sku ?? product.sku,
      displayId: verifiedProduct?.displayId ?? null,
      ...(price === undefined ? { unitPrice: Number(product.price) || 0 } : {}),
      ...(imageUrl === undefined ? { imageUrl: product.imageUrl || null } : {}),
    };
  });
}
