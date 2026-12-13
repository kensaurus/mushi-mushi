/**
 * FILE: apps/admin/src/lib/stopFix.ts
 * PURPOSE: "Stop this fix" on the bug page (report c87a84a3). While a coding
 *          agent drafts a fix, the bug page's status bar offers Stop; the
 *          server (POST /v1/admin/reports/:id/stop-fix) ends the worker run or
 *          cloud job and marks the attempt cancelled, and the report stays open.
 *          Before it, a drafting fix could only be stopped on Fixes or Pipeline.
 */

import { useCallback, useState } from 'react'
import { apiFetch } from './supabase'
import { useToast } from './toast'

interface StopFixResult {
  attempts: number
  /** What was stopped, in the server's words (report-stop-fix.ts stopFixMessage). */
  message: string | null
}

/** The stop route's path for one report. */
export function stopFixPath(reportId: string): string {
  return `/v1/admin/reports/${encodeURIComponent(reportId)}/stop-fix`
}

/** Stop the fix drafting on one report. `onDone` runs once the server answered with the fix's real state. */
export function useStopFix(onDone: () => void) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const stop = useCallback(
    async (reportId: string) => {
      setBusy(true)
      const res = await apiFetch<StopFixResult>(stopFixPath(reportId), { method: 'POST' })
      setBusy(false)
      if (!res.ok) {
        toast.error('Could not stop the fix', res.error?.message ?? 'Nothing was changed. Try again in a moment.')
        // It finished on its own meanwhile: show what it did.
        if (res.error?.code === 'NOTHING_RUNNING') onDone()
        return false
      }
      toast.success('Fix stopped', res.data?.message ?? undefined)
      onDone()
      return true
    },
    [toast, onDone],
  )

  return { stop, busy }
}
