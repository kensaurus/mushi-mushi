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
 * - Then an attempt is marked `cancelled` only when the job or claim that
 *   owns it actually ended. A queued job that becomes running between the
 *   read and the compare-and-set is stopped as a running job; if it is still
 *   running after that, its attempt stays live and the call does not report
 *   success. Attempt ids in `protectAttemptIds` (a vendor run the caller could
 *   not stop) stay live too.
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
  /**
   * Jobs still queued or running after the stop, including one that became
   * running during the queued compare-and-set and could not then be stopped.
   */
  stillRunning: number
  /** The stop changed the work, but marking its attempt cancelled failed. */
  attemptError: boolean
  /**
   * What stopped, in plain words, with no failure sentence mixed in.
   * Null when nothing stopped.
   */
  message: string | null
}

interface LiveJob {
  id: string
  status: string
  fix_attempt_id: string | null
}

/** What stopping did, in plain words; null when nothing stopped. The failure sentence is stopFixFailure. */
export function stopFixMessage(stop: CloseStop, attempts: number): string | null {
  const ran = closeStopMessage({ ...stop, failed: false })
  if (ran) return ran
  return attempts > 0 ? 'Stopped the fix.' : null
}

/** What could not be finished, with none of the "what stopped" sentences. Null when the stop fully succeeded. */
export function stopFixFailure(stop: CloseStop, attemptError: boolean): string | null {
  const parts: string[] = []
  if (stop.failed) parts.push('Could not check for a running fix: look on Fix progress > Workers.')
  if (attemptError) parts.push('Could not update the fix after the stop.')
  return parts.length ? parts.join(' ') : null
}

function addStop(into: CloseStop, extra: CloseStop): void {
  into.stoppedRuns += extra.stoppedRuns
  into.unqueued += extra.unqueued
  into.cancelledDispatches += extra.cancelledDispatches
  into.stoppedCloud += extra.stoppedCloud
  into.runningCloud += extra.runningCloud
  if (extra.failed) into.failed = true
  for (const lane of extra.lanes) if (!into.lanes.includes(lane)) into.lanes.push(lane)
}

/** Jobs on the report that are still queued or running. An error is a failed read, not an empty list. */
async function liveJobs(db: Db, reportId: string): Promise<{ jobs: LiveJob[]; error: boolean }> {
  const { data, error } = await db
    .from('fix_dispatch_jobs')
    .select('id, status, fix_attempt_id')
    .eq('report_id', reportId)
    .in('status', ['queued', 'running'])
  if (error) return { jobs: [], error: true }
  return {
    jobs: ((data ?? []) as Array<{ id: string; status: string; fix_attempt_id?: string | null }>).map((j) => ({
      id: j.id,
      status: j.status,
      fix_attempt_id: j.fix_attempt_id ?? null,
    })),
    error: false,
  }
}

export async function stopFixOnReport(
  db: Db,
  input: {
    reportId: string
    projectId: string
    now: Date
    cancelCloud?: CancelCloud
    /**
     * Attempt ids the caller already decided to leave live (a vendor run that
     * could not be stopped). Jobs still running after this call are added too.
     */
    protectAttemptIds?: Set<string>
  },
): Promise<StopFixResult> {
  const opts = { now: input.now, closedAs: 'stopped' as const, why: STOP_WHY, cancelCloud: input.cancelCloud }
  const first = await stopWorkOnClose(db, [input.reportId], opts)
  const stop = first.byReport.get(input.reportId) ?? { stoppedRuns: 0, lanes: [], unqueued: 0, cancelledDispatches: 0, stoppedCloud: 0, runningCloud: 0, failed: false }
  const stopped = [...first.stopped]
  // A queued job the first pass skipped (it became running between the read and
  // the compare-and-set) is still queued or running. Stop it as a running job.
  let live = await liveJobs(db, input.reportId)
  if (live.error) stop.failed = true
  else if (live.jobs.length > 0) {
    const second = await stopWorkOnClose(db, [input.reportId], opts)
    const extra = second.byReport.get(input.reportId)
    if (extra) addStop(stop, extra)
    stopped.push(...second.stopped)
    live = await liveJobs(db, input.reportId)
    if (live.error) stop.failed = true
  }

  const protect = input.protectAttemptIds ?? new Set<string>()
  for (const job of live.jobs) if (job.fix_attempt_id) protect.add(job.fix_attempt_id)
  // A live job with no attempt id cannot be tied to one row, so no attempt on the report is cancelled.
  const untiedLiveJob = !live.error && live.jobs.some((job) => !job.fix_attempt_id)
  // Cancel attempts only after a claim or a job actually ended. A vendor that kept going is not one of those.
  const ended = stop.stoppedRuns + stop.unqueued + stop.cancelledDispatches + stop.stoppedCloud > 0
  let attempts = 0
  let attemptError = false
  if (!live.error && !untiedLiveJob && ended) {
    let update = db
      .from('fix_attempts')
      .update({ status: 'cancelled', error: 'Stopped from the bug page.', completed_at: input.now.toISOString() })
      .eq('report_id', input.reportId)
      .eq('project_id', input.projectId)
      .in('status', [...LIVE_ATTEMPT_STATUSES])
    if (protect.size > 0) update = update.not('id', 'in', `(${[...protect].join(',')})`)
    const { data, error } = await update.select('id')
    if (error) attemptError = true
    else attempts = (data ?? []).length
  }
  const stillRunning = live.error ? 0 : live.jobs.length
  const work = stop.stoppedRuns + stop.unqueued + stop.cancelledDispatches + stop.stoppedCloud + stop.runningCloud
  const nothing = !stop.failed && !attemptError && stillRunning === 0 && work === 0 && attempts === 0
  return { stop, attempts, stopped, nothing, stillRunning, attemptError, message: stopFixMessage(stop, attempts) }
}
