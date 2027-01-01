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
 *            any age,
 *            and no library update: those are counted beside the bugs, never among them (isLibraryUpdate).
 *
 *          open-bugs-everywhere.test.ts lists every place that counts them and fails on a new one.
 *
 * REGRESSION: the sidebar badge said "2 critical" (critical reports filed in
 * 30 days, both already fixed), the severity chips "Critical 16 · High 145"
 * (every status, every age, signals' lane aside), the tiles "High 0" (14 days)
 * and Home "High 34", all on one app at once.
 *
 * Pure (structural db type, no env): vitest imports it directly.
 */

import { NON_REAL_REPORT_SOURCES } from './first-report.ts'
import { combineOrGroups } from './report-list-filters.ts'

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
 * Report statuses the Bugs page's Live chip lists (`?status=fixed`, with the
 * legacy spellings; ADR 0139). "Live, all time" on Releases counts the same
 * rows; it read 298 (`fixed` only) beside the Bugs tab's 303 (live walk
 * 2026-12-01).
 */
export const FIXED_REPORT_STATUSES = ['fixed', 'resolved', 'completed'] as const

/**
 * An open report that asks for a newer library. Every page shows these beside the bugs, not among
 * them, and the Bugs page lists them under From: Library updates (`source=update`): one upgrade closes several, and "11 open bugs" on Home stood beside "3 open bugs" there (2027-01-01).
 */
export const LIBRARY_UPDATE_SOURCES = ['security_advisory', 'library_modernizer'] as const
export const isLibraryUpdate = (source: string | null | undefined): boolean => (LIBRARY_UPDATE_SOURCES as readonly string[]).includes(source ?? '')

/** PostgREST `or` group: no library update. A report without a source is a bug, which a plain `not in` would drop. */
export const NOT_LIBRARY_UPDATE = `source.is.null,source.not.in.(${LIBRARY_UPDATE_SOURCES.join(',')})`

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

/** Rows still to be put in order and cut: `openBugsQuery<OpenBugRows<Row>>(db, ids, { columns })`. */
export interface OpenBugRows<R> {
  order: (col: string, opts: { ascending: boolean }) => { limit: (n: number) => PromiseLike<{ data: R[] | null; error: { message: string; code?: string } | null }> }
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
  return realBugsQuery<T>(db, projectIds, OPEN_REPORT_STATUSES, { ...opts, or: combineOrGroups([REAL_REPORT_OR_FILTER, NOT_LIBRARY_UPDATE])! })
}

/** The open bugs and the library updates in one read, for a place that shows both: tell them apart with isLibraryUpdate. */
export function openBugsAndUpdatesQuery<T = OpenBugsChain>(
  db: OpenBugsDb,
  projectIds: readonly string[],
  opts: { columns?: string; count?: boolean; rowCount?: 'exact' } = {},
): T {
  return realBugsQuery<T>(db, projectIds, OPEN_REPORT_STATUSES, opts)
}

/** The status of a bug with a fix under way: the Bugs page's Fixing tab (`?status=fixing`). */
const FIXING_REPORT_STATUS = 'fixing'

/** The bugs with a fix under way, counted. Home said "13 being fixed", its fixes, beside that tab's 5 (2026-12-25). */
export function fixingBugsQuery<T = OpenBugsChain>(db: OpenBugsDb, projectIds: readonly string[]): T {
  return realBugsQuery<T>(db, projectIds, [FIXING_REPORT_STATUS], { count: true })
}

/** The open bugs, the library updates and the ones being fixed in one read, `status` in the columns; splitFixing and isLibraryUpdate tell them apart. */
export function openAndFixingBugsQuery<T = OpenBugsChain>(db: OpenBugsDb, projectIds: readonly string[], columns: string): T {
  return realBugsQuery<T>(db, projectIds, [...OPEN_REPORT_STATUSES, FIXING_REPORT_STATUS], { columns: `status, ${columns}` })
}

/** A bug is open or being fixed, never both. */
export function splitFixing<R extends { status: string | null }>(rows: readonly R[]): { open: R[]; fixing: number } {
  const open = rows.filter((r) => r.status !== FIXING_REPORT_STATUS)
  return { open, fixing: rows.length - open.length }
}

function realBugsQuery<T>(
  db: OpenBugsDb,
  projectIds: readonly string[],
  statuses: readonly string[],
  opts: { columns?: string; count?: boolean; rowCount?: 'exact'; or?: string },
): T {
  const countOpt = opts.count ? ({ count: 'exact', head: true } as const) : opts.rowCount ? ({ count: 'exact' } as const) : undefined
  const select = db.from('reports').select(opts.columns ?? 'id', countOpt) as OpenBugsChain
  return select
    .in('project_id', projectIds)
    .eq('lane', 'bug')
    .in('status', statuses)
    .or(opts.or ?? REAL_REPORT_OR_FILTER) as unknown as T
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

type CountResult = { count: number | null; error: unknown }

/**
 * Overview's per-app "Open" and critical counts, from THE open bugs (owner walk 2026-12-09, F26):
 * `org_portfolio_summary` counted every lane (Signals too) and the sample and test reports, so
 * Overview said 205 open while the Bugs page's Open chip listed about 132. Two head counts per app
 * (a row read stops at PostgREST's 1,000 rows). A card whose counts could not be read keeps the
 * summary's numbers.
 */
export async function withOpenBugCounts<T extends { project_id: string; open_reports?: number | null; critical_reports?: number | null }>(
  db: OpenBugsDb,
  cards: readonly T[],
): Promise<T[]> {
  return await Promise.all(
    cards.map(async (card) => {
      try {
        const [open, critical] = await Promise.all([
          openBugsQuery<PromiseLike<CountResult>>(db, [card.project_id], { count: true }),
          openBugsQuery<{ eq: (c: string, v: string) => PromiseLike<CountResult> }>(db, [card.project_id], { count: true }).eq('severity', 'critical'),
        ])
        if (open.error || critical.error) return card
        return { ...card, open_reports: open.count ?? 0, critical_reports: critical.count ?? 0 }
      } catch {
        return card
      }
    }),
  )
}
