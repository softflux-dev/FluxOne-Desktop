import config from '../../config/index.js';
import * as syncMetaModel from '../../models/syncMeta.model.js';
import * as syncOutboxModel from '../../models/syncOutbox.model.js';
import * as cloudClient from './cloudClient.js';
import { isPublicInvoiceId, isSaleNumber } from '../../shared/utils/invoiceUid.js';
import {
  CloudError,
  CLOUD_ERROR_TYPE,
  formatCloudErrorMessage,
  isCloudError,
} from './cloudErrors.js';
import {
  collectAcceptedEventIds,
  collectPushSaleIds,
  collectSkippedEventIds,
  normalizePushResult,
  normalizeRejectedEvent,
} from './mappers.js';
import {
  applyCatalogSnapshot,
  needsBundleCategoryRefresh,
  repairBundleCategories,
  applyCloudSales,
  markBootstrapDone,
} from './syncApply.js';
import {
  SYNC_ERROR_CODE,
  defaultHintForCode,
  isUuid,
  normalizeErrorCode,
  resolveRetryable,
} from './syncErrorCodes.js';

const SALES_PAGE_LIMIT = 100;

/** Pre-production sync diagnostics — strip or gate before client delivery. */
function syncLog(level, message, extra) {
  const line = `[fluxone:sync] ${message}`;
  if (level === 'error') {
    if (extra !== undefined) console.error(line, extra);
    else console.error(line);
    return;
  }
  if (extra !== undefined) console.log(line, extra);
  else console.log(line);
}

function logRejectedEvent(rejection) {
  const ctx = rejection.context || {};
  syncLog(
    'error',
    `REJECTED ${rejection.eventType || '?'} ${rejection.clientEventId}` +
      ` code=${rejection.code}` +
      ` retryable=${resolveRetryable(rejection.code, rejection.retryable)}` +
      (ctx.saleNumber ? ` saleNumber=${ctx.saleNumber}` : '') +
      (Array.isArray(rejection.fieldPaths) && rejection.fieldPaths.length
        ? ` fields=${rejection.fieldPaths.join(',')}`
        : '') +
      (Array.isArray(ctx.productIds) && ctx.productIds.length
        ? ` productIds=${ctx.productIds.join(',')}`
        : '') +
      ` — ${rejection.reason}` +
      (rejection.hint ? ` | hint: ${rejection.hint}` : '')
  );
}

export function isNetworkOnline() {
  return config.isOnline;
}

export function applyBootstrap(data, options = {}) {
  return applyCatalogSnapshot(data, { isBootstrap: true, ...options });
}

export function applyDelta(data) {
  return applyCatalogSnapshot(data, { isBootstrap: false });
}

async function enrichStaffSnapshot(data, branchId) {
  if (!branchId) return data;
  try {
    const roster = await cloudClient.getBranchStaffRoster(branchId);
    const staff = roster.map(row => {
      const assigned = [row.hardwareAllocations, row.hardwareDevices, row.assignedHardware, row.hardware];
      const compatibleDevices = assigned.find(value => Array.isArray(value) && value.length)
        ?? assigned.filter(value => value && typeof value === 'object' && !Array.isArray(value)).slice(0, 1);
      const legacyDevice = {
        id: row.hardwareDeviceId, code: row.hardwareCode, type: row.hardwareType,
        display_id: row.hardwareDisplayId ?? row.hardware_display_id,
        name: row.hardwareName,
        allocationStart: row.hardwareAllocationStart ?? row.scheduleStart,
        allocationEnd: row.hardwareAllocationEnd ?? row.scheduleEnd,
      };
      const devices = Array.isArray(row.hardwareAssignments)
        ? row.hardwareAssignments
        : compatibleDevices.length ? compatibleDevices : [legacyDevice];
      const hardware = devices.flatMap(device => {
        const details = device?.hardware ?? device?.device ?? device;
        const displayId = details?.display_id ?? details?.displayId ?? details?.hardwareDisplayId;
        const id = details?.hardwareDeviceId ?? details?.hardwareId ?? details?.id ?? displayId ?? details?.code;
        if (!id) return [];
        return [{
          id, displayId, code: details.code ?? details.hardwareCode,
          name: details.name ?? details.hardwareName,
          type: details.type ?? details.hardwareType,
          allocationStart: device.allocationStart ?? device.hardwareAllocationStart ?? device.startTime,
          allocationEnd: device.allocationEnd ?? device.hardwareAllocationEnd ?? device.endTime,
          timeSlot: device.timeSlot ?? device.hardwareAllocatedSlot,
        }];
      });
      return {
        id: row.id,
        userId: row.userId,
        name: row.fullName,
        pictureUrl: row.imageUrl,
        role: row.role,
        designation: row.designation,
        joiningDate: row.joiningDate ?? row.createdAt,
        isActive: row.isActive !== false && !['inactive', 'blocked'].includes(row.status),
        employeeId: row.id,
        displayId: row.display_id ?? row.displayId,
        email: row.email,
        contactEmail: row.contactEmail,
        hardware,
        scheduleStart: row.scheduleStart,
        scheduleEnd: row.scheduleEnd,
        scheduleBreakStart: row.scheduleBreakStart,
        scheduleBreakEnd: row.scheduleBreakEnd,
        workingDays: Array.isArray(row.workingDays) ? row.workingDays : [],
      };
    });
    const profiles = new Map(staff.filter(row => row.role === 'cashier').map(row => [row.userId, row]));
    const snapshot = { ...data, branchStaffRoster: { branchId, staff } };
    if (Array.isArray(data.users)) {
      snapshot.users = data.users.map(user => {
        const profile = profiles.get(user.id);
        return profile ? {
          ...user,
          pictureUrl: profile.pictureUrl ?? user.pictureUrl,
          cashierProfile: profile,
        } : user;
      });
    }
    return snapshot;
  } catch (error) {
    console.warn('[sync] Branch staff roster unavailable:', error.message);
    return data;
  }
}

/**
 * Pull catalog then page-loop sales history before marking bootstrap done.
 * Stock is never adjusted from sales restore.
 */
export async function pullBootstrap(branchId) {
  const resolvedBranchId = branchId || syncMetaModel.getSyncMeta()?.branchId;
  const data = await cloudClient.getBootstrap(resolvedBranchId);
  const counts = applyBootstrap(await enrichStaffSnapshot(data, resolvedBranchId), { deferBootstrapDone: true });

  const sales = await pullAllSalesPages(resolvedBranchId, invoiceHistoryVersion(data));
  const salesStats = applyCloudSales(sales.items);

  markBootstrapDone();

  return {
    counts: {
      ...counts,
      sales: salesStats.applied,
      salesSkippedPending: salesStats.skippedPending,
      salesSkippedInvalid: salesStats.skippedInvalid,
      salesTotal: sales.total,
    },
    sales: salesStats,
    raw: data,
  };
}

function invoiceHistoryVersion(data) {
  if (cloudClient.invoiceDocumentPushEnabled() && data?.capabilities?.invoiceDocumentVersion === 2) {
    return 2;
  }
}

async function pullAllSalesPages(branchId, invoiceContractVersion) {
  const metaBranchId = branchId || syncMetaModel.getSyncMeta()?.branchId;
  if (!metaBranchId) {
    return { items: [], total: 0, pageCount: 0 };
  }

  const allItems = [];
  let page = 1;
  let pageCount = 1;
  let total = 0;

  while (page <= pageCount) {
    const result = await cloudClient.getSalesPage({
      branchId: metaBranchId,
      page,
      limit: SALES_PAGE_LIMIT,
      invoiceContractVersion,
    });
    const items = Array.isArray(result.items) ? result.items : [];
    allItems.push(...items);

    const pagination = result.pagination || {};
    total = Number(pagination.total) || allItems.length;
    pageCount = Math.max(1, Number(pagination.pageCount) || 1);

    if (items.length === 0) {
      break;
    }
    page += 1;
  }

  return { items: allItems, total, pageCount };
}

export async function pullDelta() {
  const meta = syncMetaModel.getSyncMeta();
  if (!meta?.bootstrapDone) {
    return { pulled: false, reason: 'bootstrap_required' };
  }
  // Prefer cloud syncVersion as delta cursor
  const since = meta.syncVersion || meta.lastPullAt;
  if (!since) {
    return { pulled: false, reason: 'missing_last_pull_at' };
  }

  try {
    if (needsBundleCategoryRefresh()) {
      try {
        const snapshot = await cloudClient.getBootstrap(meta.branchId);
        repairBundleCategories(snapshot, meta.branchId);
      } catch {
        // Retry next sync without blocking normal incremental updates.
        console.warn('Bundle category refresh deferred until next sync.');
      }
    }
    const data = await cloudClient.getDelta(meta.branchId, since);
    const counts = applyDelta(await enrichStaffSnapshot(data, meta.branchId));
    const result = { pulled: true, counts, raw: data };
    const version = invoiceHistoryVersion(data);
    if (version) {
      const history = await pullAllSalesPages(meta.branchId, version);
      result.sales = applyCloudSales(history.items);
    }
    return result;
  } catch (error) {
    if (isCloudError(error) && error.status === 403) {
      return {
        pulled: false,
        reason: 'branch_denied',
        error: formatCloudErrorMessage(error),
        code: error.code ?? SYNC_ERROR_CODE.BRANCH_ACCESS_DENIED,
        hint: error.hint ?? defaultHintForCode(SYNC_ERROR_CODE.BRANCH_ACCESS_DENIED),
        fieldPaths: error.fieldPaths ?? null,
        retryable: resolveRetryable(error.code, error.retryable),
      };
    }
    throw error;
  }
}

/** Cloud push batch max is 200 — keep default at the contract limit. */
export const SYNC_PUSH_MAX_EVENTS = 200;

function applyAcceptedEvents(pending, acceptedIds, saleIdsByEvent) {
  for (const clientEventId of acceptedIds) {
    syncOutboxModel.markAccepted(clientEventId);
    const row = pending.find((item) => item.clientEventId === clientEventId);
    const invoiceId = row?.payload ? readInvoiceIdFromPayload(row.payload) : null;
    if (!invoiceId) continue;

    const cloudSaleId = saleIdsByEvent.get(clientEventId) ?? null;
    const isSaleEvent = row?.eventType === 'sale' || row?.eventType === 'refund';
    if (isSaleEvent || cloudSaleId) {
      syncOutboxModel.markInvoiceCloudSynced(invoiceId, cloudSaleId);
    }
  }
}

function applySkippedEvents(skippedMap) {
  for (const [clientEventId, reason] of skippedMap) {
    syncOutboxModel.markSkipped(clientEventId, reason);
    syncLog('info', `Cloud SKIPPED ${clientEventId}: ${reason} (treated as synced)`);
  }
}

function applyRejectedEvents(pending, rejectedItems, { httpStatus = 202 } = {}) {
  let permanent = 0;
  let transient = 0;

  for (const item of rejectedItems) {
    const rejection = normalizeRejectedEvent(item, { httpStatus });
    if (!rejection?.clientEventId) continue;

    const row = pending.find((p) => p.clientEventId === rejection.clientEventId);
    if (!rejection.eventType && row?.eventType) {
      rejection.eventType = row.eventType;
    }
    // Prefer context from payload when cloud omits it
    if (!rejection.context && row?.payload) {
      rejection.context = buildRejectionContext(row);
    }

    syncOutboxModel.markRejected(rejection.clientEventId, rejection);
    logRejectedEvent(rejection);

    if (resolveRetryable(rejection.code, rejection.retryable)) {
      transient += 1;
    } else {
      permanent += 1;
    }
  }

  return { permanent, transient };
}

function buildRejectionContext(row) {
  try {
    const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    const lines = payload?.lines ?? payload?.items ?? [];
    return {
      saleNumber: payload?.saleNumber ?? null,
      lineCount: Array.isArray(lines) ? lines.length : 0,
      productIds: Array.isArray(lines)
        ? lines.map((l) => l.productId ?? l.product_id).filter(Boolean)
        : [],
      eventType: row.eventType,
    };
  } catch {
    return { eventType: row.eventType };
  }
}

export async function pushOutbox(batchSize = SYNC_PUSH_MAX_EVENTS, { requeue = true } = {}) {
  const limit = Math.min(Math.max(1, Number(batchSize) || SYNC_PUSH_MAX_EVENTS), SYNC_PUSH_MAX_EVENTS);
  if (!isNetworkOnline()) {
    return {
      pushed: 0,
      accepted: 0,
      rejected: 0,
      skipped: 0,
      pending: syncOutboxModel.countPending(),
      hasFailures: false,
      reason: 'offline',
    };
  }

  // Only re-queue retryable rejects whose backoff window elapsed.
  let requeued = 0;
  if (requeue) {
    requeued = syncOutboxModel.requeueFailed();
    if (requeued > 0) {
      syncLog('info', `Re-queued ${requeued} retryable outbox event(s)`);
    }
  }

  const includeInvoiceDocuments = cloudClient.invoiceDocumentPushEnabled();
  const pending = syncOutboxModel.listPending(limit, { includeInvoiceDocuments });
  if (!pending.length) {
    const deferred = includeInvoiceDocuments ? 0 : syncOutboxModel.countPendingInvoiceDocuments();
    return {
      pushed: 0,
      accepted: 0,
      rejected: 0,
      skipped: 0,
      pending: deferred || syncOutboxModel.countPending(),
      hasFailures: syncOutboxModel.countFailed() > 0,
      reason: deferred ? 'invoice_document_sync_disabled' : 'empty',
      requeued,
      failed: syncOutboxModel.countFailed(),
    };
  }

  syncLog(
    'info',
    `Pushing ${pending.length} outbox event(s): ${pending
      .map((r) => `${r.eventType}:${r.clientEventId}`)
      .join(', ')}`,
  );

  const events = pending.map((row) => ({
    clientEventId: row.clientEventId,
    eventType: row.eventType,
    payload: JSON.parse(row.payload),
    deviceId: row.deviceId,
  }));

  try {
    await cloudClient.ensureValidSession();
  } catch (error) {
    syncLog('error', `Push auth failed: ${formatCloudErrorMessage(error)}`);
    return {
      pushed: 0,
      accepted: 0,
      rejected: 0,
      skipped: 0,
      pending: syncOutboxModel.countPending(),
      hasFailures: true,
      reason: error?.status === 403 ? 'branch_denied' : 'auth_failed',
      error: formatCloudErrorMessage(error),
      code: error?.code ?? SYNC_ERROR_CODE.AUTH_REQUIRED,
      hint: error?.hint ?? defaultHintForCode(SYNC_ERROR_CODE.AUTH_REQUIRED),
      fieldPaths: error?.fieldPaths ?? null,
      retryable: resolveRetryable(error?.code, error?.retryable ?? true),
      requeued,
    };
  }

  try {
    const rawResult = await cloudClient.pushEvents(events);
    const result = normalizePushResult(rawResult);
    const acceptedIds = collectAcceptedEventIds(result);
    const skippedMap = collectSkippedEventIds(result);
    const saleIdsByEvent = collectPushSaleIds(result);

    const documents = new Map(events.filter((event) =>
      ['sale', 'refund'].includes(event.eventType) && isPublicInvoiceId(event.payload?.invoiceId)
    ).map((event) => [event.clientEventId, event.payload.invoiceId]));
    const resultsByEvent = new Map((Array.isArray(result.events) ? result.events : [])
      .map((event) => [event?.clientEventId, event]));
    let acknowledgedDocuments = 0;
    let missingDocumentAcks = 0;
    for (const clientEventId of new Set([...acceptedIds, ...skippedMap.keys()])) {
      if (!documents.has(clientEventId)) continue;
      const acknowledgment = resultsByEvent.get(clientEventId);
      if (acknowledgment?.invoiceId === documents.get(clientEventId) &&
        isUuid(acknowledgment.saleId) && isSaleNumber(acknowledgment.saleNumber) &&
        syncOutboxModel.acknowledgeInvoiceDocument(acknowledgment)) {
        acknowledgedDocuments += 1;
      } else {
        missingDocumentAcks += 1;
        syncLog('warn', `Invoice document acknowledgment missing or mismatched for ${clientEventId}`);
      }
    }
    const legacySkips = new Map([...skippedMap].filter(([id]) => !documents.has(id)));
    applySkippedEvents(legacySkips);

    const acceptedOnly = acceptedIds.filter((id) => !skippedMap.has(id) && !documents.has(id));
    applyAcceptedEvents(pending, acceptedOnly, saleIdsByEvent);

    const rejectStats = applyRejectedEvents(pending, result.rejected, {
      httpStatus: 202,
    });

    if (result.hasFailures) {
      syncLog(
        'error',
        `Push hasFailures=true accepted=${result.acceptedCount}` +
          ` rejected=${result.rejectedCount} skipped=${result.skippedCount}` +
          (result.message ? ` — ${result.message}` : ''),
      );
    } else if (acceptedOnly.length || skippedMap.size) {
      syncLog(
        'info',
        `Cloud accepted=${acceptedOnly.length} skipped=${skippedMap.size}` +
          (result.message ? ` — ${result.message}` : ''),
      );
    }

    syncMetaModel.updateSyncMeta({ lastPushAt: new Date().toISOString() });

    return {
      pushed: acceptedOnly.length + legacySkips.size + acknowledgedDocuments,
      accepted: acceptedOnly.length + acknowledgedDocuments,
      rejected: result.rejectedCount,
      skipped: legacySkips.size,
      pending: syncOutboxModel.countPending(),
      failed: syncOutboxModel.countFailed(),
      permanentRejected: rejectStats.permanent,
      transientRejected: rejectStats.transient,
      hasFailures: result.hasFailures || missingDocumentAcks > 0 || syncOutboxModel.countFailed() > 0,
      message: result.message,
      requeued,
    };
  } catch (error) {
    return handlePushFailure(pending, error, { requeued });
  }
}

function readInvoiceIdFromPayload(payloadText) {
  try {
    const payload = typeof payloadText === 'string' ? JSON.parse(payloadText) : payloadText;
    return payload?.saleNumber ?? null;
  } catch {
    return null;
  }
}

async function pushEachSeparately(count, requeued) {
  const total = { pushed: 0, accepted: 0, rejected: 0, skipped: 0 };
  let last = {};
  for (let i = 0; i < count; i += 1) {
    last = await pushOutbox(1, { requeue: false });
    for (const key of Object.keys(total)) total[key] += last[key] || 0;
    // Stop on anything that is not a per-event outcome (auth, network, outage, nothing left).
    if (last.reason && last.reason !== 'validation') break;
  }
  return { ...last, ...total, requeued, hasFailures: total.rejected > 0 || last.hasFailures };
}

function handlePushFailure(pending, error, { requeued = 0 } = {}) {
  const message = formatCloudErrorMessage(error) || 'Cloud push failed';
  const type = isCloudError(error) ? error.type : CLOUD_ERROR_TYPE.SERVER;
  const status = error?.status || 0;
  // 5xx / 408 / 429 are outages, never the event's fault — an unlabeled one must not map to permanent UNKNOWN.
  const transientStatus = status >= 500 || status === 408 || status === 429;
  const code = normalizeErrorCode(
    error?.code || (status === 422 ? 'VALIDATION_FAILED' : transientStatus ? 'INTERNAL_ERROR' : 'UNKNOWN')
  );
  const hint = error?.hint || defaultHintForCode(code);
  const retryable = transientStatus ? error?.retryable !== false : resolveRetryable(code, error?.retryable);

  syncLog('error', `Push batch failed type=${type} status=${status}: ${message}`);

  if (type === CLOUD_ERROR_TYPE.NETWORK) {
    return {
      pushed: 0,
      accepted: 0,
      rejected: 0,
      skipped: 0,
      pending: syncOutboxModel.countPending(),
      hasFailures: false,
      reason: 'network',
      error: message,
      code,
      hint,
      retryable: true,
      requeued,
    };
  }

  if (type === CLOUD_ERROR_TYPE.AUTH) {
    const reason = status === 403 ? 'branch_denied' : 'auth_failed';
    // Leave events pending; AUTH_REQUIRED is transient after re-login.
    return {
      pushed: 0,
      accepted: 0,
      rejected: 0,
      skipped: 0,
      pending: syncOutboxModel.countPending(),
      hasFailures: true,
      reason,
      error: message,
      code: code || (status === 403 ? SYNC_ERROR_CODE.BRANCH_ACCESS_DENIED : SYNC_ERROR_CODE.AUTH_REQUIRED),
      hint,
      fieldPaths: error?.fieldPaths ?? null,
      retryable: true,
      requeued,
    };
  }

  // Request-level validation / permanent body errors → mark each event rejected.
  if (type === CLOUD_ERROR_TYPE.VALIDATION || status === 422 || !retryable) {
    // One bad event must not reject its valid neighbours: resend one by one so only the culprit fails.
    if (pending.length > 1) return pushEachSeparately(pending.length, requeued);

    for (const row of pending) {
      syncOutboxModel.markRejected(row.clientEventId, {
        code,
        reason: message,
        retryable: false,
        hint,
        fieldPaths: error?.fieldPaths ?? null,
        details: error?.details ?? null,
        httpStatus: status,
        context: buildRejectionContext(row),
      });
      logRejectedEvent({
        clientEventId: row.clientEventId,
        eventType: row.eventType,
        code,
        reason: message,
        retryable: false,
        hint,
        fieldPaths: error?.fieldPaths,
        context: buildRejectionContext(row),
      });
    }
    return {
      pushed: 0,
      accepted: 0,
      rejected: pending.length,
      skipped: 0,
      pending: syncOutboxModel.countPending(),
      failed: syncOutboxModel.countFailed(),
      hasFailures: true,
      reason: 'validation',
      error: message,
      code,
      hint,
      fieldPaths: error?.fieldPaths ?? null,
      retryable: false,
      requeued,
    };
  }

  if (type === CLOUD_ERROR_TYPE.SERVER || status >= 500 || retryable) {
    // Batch-level outage: keep retrying (backoff caps at 30 min). Never go permanent — a long
    // outage would otherwise silently drop every unsynced sale.
    for (const row of pending) {
      syncOutboxModel.markRejected(row.clientEventId, {
        code: code || SYNC_ERROR_CODE.INTERNAL_ERROR,
        reason: message,
        retryable: true,
        hint,
        fieldPaths: error?.fieldPaths ?? null,
        details: error?.details ?? null,
        httpStatus: status,
        context: buildRejectionContext(row),
      });
      syncLog(
        'info',
        `Retry scheduled #${(row.retryCount || 0) + 1} ${row.eventType} ${row.clientEventId}: ${message}`,
      );
    }
    return {
      pushed: 0,
      accepted: 0,
      rejected: pending.length,
      skipped: 0,
      pending: syncOutboxModel.countPending(),
      failed: syncOutboxModel.countFailed(),
      hasFailures: true,
      reason: 'server',
      error: message,
      code,
      hint,
      retryable: true,
      requeued,
    };
  }

  for (const row of pending) {
    syncOutboxModel.markRejected(row.clientEventId, {
      code: SYNC_ERROR_CODE.INTERNAL_ERROR,
      reason: message,
      retryable: true,
      hint: defaultHintForCode(SYNC_ERROR_CODE.INTERNAL_ERROR),
      httpStatus: status,
      context: buildRejectionContext(row),
    });
  }

  return {
    pushed: 0,
    accepted: 0,
    rejected: pending.length,
    skipped: 0,
    pending: syncOutboxModel.countPending(),
    failed: syncOutboxModel.countFailed(),
    hasFailures: true,
    reason: 'error',
    error: message,
    code,
    hint,
    retryable: true,
    requeued,
  };
}

/**
 * Sync cycle order (cloud contract):
 *  1) delta pull (catalog / inventory SoT)
 *  2) push pending local events
 * Sales history pull remains bootstrap-only (optional UI restore).
 */
async function pullDeltaSafe() {
  try {
    return await pullDelta();
  } catch (error) {
    if (error instanceof CloudError && error.type === CLOUD_ERROR_TYPE.NETWORK) {
      return {
        pulled: false, reason: 'network',
        error: formatCloudErrorMessage(error),
        code: error.code, hint: error.hint, retryable: true,
      };
    }
    if (error instanceof CloudError && error.status === 403) {
      return {
        pulled: false, reason: 'branch_denied',
        error: formatCloudErrorMessage(error),
        code: error.code ?? SYNC_ERROR_CODE.BRANCH_ACCESS_DENIED,
        hint: error.hint, retryable: false,
      };
    }
    if (error instanceof CloudError && error.type === CLOUD_ERROR_TYPE.AUTH) {
      return {
        pulled: false, reason: 'auth_failed',
        error: formatCloudErrorMessage(error),
        code: error.code ?? SYNC_ERROR_CODE.AUTH_REQUIRED,
        hint: error.hint, retryable: true,
      };
    }
    return {
      pulled: false, reason: 'error',
      error: formatCloudErrorMessage(error) || error.message,
      code: error?.code ?? null,
      hint: error?.hint ?? null,
      fieldPaths: error?.fieldPaths ?? null,
      retryable: resolveRetryable(error?.code, error?.retryable),
    };
  }
}

/**
 * Sync cycle order:
 *  1) PUSH pending local events first (sales reach the cloud before a pull
 *     can overwrite local product/stock state)
 *  2) PULL catalog and inventory delta, followed by invoice history when v2 is enabled.
 */
export async function runSyncCycle({ batchSize = SYNC_PUSH_MAX_EVENTS } = {}) {
  const meta = syncMetaModel.getSyncMeta();
  const limit = Math.min(
    Math.max(1, Number(batchSize) || SYNC_PUSH_MAX_EVENTS),
    SYNC_PUSH_MAX_EVENTS
  );

  // ---- 1) PUSH ----
  let push = {
    pushed: 0, accepted: 0, rejected: 0, skipped: 0,
    pending: syncOutboxModel.countPending(),
    hasFailures: false,
  };

  if (!isNetworkOnline()) {
    push = { ...push, reason: 'offline' };
  } else {
    let firstBatch = true;
    for (;;) {
      const batch = await pushOutbox(limit, { requeue: firstBatch });
      firstBatch = false;
      push = {
        ...batch,
        pushed: (push.pushed || 0) + (batch.pushed || 0),
        accepted: (push.accepted || 0) + (batch.accepted || 0),
        rejected: (push.rejected || 0) + (batch.rejected || 0),
        skipped: (push.skipped || 0) + (batch.skipped || 0),
        hasFailures: Boolean(push.hasFailures || batch.hasFailures),
      };
      if (batch.reason === 'branch_denied' || batch.reason === 'auth_failed') break;
      if ((batch.accepted || 0) + (batch.skipped || 0) === 0 || (batch.pending || 0) === 0) break;
    }
  }

  // ---- 2) PULL ----
  let pull;
  if (push.reason === 'branch_denied') {
    pull = {
      pulled: false, reason: 'branch_denied',
      error: push.error, code: push.code, hint: push.hint,
    };
  } else if (!meta?.bootstrapDone) {
    pull = { pulled: false, reason: 'bootstrap_required' };
  } else if (!isNetworkOnline()) {
    pull = { pulled: false, reason: 'offline' };
  } else {
    pull = await pullDeltaSafe();
  }

  if (pull.reason === 'branch_denied') {
    push = { ...push, reason: 'branch_denied', error: pull.error, code: pull.code, hint: pull.hint, hasFailures: true };
  }

  const failedOutbox = syncOutboxModel.countFailed();
  const failedEvents = syncOutboxModel.listFailedSummaries(10);
  if (failedOutbox > 0) {
    syncLog('error', `Cycle done with ${failedOutbox} rejected upload(s).`);
    for (const row of failedEvents) {
      syncLog(
        'error',
        `  → ${row.eventType} ${row.saleNumber || row.clientEventId}` +
          ` [${row.lastErrorCode || 'UNKNOWN'}] retryable=${row.retryable}: ${row.lastError}`
      );
    }
  }

  return {
    meta: syncMetaModel.getSyncMeta(),
    pendingOutbox: syncOutboxModel.countPending(),
    failedOutbox,
    pendingByType: syncOutboxModel.countPendingByType(),
    failedEvents,
    push,
    pull,
  };
}

export function getSyncStatus() {
  const meta = syncMetaModel.getSyncMeta();
  return {
    meta,
    pendingOutbox: syncOutboxModel.countPending(),
    failedOutbox: syncOutboxModel.countFailed(),
    pendingByType: syncOutboxModel.countPendingByType(),
    // DEV: remove failedEvents before client delivery
    failedEvents: syncOutboxModel.listFailedSummaries(10),
    cloudConfigured: cloudClient.isCloudConfigured(),
    cloudAuthRequired: Boolean(meta?.bootstrapDone) && syncMetaModel.isCloudSessionExpired(meta),
    online: isNetworkOnline(),
  };
}

export async function retryFailedEvent(clientEventId) {
  const requeued = syncOutboxModel.requeueEvent(clientEventId);
  if (!requeued) return { requeued: false, cycle: null };
  const cycle = await runSyncCycle();
  return { requeued: true, cycle };
}

export default {
  isNetworkOnline,
  applyBootstrap,
  applyDelta,
  pullBootstrap,
  pullDelta,
  pullDeltaSafe,
  pushOutbox,
  runSyncCycle,
  retryFailedEvent,
  getSyncStatus,
  SYNC_PUSH_MAX_EVENTS,
};
