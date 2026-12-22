import { useState } from 'react'
import { Eye, ImageOff, Layers, Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatMoney, formatMoneyExact } from '@/lib/formatCurrency'
import { unitBreakdown } from '@/lib/cartMath'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import EmptyState from '@/components/shared/EmptyState'

function toNum(val, fallback = 0) {
  const n = Number(val)
  return Number.isFinite(n) ? n : fallback
}

function getVariantCount(p) {
  if (Array.isArray(p.variants)) return p.variants.length
  if (Array.isArray(p.children)) return p.children.length
  if (Array.isArray(p.items)) return p.items.length
  return Number(p.variantCount ?? p.variant_count ?? 0)
}

// Extracts tax percentage across common API/model property names
function extractTaxPct(p) {
  const raw =
    p.taxPct ??
    p.tax_pct ??
    p.taxRate ??
    p.tax_rate ??
    p.taxPercent ??
    p.tax_percent ??
    p.gstRate ??
    p.gst_rate ??
    p.vatRate ??
    p.vat_rate ??
    p.tax?.rate ??
    p.tax?.percentage ??
    0
  return toNum(raw, 0)
}

// Computes selling price, discount, tax, and final price for single & bundle items
function resolvePricing(p, productType) {
  const discountPct = Math.max(0, toNum(p.discountPct ?? p.discount_pct ?? p.discount ?? 0))

  let basePrice = toNum(p.price ?? p.sellingPrice ?? p.selling_price ?? p.unitPrice ?? 0)
  if (
    productType === 'bundle' &&
    basePrice === 0 &&
    Array.isArray(p.bundleItems) &&
    p.bundleItems.length > 0
  ) {
    basePrice = p.bundleItems.reduce((sum, item) => {
      const qty = Math.max(1, toNum(item.qty ?? item.quantity ?? 1))
      const itemPrice = toNum(item.price ?? item.unitPrice ?? item.sellingPrice ?? 0)
      return sum + itemPrice * qty
    }, 0)
  }

  let taxPct = extractTaxPct(p)
  let taxAmount = toNum(p.taxAmount ?? p.tax_amount ?? NaN, NaN)

  if (
    productType === 'bundle' &&
    taxPct === 0 &&
    Number.isNaN(taxAmount) &&
    Array.isArray(p.bundleItems) &&
    p.bundleItems.length > 0
  ) {
    const weighted = p.bundleItems.reduce(
      (acc, item) => {
        const qty = Math.max(1, toNum(item.qty ?? item.quantity ?? 1))
        const itemPrice = toNum(item.price ?? item.unitPrice ?? item.sellingPrice ?? 0) * qty
        const itemTaxPct = extractTaxPct(item)
        return {
          totalPrice: acc.totalPrice + itemPrice,
          weightedTax: acc.weightedTax + itemPrice * itemTaxPct,
        }
      },
      { totalPrice: 0, weightedTax: 0 },
    )
    if (weighted.totalPrice > 0) {
      taxPct = Number((weighted.weightedTax / weighted.totalPrice).toFixed(2))
    }
  }

  const fallback = unitBreakdown?.({
    ...p,
    qty: p.qty ?? 1,
    price: basePrice,
    unitPrice: basePrice,
    discountPct,
    taxPct,
  })

  const discountedSubtotal = basePrice * (1 - discountPct / 100)

  if (Number.isNaN(taxAmount)) {
    if (fallback && Number.isFinite(Number(fallback.taxAmount))) {
      taxAmount = Number(fallback.taxAmount)
      if (taxPct === 0 && Number.isFinite(Number(fallback.taxPct))) {
        taxPct = Number(fallback.taxPct)
      }
    } else {
      taxAmount = discountedSubtotal * (taxPct / 100)
    }
  }

  const finalPrice =
    fallback && Number.isFinite(Number(fallback.final))
      ? Number(fallback.final)
      : discountedSubtotal + taxAmount

  return {
    price: basePrice,
    discountPct,
    taxPct,
    taxAmount,
    final: finalPrice,
  }
}

// Shows the image, or a "No image" icon when missing or when loading fails
function ProductThumb({ src, alt }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)

  if (!src || failed) {
    return (
      <span
        role="img"
        aria-label={t('pos.noImage', { defaultValue: 'No image' })}
        title={t('pos.noImage', { defaultValue: 'No image' })}
        className="flex size-full items-center justify-center text-muted-foreground"
      >
        <ImageOff className="size-4" strokeWidth={1.5} />
      </span>
    )
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className="h-full w-full object-contain"
    />
  )
}

export default function ItemTable({
  products,
  onOpen,
  onView,
  onViewSingle,
  onViewBundle,
}) {
  const { t } = useTranslation()
  const dash = t('shared.emDash', { defaultValue: '—' })

  if (!products.length) {
    return <EmptyState message={t('itemsRate.emptyFiltered')} />
  }

  return (
    <div className="w-full min-w-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('itemsRate.colNameImage')}</TableHead>
            <TableHead>{t('itemsRate.colCategory')}</TableHead>
            <TableHead>{t('itemsRate.colSellingPrice')}</TableHead>
            <TableHead>{t('itemsRate.colTax')}</TableHead>
            <TableHead>{t('itemsRate.colDiscount')}</TableHead>
            <TableHead>{t('itemsRate.colFinalPrice')}</TableHead>
            <TableHead>{t('itemsRate.colAction')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {products.map((p) => {
            const isVariantParent =
              Boolean(p.isVariantParent) || p.productType === 'variant'
            const productType = isVariantParent
              ? 'variant'
              : p.productType || 'single'
            const isBundle = productType === 'bundle'
            const pricing = isVariantParent ? null : resolvePricing(p, productType)
            const variantCount = isVariantParent ? getVariantCount(p) : 0
            const typeStyles = {
              single: 'bg-muted text-muted-foreground',
              bundle:
                'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
              variant:
                'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
            }

            return (
              <TableRow key={p.id}>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-[9px] leading-tight text-muted-foreground">
                      <ProductThumb
                        key={p.imageUrl || p.id}
                        src={p.imageUrl}
                        alt={p.name}
                      />
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{p.name}</span>
                        <Badge
                          className={`w-fit shrink-0 border-0 ${typeStyles[productType] || typeStyles.single}`}
                        >
                          {t(`itemsRate.productTypes.${productType}`, {
                            defaultValue: t('itemsRate.productTypes.single'),
                          })}
                        </Badge>
                      </div>
                      <span className="font-mono text-xs text-muted-foreground">
                        {p.displayId || t('shared.productIdUnavailable')}
                      </span>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {p.category}
                  {p.subCategory ? ` · ${p.subCategory}` : ''}
                </TableCell>

                {isVariantParent ? (
                  <TableCell colSpan={4}>
                    <div className="inline-flex w-full items-center gap-1.5 rounded-md border border-dashed border-sky-200 bg-sky-50/70 px-3 py-1.5 text-xs text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300">
                      <Layers className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      <span className="font-medium">
                        {variantCount > 0
                          ? t('itemsRate.variantPricingSummaryCount', {
                              count: variantCount,
                              defaultValue: `${variantCount} variants · Rates managed inside`,
                            })
                          : t('itemsRate.variantPricingSummary', {
                              defaultValue:
                                'Pricing, tax & discounts managed per variant',
                            })}
                      </span>
                    </div>
                  </TableCell>
                ) : (
                  <>
                    <TableCell className="whitespace-nowrap">
                      {formatMoneyExact(pricing.price)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap leading-tight">
                      <p className="font-semibold">
                        {formatMoneyExact(pricing.taxAmount)}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {pricing.taxPct > 0
                          ? `${pricing.taxPct}%`
                          : t('itemsRate.taxExempt')}
                      </p>
                    </TableCell>
                    <TableCell>
                      {pricing.discountPct > 0
                        ? `${pricing.discountPct}%`
                        : dash}
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-semibold">
                      {formatMoney(pricing.final)}
                    </TableCell>
                  </>
                )}

                <TableCell>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      className="cursor-pointer"
                      title={
                        isVariantParent
                          ? t('itemsRate.viewVariantsTitle', { name: p.name })
                          : isBundle
                            ? t('itemsRate.viewBundleTitle', {
                                name: p.name,
                                defaultValue: `View bundle components for ${p.name}`,
                              })
                            : t('itemsRate.viewSingleTitle', { name: p.name })
                      }
                      aria-label={
                        isVariantParent
                          ? t('itemsRate.viewVariantsTitle', { name: p.name })
                          : isBundle
                            ? t('itemsRate.viewBundleTitle', {
                                name: p.name,
                                defaultValue: `View bundle components for ${p.name}`,
                              })
                            : t('itemsRate.viewSingleTitle', { name: p.name })
                      }
                      onClick={() => {
                        if (isVariantParent) onView?.(p)
                        else if (isBundle) onViewBundle?.(p)
                        else onViewSingle?.(p)
                      }}
                    >
                      <Eye className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      className="cursor-pointer border-primary text-primary hover:bg-[var(--brand-soft)]"
                      title={
                        isVariantParent
                          ? t('itemsRate.editVariantsTitle', { name: p.name })
                          : t('itemsRate.editTitle', { name: p.name })
                      }
                      aria-label={
                        isVariantParent
                          ? t('itemsRate.editVariantsTitle', { name: p.name })
                          : t('itemsRate.editAria', { name: p.name })
                      }
                      onClick={() =>
                        isVariantParent ? onView?.(p) : onOpen?.(p)
                      }
                    >
                      <Pencil className="size-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
