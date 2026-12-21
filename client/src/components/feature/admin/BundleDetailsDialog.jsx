import { useTranslation } from 'react-i18next'
import { formatMoneyExact } from '@/lib/formatCurrency'
import { getBundleItemDetails } from '@/lib/bundleItems'
import BundleProductThumbnail from '@/components/shared/BundleProductThumbnail'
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

export default function BundleDetailsDialog({ bundle, open, onClose }) {
  const { t } = useTranslation()
  const items = Array.isArray(bundle?.bundleItems) ? bundle.bundleItems : []

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto p-0 sm:max-w-3xl">
        <DialogHeader className="border-b bg-muted/30 px-6 py-5">
          <DialogTitle>
            {t('itemsRate.bundleDetailsTitle', {
              name: bundle?.name || '',
              defaultValue: `Bundle — ${bundle?.name || ''}`,
            })}
          </DialogTitle>
          <DialogDescription>
            {t('itemsRate.bundleDetailsDescription', {
              defaultValue: 'Bundle components are view-only.',
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-4">
          {items.length === 0 ? (
            <div className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
              {t('itemsRate.bundleNoItems', {
                defaultValue: 'No bundle components are available.',
              })}
            </div>
          ) : (
            <div className="w-full overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-4">
                      {t('itemsRate.colName', { defaultValue: 'Name' })}
                    </TableHead>
                    <TableHead>{t('itemsRate.colSku', { defaultValue: 'Product ID' })}</TableHead>
                    <TableHead className="text-right">
                      {t('itemsRate.bundleQty', { defaultValue: 'Qty' })}
                    </TableHead>
                    <TableHead className="pr-4 text-right">
                      {t('itemsRate.colSellingPrice', { defaultValue: 'Unit Price' })}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item, index) => {
                    const details = getBundleItemDetails(item)
                    return (
                      <TableRow key={`${item?.id ?? item?.productId ?? 'component'}-${index}`}>
                        <TableCell className="pl-4">
                          <div className="flex items-center gap-2">
                            <BundleProductThumbnail
                              key={`${details.imageUrl || ''}-${index}`}
                              src={details.imageUrl}
                              alt={details.name ||
                                t('itemsRate.bundleUnknownProduct', {
                                  defaultValue: 'Unknown Product',
                                })}
                            />
                            <span className="font-medium">
                              {details.name ||
                                t('itemsRate.bundleUnknownProduct', {
                                  defaultValue: 'Unknown Product',
                                })}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {details.displayId || t('shared.productIdUnavailable')}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {details.quantity}
                        </TableCell>
                        <TableCell className="pr-4 text-right font-mono text-xs tabular-nums">
                          {formatMoneyExact(details.unitPrice)}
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
