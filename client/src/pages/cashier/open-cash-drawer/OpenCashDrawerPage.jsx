import { useEffect, useState } from 'react'
import { currencyLabel } from '@/lib/formatCurrency'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/context/AuthContext'
import { CTA_MIN_PENDING_MS, useMinPending } from '@/hooks/useMinPending'
import { PATHS } from '@/router/paths'

const MAX_FLOAT = 5_000_000
const MAX_DECIMALS = 2
// "5,000,000.00" = 12 characters
const MAX_INPUT_LENGTH = 12

// Keeps only digits and one decimal point, caps the value at MAX_FLOAT,
// and formats the integer part with thousands separators.
function sanitizeFloatInput(raw) {
  const hasDot = raw.includes('.')
  const cleaned = raw.replace(/[^\d.]/g, '')

  const [rawInt = '', ...rest] = cleaned.split('.')
  const rawDec = rest.join('').slice(0, MAX_DECIMALS)

  // remove leading zeros ("007" -> "7"), keep a single "0"
  let intPart = rawInt.replace(/^0+(?=\d)/, '')
  // a value like ".5" becomes "0.5"
  if (!intPart && hasDot) intPart = '0'

  const numeric = Number(`${intPart || '0'}.${rawDec || '0'}`)
  if (numeric > MAX_FLOAT) {
    return { value: MAX_FLOAT.toLocaleString('en-US'), exceeded: true }
  }

  const formattedInt = intPart ? Number(intPart).toLocaleString('en-US') : ''
  return {
    value: hasDot ? `${formattedInt}.${rawDec}` : formattedInt,
    exceeded: false,
  }
}

function parseFloatValue(value) {
  return Number(String(value).replace(/,/g, ''))
}

export default function OpenCashDrawerPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { openCashDrawer, syncOk, cashDrawerOpen, cashierFunnelNeedsSync } = useAuth()
  const [floatAmount, setFloatAmount] = useState('5,000')
  const [error, setError] = useState('')
  const { pending: busy, run } = useMinPending(CTA_MIN_PENDING_MS)

  useEffect(() => {
    if (!syncOk) navigate(PATHS.sync, { replace: true })
  }, [syncOk, navigate])

  useEffect(() => {
    if (cashDrawerOpen) navigate(PATHS.pos, { replace: true })
  }, [cashDrawerOpen, navigate])

  const maxMessage = t('openCashDrawer.floatTooLarge', {
    max: MAX_FLOAT.toLocaleString('en-US'),
    defaultValue: 'Opening cash float cannot exceed {{max}}.',
  })

  const handleFloatChange = (e) => {
    const { value, exceeded } = sanitizeFloatInput(e.target.value)
    setFloatAmount(value)
    // show the message whenever the user tries to go above the maximum,
    // and clear it as soon as the input is valid again
    setError(exceeded ? maxMessage : '')
  }

  const handleFloatBlur = () => {
    // "1,200." -> "1,200"
    setFloatAmount((prev) => (prev.endsWith('.') ? prev.slice(0, -1) : prev))
  }

  const handleConfirm = async () => {
    setError('')

    const amount = parseFloatValue(floatAmount)
    if (!floatAmount.trim() || Number.isNaN(amount)) {
      setError(t('openCashDrawer.floatRequired', 'Please enter a valid opening cash float.'))
      return
    }
    if (amount > MAX_FLOAT) {
      setError(maxMessage)
      return
    }

    const result = await run(async () => openCashDrawer(floatAmount))
    if (!result?.success) {
      setError(result?.error || t('openCashDrawer.failedOpen'))
      return
    }
    navigate(PATHS.pos, { replace: true })
  }

  const handleBack = () => {
    navigate(PATHS.sync)
  }

  const stepEyebrow = cashierFunnelNeedsSync
    ? t('openCashDrawer.stepEyebrowWithSync')
    : t('openCashDrawer.stepEyebrowSolo')

  return (
    <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-4 py-10 sm:items-center">
      <Card className="w-full max-w-lg min-w-0 overflow-hidden rounded-2xl border-border bg-card py-0 shadow-[var(--app-shadow)]">
        <CardContent className="min-w-0 space-y-6 p-8 sm:p-10">
          <p className="text-xs font-semibold tracking-wide text-primary uppercase">
            {stepEyebrow}
          </p>

          <div>
            <h1 className="text-2xl font-bold text-foreground sm:text-[1.75rem]">
              {t('openCashDrawer.title')}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {t('openCashDrawer.subtitle')}
            </p>
          </div>

          <div className="min-w-0 space-y-2">
            <Label htmlFor="opening-float" className="font-semibold">
              {t('openCashDrawer.floatLabel', { currency: currencyLabel() })}
            </Label>
            <Input
              id="opening-float"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              maxLength={MAX_INPUT_LENGTH}
              value={floatAmount}
              onChange={handleFloatChange}
              onBlur={handleFloatBlur}
              className="h-11 w-full min-w-0 truncate tabular-nums"
              placeholder={t('openCashDrawer.floatPlaceholder')}
              aria-invalid={error ? true : undefined}
            />
          </div>

          {error ? (
            <p className="text-sm break-words text-destructive">{error}</p>
          ) : null}

          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              type="button"
              onClick={handleConfirm}
              disabled={busy}
              className="h-11 flex-1 cursor-pointer bg-gradient-to-r from-primary to-[var(--brand-deep)] text-primary-foreground hover:opacity-95"
            >
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('openCashDrawer.opening')}
                </>
              ) : (
                t('openCashDrawer.confirmOpen')
              )}
            </Button>

            {cashierFunnelNeedsSync ? (
              <Button
                type="button"
                variant="outline"
                onClick={handleBack}
                disabled={busy}
                className="h-11 flex-1 cursor-pointer border-border text-primary hover:bg-[var(--brand-soft)]"
              >
                {t('openCashDrawer.backToSync')}
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}