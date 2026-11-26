import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { apiRequest } from '@/api/apiHelper'
import { ENDPOINTS } from '@/api/endpoints'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/AuthContext'
import { useSync } from '@/hooks/useSync'

const POLL_MS = 5_000

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// Cloud pushed "price / stock changed": non-blocking pop-up for the sale window,
// then a full lock + automatic sync (prices, stock, daily prices) until it finishes.
export default function SyncSignalGate() {
  const { user } = useAuth()
  const { runSync, isOnline } = useSync()
  const [signal, setSignal] = useState(null) // { remainingMs, fetchedAt }
  const [now, setNow] = useState(() => Date.now())
  const [syncError, setSyncError] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const syncing = useRef(false)

  const poll = useCallback(async () => {
    try {
      const data = await apiRequest(ENDPOINTS.syncSignal, { method: 'GET' })
      if (!data?.pending) {
        setSignal(null)
        setDismissed(false)
        return
      }
      setSignal({ remainingMs: data.deadlineAt - data.now, fetchedAt: Date.now() })
    } catch {
      /* local server unreachable — keep the last known state */
    }
  }, [])

  useEffect(() => {
    if (!user) return undefined
    const first = window.setTimeout(poll, 0)
    const id = window.setInterval(poll, POLL_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(id)
    }
  }, [user, poll])

  useEffect(() => {
    if (!signal) return undefined
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [signal])

  const remaining = signal ? signal.remainingMs - (now - signal.fetchedAt) : null
  const locked = signal != null && remaining <= 0 && !dismissed

  const startSync = useCallback(async () => {
    if (syncing.current) return
    syncing.current = true
    const result = await runSync({ silent: true })
    syncing.current = false
    if (result?.success === false) {
      setSyncError(
        typeof result.error === 'string' ? result.error : 'Sync failed. Check the connection and retry.',
      )
      return
    }
    setSyncError('')
    await poll()
  }, [runSync, poll])

  useEffect(() => {
    if (!locked || !isOnline) return undefined
    const id = window.setTimeout(startSync, 0)
    return () => window.clearTimeout(id)
  }, [locked, isOnline, startSync])

  if (!user || !signal) return null

  if (locked) {
    return (
      <div
        className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-background/95 p-6 text-center backdrop-blur"
        role="alertdialog"
        aria-modal="true"
        aria-live="assertive"
      >
        <RefreshCw className={`size-10 ${syncError ? '' : 'animate-spin'}`} aria-hidden />
        <h2 className="text-xl font-semibold">Syncing prices and stock</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          {syncError ||
            (isOnline
              ? 'Please wait. The system unlocks as soon as the sync finishes.'
              : 'No connection. Sync could not run.')}
        </p>
        {(syncError || !isOnline) && (
          <div className="flex gap-2">
            <Button onClick={startSync} disabled={!isOnline}>
              Retry sync
            </Button>
            {!isOnline && (
              <Button variant="outline" onClick={() => setDismissed(true)}>
                Continue offline
              </Button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className="fixed bottom-4 right-4 z-[90] w-80 rounded-xl border bg-card p-4 shadow-lg"
      role="status"
      aria-live="polite"
    >
      <p className="text-sm font-semibold">Update available</p>
      <p className="mt-1 text-sm text-muted-foreground">
        Prices or stock changed. Complete your current sale within{' '}
        <span className="font-mono font-semibold text-foreground">
          {formatRemaining(remaining)}
        </span>
        , then the system will sync.
      </p>
      <Button className="mt-3 w-full" size="sm" variant="outline" onClick={startSync}>
        Sync now
      </Button>
    </div>
  )
}
