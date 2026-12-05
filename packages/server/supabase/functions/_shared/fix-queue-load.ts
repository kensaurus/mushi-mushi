/**
 * FILE: packages/server/supabase/functions/_shared/fix-queue-load.ts
 * PURPOSE: Load the Fixes queue (fix-queue.ts) for one project: the bugs with
 *          a fix attempt in the shared 30-day fix window (loadRecentFixTruths)
 *          plus the bugs whose diagnosis stopped, each with its one status
 *          from deriveBugState. GET /v1/admin/fixes/queue, the dashboard and
 *          the sidebar badge all call this, so "needs you" is one query.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { BUG_STATE_LIST_COLUMNS, bugStateReportInput, deriveBugState } from './bug-state.ts'
import { isAttemptMerged } from './fix-report-truth.ts'
import { fixTruthWindowStart, loadRecentFixTruths, reportTitle } from './fix-report-truth-load.ts'
import { buildFixQueue, type FixQueue, type FixQueueAttempt, type FixQueueRow } from './fix-queue.ts'

const ID_CHUNK = 100
const PROPOSED_FIX_COLUMNS = 'id, summary, rationale, files_changed, lines_changed, error, pr_url, pr_number, merged_at, shipped_at, created_at'

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function ts(v: string | null | undefined): number {
  const t = Date.parse(v ?? '')
  return Number.isFinite(t) ? t : 0
}

export async function loadFixQueue(
  db: SupabaseClient,
  projectId: string,
  /** `countsOnly`: the sidebar badge and Home need the numbers, not the rows' proposed fixes. */
  opts: { limit?: number; now?: Date; countsOnly?: boolean } = {},
): Promise<FixQueue> {
  const now = opts.now ?? new Date()
  const since = fixTruthWindowStart(now)
  const [loaded, diagRes] = await Promise.all([
    // Review verdicts only for the rows: held and ready PRs are both in Needs you, so counts never need them.
    loadRecentFixTruths(db as never, [projectId], now, { reviews: !opts.countsOnly }),
    // A diagnosis that stopped is "Needs you" too (Diagnose again), with no fix attempt.
    db
      .from('reports')
      .select('id')
      .eq('project_id', projectId)
      .not('processing_error', 'is', null)
      .neq('status', 'dismissed')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(200),
  ])

  const ids = [...new Set([...loaded.truths.keys(), ...((diagRes.data ?? []) as Array<{ id: string }>).map((r) => r.id)])]
  if (ids.length === 0) return buildFixQueue([], { doneSince: since, limit: opts.limit })

  // The latest attempt per report (the merged one when a PR merged), read
  // again with the columns "Proposed fix" needs.
  const pick = new Map<string, string>()
  for (const [rid, attempts] of loaded.attemptsByReport) {
    const sorted = [...attempts].sort((a, b) => ts(b.created_at ?? b.started_at) - ts(a.created_at ?? a.started_at))
    const chosen = sorted.find(isAttemptMerged) ?? sorted[0]
    if (chosen?.id) pick.set(rid, chosen.id)
  }

  const reportRows: Record<string, unknown>[] = []
  const attemptRows = new Map<string, FixQueueAttempt>()
  const reportCols = (opts.countsOnly ? ['id', 'created_at', ...BUG_STATE_LIST_COLUMNS] : ['id', 'summary', 'description', 'severity', 'created_at', ...BUG_STATE_LIST_COLUMNS]).join(', ')
  await Promise.all([
    ...chunk(ids, ID_CHUNK).map(async (part) => {
      const { data } = await db.from('reports').select(reportCols).in('id', part)
      for (const r of (data ?? []) as unknown as Record<string, unknown>[]) reportRows.push(r)
    }),
    ...chunk(opts.countsOnly ? [] : [...pick.values()], ID_CHUNK).map(async (part) => {
      const { data } = await db.from('fix_attempts').select(PROPOSED_FIX_COLUMNS).in('id', part)
      for (const a of (data ?? []) as unknown as FixQueueAttempt[]) attemptRows.set(a.id, a)
    }),
  ])

  const rows: FixQueueRow[] = reportRows.map((r) => {
    const rid = r.id as string
    // Counts only: Done still needs the merge time, which the truth rows carry.
    const truthPick = loaded.attemptsByReport.get(rid)?.find((a) => a.id === pick.get(rid)) ?? null
    const attempt = attemptRows.get(pick.get(rid) ?? '') ?? (truthPick ? { id: truthPick.id, merged_at: truthPick.merged_at ?? truthPick.shipped_at ?? null, created_at: truthPick.created_at ?? null } : null)
    const bug_state = deriveBugState({
      report: bugStateReportInput(r),
      truth: loaded.truths.get(rid) ?? null,
      attempts: loaded.attemptsByReport.get(rid) ?? [],
      reviewVerdicts: loaded.reviewVerdicts ?? null,
    })
    return {
      report_id: rid,
      title: reportTitle(r as { summary?: string | null; description?: string | null }),
      severity: (r.severity as string | null) ?? null,
      bug_state,
      attempt,
      at: attempt?.created_at ?? (r.created_at as string | null) ?? null,
    }
  })
  return buildFixQueue(rows, { doneSince: since, limit: opts.limit })
}
