// Holds the cloud SSE stream (GET /sync/stream) and remembers "sync required" until a sync succeeds.
// The cashier UI polls GET /api/sync/signal; the server window (default 5 min) is set in the cloud.
import * as syncMetaModel from '../../models/syncMeta.model.js';
import * as cloudClient from './cloudClient.js';

const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;

let started = false;
let signal = null; // { requiredSince, windowSeconds, reason }
let defaultWindowSeconds = 300;

function applyEvent(name, rawData) {
  let data = {};
  try {
    data = JSON.parse(rawData || '{}');
  } catch {
    /* ignore malformed payload */
  }
  if (Number(data.windowSeconds) > 0) defaultWindowSeconds = Number(data.windowSeconds);
  if (name === 'tenant-blocked') return syncMetaModel.updateSyncMeta({ branchStatus: 'blocked' });
  if (name === 'tenant-unblocked') return syncMetaModel.updateSyncMeta({ branchStatus: 'open' });
  if (name !== 'sync-required') return;
  // keep the earliest signal so repeated changes do not extend the cashier's window
  if (!signal) {
    signal = {
      requiredSince: Date.now(),
      windowSeconds: defaultWindowSeconds,
      reason: data.reason || 'update',
    };
  }
}

async function connectOnce() {
  const meta = syncMetaModel.getSyncMeta();
  if (!meta?.accessToken || !meta?.branchId || !cloudClient.isCloudConfigured()) {
    throw new Error('not linked');
  }
  const response = await cloudClient.openStream('/sync/stream', { branchId: meta.branchId });
  if (response.status === 403) {
    const body = await response.json().catch(() => ({}));
    // Company blocked while this POS was offline: lock as soon as it reconnects.
    if (body?.code === 'TENANT_BLOCKED') syncMetaModel.updateSyncMeta({ branchStatus: 'blocked' });
  }
  if (!response.ok || !response.body) throw new Error(`stream ${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let name = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      applyEvent(name, data);
    }
  }
}

export function startPushListener() {
  if (started) return;
  started = true;
  (async () => {
    let delay = RETRY_MIN_MS;
    for (;;) {
      try {
        await connectOnce();
        delay = RETRY_MIN_MS; // clean close -> reconnect quickly
      } catch {
        delay = Math.min(delay * 2, RETRY_MAX_MS); // offline / not linked / auth -> back off
      }
      await new Promise((r) => setTimeout(r, delay));
    }
  })();
}

export function getSyncSignal() {
  if (!signal) return { pending: false };
  const deadlineAt = signal.requiredSince + signal.windowSeconds * 1000;
  return { pending: true, ...signal, deadlineAt, now: Date.now() };
}

export function clearSyncSignal() {
  signal = null;
}
