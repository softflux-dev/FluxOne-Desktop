import { useEffect, useMemo, useRef, useState } from 'react'
import { currencyLabel } from '@/lib/formatCurrency'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { PasswordInput } from '@/components/shared/PasswordInput'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/context/AuthContext'
import { useCashDrawer } from '@/hooks/useCashDrawer'
import { CTA_MIN_PENDING_MS, useMinPending } from '@/hooks/useMinPending'
import { formatMoney, formatMoneyInput } from '@/lib/formatCurrency'
import { VARIANCE_PIN_THRESHOLD } from '@/lib/constants'
import { PATHS } from '@/router/paths'

// Counted cash includes the opening float (max 5,000,000) plus the day's sales,
// so its cap is higher than the opening float cap. Change here if needed.
const MAX_COUNTED_CASH = 50_000_000
const MAX_DECIMALS = 2
const MAX_REMARKS_LENGTH = 200
const MAX_PASSWORD_LENGTH = 128

const formatNumber = (n) =>
  Number(n).toLocaleString('en-US', { maximumFractionDigits: MAX_DECIMALS })

// Keeps only digits and one decimal point (max 2 decimals), removes leading zeros,
// adds thousands separators, and clamps to `max`.
// Returns { value, exceeded } so the caller can show a message.
function sanitizeAmountInput(raw, max) {
  const hasDot = raw.includes('.')
  const cleaned = raw.replace(/[^\d.]/g, '')

  const [rawInt = '', ...rest] = cleaned.split('.')
  const rawDec = rest.join('').slice(0, MAX_DECIMALS)

  let intPart = rawInt.replace(/^0+(?=\d)/, '')
  if (!intPart && hasDot) intPart = '0'

  const numeric = Number(`${intPart || '0'}.${rawDec || '0'}`)
  if (numeric > max) {
    return { value: formatNumber(max), exceeded: true }
  }

  const formattedInt = intPart ? Number(intPart).toLocaleString('en-US') : ''
  return {
    value: hasDot ? `${formattedInt}.${rawDec}` : formattedInt,
    exceeded: false,
  }
}

function parseAmount(value) {
  return Number(String(value).replace(/,/g, ''))
}

export default function CloseCashDrawerPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { logout, closeCashDrawer, cashDrawerOpen, sessionId } = useAuth()
  const { expected, isExpectedLoading, isClosing } = useCashDrawer()

  const [countedCash, setCountedCash] = useState('')
  const [remarks, setRemarks] = useState('')
  const [managerPassword, setManagerPassword] = useState('')
  const [error, setError] = useState('')
  const { pending: busy, run } = useMinPending(CTA_MIN_PENDING_MS)
  const closingToLoginRef = useRef(false)

  useEffect(() => {
    if (!cashDrawerOpen && !busy && !closingToLoginRef.current) {
      navigate(PATHS.openCashDrawer, { replace: true })
    }
  }, [cashDrawerOpen, busy, navigate])

  const expectedCash = Number(expected?.expectedCash) || 0
  // never block "Exact amount" if the expected cash is above the normal cap
  const maxCounted = Math.max(MAX_COUNTED_CASH, Math.ceil(expectedCash))
  const counted = countedCash === '' ? null : parseAmount(countedCash)

  const countedTooLargeMessage = t('closeCashDrawer.countedTooLarge', {
    max: formatNumber(maxCounted),
    defaultValue: 'Counted cash cannot exceed {{max}}.',
  })
  const remarksTooLongMessage = t('closeCashDrawer.remarksTooLong', {
    max: MAX_REMARKS_LENGTH,
    defaultValue: 'Remarks cannot exceed {{max}} characters.',
  })

  const isNoDrawerError = (message) =>
    message === t('closeCashDrawer.noDrawerOpen') ||
    String(message).toLowerCase().includes('no cash drawer is open')

  // Clears a validation message when the user edits a field, but keeps the
  // "no drawer open" state (it has its own sign-out / open-drawer buttons).
  const clearError = () => setError((prev) => (isNoDrawerError(prev) ? prev : ''))

  const handleCountedChange = (e) => {
    const { value, exceeded } = sanitizeAmountInput(e.target.value, maxCounted)
    setCountedCash(value)
    if (exceeded) {
      setError(countedTooLargeMessage)
    } else {
      clearError()
    }
  }

  const handleCountedBlur = () => {
    // "1,200." -> "1,200"
    setCountedCash((prev) => (prev.endsWith('.') ? prev.slice(0, -1) : prev))
  }

  const handleRemarksChange = (e) => {
    // block spaces at the start
    const value = e.target.value.replace(/^\s+/, '')
    if (value.length > MAX_REMARKS_LENGTH) {
      setRemarks(value.slice(0, MAX_REMARKS_LENGTH))
      setError(remarksTooLongMessage)
      return
    }
    setRemarks(value)
    clearError()
  }

  const handleManagerPasswordChange = (e) => {
    // password is never trimmed or altered, only length-limited
    setManagerPassword(e.target.value.slice(0, MAX_PASSWORD_LENGTH))
    clearError()
  }

  const fillExact = () => {
    // Whole rupees — same Exact pattern as CashPay (no float strings)
    setCountedCash(sanitizeAmountInput(formatMoneyInput(expectedCash), maxCounted).value)
    clearError()
  }

  const variance = useMemo(() => {
    if (counted === null || Number.isNaN(counted)) return null
    return Number((counted - expectedCash).toFixed(2))
  }, [counted, expectedCash])

  const needsRemarks = variance !== null && variance !== 0
  const needsManagerPassword =
    variance !== null && Math.abs(variance) > VARIANCE_PIN_THRESHOLD

  const handleConfirm = async () => {
    if (busy || isClosing) return
    setError('')

    // Never close against an unknown expected amount (it would be treated as 0)
    if (!expected) {
      setError(
        t(
          'closeCashDrawer.expectedUnavailable',
          'Expected cash could not be loaded. Please try again.',
        ),
      )
      return
    }
    if (counted === null || Number.isNaN(counted) || counted < 0) {
      setError(t('closeCashDrawer.invalidCounted'))
      return
    }
    if (counted > maxCounted) {
      setError(countedTooLargeMessage)
      return
    }
    if (needsRemarks && !String(remarks).trim()) {
      setError(t('closeCashDrawer.remarksWhenVariance'))
      return
    }
    if (String(remarks).length > MAX_REMARKS_LENGTH) {
      setError(remarksTooLongMessage)
      return
    }
    if (needsManagerPassword && !managerPassword.trim()) {
      setError(
        t('closeCashDrawer.managerPasswordWhenVariance', {
          threshold: VARIANCE_PIN_THRESHOLD,
        }),
      )
      return
    }

    const outcome = await run(async () => {
      const result = await closeCashDrawer({
        countedCash: counted,
        remarks: String(remarks).trim() || undefined,
        // sent exactly as typed (passwords are not trimmed)
        managerPassword: needsManagerPassword ? managerPassword : undefined,
      })
      if (!result.success) {
        return {
          ok: false,
          code: result.code,
          error: result.error || t('closeCashDrawer.failedClose'),
        }
      }
      const out = await logout()
      return {
        ok: true,
        logoutOk: out.success,
        logoutError: out.error,
      }
    })

    if (!outcome?.ok) {
      const noDrawer =
        outcome?.code === 'CASH_DRAWER_CLOSED' ||
        String(outcome?.error || '').toLowerCase().includes('no open cash drawer')
      if (noDrawer) {
        setError(t('closeCashDrawer.noDrawerOpen'))
        return
      }
      setError(
        outcome?.code === 'CARTS_NOT_EMPTY'
          ? t('closeCashDrawer.cartsNotEmpty')
          : outcome?.error || t('closeCashDrawer.failedClose'),
      )
      return
    }

    closingToLoginRef.current = true
    toast.success(t('closeCashDrawer.toastClosed'))
    if (!outcome.logoutOk) {
      toast.error(outcome.logoutError || t('closeCashDrawer.logoutFailedAfterClose'))
    }
    navigate(PATHS.login, { replace: true })
  }

  const handleCancel = () => {
    navigate(cashDrawerOpen ? PATHS.pos : PATHS.openCashDrawer)
  }

  const handleSignOutAnyway = async () => {
    closingToLoginRef.current = true
    const result = await logout()
    if (!result.success) {
      closingToLoginRef.current = false
      toast.error(result.error || t('closeCashDrawer.logoutFailed'))
      return
    }
    navigate(PATHS.login, { replace: true })
  }

  const noDrawerOpen = isNoDrawerError(error)

  if (!cashDrawerOpen && !busy && !closingToLoginRef.current) return null

  return (
    <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-4 py-10 sm:items-center">
      <Card className="w-full max-w-lg min-w-0 overflow-hidden rounded-2xl border-border bg-card py-0 shadow-[var(--app-shadow)]">
        <CardContent className="min-w-0 space-y-6 p-8 sm:p-10">
          <p className="text-xs font-semibold tracking-wide text-primary uppercase">
            {t('closeCashDrawer.eyebrow')}
          </p>

          <div>
            <h1 className="text-2xl font-bold text-foreground sm:text-[1.75rem]">
              {t('closeCashDrawer.title')}
            </h1>
            <p className="mt-2 text-sm break-words text-muted-foreground">
              {t('closeCashDrawer.subtitle')}
              {sessionId ? (
                <>
                  {' '}
                  {t('closeCashDrawer.sessionSuffix', { sessionId })}
                </>
              ) : null}
            </p>
          </div>

          <div className="min-w-0 space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-sm">
            {isExpectedLoading && !expected ? (
              <p className="text-muted-foreground">
                {t('closeCashDrawer.loadingExpected')}
              </p>
            ) : (
              <>
                <BreakdownRow
                  label={t('closeCashDrawer.openingFloat')}
                  value={expected?.openingFloat}
                />
                <BreakdownRow
                  label={t('closeCashDrawer.cashSales')}
                  value={expected?.saleIn}
                />
                <BreakdownRow
                  label={t('closeCashDrawer.cashRefunds')}
                  value={expected?.refundOut}
                />
                <div className="flex items-center justify-between gap-3 border-t border-border pt-2 font-semibold">
                  <span className="shrink-0">{t('closeCashDrawer.expectedInDrawer')}</span>
                  <span className="min-w-0 truncate tabular-nums">
                    {formatMoney(expectedCash)}
                  </span>
                </div>
              </>
            )}
          </div>

          <div className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="counted-cash" className="font-semibold">
                {t('closeCashDrawer.countedCashLabel', { currency: currencyLabel() })}
              </Label>
              {expected ? (
                <button
                  type="button"
                  onClick={fillExact}
                  disabled={busy || isClosing}
                  className="cursor-pointer text-xs font-semibold text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('closeCashDrawer.exactAmount')}
                </button>
              ) : null}
            </div>
            <Input
              id="counted-cash"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={countedCash}
              onChange={handleCountedChange}
              onBlur={handleCountedBlur}
              className="h-11 w-full min-w-0 truncate tabular-nums"
              placeholder={t('closeCashDrawer.countedPlaceholder')}
              aria-invalid={error ? true : undefined}
            />
          </div>

          {variance !== null ? (
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="shrink-0 text-muted-foreground">
                {t('closeCashDrawer.variance')}
              </span>
              <strong
                className={`min-w-0 truncate tabular-nums ${
                  variance === 0
                    ? 'text-foreground'
                    : variance > 0
                      ? 'text-emerald-700'
                      : 'text-destructive'
                }`}
              >
                {formatMoney(variance)}
              </strong>
            </div>
          ) : null}

          {needsRemarks ? (
            <div className="min-w-0 space-y-2">
              <Label htmlFor="variance-remarks" className="font-semibold">
                {t('closeCashDrawer.remarksRequired')}
              </Label>
              <Input
                id="variance-remarks"
                autoComplete="off"
                value={remarks}
                onChange={handleRemarksChange}
                className="h-11 w-full min-w-0"
                placeholder={t('closeCashDrawer.remarksPlaceholder')}
              />
              <p className="text-end text-xs text-muted-foreground tabular-nums">
                {remarks.length}/{MAX_REMARKS_LENGTH}
              </p>
            </div>
          ) : null}

          {needsManagerPassword ? (
            <div className="min-w-0 space-y-2">
              <Label htmlFor="manager-password" className="font-semibold">
                {t('closeCashDrawer.managerPasswordRequired')}
              </Label>
              <PasswordInput
                id="manager-password"
                value={managerPassword}
                onChange={handleManagerPasswordChange}
                className="h-11"
                placeholder={t('closeCashDrawer.managerPasswordPlaceholder')}
                autoComplete="current-password"
              />
              <p className="text-xs text-muted-foreground">
                {t('closeCashDrawer.managerPasswordHint', {
                  threshold: VARIANCE_PIN_THRESHOLD,
                })}
              </p>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm break-words text-destructive">
              {error}
            </p>
          ) : null}

          {noDrawerOpen ? (
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button
                type="button"
                onClick={handleSignOutAnyway}
                className="h-11 flex-1 cursor-pointer bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {t('closeCashDrawer.signOut')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => navigate(PATHS.openCashDrawer)}
                className="h-11 flex-1 cursor-pointer border-border text-primary hover:bg-[var(--brand-soft)]"
              >
                {t('closeCashDrawer.openCashDrawer')}
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button
                type="button"
                onClick={handleConfirm}
                disabled={busy || isClosing || isExpectedLoading}
                className="h-11 flex-1 cursor-pointer bg-gradient-to-r from-primary to-[var(--brand-deep)] text-primary-foreground hover:opacity-95"
              >
                {busy || isClosing ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t('closeCashDrawer.closing')}
                  </>
                ) : (
                  t('closeCashDrawer.confirmClose')
                )}
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={handleCancel}
                disabled={busy || isClosing}
                className="h-11 flex-1 cursor-pointer border-border text-primary hover:bg-[var(--brand-soft)]"
              >
                {cashDrawerOpen
                  ? t('closeCashDrawer.backToPos')
                  : t('closeCashDrawer.openCashDrawer')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function BreakdownRow({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-3 text-muted-foreground">
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 truncate font-medium text-foreground tabular-nums">
        {formatMoney(Number(value) || 0)}
      </span>
    </div>
  )
}