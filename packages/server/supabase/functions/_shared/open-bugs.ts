/**
 * FILE: packages/server/supabase/functions/_shared/open-bugs.ts
 * PURPOSE: THE open bugs, one query for every count of them (live walk
 *          2026-12-01, glot.it). Home's open-bug bar and its "critical bugs"
 *          row, the Bugs page's severity chips under Open, the sidebar Bugs
 *          badge and the app switcher's critical chip all read these rows:
 *
 *            a bug (lane 'bug', never a machine guess on the Signals tab),
 *            from the app (not the sample bug, a test report or a seed),
 *            still open (OPEN_REPORT_STATUSES: not fixing, fixed or dismissed),
 *            any age.
 *
 * REGRESSION: the sidebar badge said "2 critical" (critical reports filed in
 * 30 days, both already fixed), the severity chips "Critical 16 · High 145"
 * (every status, every age, signals' lane aside), the tiles "High 0" (14 days)
 * and Home "High 34", all on one app at once.
 *
 * Pure (structural db type, no env): vitest imports it directly.
 */

import { NON_REAL_REPORT_SOURCES } from './first-report.ts'

/**
 * Report statuses that still wait on a decision (dispatch, dismiss, fix). The
 * Bugs page's Open chip and `GET /v1/admin/reports?status=open` use it too.
 * Includes the legacy `pending` / `submitted` spellings; excludes
 * `dispatched` and `fixing`, which have a fix in flight rather than a
 * decision owed. api/shared.ts re-exports it.
 */
export const OPEN_REPORT_STATUSES = [
  'new',
  'queued',
  'pending',
  'submitted',
  'classified',
  'triaged',
  'grouped',
  'reopened',
] as const

/**
 * PostgREST `or` filter: reports from the app, not the sample bug, a test report or a marketing seed.
 * Pipeline's own report read uses it, so its stages count the same bugs.
 */
export const REAL_REPORT_OR_FILTER = `custom_metadata->>source.is.null,custom_metadata->>source.not.in.(${[...NON_REAL_REPORT_SOURCES].join(',')})`

/**
 * Report statuses the Bugs page's Fixed chip lists (`?status=fixed`, with the
 * legacy spellings). "Marked fixed, all time" on Releases counts the same
 * rows; it read 298 (`fixed` only) beside the Bugs tab's 303 (live walk
 * 2026-12-01).
 */
export const FIXED_REPORT_STATUSES = ['fixed', 'resolved', 'completed'] as const

export const OPEN_BUG_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const
type OpenBugSeverity = (typeof OPEN_BUG_SEVERITIES)[number]

type OpenBugsBySeverity = Record<OpenBugSeverity | 'unrated', number> & { total: number }

// Structural: the Supabase builder chain this file uses, so it imports no client.
interface OpenBugsChain {
  in: (col: string, values: readonly string[]) => OpenBugsChain
  eq: (col: string, value: string) => OpenBugsChain
  or: (filter: string) => OpenBugsChain
  is: (col: string, value: null) => OpenBugsChain
}
interface OpenBugsDb {
  from: (table: string) => { select: (cols: string, opts?: { count: 'exact'; head?: true }) => unknown }
}

/**
 * The open bugs of these apps, as a query to finish (`.eq('severity', …)`,
 * await for rows or a count). `count` makes it a head count; `rowCount`
 * returns rows and the exact total (a paged read, e.g. the Apps page's
 * per-app counts, which said 222 on two apps while Home said 106 on one:
 * it counted machine guesses and test reports, live walk 2026-12-01).
 */
export function openBugsQuery<T = OpenBugsChain>(
  db: OpenBugsDb,
  projectIds: readonly string[],
  opts: { columns?: string; count?: boolean; rowCount?: 'exact' } = {},
): T {
  const countOpt = opts.count ? ({ count: 'exact', head: true } as const) : opts.rowCount ? ({ count: 'exact' } as const) : undefined
  const select = db.from('reports').select(opts.columns ?? 'id', countOpt) as OpenBugsChain
  return select
    .in('project_id', projectIds)
    .eq('lane', 'bug')
    .in('status', OPEN_REPORT_STATUSES)
    .or(REAL_REPORT_OR_FILTER) as unknown as T
}

/**
 * Tally open-bug rows (`severity` only) by severity; anything else is unrated.
 * @internal Exported for unit tests only (a caller that reads rows, not counts, tallies with it).
 */
export function tallyOpenBugs(rows: ReadonlyArray<{ severity?: string | null }>): OpenBugsBySeverity {
  const out: OpenBugsBySeverity = { critical: 0, high: 0, medium: 0, low: 0, unrated: 0, total: 0 }
  for (const r of rows) {
    const s = (r.severity ?? '').toLowerCase()
    if ((OPEN_BUG_SEVERITIES as readonly string[]).includes(s)) out[s as OpenBugSeverity] += 1
    else out.unrated += 1
    out.total += 1
  }
  return out
}

/** Open critical bugs per app, from rows read with `columns: 'project_id, severity'`. */
export function openCriticalByProject(rows: ReadonlyArray<{ project_id: string; severity?: string | null }>): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of rows) if ((r.severity ?? '').toLowerCase() === 'critical') out.set(r.project_id, (out.get(r.project_id) ?? 0) + 1)
  return out
}
