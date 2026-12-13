/**
 * FILE: packages/server/supabase/functions/_shared/report-stop-fix.ts
 * PURPOSE: "Stop this fix" on the bug page (report c87a84a3): stop the fix a
 *          coding agent is drafting on one report, and leave the report open.
 *
 * OVERVIEW:
 * - The same stop closing a report runs (report-close-runs.ts stopWorkOnClose,
 *   ADR 0104): a local worker claim ends as stopped, the report leaves worker
 *   queues, a cloud job is cancelled and its vendor run stopped where the
 *   vendor has a stop.
 * - Then every attempt still queued or running on the report is marked
 *   `cancelled`, so the bug page reads "stopped" instead of Drafting (the
 *   bug-state.ts STOPPED_LINE) and a new fix may start.
 *
 * DEPENDENCIES: report-close-runs.ts; the caller passes the vendor stop
 *   (agent-adapters cancelCloudAgentAttempt) so this file stays small.
 *
 * USAGE: api/routes/report-stop-fix.ts (served by api-repo). Never throws.
 */

import type { getServiceClient } from './db.ts'
import { closeStopMessage, stopWorkOnClose, type CancelCloud, type CloseStop, type StoppedClaim } from './report-close-runs.ts'

type Db = ReturnType<typeof getServiceClient>

/** Attempt statuses that read as a fix under way (fix-report-truth.ts LIVE_ATTEMPT_STATUSES). */
const LIVE_ATTEMPT_STATUSES = ['queued', 'running', 'pending', 'dispatched']

export const STOP_WHY = 'stopped from the bug page'

export interface StopFixResult {
  stop: CloseStop
  /** Attempts this call moved from queued or running to cancelled. */
  attempts: number
  /** Local worker claims ended, for the audit rows. */
  stopped: StoppedClaim[]
  /** True when nothing was running on the report. */
  nothing: boolean
  /** One or two plain sentences for the toast; null when nothing was running. */
  message: string | null
}

/** What stopping did, in plain words; null when nothing was running. */
export function stopFixMessage(stop: CloseStop, attempts: number): string | null {
  const ran = closeStopMessage(stop)
  if (ran) return ran
  return attempts > 0 ? 'Stopped the fix.' : null
}

export async function stopFixOnReport(
  db: Db,
  input: { reportId: string; projectId: string; now: Date; cancelCloud?: CancelCloud },
): Promise<StopFixResult> {
  const { byReport, stopped } = await stopWorkOnClose(db, [input.reportId], {
    now: input.now,
    closedAs: 'stopped',
    why: STOP_WHY,
    cancelCloud: input.cancelCloud,
  })
  const stop = byReport.get(input.reportId) ?? { stoppedRuns: 0, lanes: [], unqueued: 0, cancelledDispatches: 0, stoppedCloud: 0, runningCloud: 0, failed: false }
  let attempts = 0
  const { data, error } = await db
    .from('fix_attempts')
    .update({ status: 'cancelled', error: 'Stopped from the bug page.', completed_at: input.now.toISOString() })
    .eq('report_id', input.reportId)
    .eq('project_id', input.projectId)
    .in('status', LIVE_ATTEMPT_STATUSES)
    .select('id')
  if (error) stop.failed = true
  else attempts = (data ?? []).length
  const work = stop.stoppedRuns + stop.unqueued + stop.cancelledDispatches + stop.stoppedCloud + stop.runningCloud
  const nothing = !stop.failed && work === 0 && attempts === 0
  return { stop, attempts, stopped, nothing, message: stopFixMessage(stop, attempts) }
}
