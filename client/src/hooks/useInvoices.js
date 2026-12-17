import { useEffect, useMemo } from 'react'
import { useAppDispatch, useAppSelector } from '@/rtk/hooks'
import {
  fetchInvoices,
  selectInvoiceList,
  selectLatestInvoiceList,
  selectInvoiceListParams,
  selectInvoiceListResultParams,
  selectInvoicesError,
  selectInvoicesListLoading,
} from '@/rtk/features/invoices/invoicesSlice'
import { selectAuthToken } from '@/rtk/features/auth/authSlice'
import { selectInvoiceSyncRevision } from '@/rtk/features/sync/syncSlice'
import {
  buildInvoiceListParams,
  invoiceStatsFromList,
} from '@/lib/mapInvoice'
import { toResultError } from '@/api/result'
import { INVOICE_PAGE_SIZE } from '@/config/invoices'

const saleKey = (invoice) => invoice.originalInvoiceId ?? invoice.invoiceUid

/**
 * Invoice list — server filters date/time/q; type filter is client-side.
 */
export function useInvoices({
  q = '',
  day = '',
  hourFrom = '',
  hourTo = '',
  type = '',
  page = 1,
  pageSize = INVOICE_PAGE_SIZE,
  skip = false,
} = {}) {
  const dispatch = useAppDispatch()
  const token = useAppSelector(selectAuthToken)
  const list = useAppSelector(selectInvoiceList)
  const latestList = useAppSelector(selectLatestInvoiceList)
  const requestParams = useAppSelector(selectInvoiceListParams)
  const resultParams = useAppSelector(selectInvoiceListResultParams)
  const listLoading = useAppSelector(selectInvoicesListLoading)
  const error = useAppSelector(selectInvoicesError)
  const syncRevision = useAppSelector(selectInvoiceSyncRevision)

  const params = useMemo(
    () => buildInvoiceListParams({ q, day, hourFrom, hourTo }),
    [q, day, hourFrom, hourTo],
  )
  const currentParams = JSON.stringify(params)
  const currentError = requestParams === currentParams ? error : null

  useEffect(() => {
    if (skip || !token) return
    dispatch(fetchInvoices(params))
  }, [skip, token, params, syncRevision, dispatch])

  const filtered = useMemo(() => {
    if (resultParams !== currentParams) return []
    return type ? list.filter((invoice) => invoice.type === type) : list
  }, [list, type, resultParams, currentParams])

  const grouped = useMemo(() => {
    const matchingSales = new Set(filtered.map(saleKey))
    return latestList.filter((invoice) => matchingSales.has(saleKey(invoice)))
  }, [filtered, latestList])

  const stats = useMemo(() => invoiceStatsFromList(filtered), [filtered])

  const pageCount = Math.max(1, Math.ceil(grouped.length / (pageSize || 1)) || 1)
  const safePage = Math.min(page, pageCount)
  const slice = useMemo(
    () =>
      grouped.slice((safePage - 1) * pageSize, safePage * pageSize),
    [grouped, safePage, pageSize],
  )

  return {
    invoices: slice,
    allInvoices: grouped,
    total: grouped.length,
    page: safePage,
    pageCount,
    pageSize,
    stats,
    isLoading: !skip && !currentError && (listLoading || resultParams !== currentParams),
    isError: Boolean(currentError),
    error: currentError ? toResultError({ message: currentError }) : null,
    refetch: () => dispatch(fetchInvoices(params)),
  }
}

export default useInvoices
