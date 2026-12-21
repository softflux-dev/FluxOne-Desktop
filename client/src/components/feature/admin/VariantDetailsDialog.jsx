import { useEffect } from 'react'
import { Layers, Pencil, ImageOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatMoney, formatMoneyExact } from '@/lib/formatCurrency'
import { unitBreakdown } from '@/lib/cartMath'
import { useAppDispatch, useAppSelector } from '@/rtk/hooks'
import {
  fetchAdminProductChildren,
  selectAdminLoadingProductChildren,
  selectAdminProductChildren,
  selectAdminProductChildrenError,
} from '@/rtk/features/admin/adminSlice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

function resolveChildName(child, parent, fallbackLabel) {
  const explicitChildLabel =
    child.variantLabel ||
    child.variant_label ||
    child.variantName ||
    child.variant_name ||
    child.optionName ||
    child.option_name ||
    ''

  const rawName = (child.name || '').trim()
  const parentName = (parent?.name || '').trim()

  // If child.name is actually the parent product name, prefer the variant label instead
  if (rawName && parentName && rawName.toLowerCase() === parentName.toLowerCase()) {
    return explicitChildLabel || fallbackLabel
  }

  return rawName || explicitChildLabel || fallbackLabel
}

function ChildThumb({ child, displayName }) {
  const src = child.imageUrl || child.image_url
  if (!src) {
    return (
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted/60 text-muted-foreground">
        <ImageOff className="size-3.5" strokeWidth={1.5} />
      </span>
    )
  }

  return (
    <img
      src={src}
      alt={displayName}
      className="size-8 shrink-0 rounded-md border bg-muted/40 object-contain"
    />
  )
}

export default function VariantDetailsDialog({
  parent,
  open,
  onClose,
  onEdit,
}) {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const children = useAppSelector(selectAdminProductChildren(parent?.id))
  const isLoading = useAppSelector(
    selectAdminLoadingProductChildren(parent?.id),
  )
  const error = useAppSelector(selectAdminProductChildrenError(parent?.id))

  useEffect(() => {
    if (open && parent?.id) dispatch(fetchAdminProductChildren(parent.id))
  }, [dispatch, open, parent?.id])

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto p-0 sm:max-w-5xl">
        <DialogHeader className="border-b bg-muted/30 px-6 py-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="secondary"
              className="gap-1 bg-sky-100/80 text-sky-900 dark:bg-sky-950 dark:text-sky-200"
            >
              <Layers className="size-3" />
              {t('itemsRate.typeVariant', { defaultValue: 'Variant' })}
            </Badge>
            {parent && (
              <span className="rounded-md border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground">
                {parent.displayId || t('shared.productIdUnavailable')}
              </span>
            )}
            {!isLoading && !error && (
              <span className="text-xs text-muted-foreground">
                ·{' '}
                {t('itemsRate.variantCountLabel', {
                  count: children.length,
                  defaultValue: `${children.length} ${children.length === 1 ? 'variant' : 'variants'}`,
                })}
              </span>
            )}
          </div>

          <DialogTitle className="pt-1 text-lg font-semibold tracking-tight">
            {t('itemsRate.variantDetailsTitle', { name: parent?.name || '' })}
          </DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            {t('itemsRate.variantDetailsDescription')}
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-4">
          {isLoading ? (
            <div className="space-y-2.5 py-2" role="status">
              {[0, 1, 2].map((row) => (
                <div
                  key={row}
                  className="h-12 animate-pulse rounded-lg bg-muted/70"
                />
              ))}
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            >
              {error}
            </div>
          ) : children.length === 0 ? (
            <div className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">
              {t('itemsRate.noVariantChildren')}
            </div>
          ) : (
            <div className="w-full overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-4">{t('itemsRate.colSku')}</TableHead>
                    <TableHead>{t('itemsRate.colName')}</TableHead>
                    <TableHead className="text-right">
                      {t('itemsRate.colSellingPrice')}
                    </TableHead>
                    <TableHead className="text-right">
                      {t('itemsRate.colDiscount')}
                    </TableHead>
                    <TableHead className="text-right">
                      {t('itemsRate.colTax')}
                    </TableHead>
                    <TableHead className="text-right">
                      {t('itemsRate.colFinalPrice')}
                    </TableHead>
                    <TableHead className="pr-4 text-right">
                      {t('itemsRate.colAction', { defaultValue: t('itemsRate.colEdit') })}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {children.map((child) => {
                    const breakdown = unitBreakdown(child)
                    const childDisplayName = resolveChildName(
                      child,
                      parent,
                      t('itemsRate.typeVariant', { defaultValue: 'Variant' }),
                    )
                    const secondaryLabel =
                      child.variantLabel && child.variantLabel !== childDisplayName
                        ? child.variantLabel
                        : null

                    return (
                      <TableRow
                        key={child.id}
                        className="transition-colors hover:bg-muted/35"
                      >
                        <TableCell className="pl-4 font-mono text-xs font-semibold whitespace-nowrap">
                          {child.displayId || t('shared.productIdUnavailable')}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <ChildThumb child={child} displayName={childDisplayName} />
                            <div className="flex flex-col">
                              <span className="font-medium leading-snug">
                                {childDisplayName}
                              </span>
                              {secondaryLabel && (
                                <span className="text-xs text-muted-foreground">
                                  {secondaryLabel}
                                </span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs whitespace-nowrap tabular-nums">
                          {formatMoneyExact(child.price)}
                        </TableCell>
                        <TableCell className="text-right text-xs whitespace-nowrap tabular-nums">
                          {child.discountPct ? (
                            <span className="inline-flex rounded-md bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              {child.discountPct}%
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              {t('shared.emDash')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right text-xs whitespace-nowrap tabular-nums">
                          {breakdown.taxPct > 0 ? (
                            <span className="font-medium">{breakdown.taxPct}%</span>
                          ) : (
                            <span className="text-muted-foreground">
                              {t('itemsRate.taxExempt')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs font-semibold whitespace-nowrap tabular-nums">
                          {formatMoney(breakdown.final)}
                        </TableCell>
                        <TableCell className="pr-4 text-right">
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            className="cursor-pointer border-primary text-primary hover:bg-[var(--brand-soft)]"
                            title={t('itemsRate.editTitle', { name: childDisplayName })}
                            aria-label={t('itemsRate.editAria', {
                              name: childDisplayName,
                              defaultValue: t('itemsRate.editTitle', {
                                name: childDisplayName,
                              }),
                            })}
                            onClick={() => onEdit(child)}
                          >
                            <Pencil className="size-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}