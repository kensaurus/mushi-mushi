/**
 * FILE: packages/server/supabase/functions/_shared/fix-queue-load.ts
 * PURPOSE: Load the Fixes queue (fix-queue.ts) for one project: the bugs with
 *          a fix attempt in the shared 30-day fix window (loadRecentFixTruths),
 *          the still-open bugs whose unmerged attempt is older (an undecided
 *          fix never ages out; lead 2026-12-05), the bugs whose diagnosis
 *          stopped, the bugs Mushi Mushi stopped trying to fix (stoppedTrying),
 *          and the open critical and high bugs from people
 *          (isSeriousUndecided), each with its one status
 *          from deriveBugState. GET /v1/admin/fixes/queue, the dashboard and
 *          the sidebar badge all call this, so "needs you" is one query.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { BUG_STATE_LIST_COLUMNS, bugStateReportInput, deriveBugState } from './bug-state.ts'
import { isAttemptMerged } from './fix-report-truth.ts'
import { fixTruthWindowStart, loadRecentFixTruths } from './fix-report-truth-load.ts'
import { reportTitle, reportTitleByAi, type ReportTitleText } from './report-display-title.ts'
import { buildFixQueue, SERIOUS_SEVERITIES, answeredWithoutPr, withSentryQuiet, type FixQueue, type FixQueueAttempt, type FixQueueRow, type SentryLinkState } from './fix-queue.ts'
import { reportedByPerson } from './reporter-kind.ts'
import { loadFixOutcomeStrata } from './fix-outcome-strata-db.ts'
import { reportHistoryOf, stoppedTrying } from './stuck-causes.ts'

const ID_CHUNK = 100
/** A bug in one of these is decided (bug-state.ts: Dismissed, or marked fixed/resolved/verified). */
const DECIDED_REPORT_STATUSES = ['dismissed', 'fixed', 'resolved', 'verified'] as const
const PROPOSED_FIX_COLUMNS = 'id, summary, rationale, files_changed, lines_changed, error, pr_url, pr_number, merged_at, shipped_at, created_at, combined_into'
/**
 * Who wrote it (reporter-kind.ts): the stored reporter_kind, which knows the app's own team and an
 * AI agent's account (review r7); the source columns decide only when nothing is stored.
 */
const REPORTER_COLUMNS = ['reporter_kind', 'filed_via:custom_metadata->>filed_via']

/** PostgREST filter: a critical or high report a person wrote, or whose writer is not stored. */
const SERIOUS_READ = `and(severity.in.(${SERIOUS_SEVERITIES.join(',')}),or(reporter_kind.is.null,reporter_kind.in.(end_user,operator,tester)))`

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function ts(v: string | null | undefined): number {
  const t = Date.parse(v ?? '')
  return Number.isFinite(t) ? t : 0
}

type QueueOpts = { limit?: number; now?: Date; countsOnly?: boolean }

export async function loadFixQueue(
  db: SupabaseClient,
  projectId: string,
  /** `countsOnly`: the sidebar badge and Home need the numbers, not the rows' proposed fixes. */
  opts: QueueOpts = {},
): Promise<FixQueue> {
  return (await loadFixQueues(db, [projectId], opts)).get(projectId)!
}

/**
 * The Fixes queue of several apps in one batch: each table is read once for all of them, and each
 * app's queue is built by the same rule as loadFixQueue (the app switcher's per-app Needs-you count).
 */
export async function loadFixQueues(db: SupabaseClient, projectIds: readonly string[], opts: QueueOpts = {}): Promise<Map<string, FixQueue>> {
  const now = opts.now ?? new Date()
  const since = fixTruthWindowStart(now)
  const n = Math.max(1, projectIds.length)
  // An undecided fix never ages out of the queue (lead, 2026-12-05): an unmerged attempt from before
  // the window whose bug is still open is read too. Only decided fixes keep the 30-day window
  // (buildFixQueue's doneSince). About 3 ms on the largest project (447 index rows, 2026-12-05).
  // Read beside the window and loaded with it: a load of its own repeated the whole chain (3 round
  // trips and the key reads), and Home waited 1.5 s for the queue (2026-12-26).
  const olderIds = Promise.resolve(
    db
      .from('fix_attempts')
      .select('report_id, reports!inner(status)')
      .in('project_id', projectIds as string[])
      .lt('created_at', since)
      .is('merged_at', null)
      .not('reports.status', 'in', `(${DECIDED_REPORT_STATUSES.join(',')})`)
      .limit(Math.min(500 * n, 3000)),
  ).then(({ data }) => ((data ?? []) as Array<{ report_id: string }>).map((r) => r.report_id))
  const diagnosed = Promise.resolve(
    // Two kinds need you with no fix attempt: a diagnosis that stopped (Diagnose again), and a serious bug
    // from a person that nobody has decided about. One read; the rows below decide (deriveBugState,
    // isSeriousUndecided).
    db
      .from('reports')
      .select('id, project_id')
      .in('project_id', projectIds as string[])
      .or(`processing_error.not.is.null,${SERIOUS_READ}`)
      .neq('status', 'dismissed')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(Math.min(400 * n, 2000)),
  ).then(({ data }) => ((data ?? []) as Array<{ id: string }>).map((r) => r.id))
  const reportCols = (
    opts.countsOnly
      ? ['id', 'project_id', 'severity', 'report_group_id', 'created_at', ...BUG_STATE_LIST_COLUMNS, ...REPORTER_COLUMNS]
      : ['id', 'project_id', 'title', 'summary', 'description', 'severity', 'report_group_id', 'created_at', ...BUG_STATE_LIST_COLUMNS, ...REPORTER_COLUMNS]
  ).join(', ')
  /** The queue's report rows, read beside the truths of the same reports. */
  const readReports = async (withFix: string[]): Promise<Record<string, unknown>[]> => {
    const parts = chunk([...new Set([...withFix, ...(await diagnosed)])], ID_CHUNK)
    const reads = await Promise.all(parts.map((part) => db.from('reports').select(reportCols).in('id', part)))
    return reads.flatMap(({ data }) => (data ?? []) as unknown as Record<string, unknown>[])
  }
  let reportsRead: Promise<Record<string, unknown>[]> = Promise.resolve([])
  const [loaded, diagnosedIds] = await Promise.all([
    // Review verdicts only for the rows: held and ready PRs are both in Needs you, so counts never need them.
    loadRecentFixTruths(db as never, [...projectIds], now, {
      reviews: !opts.countsOnly,
      asks: true,
      titles: !opts.countsOnly,
      also: olderIds,
      onReports: (ids) => {
        reportsRead = readReports(ids)
        // Awaited below; never an unhandled rejection when the truths fail first.
        reportsRead.catch(() => {})
      },
    }),
    diagnosed,
  ])
  const out = new Map<string, FixQueue>()
  const empty = () => {
    for (const pid of projectIds) out.set(pid, buildFixQueue([], { doneSince: since, limit: opts.limit }))
    return out
  }

  const ids = new Set([...loaded.truths.keys(), ...diagnosedIds])
  if (ids.size === 0) return empty()

  // The latest attempt per report (the merged one when a PR merged), read
  // again with the columns "Proposed fix" needs.
  const pick = new Map<string, string>()
  for (const [rid, attempts] of loaded.attemptsByReport) {
    const sorted = [...attempts].sort((a, b) => ts(b.created_at ?? b.started_at) - ts(a.created_at ?? a.started_at))
    const chosen = sorted.find(isAttemptMerged) ?? sorted[0]
    if (chosen?.id) pick.set(rid, chosen.id)
  }

  const attemptRows = new Map<string, FixQueueAttempt>()
  const [reportRows] = await Promise.all([
    reportsRead.then((rows) => rows.filter((r) => ids.has(r.id as string))),
    ...chunk(opts.countsOnly ? [] : [...pick.values()], ID_CHUNK).map(async (part) => {
      const { data } = await db.from('fix_attempts').select(PROPOSED_FIX_COLUMNS).in('id', part)
      for (const a of (data ?? []) as unknown as FixQueueAttempt[]) attemptRows.set(a.id, a)
    }),
  ])

  const rowsByProject = new Map<string, FixQueueRow[]>()
  const stopped: FixQueueRow[] = []
  // The Fix offer reads the kinds (ADR 0134); the counts read only state names, which never depend on
  // them (bug-state.ts offeredWithoutCounts), so the sidebar badge spends no extra read.
  const strata = opts.countsOnly ? null : await loadFixOutcomeStrata(db)
  for (const r of reportRows) {
    const rid = r.id as string
    // Counts only: Done still needs the merge time, which the truth rows carry.
    const truthPick = loaded.attemptsByReport.get(rid)?.find((a) => a.id === pick.get(rid)) ?? null
    const attempt =
      attemptRows.get(pick.get(rid) ?? '') ??
      (truthPick
        ? { id: truthPick.id, merged_at: truthPick.merged_at ?? truthPick.shipped_at ?? null, created_at: truthPick.created_at ?? null, combined_into: truthPick.combined_into ?? null }
        : null)
    const report = bugStateReportInput(r)
    const bug_state = deriveBugState({
      report,
      truth: loaded.truths.get(rid) ?? null,
      attempts: loaded.attemptsByReport.get(rid) ?? [],
      reviewVerdicts: loaded.reviewVerdicts ?? null,
      scopeNotes: loaded.scopeNotes ?? null,
      asks: loaded.asks ?? null,
      repoCheck: loaded.repoChecks?.get(rid) ?? null,
      strata,
    })
    const row: FixQueueRow = {
      report_id: rid,
      title: reportTitle(r as ReportTitleText),
      title_by_ai: reportTitleByAi(r as ReportTitleText),
      severity: (r.severity as string | null) ?? null,
      bug_state,
      attempt,
      at: attempt?.created_at ?? (r.created_at as string | null) ?? null,
      // A machine guess on the Signals tab is not a known cause.
      cause_known: report.diagnosed && !report.stage1_only && r.lane !== 'signal',
      group_id: (r.report_group_id as string | null) ?? null,
      from_person: reportedByPerson({
        reporter_kind: typeof r.reporter_kind === 'string' ? r.reporter_kind : null,
        source: report.source,
        metadata_source: report.metadata_source,
        platform: report.platform,
        proactive_trigger: report.proactive_trigger,
        filed_via: typeof r.filed_via === 'string' ? r.filed_via : null,
      }),
    }
    // Its fix was closed (close_offered) and nothing tries again. A machine guess stays on Signals.
    if (bug_state.state === 'diagnosed' && bug_state.close_offered && r.lane !== 'signal') {
      const history = reportHistoryOf(loaded.attemptsByReport.get(rid) ?? [], {
        status: r.status as string,
        reopened_at: (r.reopened_at as string | null) ?? null,
      })
      if (stoppedTrying(history, { now })) stopped.push(row)
    }
    const pid = String(r.project_id ?? '')
    const list = rowsByProject.get(pid)
    if (list) list.push(row)
    else rowsByProject.set(pid, [row])
  }
  await markStopped(db, stopped)
  if (!opts.countsOnly) await markSentryQuiet(db, [...rowsByProject.values()].flat())
  for (const pid of projectIds) {
    out.set(pid, buildFixQueue(rowsByProject.get(pid) ?? [], { doneSince: since, limit: opts.limit }))
  }
  return out
}

/** A bug in a worker's queue gets another try; the rest wait for a person. Asked only for the few bugs that stopped. */
async function markStopped(db: SupabaseClient, rows: readonly FixQueueRow[]): Promise<void> {
  const reads = await Promise.all(chunk(rows.map((r) => r.report_id), ID_CHUNK).map((part) => db.from('work_queue').select('report_id').in('report_id', part)))
  const queued = new Set(reads.flatMap(({ data }) => (data ?? []) as Array<{ report_id: string }>).map((q) => q.report_id))
  for (const r of rows) if (!queued.has(r.report_id)) r.stopped_trying = true
}

/**
 * The agent answered without a PR and every linked Sentry issue is archived or resolved, not seen
 * since (fix-queue.ts withSentryQuiet, F8): the row says so and leads with the close. Optional: a failed
 * read leaves the rows as they were.
 */
async function markSentryQuiet(db: SupabaseClient, rows: FixQueueRow[]): Promise<void> {
  const asked = rows.filter((r) => answeredWithoutPr(r.bug_state))
  if (asked.length === 0) return
  const links = new Map<string, SentryLinkState[]>()
  try {
    await Promise.all(
      chunk(asked.map((r) => r.report_id), ID_CHUNK).map(async (part) => {
        const { data, error } = await db.from('report_external_issues').select('report_id, archived_at, resolved_at, last_seen_at').eq('system', 'sentry').in('report_id', part)
        if (error) throw new Error(error.message)
        for (const l of (data ?? []) as Array<SentryLinkState & { report_id: string }>) {
          const list = links.get(l.report_id)
          if (list) list.push(l)
          else links.set(l.report_id, [l])
        }
      }),
    )
  } catch {
    return
  }
  for (const r of asked) r.bug_state = withSentryQuiet(r.bug_state, links.get(r.report_id) ?? [])
}
