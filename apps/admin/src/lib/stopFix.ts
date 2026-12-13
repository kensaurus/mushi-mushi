/**
 * FILE: apps/admin/src/lib/stopFix.ts
 * PURPOSE: "Stop this fix" on the bug page (report c87a84a3). While a coding
 *          agent drafts a fix, the bug page's status bar offers Stop; the
 *          server (POST /v1/admin/reports/:id/stop-fix) ends the worker run or
 *          cloud job. A vendor that cannot be stopped (GitHub's cloud agent)
 *          stays a warning, not a finished stop. NOTHING_RUNNING leaves a
 *          pending dispatch tracked. A partial stop reloads the report.
 */

import { useCallback, useState } from 'react'
import { apiFetch } from './supabase'
import { useToast } from './toast'

interface StopFixStopped {
  runningCloud?: number
}

interface StopFixResult {
  attempts: number
  /** What was stopped, in the server's words (report-stop-fix.ts stopFixMessage). */
  message: string | null
  /** Present when the stop changed some work and the response is still an error. */
  partial?: boolean
  stopped?: StopFixStopped
}

/** The stop route's path for one report. */
function stopFixPath(reportId: string): string {
  return `/v1/admin/reports/${encodeURIComponent(reportId)}/stop-fix`
}

/**
 * Stop the fix drafting on one report.
 * `onStopped` runs when the server changed the fix (including a partial stop),
 * so the page reloads. It does not run for NOTHING_RUNNING or a job that is
 * still running and unchanged: a dispatch that has not been recorded yet keeps
 * its local tracking.
 */
export function useStopFix(onStopped: () => void) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const stop = useCallback(
    async (reportId: string) => {
      setBusy(true)
      const res = await apiFetch<StopFixResult>(stopFixPath(reportId), { method: 'POST' })
      setBusy(false)
      if (!res.ok) {
        const failed = res.error?.message ?? 'Nothing was changed. Try again in a moment.'
        if (res.data?.partial) {
          toast.error(failed, res.data.message ?? undefined)
          onStopped()
        } else {
          toast.error('Could not stop the fix', failed)
        }
        return false
      }
      if ((res.data?.stopped?.runningCloud ?? 0) > 0) {
        toast.warn('A cloud agent may still finish', res.data?.message ?? 'Its service has no stop, so it may still open a pull request.')
      } else {
        toast.success('Fix stopped', res.data?.message ?? undefined)
      }
      onStopped()
      return true
    },
    [toast, onStopped],
  )

  return { stop, busy }
}
