function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '')
}

function toFiniteNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function getBundleItemDetails(item) {
  const product = item?.product ?? item?.component ?? item?.item ?? item ?? {}
  const name = firstValue(
    item?.productName,
    item?.product_name,
    item?.componentName,
    item?.component_name,
    item?.itemName,
    item?.item_name,
    item?.name,
    item?.title,
    product.name,
    product.productName,
    product.product_name,
    product.title,
  )
  const sku = firstValue(
    item?.productSku,
    item?.product_sku,
    item?.componentSku,
    item?.component_sku,
    item?.itemSku,
    item?.item_sku,
    item?.sku,
    item?.itemCode,
    item?.item_code,
    product.sku,
    product.itemCode,
    product.item_code,
  )
  const quantity = toFiniteNumber(
    firstValue(item?.qty, item?.quantity, item?.count),
    1,
  )
  const unitPrice = toFiniteNumber(
    firstValue(
      item?.unitPrice,
      item?.unit_price,
      item?.price,
      item?.sellingPrice,
      item?.selling_price,
      product.unitPrice,
      product.unit_price,
      product.price,
      product.sellingPrice,
      product.selling_price,
    ),
    0,
  )
  const imageUrl = firstValue(
    item?.imageUrl,
    item?.image_url,
    item?.productImageUrl,
    item?.product_image_url,
    product.imageUrl,
    product.image_url,
  )

  return {
    name: name ? String(name) : null,
    sku: sku ? String(sku) : null,
    displayId: item?.displayId ?? null,
    quantity,
    unitPrice,
    imageUrl: imageUrl ? String(imageUrl) : null,
  }
}
