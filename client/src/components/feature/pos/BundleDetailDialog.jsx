import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Layers, Package, ImageOff } from 'lucide-react'
import { formatMoney } from '@/lib/formatCurrency'
import { getBundleItemDetails } from '@/lib/bundleItems'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// Matches VariantPickerDialog's ImageOrPlaceholder styling
function BundleImageOrPlaceholder({ src, alt, className, iconClassName }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  if (!src || failed) {
    return (
      <div
        role="img"
        aria-label={t('pos.noImage', { defaultValue: 'No image' })}
        title={t('pos.noImage', { defaultValue: 'No image' })}
        className="flex size-full items-center justify-center text-muted-foreground"
      >
        <ImageOff className={iconClassName} strokeWidth={1.5} />
      </div>
    )
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className={className}
    />
  )
}

export default function BundleDetailDialog({ open, onOpenChange, bundle }) {
  const { t } = useTranslation()
  const items = Array.isArray(bundle?.bundleItems) ? bundle.bundleItems : []

  const firstItemImage = items[0] ? getBundleItemDetails(items[0]).imageUrl : ''
  const headerImage = bundle?.imageUrl || bundle?.image || firstItemImage

  useEffect(() => {
    if (import.meta.env.DEV && open) {
      console.log('[BundleDetailDialog] raw bundleItems:', bundle?.bundleItems)
    }
  }, [open, bundle?.id, bundle?.bundleItems])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="md:max-w-lg flex flex-col max-h-[90vh] overflow-hidden p-2 gap-0 rounded-2xl border-border/80 bg-background/95 backdrop-blur-xl shadow-2xl">
        {/* Header — matches VariantPickerDialog */}
        <DialogHeader className="relative p-5 pb-4 border-b border-border/60 shrink-0 bg-gradient-to-b from-muted/40 to-background">
          <div className="flex items-start gap-3.5 pr-6">
            <div className="relative size-12 rounded-xl overflow-hidden border border-border/80 bg-muted shrink-0 shadow-xs">
              <BundleImageOrPlaceholder
                key={headerImage || 'none'}
                src={headerImage}
                alt={bundle?.name || ''}
                className="size-full object-cover"
                iconClassName="size-6"
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <DialogTitle className="text-lg font-bold tracking-tight text-foreground truncate">
                  {t('pos.bundleDetailsTitle', {
                    name: bundle?.name || '',
                    defaultValue: `Bundle — ${bundle?.name || ''}`,
                  })}
                </DialogTitle>

                {items.length > 0 && (
                  <Badge
                    variant="secondary"
                    className="rounded-full px-2 py-0 text-[11px] font-medium bg-primary/10 text-primary border-primary/20"
                  >
                    <Layers className="size-3 mr-1" />
                    {items.length}
                  </Badge>
                )}
              </div>

              <DialogDescription className="mt-1 text-xs text-muted-foreground line-clamp-1">
                {t('pos.bundleDetailsDescription', {
                  defaultValue: 'Components included in this bundle.',
                })}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Scrollable Body — matches VariantPickerDialog */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-5 space-y-2.5">
          {items.length === 0 ? (
            <div className="py-10 text-center space-y-2 rounded-xl border border-dashed border-border/70 bg-muted/20">
              <Package className="size-8 mx-auto text-muted-foreground/40" />
              <p className="text-sm text-muted-foreground">
                {t('pos.bundleNoItems', {
                  defaultValue: 'No bundle components are available.',
                })}
              </p>
            </div>
          ) : (
            items.map((item, index) => {
              const details = getBundleItemDetails(item)
              const lineTotal = details.unitPrice * details.quantity

              return (
                <div
                  key={`${item?.id ?? item?.productId ?? 'component'}-${index}`}
                  className="group relative w-full flex items-center gap-3.5 p-3 rounded-xl border border-border/70 bg-card text-left transition-all duration-200 hover:bg-muted/40 hover:border-border"
                >
                  {/* Thumbnail */}
                  <div className="relative size-13 shrink-0 rounded-lg overflow-hidden bg-muted border border-border/60">
                    <BundleImageOrPlaceholder
                      key={`${details.imageUrl || ''}-${index}`}
                      src={details.imageUrl}
                      alt={
                        details.name ||
                        t('pos.bundleUnknownProduct', {
                          defaultValue: 'Unknown Product',
                        })
                      }
                      className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
                      iconClassName="size-5"
                    />
                  </div>

                  {/* Content: Top row (Name + Line Total), Bottom row (SKU + Qty/Unit Price Pill) */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-sm text-foreground truncate leading-snug">
                        {details.name ||
                          t('pos.bundleUnknownProduct', {
                            defaultValue: 'Unknown Product',
                          })}
                      </p>
                      <span className="font-bold text-sm text-foreground tabular-nums shrink-0">
                        {formatMoney(lineTotal)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 mt-1.5">
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono font-medium bg-muted text-muted-foreground border border-border/50 truncate">
                        {details.sku || t('shared.emDash', { defaultValue: '—' })}
                      </span>

                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border shrink-0 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 tabular-nums">
                        {t('pos.bundleColumnQty', { defaultValue: 'Qty' })}:{' '}
                        {details.quantity}
                        {details.quantity > 1 && (
                          <span className="ml-1 opacity-80">
                            × {formatMoney(details.unitPrice)}
                          </span>
                        )}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}