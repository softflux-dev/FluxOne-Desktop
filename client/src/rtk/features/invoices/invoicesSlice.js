import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { ENDPOINTS } from '@/api/endpoints'
import { apiRequest, toThunkError } from '@/api/apiHelper'
import i18n from '@/i18n'
import {
  mapExchangeEvents,
  mapInvoiceDetail,
  mapInvoiceListRow,
  mapInvoicePrint,
  mapReturnSlip,
  normalizeInvoiceUid,
} from '@/lib/mapInvoice'
import { mapSaleTab } from '@/lib/mapSale'
import { clearCredentials, fetchMe, loginUser, logoutAllDevices, logoutUser, setCredentials } from '@/rtk/features/auth/authSlice'
import { fetchSaleTabs } from '@/rtk/features/sales/salesSlice'
import { fetchNotifications } from '@/rtk/features/notifications/notificationsSlice'
import { invalidateProducts } from '@/rtk/features/catalog/catalogSlice'

const initialState = {
  sessionId: null,
  list: [],
  latestList: [],
  count: 0,
  listParamsKey: '',
  listResultParamsKey: null,
  listRequestId: null,
  byId: {},
  detailRequests: {},
  exchangesByInvoiceId: {},
  exchangeRequests: {},
  listLoading: false,
  returning: false,
  exchanging: false,
  error: null,
}

function resetForSession(state, action) {
  const sessionId = action.payload?.session?.id ?? null
  if (sessionId !== state.sessionId) return { ...initialState, sessionId }
}

function paramsKey(params = {}) {
  return JSON.stringify(params || {})
}

function requireInvoiceUid(value) {
  const uid = normalizeInvoiceUid(value)
  if (!uid) throw new Error(i18n.t('invoices.invoiceIdRequired'))
  return uid
}

export const fetchInvoices = createAsyncThunk(
  'invoices/fetchList',
  async (params = {}, { rejectWithValue }) => {
    try {
      const data = await apiRequest(ENDPOINTS.invoices.list, {
        method: 'GET',
        params,
      })
      return {
        invoices: (data?.invoices || []).map(mapInvoiceListRow).filter(Boolean),
        latestInvoices: (data?.latestInvoices || []).map(mapInvoiceListRow).filter(Boolean),
        count: data?.count ?? 0,
        paramsKey: paramsKey(params),
      }
    } catch (error) {
      return rejectWithValue(toThunkError(error))
    }
  },
)

export const fetchInvoice = createAsyncThunk(
  'invoices/fetchOne',
  async (invoiceId, { rejectWithValue }) => {
    try {
      const uid = requireInvoiceUid(invoiceId)
      const data = await apiRequest(ENDPOINTS.invoices.byId(uid), {
        method: 'GET',
      })
      const invoice = mapInvoiceDetail(data)
      if (invoice?.invoiceUid !== uid) throw new Error(i18n.t('invoices.detailNotFound'))
      return {
        invoiceId: uid,
        invoice,
      }
    } catch (error) {
      return rejectWithValue(toThunkError(error))
    }
  },
)

export const printInvoice = createAsyncThunk(
  'invoices/print',
  async (invoiceId, { rejectWithValue }) => {
    try {
      const uid = requireInvoiceUid(invoiceId)
      const data = await apiRequest(ENDPOINTS.invoices.print(uid), {
        method: 'GET',
      })
      const receipt = mapInvoicePrint(data)
      if (receipt.invoiceUid !== uid) throw new Error(i18n.t('invoices.detailNotFound'))
      return {
        receipt,
        raw: data,
      }
    } catch (error) {
      return rejectWithValue(toThunkError(error))
    }
  },
)

export const returnInvoice = createAsyncThunk(
  'invoices/return',
  async ({ invoiceId, itemIds }, { dispatch, getState, rejectWithValue }) => {
    try {
      const uid = requireInvoiceUid(invoiceId)
      const data = await apiRequest(ENDPOINTS.invoices.return(uid), {
        method: 'POST',
        body: { itemIds },
      })
      await dispatch(fetchInvoice(uid))

      // Stay on Invoices tab: refresh the table + stats without a remount.
      let listParams = {}
      try {
        const key = getState().invoices.listParamsKey
        if (key) listParams = JSON.parse(key)
      } catch {
        listParams = {}
      }
      await dispatch(fetchInvoices(listParams))
      await dispatch(fetchNotifications())
      dispatch(invalidateProducts())

      return {
        slip: mapReturnSlip(data),
        refundAmount: Number(data?.refundAmount) || 0,
        raw: data,
        invoiceId: uid,
      }
    } catch (error) {
      return rejectWithValue(toThunkError(error))
    }
  },
)

export const startExchange = createAsyncThunk(
  'invoices/startExchange',
  async ({ invoiceId, itemIds }, { dispatch, rejectWithValue }) => {
    try {
      const uid = requireInvoiceUid(invoiceId)
      const data = await apiRequest(
        ENDPOINTS.invoices.exchangeStart(uid),
        {
          method: 'POST',
          body: { itemIds },
        },
      )
      await dispatch(fetchSaleTabs())
      return {
        tab: data?.tab ? mapSaleTab(data.tab) : null,
        invoiceId: uid,
        exchangedCredit: Number(data?.exchangedCredit) || 0,
        given: data?.given || [],
      }
    } catch (error) {
      return rejectWithValue(toThunkError(error))
    }
  },
)

export const fetchInvoiceExchanges = createAsyncThunk(
  'invoices/fetchExchanges',
  async (invoiceId, { rejectWithValue }) => {
    try {
      const uid = requireInvoiceUid(invoiceId)
      const data = await apiRequest(ENDPOINTS.invoices.exchanges(uid), {
        method: 'GET',
      })
      return {
        invoiceId: uid,
        events: mapExchangeEvents(data?.events || []),
      }
    } catch (error) {
      return rejectWithValue(toThunkError(error))
    }
  },
)

const invoicesSlice = createSlice({
  name: 'invoices',
  initialState,
  reducers: {
    resetInvoices() {
      return { ...initialState }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(clearCredentials, () => ({ ...initialState }))
      .addCase(loginUser.fulfilled, (_state, action) => ({ ...initialState, sessionId: action.payload?.session?.id ?? null }))
      .addCase(logoutUser.fulfilled, () => ({ ...initialState }))
      .addCase(logoutAllDevices.fulfilled, () => ({ ...initialState }))
      .addCase(setCredentials, resetForSession)
      .addCase(fetchMe.fulfilled, resetForSession)
      .addCase(fetchMe.rejected, (state, action) => {
        if (action.payload?.status === 401) return { ...initialState }
      })
      .addCase(fetchInvoices.pending, (state, action) => {
        state.listRequestId = action.meta.requestId
        state.listParamsKey = paramsKey(action.meta.arg)
        state.listLoading = true
        state.error = null
      })
      .addCase(fetchInvoices.fulfilled, (state, action) => {
        if (state.listRequestId !== action.meta.requestId) return
        state.listLoading = false
        state.list = action.payload.invoices
        state.latestList = action.payload.latestInvoices
        state.count = action.payload.count
        state.listResultParamsKey = action.payload.paramsKey
      })
      .addCase(fetchInvoices.rejected, (state, action) => {
        if (state.listRequestId !== action.meta.requestId) return
        state.listLoading = false
        state.error =
          action.payload?.message || i18n.t('errors.loadInvoices')
      })
      .addCase(fetchInvoice.pending, (state, action) => {
        const uid = normalizeInvoiceUid(action.meta.arg)
        if (uid) state.detailRequests[uid] = { id: action.meta.requestId, loading: true }
      })
      .addCase(fetchInvoice.fulfilled, (state, action) => {
        const { invoiceId, invoice } = action.payload
        if (state.detailRequests[invoiceId]?.id !== action.meta.requestId) return
        state.byId[invoiceId] = invoice
        delete state.detailRequests[invoiceId]
      })
      .addCase(fetchInvoice.rejected, (state, action) => {
        const uid = normalizeInvoiceUid(action.meta.arg)
        if (state.detailRequests[uid]?.id !== action.meta.requestId) return
        state.detailRequests[uid] = {
          loading: false,
          error: action.payload?.message || i18n.t('errors.loadInvoice'),
        }
      })
      .addCase(returnInvoice.pending, (state) => {
        state.returning = true
      })
      .addCase(returnInvoice.fulfilled, (state) => {
        state.returning = false
      })
      .addCase(returnInvoice.rejected, (state) => {
        state.returning = false
      })
      .addCase(startExchange.pending, (state) => {
        state.exchanging = true
      })
      .addCase(startExchange.fulfilled, (state) => {
        state.exchanging = false
      })
      .addCase(startExchange.rejected, (state) => {
        state.exchanging = false
      })
      .addCase(fetchInvoiceExchanges.pending, (state, action) => {
        const uid = normalizeInvoiceUid(action.meta.arg)
        if (uid) state.exchangeRequests[uid] = action.meta.requestId
      })
      .addCase(fetchInvoiceExchanges.fulfilled, (state, action) => {
        const { invoiceId, events } = action.payload
        if (state.exchangeRequests[invoiceId] !== action.meta.requestId) return
        state.exchangesByInvoiceId[invoiceId] = events
        delete state.exchangeRequests[invoiceId]
      })
      .addCase(fetchInvoiceExchanges.rejected, (state, action) => {
        const uid = normalizeInvoiceUid(action.meta.arg)
        if (state.exchangeRequests[uid] === action.meta.requestId) delete state.exchangeRequests[uid]
      })
  },
})

export const { resetInvoices } = invoicesSlice.actions

export const selectInvoiceList = (state) => state.invoices.list
export const selectLatestInvoiceList = (state) => state.invoices.latestList
export const selectInvoiceListParams = (state) => state.invoices.listParamsKey
export const selectInvoiceListResultParams = (state) => state.invoices.listResultParamsKey
export const selectInvoiceById = (id) => (state) => state.invoices.byId[normalizeInvoiceUid(id)]
export const selectInvoicesListLoading = (state) => state.invoices.listLoading
export const selectInvoiceDetailRequest = (uid) => (state) => state.invoices.detailRequests[uid]
export const selectInvoiceReturning = (state) => state.invoices.returning
export const selectInvoiceExchanging = (state) => state.invoices.exchanging
export const selectInvoicesError = (state) => state.invoices.error

export default invoicesSlice.reducer
