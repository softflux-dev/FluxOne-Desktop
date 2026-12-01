import { useState } from 'react'
import { ImageOff, Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatMoney, formatMoneyExact } from '@/lib/formatCurrency'
import { unitBreakdown } from '@/lib/cartMath'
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

export default function ItemTable({ products, onOpen }) {
  const { t } = useTranslation()

  if (!products.length) {
    return <EmptyState message={t('itemsRate.emptyFiltered')} />
  }

  return (
    <div className="w-full min-w-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('itemsRate.colItemCode')}</TableHead>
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
            const b = unitBreakdown(p)
            return (
              <TableRow key={p.id}>
                <TableCell>
                  <strong>{p.sku}</strong>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-[9px] leading-tight text-muted-foreground">
                      <ProductThumb key={p.imageUrl || p.id} src={p.imageUrl} alt={p.name} />
                    </span>
                    <div className="flex flex-col">
                      <span className="font-medium">{p.name}</span>
                      {p.variantLabel && (
                        <span className="text-[10px] text-neutral-500">
                          {p.variantLabel}
                        </span>
                      )}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {p.category}
                  {p.subCategory ? ` · ${p.subCategory}` : ''}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatMoneyExact(p.price)}
                </TableCell>
                <TableCell className="whitespace-nowrap leading-tight">
                  <p className="font-semibold">{formatMoneyExact(b.taxAmount)}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {b.taxPct > 0 ? `${b.taxPct}%` : t('itemsRate.taxExempt')}
                  </p>
                </TableCell>
                <TableCell>
                  {p.discountPct ? `${p.discountPct}%` : t('shared.emDash')}
                </TableCell>
                <TableCell className="whitespace-nowrap font-semibold">
                  {formatMoney(b.final)}
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="outline"
                    className="cursor-pointer border-primary text-primary hover:bg-[var(--brand-soft)]"
                    title={t('itemsRate.editTitle', { name: p.name })}
                    aria-label={t('itemsRate.editAria', { name: p.name })}
                    onClick={() => onOpen(p)}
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
  )
}