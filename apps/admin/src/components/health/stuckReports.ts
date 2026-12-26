/**
 * FILE: apps/admin/src/components/health/stuckReports.ts
 * PURPOSE: Reports stuck before triage, and the recovery that sends them on (console 2026-11-19: a stuck
 *          state needs a working button in the same spot). It runs the same recovery as the 5-minute cron,
 *          for this app only, and says what it did.
 *
 * Data: GET /v1/admin/queue/stats (this app: the project header narrows it, the same scope the trigger
 *       acts on), POST /v1/admin/health/cron/pipeline-recovery/trigger (owners and admins).
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'

export interface QueueStats {
  hasAnyProject: boolean
  strandedReports: number
  retryableFailed: number
  stalePending: number
  recoverable: number
}

interface RecoverResult {
  reports: number
  queue: number
  reconciled: number
  message: string
}

/** "3 reports stuck before triage · 1 failed job · 2 jobs waiting 15 min+" (zero parts dropped). */
export function stuckSummary(s: Pick<QueueStats, 'strandedReports' | 'retryableFailed' | 'stalePending'>): string {
  const parts: string[] = []
  if (s.strandedReports > 0) parts.push(`${s.strandedReports} report${s.strandedReports === 1 ? '' : 's'} stuck before triage`)
  if (s.retryableFailed > 0) parts.push(`${s.retryableFailed} failed job${s.retryableFailed === 1 ? '' : 's'} with tries left`)
  if (s.stalePending > 0) parts.push(`${s.stalePending} job${s.stalePending === 1 ? '' : 's'} waiting 15 min+`)
  return parts.length ? parts.join(' · ') : 'Nothing stuck before triage'
}

export function useStuckReports() {
  const { data, loading, reload } = usePageData<QueueStats>('/v1/admin/queue/stats')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)

  const recover = async () => {
    setBusy(true)
    setResult(null)
    try {
      const res = await apiFetch<RecoverResult>('/v1/admin/health/cron/pipeline-recovery/trigger', { method: 'POST' })
      setResult(res.ok && res.data ? { ok: true, message: res.data.message } : { ok: false, message: res.error?.message ?? 'Recovery did not run. Try again in a minute.' })
    } catch {
      setResult({ ok: false, message: 'Could not reach Mushi Mushi. Check your connection and retry.' })
    } finally {
      setBusy(false)
      reload()
    }
  }
  return { loading: loading && !data, stats: data?.hasAnyProject ? data : null, busy, result, recover }
}

export type StuckReports = ReturnType<typeof useStuckReports>
