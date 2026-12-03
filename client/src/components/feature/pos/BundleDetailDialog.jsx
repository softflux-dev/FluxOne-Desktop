import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney } from '@/lib/formatCurrency'
import { getBundleItemDetails } from '@/lib/bundleItems'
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

export default function BundleDetailDialog({ open, onOpenChange, bundle }) {
  const { t } = useTranslation()
  const items = Array.isArray(bundle?.bundleItems) ? bundle.bundleItems : []

  useEffect(() => {
    if (import.meta.env.DEV && open) {
      console.log('[BundleDetailDialog] raw bundleItems:', bundle?.bundleItems)
    }
  }, [open, bundle?.id, bundle?.bundleItems])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {t('pos.bundleDetailsTitle', {
              name: bundle?.name || '',
              defaultValue: `Bundle — ${bundle?.name || ''}`,
            })}
          </DialogTitle>
          <DialogDescription>
            {t('pos.bundleDetailsDescription', {
              defaultValue: 'Components included in this bundle.',
            })}
          </DialogDescription>
        </DialogHeader>

        {items.length === 0 ? (
          <div className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
            {t('pos.bundleNoItems', {
              defaultValue: 'No bundle components are available.',
            })}
          </div>
        ) : (
          <div className="w-full overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('pos.bundleColumnName', { defaultValue: 'Name' })}</TableHead>
                  <TableHead>{t('pos.bundleColumnSku', { defaultValue: 'SKU' })}</TableHead>
                  <TableHead className="text-right">
                    {t('pos.bundleColumnQty', { defaultValue: 'Qty' })}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('pos.bundleColumnUnitPrice', { defaultValue: 'Unit Price' })}
                  </TableHead>
                  <TableHead className="text-right">
                    {t('pos.bundleColumnLineTotal', { defaultValue: 'Line Total' })}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item, index) => {
                  const details = getBundleItemDetails(item)
                  return (
                    <TableRow key={`${item?.id ?? item?.productId ?? 'component'}-${index}`}>
                      <TableCell className="font-medium">
                        {details.name ||
                          t('pos.bundleUnknownProduct', {
                            defaultValue: 'Unknown Product',
                          })}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {details.sku || t('shared.emDash', { defaultValue: '—' })}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {details.quantity}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMoney(details.unitPrice)}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {formatMoney(details.unitPrice * details.quantity)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
