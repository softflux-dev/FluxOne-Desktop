import { useCallback, useEffect } from 'react'
import { useAppDispatch, useAppSelector } from '@/rtk/hooks'
import {
  fetchInvoice,
  fetchInvoiceExchanges,
  printInvoice,
  returnInvoice,
  selectInvoiceById,
  selectInvoiceDetailRequest,
  selectInvoiceExchanging,
  selectInvoiceReturning,
  startExchange,
} from '@/rtk/features/invoices/invoicesSlice'
import { mapInvoicePrint, normalizeInvoiceUid } from '@/lib/mapInvoice'
import { selectInvoiceSyncRevision } from '@/rtk/features/sync/syncSlice'
import { toResultError } from '@/api/result'
import { usePos } from '@/context/PosContext'
import { useAuth } from '@/context/AuthContext'
import i18n from '@/i18n'

export function useInvoice(invoiceId, { skip = false } = {}) {
  const dispatch = useAppDispatch()
  const uid = normalizeInvoiceUid(invoiceId)
  const invoice = useAppSelector(selectInvoiceById(uid))
  const request = useAppSelector(selectInvoiceDetailRequest(uid))
  const syncRevision = useAppSelector(selectInvoiceSyncRevision)

  useEffect(() => {
    if (skip || !uid) return
    dispatch(fetchInvoice(uid))
  }, [skip, uid, syncRevision, dispatch])

  return {
    invoice: invoice || null,
    isLoading: !skip && Boolean(uid && (request?.loading || (!invoice && !request))),
    isError: Boolean(request?.error) && !invoice,
    error: request?.error ? toResultError({ message: request.error }) : null,
    refetch: () =>
      uid ? dispatch(fetchInvoice(uid)) : undefined,
  }
}

/**
 * Invoice detail + return / exchange / reprint / previous exchanges.
 */
export function useInvoiceActions() {
  const dispatch = useAppDispatch()
  const { user } = useAuth()
  const { setReceiptFromCheckout, setReturnSlip, selectSaleTab } = usePos()
  const returning = useAppSelector(selectInvoiceReturning)
  const exchanging = useAppSelector(selectInvoiceExchanging)

  const loadInvoice = useCallback(
    async (invoiceId) => {
      if (!invoiceId) {
        return { success: false, error: i18n.t('invoices.invoiceIdRequired') }
      }
      try {
        const data = await dispatch(fetchInvoice(invoiceId)).unwrap()
        if (!data?.invoice) {
          return { success: false, error: i18n.t('invoices.detailNotFound') }
        }
        return { success: true, data: data.invoice }
      } catch (err) {
        return toResultError(err)
      }
    },
    [dispatch],
  )

  const reprint = useCallback(
    async (invoiceId) => {
      if (!invoiceId) {
        return { success: false, error: i18n.t('invoices.invoiceIdRequired') }
      }
      try {
        const data = await dispatch(printInvoice(invoiceId)).unwrap()
        const base =
          data?.receipt ||
          mapInvoicePrint(data?.raw || data, {
            cashierName: user?.name,
            cashierId: user?.employeeId || user?.userId,
          })
        const receipt = {
          ...base,
          cashier: user?.name || base.cashier || i18n.t('receipt.cashierFallback'),
          cashierId:
            user?.employeeId || user?.id || user?.userId || base.cashierId || '',
          store: base.store ? { ...base.store } : null,
        }
        setReceiptFromCheckout?.(receipt)
        return { success: true, data: receipt }
      } catch (err) {
        return toResultError(err)
      }
    },
    [dispatch, user, setReceiptFromCheckout],
  )

  const processReturn = useCallback(
    async (invoiceId, itemIds) => {
      const ids = [...new Set((itemIds || []).filter(Boolean))]
      if (!invoiceId) {
        return { success: false, error: i18n.t('invoices.invoiceIdRequired') }
      }
      if (!ids.length) {
        return { success: false, error: i18n.t('invoices.selectAtLeastOneItem') }
      }
      try {
        const data = await dispatch(
          returnInvoice({ invoiceId, itemIds: ids }),
        ).unwrap()
        if (data?.slip) setReturnSlip?.(data.slip)
        return {
          success: true,
          data: data?.slip,
          refundAmount: data?.refundAmount,
        }
      } catch (err) {
        return toResultError(err)
      }
    },
    [dispatch, setReturnSlip],
  )

  const startExchangeAction = useCallback(
    async (invoiceId, itemIds) => {
      const ids = [...new Set((itemIds || []).filter(Boolean))]
      if (!invoiceId) {
        return { success: false, error: i18n.t('invoices.invoiceIdRequired') }
      }
      if (!ids.length) {
        return {
          success: false,
          error: i18n.t('invoices.selectAtLeastOneToExchange'),
        }
      }
      try {
        const data = await dispatch(
          startExchange({ invoiceId, itemIds: ids }),
        ).unwrap()
        if (data?.tab?.id) selectSaleTab(data.tab.id)
        return { success: true, data }
      } catch (err) {
        return toResultError(err)
      }
    },
    [dispatch, selectSaleTab],
  )

  const loadExchanges = useCallback(
    async (invoiceId) => {
      if (!invoiceId) {
        return { success: false, error: i18n.t('invoices.invoiceIdRequired') }
      }
      try {
        const data = await dispatch(fetchInvoiceExchanges(invoiceId)).unwrap()
        return {
          success: true,
          data: {
            invoiceId: data.invoiceId,
            events: data.events || [],
          },
        }
      } catch (err) {
        return toResultError(err)
      }
    },
    [dispatch],
  )

  return {
    loadInvoice,
    reprint,
    processReturn,
    startExchange: startExchangeAction,
    loadExchanges,
    isReturning: returning,
    isStartingExchange: exchanging,
  }
}

export default useInvoiceActions
