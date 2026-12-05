/**
 * FILE: packages/server/supabase/functions/_shared/report-verdict-filter.ts
 * PURPOSE: The Bugs list filter "Agent says already fixed" (`verdict=already_fixed`,
 *          ADR 0104).
 *
 * Live walk 2026-12-04: eleven reports an agent called already fixed took
 * eleven page visits and four clicks each to close. The list now filters to
 * them, so "Select all" and "Close as fixed" close them in one request.
 *
 * A report matches when its latest fix attempt (newest `created_at`, the
 * order bug-state.ts reads) failed with the verdict `already_fixed` and no
 * pull request of its is still open: the same reports whose row says "The
 * coding agent says this is already fixed".
 */

import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

export const REPORT_VERDICT_FILTERS = ['already_fixed'] as const

export interface VerdictAttempt {
  report_id: string
  status: string | null
  failure_category: string | null
  created_at: string | null
  pr_url?: string | null
  pr_state?: string | null
  merged_at?: string | null
}

const IN_CHUNK = 100
/** At most this many reports; the list shows 50 a page. */
const MAX_REPORTS = 500

function ts(a: VerdictAttempt): number {
  const t = Date.parse(a.created_at ?? '')
  return Number.isFinite(t) ? t : 0
}

/** Whether a report's attempts end in an agent's "already fixed", with no open PR left. */
export function latestSaysAlreadyFixed(attempts: readonly VerdictAttempt[]): boolean {
  if (attempts.length === 0) return false
  const latest = [...attempts].sort((a, b) => ts(b) - ts(a))[0]!
  if ((latest.status ?? '').toLowerCase() !== 'failed' || (latest.failure_category ?? '').toLowerCase() !== 'already_fixed') return false
  return !attempts.some((a) => a.pr_url && !a.merged_at && a.pr_state !== 'merged' && a.pr_state !== 'closed')
}

/** Ids of reports in `projectIds` whose latest attempt says already fixed. `{ error }` on a failed read. */
export async function alreadyFixedReportIds(db: Db, projectIds: readonly string[]): Promise<{ ids: string[] } | { error: string }> {
  const { data: hits, error } = await db
    .from('fix_attempts')
    .select('report_id, created_at')
    .in('project_id', [...projectIds])
    .eq('failure_category', 'already_fixed')
    .order('created_at', { ascending: false })
    .limit(MAX_REPORTS * 2)
  if (error) return { error: error.message }
  const candidates = [...new Set(((hits ?? []) as Array<{ report_id: string | null }>).map((h) => h.report_id).filter((id): id is string => !!id))].slice(0, MAX_REPORTS)
  const byReport = new Map<string, VerdictAttempt[]>()
  for (let i = 0; i < candidates.length; i += IN_CHUNK) {
    const { data, error: readErr } = await db
      .from('fix_attempts')
      .select('report_id, status, failure_category, created_at, pr_url, pr_state, merged_at')
      .in('report_id', candidates.slice(i, i + IN_CHUNK))
    if (readErr) return { error: readErr.message }
    for (const a of (data ?? []) as VerdictAttempt[]) byReport.set(a.report_id, [...(byReport.get(a.report_id) ?? []), a])
  }
  return { ids: candidates.filter((id) => latestSaysAlreadyFixed(byReport.get(id) ?? [])) }
}
