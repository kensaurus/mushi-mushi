/**
 * FILE: packages/server/supabase/functions/_shared/report-close-runs.ts
 * PURPOSE: Closing a report stops the work still running on it (ADR 0104).
 *
 * Pentest re-test 2026-12-04: a local worker lane claimed a fresh report, a
 * person dismissed it, and the coding agent kept going until someone found
 * the run on Fix progress > Workers and pressed "Stop the run". Closing now
 * does that in the same request, for every close path (the report page, the
 * row close, the bulk bar, MCP):
 *
 *   - an active local-worker claim ends as `stopped`, exactly as "Stop the
 *     run" ends it (work-status.ts stopRun): the machine's next heartbeat
 *     finds the lease gone and stops the agent within a minute;
 *   - the report leaves every worker queue;
 *   - a cloud fix that has not started yet is cancelled;
 *   - a cloud fix already running is cancelled the way "Cancel" on the
 *     dispatch does it: the job row first, then the vendor run through the
 *     `cancelCloud` the caller passes (agent-adapters cancelCloudAgentAttempt).
 *     A vendor with no stop (GitHub's agent) keeps going; the result says so.
 *
 * Anyone allowed to close the report stops its run: once the report is
 * closed the run has nothing left to fix. A worker key closing a report its
 * own machine holds (`mushi work` closing what it found already fixed) keeps
 * its claim: that run is the one closing it.
 *
 * Kept small and free of route code: `api` is at Supabase's deploy limit.
 */

import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/** Statuses that close a report. A move into one of them from an open status stops its work. */
export const CLOSING_STATUSES: ReadonlySet<string> = new Set(['dismissed', 'fixed', 'resolved', 'verified'])

/** Whether a status change closes a report that was open. */
export function closesReport(previous: string | null | undefined, next: unknown): boolean {
  return typeof next === 'string' && CLOSING_STATUSES.has(next) && !CLOSING_STATUSES.has(String(previous ?? ''))
}

export interface CloseStop {
  /** Local worker runs ended as stopped. */
  stoppedRuns: number
  /** The lanes those runs were on, for the result line. */
  lanes: string[]
  /** Worker queue rows removed. */
  unqueued: number
  /** Cloud fixes that had not started, cancelled. */
  cancelledDispatches: number
  /** Cloud fixes that were running, stopped (job cancelled and the vendor run stopped). */
  stoppedCloud: number
  /** Cloud agent runs still going: their vendor could not be stopped from Mushi. */
  runningCloud: number
  /** True when the work on the report could not be read or ended: the result says to check by hand. */
  failed: boolean
}

export const EMPTY_CLOSE_STOP: CloseStop = { stoppedRuns: 0, lanes: [], unqueued: 0, cancelledDispatches: 0, stoppedCloud: 0, runningCloud: 0, failed: false }

/** Stops one cloud agent run at its vendor and closes its attempt (agent-adapters cancelCloudAgentAttempt). */
export type CancelCloud = (
  db: Db,
  input: { attemptId: string; projectId: string; kind: string; externalAgentId?: string | null; externalRunId?: string | null },
) => Promise<{ vendorCancelled: boolean }>

/** A claim this close ended, for the audit row. */
export interface StoppedClaim {
  id: string
  reportId: string
  projectId: string
  lane: string | null
  kind: string
}

const IN_CHUNK = 100

/**
 * Shown when a cloud run could not be stopped (GitHub's agent has no stop).
 * bug-state.ts reads the same words, and the attempt keeps this error while
 * that run is still going, so the bug page does not offer a replacement.
 */
export const VENDOR_STILL_RUNNING_LINE = 'A cloud agent may still finish its run, because its service has no stop. Close any PR it opens.'

/** Stored on the attempt those words describe. Not a status: the attempt stays live. */
export const VENDOR_STILL_RUNNING_ERROR = 'The cloud agent is still running: its service has no stop.'

/** What closing did to the work on one report, in one or two plain sentences; null when nothing was running. */
export function closeStopMessage(s: CloseStop): string | null {
  const parts: string[] = []
  if (s.stoppedRuns > 0) {
    const on = s.lanes.length ? ` on ${s.lanes.join(', ')}` : ''
    parts.push(`Stopped the fix that was running${on}; the machine ends it within a minute.`)
  }
  if (s.cancelledDispatches > 0) parts.push('Cancelled the cloud fix that had not started.')
  if (s.stoppedCloud > 0) parts.push(`Stopped the cloud ${s.stoppedCloud === 1 ? 'fix' : 'fixes'} that ${s.stoppedCloud === 1 ? 'was' : 'were'} running.`)
  if (s.unqueued > 0 && s.stoppedRuns === 0) parts.push(`Took it out of ${s.unqueued === 1 ? 'a worker queue' : `${s.unqueued} worker queues`}.`)
  if (s.runningCloud > 0) parts.push(VENDOR_STILL_RUNNING_LINE)
  if (s.failed) parts.push('Could not check for a running fix: look on Fix progress > Workers.')
  return parts.length ? parts.join(' ') : null
}

/**
 * Stop the work on `reportIds`, which the caller just closed. Never throws:
 * the close already happened, so a failure comes back as `failed` for the
 * result line. `callerApiKeyId`: a worker key's own claims are kept.
 */
export async function stopWorkOnClose(
  db: Db,
  reportIds: readonly string[],
  opts: { now: Date; callerApiKeyId?: string | null; closedAs: string; cancelCloud?: CancelCloud; why?: string },
): Promise<{ byReport: Map<string, CloseStop>; stopped: StoppedClaim[] }> {
  const byReport = new Map<string, CloseStop>()
  const stopped: StoppedClaim[] = []
  const ids = [...new Set(reportIds)]
  const entry = (id: string) => {
    let e = byReport.get(id)
    if (!e) byReport.set(id, (e = { ...EMPTY_CLOSE_STOP, lanes: [] }))
    return e
  }
  const failAll = () => {
    for (const id of ids) entry(id).failed = true
  }
  const nowIso = opts.now.toISOString()
  const why = opts.why ?? `the report was closed (${opts.closedAs})`
  try {
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const part = ids.slice(i, i + IN_CHUNK)
      const [claimsRes, queueRes, jobsRes] = await Promise.all([
        db.from('work_claims').select('id, report_id, project_id, lane_id, host_id, kind').in('report_id', part).eq('status', 'active').gt('lease_until', nowIso),
        db.from('work_queue').delete().in('report_id', part).select('report_id'),
        db.from('fix_dispatch_jobs').select('id, report_id, project_id, status').in('report_id', part).in('status', ['queued', 'running']),
      ])
      // A missing work table (a self-host without local workers) holds nothing to stop.
      const missing = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205')
      if ((claimsRes.error && !missing(claimsRes.error)) || (queueRes.error && !missing(queueRes.error)) || jobsRes.error) {
        for (const id of part) entry(id).failed = true
        continue
      }
      for (const q of (queueRes.data ?? []) as Array<{ report_id: string }>) entry(q.report_id).unqueued++

      let claims = (claimsRes.data ?? []) as Array<{ id: string; report_id: string; project_id: string; lane_id: string; host_id: string; kind: string }>
      if (claims.length && opts.callerApiKeyId) {
        const { data: own } = await db.from('work_hosts').select('id').eq('api_key_id', opts.callerApiKeyId).in('id', [...new Set(claims.map((c) => c.host_id))])
        const ownHosts = new Set(((own ?? []) as Array<{ id: string }>).map((h) => h.id))
        claims = claims.filter((c) => !ownHosts.has(c.host_id))
      }
      if (claims.length) {
        const { data: ended, error: endErr } = await db
          .from('work_claims')
          .update({ status: 'done', outcome: 'stopped', failure_kind: null, detail: `Stopped: ${why}.`, finished_at: nowIso, updated_at: nowIso })
          .in('id', claims.map((c) => c.id))
          .eq('status', 'active')
          .select('id')
        if (endErr) {
          for (const c of claims) entry(c.report_id).failed = true
        } else {
          const endedIds = new Set(((ended ?? []) as Array<{ id: string }>).map((r) => r.id))
          const { data: lanes } = await db.from('work_lanes').select('id, name').in('id', [...new Set(claims.map((c) => c.lane_id))])
          const laneName = new Map(((lanes ?? []) as Array<{ id: string; name: string }>).map((l) => [l.id, l.name]))
          for (const c of claims) {
            if (!endedIds.has(c.id)) continue
            const e = entry(c.report_id)
            e.stoppedRuns++
            const name = laneName.get(c.lane_id) ?? null
            if (name && !e.lanes.includes(name)) e.lanes.push(name)
            stopped.push({ id: c.id, reportId: c.report_id, projectId: c.project_id, lane: name, kind: c.kind })
          }
        }
      }

      const jobs = (jobsRes.data ?? []) as Array<{ id: string; report_id: string; project_id: string; status: string }>
      const running = jobs.filter((j) => j.status === 'running')
      if (running.length) {
        // Same guarded write as "Cancel" on a running dispatch: a job that just finished is left alone.
        const { data: halted, error: haltErr } = await db
          .from('fix_dispatch_jobs')
          .update({ status: 'cancelled', finished_at: nowIso, error: `Stopped while running: ${why}.` })
          .in('id', running.map((j) => j.id))
          .eq('status', 'running')
          .select('id, report_id, project_id, fix_attempt_id, dispatch_metadata')
        if (haltErr) {
          for (const j of running) entry(j.report_id).failed = true
        } else {
          for (const j of (halted ?? []) as Array<{ report_id: string; project_id: string; fix_attempt_id: string | null; dispatch_metadata: Record<string, unknown> | null }>) {
            const e = entry(j.report_id)
            const agent = (j.dispatch_metadata?.cloud_agent ?? null) as { kind?: string; externalAgentId?: string; externalRunId?: string | null } | null
            if (!agent?.kind || !j.fix_attempt_id) {
              e.stoppedCloud++
              continue
            }
            let vendorCancelled = false
            try {
              vendorCancelled = opts.cancelCloud
                ? (await opts.cancelCloud(db, { attemptId: j.fix_attempt_id, projectId: j.project_id, kind: agent.kind, externalAgentId: agent.externalAgentId ?? null, externalRunId: agent.externalRunId ?? null })).vendorCancelled
                : false
            } catch {
              vendorCancelled = false
            }
            if (vendorCancelled) e.stoppedCloud++
            else e.runningCloud++
          }
        }
      }
      const queued = jobs.filter((j) => j.status === 'queued')
      if (queued.length) {
        // Same guarded write as "Cancel" on a dispatch: a job the worker just picked up is left alone.
        const { data: cancelled, error: cancelErr } = await db
          .from('fix_dispatch_jobs')
          .update({ status: 'cancelled', finished_at: nowIso, error: `Cancelled before it started: ${why}.` })
          .in('id', queued.map((j) => j.id))
          .eq('status', 'queued')
          .select('id, report_id')
        if (cancelErr) for (const j of queued) entry(j.report_id).failed = true
        else for (const j of (cancelled ?? []) as Array<{ report_id: string }>) entry(j.report_id).cancelledDispatches++
      }
    }
  } catch {
    failAll()
  }
  return { byReport, stopped }
}
