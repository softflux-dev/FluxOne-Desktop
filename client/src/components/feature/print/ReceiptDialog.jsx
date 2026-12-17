import { useTranslation } from 'react-i18next'
import { usePos } from '@/context/PosContext'
import { useInvoice } from '@/hooks/useInvoiceActions'
import ReceiptSlip from '@/components/feature/print/ReceiptSlip'
import { usePrintSlip } from '@/components/feature/print/usePrintSlip'
import { PRINT_AREA_ID } from '@/components/feature/print/printArea'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export default function ReceiptDialog() {
  const { t } = useTranslation()
  const { receiptInvoice, closeReceipt } = usePos()
  const { invoice: current } = useInvoice(receiptInvoice?.invoiceUid)
  const receipt = current ? { ...receiptInvoice, saleNumber: current.saleNumber } : receiptInvoice
  const { savePdf, savePng } = usePrintSlip()
  const open = Boolean(receiptInvoice)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeReceipt()
      }}
    >
      <DialogContent
        className="flex max-h-[min(90dvh,720px)] flex-col gap-3 overflow-hidden border-border bg-card text-card-foreground sm:max-w-md"
        showCloseButton
      >
        <DialogHeader className="shrink-0 pe-8">
          <DialogTitle className="break-words text-foreground">
            {t('receipt.dialogTitle', { id: receipt?.invoiceUid || '' })}
          </DialogTitle>
        </DialogHeader>

        <div className="receipt-scroll min-h-0 flex-1 overscroll-contain">
          <ReceiptSlip
            invoice={receipt}
            store={receipt?.store}
          />
        </div>

        <DialogFooter className="shrink-0 gap-2 sm:justify-between">
          <div className="flex flex-wrap gap-2">
            {/* PRINT -> PDF */}
            <Button
              type="button"
              variant="outline"
              onClick={() => savePdf(receipt, PRINT_AREA_ID.receipt)}
            >
              Print (PDF)
            </Button>

            {/* DOWNLOAD -> PNG */}
            <Button
              type="button"
              variant="outline"
              onClick={() => savePng(receipt, PRINT_AREA_ID.receipt)}
            >
              Download (PNG)
            </Button>
          </div>

          <Button type="button" onClick={closeReceipt}>
            {t('receipt.newSale')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
