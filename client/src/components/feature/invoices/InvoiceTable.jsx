import { useNavigate } from 'react-router-dom'
import { format } from 'date-fns'
import { useTranslation } from 'react-i18next'
import { formatRecordedMoney, formatMoneyExact } from '@/lib/formatCurrency'
import { getInvoiceActions } from '@/lib/invoiceActions'
import { normalizeInvoiceUid } from '@/lib/mapInvoice'
import { PATHS } from '@/router/paths'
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
import { TypePill, PaymentStatusPill } from '@/components/feature/invoices/InvoiceStatusPills'
import { InvoiceIdentifiers } from '@/components/feature/invoices/InvoiceIdentifiers'

const STICKY_ACTIONS =
  'sticky end-0 z-10  dark:shadow-[-6px_0_8px_-6px_rgba(0,0,0,0.45)]'

// Convert Date / ISO string / timestamp to milliseconds (invalid -> 0)
const toTime = (value) => {
  if (!value) return 0
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Invoice list table — spacious rows matching figma Inovices1 / Inovices2.
 * Rows are sorted latest first (date + time down to the second/millisecond).
 */
export default function InvoiceTable({
  invoices,
  candidatesOnly = false,
  emptyMessage,
  onReprint,
  onReturn,
  onExchange,
  onPrevExchange,
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const empty = emptyMessage || t('invoices.emptyFiltersFallback')

  if (!invoices?.length) {
    return <EmptyState message={empty} />
  }

  return (
    <div className="w-full min-w-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="h-11 px-3">{t('invoices.colInvoiceId')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colDateTime')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colItems')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colSubTotal')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colDiscount')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colTax')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colNetRevenue')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colType')}</TableHead>
            <TableHead className="h-11 px-3">{t('invoices.colPaymentStatus')}</TableHead>
            <TableHead className={`h-11 px-3 ${STICKY_ACTIONS}`}>
              {t('invoices.colActions')}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {invoices.map((inv) => {
            const type = inv.type || 'Sale'
            const pay = inv.paymentStatus || 'Paid'
            const created = new Date(toTime(inv.createdAt))
            const uid = normalizeInvoiceUid(inv.invoiceUid)
            // List rows may omit items — assume returnable unless type is Return
            const actions = getInvoiceActions(inv, { assumeReturnable: true })
            return (
              <TableRow
                key={inv.originalInvoiceId ?? inv.invoiceUid}
                className="hover:bg-[var(--brand-soft)]/40"
              >
                <TableCell className="px-3 py-3.5">
                  <InvoiceIdentifiers invoice={inv} className="max-w-44" showInvoiceLabel={false} />
                </TableCell>
                <TableCell className="px-3 py-3.5 whitespace-normal">
                  <span className="block leading-snug">
                    {format(created, 'd MMM yyyy,')}
                  </span>
                  <span className="block text-muted-foreground leading-snug">
                    {format(created, 'h:mm:ss a')}
                  </span>
                </TableCell>
                <TableCell className="max-w-[220px] px-3 py-3.5 whitespace-normal">
                  <span className="line-clamp-2 leading-snug">
                    {typeof inv.items === 'string'
                      ? inv.items || inv.itemsSummary || t('shared.emDash')
                      : (inv.items || [])
                          .filter((i) => !i.returned)
                          .map((i) => i.name)
                          .join(', ') ||
                        inv.itemsSummary ||
                        t('shared.emDash')}
                  </span>
                </TableCell>
                <TableCell className="px-3 py-3.5 whitespace-nowrap">
                  {formatMoneyExact(inv.subtotal || 0)}
                </TableCell>
                <TableCell className="px-3 py-3.5 whitespace-nowrap">
                  {formatMoneyExact(inv.discount || 0)}
                </TableCell>
                <TableCell className="px-3 py-3.5 whitespace-nowrap">
                  {formatMoneyExact(inv.tax || 0)}
                </TableCell>
                <TableCell className="px-3 py-3.5 whitespace-nowrap">
                  <span title={t('invoices.colTotalPrice') + ': ' + formatRecordedMoney(inv.total)}>
                    {formatRecordedMoney(inv.netRevenue)}
                  </span>
                </TableCell>
                <TableCell className="px-3 py-3.5">
                  <TypePill type={type} />
                </TableCell>
                <TableCell className="px-3 py-3.5">
                  <PaymentStatusPill status={pay} />
                </TableCell>
                <TableCell
                  className={`px-3 py-3.5 whitespace-normal ${STICKY_ACTIONS}`}
                >
                  <div className="flex min-w-[160px] flex-wrap gap-1.5">
                    {uid && actions.view ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="cursor-pointer"
                        onClick={() => navigate(PATHS.invoiceDetail(uid))}
                      >
                        {t('invoices.actionView')}
                      </Button>
                    ) : null}
                    {uid && !candidatesOnly && actions.print ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="cursor-pointer"
                        onClick={() => onReprint(inv)}
                      >
                        {t('invoices.actionPrint')}
                      </Button>
                    ) : null}
                    {uid && !candidatesOnly && actions.exchange ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="cursor-pointer"
                        onClick={() => onExchange(inv)}
                      >
                        {t('invoices.actionExchange')}
                      </Button>
                    ) : null}
                    {uid && !candidatesOnly && actions.prevExchange ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="cursor-pointer"
                        onClick={() => onPrevExchange(inv)}
                      >
                        {t('invoices.actionPrevExchange')}
                      </Button>
                    ) : null}
                    {uid && !candidatesOnly && actions.return ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="cursor-pointer"
                        onClick={() => onReturn(inv)}
                      >
                        {t('invoices.actionReturn')}
                      </Button>
                    ) : null}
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
