/**
 * FILE: apps/admin/src/components/OfflineBanner.tsx
 * PURPOSE: One line while there is no connection: what is on the page is from when, and what waits.
 *          It also sends the reports that waited on the phone, and asks the server again.
 */

import { useCallback, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { noNetwork, askAgain, onAskAgain, useKeptAt } from '../lib/connection'
import { reportDetailPath } from '../lib/reportUrl'
import { invalidateApiCache } from '../lib/supabase'
import { useOnlineStatus } from '../lib/onlineStatus'
import { useToast } from '../lib/toast'
import { sendWaiting, useWaitingReports } from '../lib/waitingReports'
import { agoWords } from './reports/types'

/** While the page shows what the phone kept, the server is asked this often. */
const ASK_EVERY_MS = 20_000

function offlineLine(online: boolean, signedIn: boolean, keptAt: number | null, waiting: number): string | null {
  if (online && keptAt === null) return null
  if (!signedIn) return 'No connection. You can sign in when it is back.'
  return [
    online ? 'Mushi Mushi does not answer.' : 'No connection.',
    keptAt !== null ? `Last read ${agoWords(new Date(keptAt).toISOString())}.` : 'Nothing can be changed now.',
    waiting > 0 ? `${waiting === 1 ? '1 report waits' : `${waiting} reports wait`}.` : null,
  ].filter(Boolean).join(' ')
}

export function OfflineBanner() {
  const { online, lastOfflineAt } = useOnlineStatus()
  const { user } = useAuth()
  const userId = user?.id ?? null
  const keptAt = useKeptAt()
  const waiting = useWaitingReports(userId).filter((r) => !r.refused).length
  const toast = useToast()
  const navigate = useNavigate()
  const wasOffline = useRef(false)

  useEffect(() => {
    if (!online) {
      wasOffline.current = true
      return
    }
    if (!wasOffline.current || !lastOfflineAt) return
    wasOffline.current = false
    invalidateApiCache()
    toast.success('Back online')
  }, [lastOfflineAt, online, toast])

  const send = useCallback(async () => {
    if (!userId || noNetwork()) return
    for (const r of await sendWaiting(userId)) {
      const open = { label: 'Open the report', onClick: () => navigate(reportDetailPath(r.reportId, r.projectId)) }
      if (r.note) toast.warn('Your report was sent', r.note, open)
      else toast.success('Your report was sent', r.title, open)
    }
  }, [navigate, toast, userId])

  // Reports go at the start, when the connection is back, and when the app comes to the front.
  useEffect(() => {
    void send()
    const stop = onAskAgain(() => void send())
    const seen = () => {
      if (document.visibilityState === 'visible') void send()
    }
    document.addEventListener('visibilitychange', seen)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', seen)
    }
  }, [send])

  // There may be a network and still no server, and then no event says when it is back.
  const stale = keptAt !== null || waiting > 0
  useEffect(() => {
    if (!stale) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !noNetwork()) askAgain()
    }, ASK_EVERY_MS)
    return () => clearInterval(timer)
  }, [stale])

  const line = offlineLine(online, user !== null, keptAt, waiting)
  if (!line) return null

  return (
    // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
    // Not a Card: a Card is a flat section of the page (ADR 0099). A line of its own above the page, so it covers nothing.
    <p role="status" data-offline-line data-testid="mushi-offline-line" className="flex shrink-0 items-center justify-center gap-2 border-b border-edge bg-surface-raised px-4 pb-1.5 pt-[calc(env(safe-area-inset-top,0px)+0.375rem)] text-center text-xs text-fg">
      <span className="size-2 shrink-0 rounded-full bg-warn" aria-hidden="true" />
      {line}
    </p>
  )
}
