import * as syncMetaModel from '../../models/syncMeta.model.js';
import { isInvoiceUid, isPublicInvoiceId, isSaleNumber } from '../../shared/utils/invoiceUid.js';
import { isUuid } from './syncErrorCodes.js';
import {
  CloudError,
  CLOUD_ERROR_TYPE,
  cloudErrorTypeFromStatus,
  extractCloudErrorExtras,
} from './cloudErrors.js';

const DEFAULT_TIMEOUT_MS = 30_000;
// Clock skew only — there is no refresh. Do not use a large “refresh ahead” window.
const SESSION_SKEW_MS = 5_000;

function trimTrailingSlashes(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

export function resolveCloudApiBase(cloudApiUrl) {
  const root = trimTrailingSlashes(cloudApiUrl);
  if (!root) return '';
  return root.endsWith('/api') ? root : `${root}/api`;
}

function buildUrl(apiBase, path, query = {}) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${apiBase}${normalizedPath}`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function parseCloudJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new CloudError('Invalid JSON response from cloud API', {
      type: CLOUD_ERROR_TYPE.SERVER,
      status: 502,
    });
  }
}

function unwrapCloudData(json) {
  if (json && json.success === true && 'data' in json) {
    return json.data;
  }
  if (json && json.success === false) {
    const message = json.error || json.message || 'Cloud request failed';
    const extras = extractCloudErrorExtras(json);
    throw new CloudError(message, {
      type: CLOUD_ERROR_TYPE.VALIDATION,
      status: 400,
      code: extras.code,
      body: json,
      retryable: extras.retryable,
      hint: extras.hint,
      fieldPaths: extras.fieldPaths,
      details: extras.details,
    });
  }
  return json;
}

// Inventory login returns opaque token as token / accessToken + expiresAt / expiresIn.
function parseTokenBundle(payload = {}) {
  const accessToken =
    payload.accessToken ?? payload.access_token ?? payload.token ?? null;

  let tokenExpiresAt =
    payload.tokenExpiresAt ?? payload.token_expires_at ?? payload.expiresAt ?? null;

  const expiresIn = payload.expiresIn ?? payload.expires_in;
  if (!tokenExpiresAt && Number.isFinite(Number(expiresIn))) {
    tokenExpiresAt = new Date(Date.now() + Number(expiresIn) * 1000).toISOString();
  }

  return { accessToken, tokenExpiresAt };
}

function getConfiguredApiBase() {
  const meta = syncMetaModel.getSyncMeta();
  const apiBase = resolveCloudApiBase(meta?.cloudApiUrl);
  if (apiBase) return apiBase;

  // Fallback: Electron passes CLOUD_API_URL per environment
  const envUrl = process.env.CLOUD_API_URL;
  const envBase = resolveCloudApiBase(envUrl);
  if (envBase) return envBase;

  throw new CloudError('Cloud API URL is not configured', {
    type: CLOUD_ERROR_TYPE.CONFIG,
    status: 0,
    code: 'CLOUD_NOT_CONFIGURED',
  });
}

function isCloudSessionExpired(meta) {
  if (!meta?.tokenExpiresAt) return false;
  const expiresAt = Date.parse(meta.tokenExpiresAt);
  if (!Number.isFinite(expiresAt)) return false;
  return expiresAt - SESSION_SKEW_MS <= Date.now();
}

async function cloudFetch(url, { method = 'GET', body, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const config = {
    method,
    headers: { Accept: 'application/json', ...headers },
    signal: controller.signal,
  };

  if (body !== undefined) {
    config.headers['Content-Type'] = 'application/json';
    config.body = JSON.stringify(body);
  }

  try {
    const response = await fetch(url, config);
    const text = await response.text();
    const json = parseCloudJson(text);

    if (!response.ok) {
      const message =
        json?.error || json?.message || `Cloud request failed (${response.status})`;
      const extras = extractCloudErrorExtras(json || {});
      throw new CloudError(message, {
        type: cloudErrorTypeFromStatus(response.status),
        status: response.status,
        code: extras.code ?? json?.code ?? null,
        body: json,
        retryable: extras.retryable,
        hint: extras.hint,
        fieldPaths: extras.fieldPaths,
        details: extras.details,
      });
    }

    // HTTP 202 Accepted is still "ok" — caller must inspect hasFailures / rejected[].
    return unwrapCloudData(json);
  } catch (error) {
    if (error instanceof CloudError) {
      throw error;
    }
    if (error?.name === 'AbortError') {
      throw new CloudError('Cloud request timed out', {
        type: CLOUD_ERROR_TYPE.NETWORK,
        status: 0,
        code: 'TIMEOUT',
      });
    }
    throw new CloudError(error?.message || 'Network error reaching cloud API', {
      type: CLOUD_ERROR_TYPE.NETWORK,
      status: 0,
      code: 'NETWORK',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function authorizedRequest(path, options = {}) {
  const accessToken = await ensureValidSession();
  const apiBase = getConfiguredApiBase();
  const url = buildUrl(apiBase, path, options.query);

  try {
    return await cloudFetch(url, {
      ...options,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${accessToken}`,
      },
    });
  } catch (error) {
    // Company blocked by the Super Admin: lock the POS the moment any cloud call says so (incl. after being offline).
    if (error instanceof CloudError && error.status === 403 && error.code === 'TENANT_BLOCKED') {
      syncMetaModel.updateSyncMeta({ branchStatus: 'blocked' });
    }
    // Cloud session dead — wipe cloud tokens only. Never touch local till auth.
    if (error instanceof CloudError && error.status === 401) {
      syncMetaModel.clearCloudTokens();
      throw new CloudError(
        'Cloud session expired — re-login in Setup / Cloud link',
        {
          type: CLOUD_ERROR_TYPE.AUTH,
          status: 401,
          code: 'CLOUD_SESSION_EXPIRED',
          body: error.body,
          retryable: false,
          hint: 'Open Setup and sign in with Branch Manager credentials to re-link cloud sync.',
        }
      );
    }
    throw error;
  }
}

export function isCloudConfigured() {
  const meta = syncMetaModel.getSyncMeta();
  const metaBase = resolveCloudApiBase(meta?.cloudApiUrl);
  if (metaBase) return true;
  const envUrl = process.env.CLOUD_API_URL;
  return Boolean(resolveCloudApiBase(envUrl));
}

export async function login(id, password) {
  const apiBase = getConfiguredApiBase();
  const url = buildUrl(apiBase, '/auth/login');
  const data = await cloudFetch(url, {
    method: 'POST',
    body: { id, password },
  });

  const tokenBundle = parseTokenBundle(data);
  if (!tokenBundle.accessToken) {
    throw new CloudError('Cloud login did not return an access token', {
      type: CLOUD_ERROR_TYPE.AUTH,
      status: 401,
      body: data,
    });
  }

  syncMetaModel.saveCloudTokens(tokenBundle);

  const tenantId = data.tenantId ?? data.tenant_id ?? data.user?.tenantId ?? null;
  if (tenantId) {
    syncMetaModel.updateSyncMeta({ tenantId });
  }

  return {
    ...data,
    ...tokenBundle,
    branches: data.branches ?? data.branchList ?? [],
  };
}

// Opaque cloud session check (no /auth/refresh). Missing / expired → clear cloud tokens + typed CloudError.

export async function ensureValidSession() {
  const meta = syncMetaModel.getSyncMeta();
  if (!meta?.accessToken) {
    throw new CloudError('Cloud not linked. Sign in from Setup to enable sync.', {
      type: CLOUD_ERROR_TYPE.AUTH,
      status: 401,
      code: 'CLOUD_NOT_LINKED',
      retryable: false,
      hint: 'Use Branch Manager credentials in Setup to link this device to Inventory cloud.',
    });
  }

  if (isCloudSessionExpired(meta)) {
    syncMetaModel.clearCloudTokens();
    throw new CloudError(
      'Cloud session expired — re-login in Setup / Cloud link',
      {
        type: CLOUD_ERROR_TYPE.AUTH,
        status: 401,
        code: 'CLOUD_SESSION_EXPIRED',
        retryable: false,
        hint: 'Open Setup and sign in again. Local selling can continue offline.',
      }
    );
  }

  return meta.accessToken;
}

// Long-lived authorized GET (SSE). No timeout; caller reads response.body.
export async function openStream(path, query = {}) {
  const accessToken = await ensureValidSession();
  const url = buildUrl(getConfiguredApiBase(), path, query);
  return fetch(url, {
    headers: { Accept: 'text/event-stream', Authorization: `Bearer ${accessToken}` },
  });
}

export async function getBootstrap(branchId) {
  const resolvedBranchId = branchId || syncMetaModel.getSyncMeta()?.branchId;
  if (!resolvedBranchId) {
    throw new CloudError('branchId is required for bootstrap', {
      type: CLOUD_ERROR_TYPE.CONFIG,
      status: 0,
      code: 'BRANCH_ID_REQUIRED',
    });
  }

  return authorizedRequest('/sync/bootstrap', {
    query: { branchId: resolvedBranchId },
  });
}

export async function getBranchStaffRoster(branchId) {
  const rows = [];
  let pageCount = 1;
  for (let page = 1; page <= pageCount; page += 1) {
    const data = await authorizedRequest('/branch/staff', {
      query: { branchId, page, limit: 50 },
    });
    if (!Array.isArray(data?.items)) throw new Error('Cloud returned an invalid branch staff roster.');
    rows.push(...data.items.filter(row => row.branchId === branchId && row.id));
    pageCount = Number(data.pagination?.pageCount) || 1;
  }
  return rows;
}

export async function getDelta(branchId, since) {
  const resolvedBranchId = branchId || syncMetaModel.getSyncMeta()?.branchId;
  if (!resolvedBranchId) {
    throw new CloudError('branchId is required for delta sync', {
      type: CLOUD_ERROR_TYPE.CONFIG,
      status: 0,
      code: 'BRANCH_ID_REQUIRED',
    });
  }
  if (!since) {
    throw new CloudError('since timestamp is required for delta sync', {
      type: CLOUD_ERROR_TYPE.CONFIG,
      status: 0,
      code: 'SINCE_REQUIRED',
    });
  }

  return authorizedRequest('/sync/delta', {
    query: { branchId: resolvedBranchId, since },
  });
}

// Page of branch sales history. V2 identifies each document by Invoice ID.
// Does not adjust stock — catalog/inventory comes from bootstrap/delta + push ledger.
export async function getSalesPage({ branchId, page = 1, limit = 100, invoiceContractVersion } = {}) {
  const resolvedBranchId = branchId || syncMetaModel.getSyncMeta()?.branchId;
  if (!resolvedBranchId) {
    throw new CloudError('branchId is required for sales pull', {
      type: CLOUD_ERROR_TYPE.CONFIG,
      status: 0,
      code: 'BRANCH_ID_REQUIRED',
    });
  }

  const data = await authorizedRequest('/sync/sales', {
    query: {
      branchId: resolvedBranchId,
      page,
      limit,
      invoiceContractVersion,
    },
  });

  if (invoiceContractVersion === 2 && data?.invoiceContractVersion !== 2) {
    throw new CloudError('Cloud did not return invoice document history v2', {
      type: CLOUD_ERROR_TYPE.SERVER,
      status: 502,
      retryable: true,
    });
  }

  return {
    items: Array.isArray(data?.items) ? data.items : [],
    pagination: data?.pagination ?? {
      page,
      limit,
      total: 0,
      pageCount: 0,
    },
  };
}

// The current Web handler deduplicates on saleNumber. Enable only against a receiver
// that understands document identity and applies an exchange as one event.
export function invoiceDocumentPushEnabled() {
  return process.env.CLOUD_INVOICE_DOCUMENT_SYNC === 'true';
}

export async function pushEvents(events = []) {
  if (!Array.isArray(events) || events.length === 0) {
    return { accepted: [], rejected: [] };
  }

  for (const event of events) {
    if (event.eventType !== 'sale' && event.eventType !== 'refund') continue;
    const body = event.payload;
    const hasInvoiceAlias = ['id', 'invoice_id', 'sale_number', 'saleId', 'sale_id',
      'localSaleId', 'displayId', 'display_id', 'originalSaleNumber', 'original_sale_number', 'original_invoice_id']
      .some((key) => Object.hasOwn(body ?? {}, key));
    const isDocument = Object.hasOwn(body ?? {}, 'invoiceId');
    const validOriginal = isDocument
      ? (body.documentKind === 'sale' ? body.originalInvoiceId == null
        : isPublicInvoiceId(body.originalInvoiceId) && body.originalInvoiceId !== body.invoiceId)
      : (body?.originalInvoiceId == null ||
        (isInvoiceUid(body.originalInvoiceId) && body.originalInvoiceId !== body.saleNumber));
    const validIdentity = isDocument
      ? (isPublicInvoiceId(body.invoiceId) && (body.saleNumber === null || isSaleNumber(body.saleNumber)) &&
        (event.eventType === 'refund' ? body.documentKind === 'return' : ['sale', 'exchange'].includes(body.documentKind)))
      : isInvoiceUid(body?.saleNumber);
    const opaqueEventId = isUuid(event.clientEventId) || /^pos-event-[a-f0-9]{64}$/.test(event.clientEventId);
    if (!validIdentity || hasInvoiceAlias || !validOriginal || !opaqueEventId) {
      throw new CloudError('Invoice sync requires valid document identifiers and an opaque event key.', {
        type: CLOUD_ERROR_TYPE.CONFIG,
        code: 'INVALID_INVOICE_UID',
      });
    }
    if (isDocument && !invoiceDocumentPushEnabled()) {
      throw new CloudError('The Web invoice document contract is not enabled.', {
        type: CLOUD_ERROR_TYPE.CONFIG,
        code: 'INVOICE_DOCUMENT_SYNC_DISABLED',
      });
    }
  }

  const meta = syncMetaModel.getSyncMeta();
  const deviceId = meta?.deviceId;
  const branchId = meta?.branchId;
  if (!deviceId) {
    throw new CloudError('deviceId is required before pushing sync events', {
      type: CLOUD_ERROR_TYPE.CONFIG,
      status: 0,
      code: 'DEVICE_ID_REQUIRED',
    });
  }
  if (!branchId) {
    throw new CloudError('branchId is required before pushing sync events', {
      type: CLOUD_ERROR_TYPE.CONFIG,
      status: 0,
      code: 'BRANCH_ID_REQUIRED',
    });
  }

  const payload = {
    deviceId,
    branchId,
    events: events.map((event) => ({
      clientEventId: event.clientEventId,
      eventType: event.eventType,
      payload: event.payload,
      deviceId: event.deviceId || deviceId,
    })),
  };

  const data = await authorizedRequest('/sync/push', {
    method: 'POST',
    body: payload,
  });

  // Return raw cloud data; syncService normalizes via normalizePushResult.
  return {
    ...(data && typeof data === 'object' ? data : {}),
    accepted: data?.accepted ?? data?.results?.accepted ?? [],
    rejected: data?.rejected ?? data?.results?.rejected ?? [],
    skipped: data?.skipped ?? data?.results?.skipped ?? [],
    events: data?.events ?? [],
    hasFailures: data?.hasFailures,
    acceptedCount: data?.acceptedCount,
    rejectedCount: data?.rejectedCount,
    skippedCount: data?.skippedCount,
    message: data?.message ?? null,
    raw: data,
  };
}

// Named exports only — callers use `import * as cloudClient`
