import { useState } from 'react'
import { ImageOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { stockTone } from '@/lib/cartMath'
import { formatMoney } from '@/lib/formatCurrency'
import { cn } from '@/lib/utils'
import { isVariantParent } from '@/lib/variantResolve'
import cartButtonIcon from '@/assets/pos/cart-button.svg'
import { Button } from '@/components/ui/button'

// Pill colors per product kind and per stock tone
const KIND_TONE = {
  single: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  bundle: 'bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  variant: 'bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
}

const STOCK_TONE = {
  in: 'text-[#34ce3a]',
  low: 'text-amber-700 dark:text-amber-400',
  out: 'text-red-700 dark:text-red-400',
}

function resolveKind(p, isParent) {
  if (isParent) return 'variant'
  const type = String(p.productType ?? p.product_type ?? p.type ?? '').toLowerCase()
  const hasBundleItems = Array.isArray(p.bundleItems) && p.bundleItems.length > 0
  if (type === 'bundle' || hasBundleItems) return 'bundle'
  return 'single'
}

export default function ProductCard({ product: p, onSelect, onViewBundle }) {
  const { t } = useTranslation()
  const [imageFailed, setImageFailed] = useState(false)
  const isParent = isVariantParent(p)
  const tone = stockTone(p.stock)
  const outOfStock = !isParent && p.stock <= 0
  const hasImage = Boolean(p.imageUrl) && !imageFailed

  const kind = resolveKind(p, isParent)
  // Same pill, same place, for every product: Single / Bundle / Variants
  const kindLabel =
    kind === 'variant'
      ? t('pos.variantsBadge')
      : kind === 'bundle'
        ? t('pos.bundleBadge', { defaultValue: 'Bundle' })
        : t('pos.singleBadge', { defaultValue: 'Single' })

  const stockLabel =
    tone === 'out'
      ? t('pos.noStock')
      : tone === 'low'
        ? t('pos.lowStock', { stock: p.stock })
        : t('pos.availableStock', { stock: p.stock })

  const availableText = isParent ? t('pos.chooseVariant') : stockLabel

  return (
    <div
      className={cn(
        'flex flex-col rounded-[15px] border-2 border-[#f3f3f3] bg-[rgba(243,243,243,0.6)] px-1.5 pt-2 pb-2 transition-colors sm:px-2',
        'dark:border-border dark:bg-muted/40',
        'hover:border-primary/40',
      )}
    >
      <button
        type="button"
        disabled={outOfStock}
        onClick={() => onSelect(p)}
        className="flex w-full cursor-pointer flex-col border-0 bg-transparent p-0 text-start disabled:cursor-not-allowed disabled:opacity-50"
      >
        {/* Image, or a "No image" placeholder */}
        <div className="aspect-[194/109] w-full overflow-hidden rounded-[10px] bg-muted">
          {hasImage ? (
            <img
              src={p.imageUrl}
              alt={p.name}
              onError={() => setImageFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div
              role="img"
              aria-label={t('pos.noImage', { defaultValue: 'No image' })}
              className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground"
            >
              <ImageOff className="size-8 sm:size-9" strokeWidth={1.5} />
              <span className="text-[11px] font-medium sm:text-xs">
                {t('pos.noImage', { defaultValue: 'No image' })}
              </span>
            </div>
          )}
        </div>

        {/* Name + kind badge (same place for every product) */}
        <div className="mt-1.5 flex w-full items-start justify-between gap-2 pl-1.5 sm:pl-2">
          <strong
            title={p.name}
            className="min-w-0 truncate text-[14px] leading-5 font-extrabold text-foreground sm:text-[15px]"
          >
            {p.name}
          </strong>
          <span
            className={cn(
              'mt-0.5 inline-flex h-5 shrink-0 items-center rounded-md px-2 text-[10px] leading-none font-bold whitespace-nowrap sm:text-[11px]',
              KIND_TONE[kind],
            )}
          >
            {kindLabel}
          </span>
        </div>

        {p.variantLabel ? (
          <span className="truncate pl-1.5 text-[11px] text-muted-foreground sm:pl-2">
            {p.variantLabel}
          </span>
        ) : null}

        {/* Stock status (or variant hint) */}
        <span
          className={cn(
            'mt-0.5 pl-1.5 text-[11px] leading-4 font-medium sm:pl-2 sm:text-xs',
            isParent ? 'text-muted-foreground' : STOCK_TONE[tone],
          )}
        >
          {availableText}
        </span>

        {/* Price + cart affordance (whole card is the click target) */}
        <div className="mt-1.5 flex w-full items-center justify-between gap-2 pr-1 pl-1.5 sm:pr-1.5 sm:pl-2">
          {!isParent ? (
            <span className="truncate text-[13px] leading-5 font-bold text-primary sm:text-sm">
              {formatMoney(p.price)}
            </span>
          ) : (
            <span />
          )}
          <img
            src={cartButtonIcon}
            alt=""
            aria-hidden="true"
            className="h-5 w-auto shrink-0 sm:h-6"
          />
        </div>
      </button>

      {kind === 'bundle' && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2 w-full"
          onClick={() => onViewBundle?.(p)}
        >
          {t('pos.viewBundle', { defaultValue: 'View Bundle' })}
        </Button>
      )}
    </div>
  )
}