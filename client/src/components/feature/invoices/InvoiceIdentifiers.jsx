import { useTranslation } from 'react-i18next'
import { normalizeInvoiceUid } from '@/lib/mapInvoice'
import { cn } from '@/lib/utils'

export function InvoiceIdentifiers({ invoice, className, primaryClassName, showInvoiceLabel = true, heading = false }) {
  const { t } = useTranslation()
  const uid = invoice?.invoiceUid
  const saleNumber = invoice?.saleNumber
  const Primary = heading ? 'h2' : 'strong'
  if (!uid && !saleNumber) return null
  return (
    <div className={cn('min-w-0 max-w-full', className)}>
      {uid ? (
        <Primary className={cn('block truncate font-semibold', primaryClassName)} title={uid}>
          {showInvoiceLabel && <span className="me-1 text-xs font-normal">{t('invoices.colInvoiceId')}</span>}
          <bdi dir="ltr">{uid}</bdi>
        </Primary>
      ) : null}
      {saleNumber || uid ? (
        <span className="block truncate text-xs text-muted-foreground" title={saleNumber ?? undefined}>
          {saleNumber ? <>{t('invoices.saleId')} <bdi>{saleNumber}</bdi></> : t('invoices.pendingSaleId')}
        </span>
      ) : null}
    </div>
  )
}

const CODE_39 = {
  0: 0x034, 1: 0x121, 2: 0x061, 3: 0x160, 4: 0x031,
  5: 0x130, 6: 0x070, 7: 0x025, 8: 0x124, 9: 0x064,
  A: 0x109, B: 0x049, C: 0x148, D: 0x019, E: 0x118, F: 0x058,
  G: 0x00d, H: 0x10c, I: 0x04c, J: 0x01c, K: 0x103, L: 0x043,
  M: 0x142, N: 0x013, O: 0x112, P: 0x052, Q: 0x007, R: 0x106,
  S: 0x046, T: 0x016, U: 0x181, V: 0x0c1, W: 0x1c0, X: 0x091,
  Y: 0x190, Z: 0x0d0, '*': 0x094,
}

export function InvoiceBarcode({ invoiceUid }) {
  const { t } = useTranslation()
  const uid = normalizeInvoiceUid(invoiceUid)
  if (!uid) return null

  const quietZone = 10
  const bars = []
  let x = quietZone
  for (const character of `*${uid}*`) {
    const pattern = CODE_39[character]
    for (let element = 0; element < 9; element += 1) {
      const width = (pattern & (1 << (8 - element))) === 0 ? 1 : 2
      if (element % 2 === 0) bars.push({ x, width })
      x += width
    }
    x += 1
  }
  return (
    <svg
      className="mx-auto block h-10 w-full max-w-[244px] bg-white"
      viewBox={`0 0 ${x - 1 + quietZone} 40`}
      role="img"
      aria-label={`${t('invoices.colInvoiceId')} ${uid}`}
      shapeRendering="crispEdges"
    >
      {bars.map((bar) => (
        <rect key={bar.x} x={bar.x} width={bar.width} height="40" fill="black" />
      ))}
    </svg>
  )
}
