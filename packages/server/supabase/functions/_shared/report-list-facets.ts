/**
 * FILE: packages/server/supabase/functions/_shared/report-list-facets.ts
 * PURPOSE: The Bugs page's chip counts from the rows the list itself selects
 *          (GET /v1/admin/reports?facets=1), so a chip counts what a click on
 *          it lists (live walk 2026-12-01).
 *
 * Before: the status chips came from /v1/admin/stats (every report of the
 * lane, test reports included, no other filter), the severity chips under
 * Open from open-bugs.ts (test reports excluded), and the list from neither:
 * test and sample bugs showed as rows and in "Fix first" while the chips left
 * them out ("Critical 0 · High 0" beside four High test rows), and no chip
 * followed the "From" filter.
 *
 * Now the list leaves out the console test report, the marketing seed and the
 * new-project sample (TEST_REPORT_SOURCES) unless the person filters to
 * test reports, and these facets are counted from the same filters with the
 * status and severity filters lifted, so each chip shows what its click lists.
 *
 * Pure: vitest imports it directly.
 */

import { TEST_REPORT_SOURCES } from './first-report.ts'
import { isLibraryUpdate, OPEN_REPORT_STATUSES } from './open-bugs.ts'
import { NEW_BUCKET_STATUSES } from './report-list-filters.ts'
import { reportSourceKindOf } from './report-source-kind.ts'
import { UPKEEP_REPORT_SOURCE } from './upkeep-link.ts'

/** Legacy stored statuses folded into the canonical chips, as /v1/admin/stats folds them. */
const STATUS_ALIAS: Readonly<Record<string, string>> = {
  triaged: 'classified',
  grouped: 'classified',
  dispatched: 'classified',
  resolved: 'fixed',
  completed: 'fixed',
  pending: 'new',
  submitted: 'new',
}

const LEGACY_CLASSIFIED = new Set(['classified', 'triaged', 'grouped', 'dispatched'])
const LEGACY_FIXED = new Set(['fixed', 'resolved', 'completed'])
const CLOSED = new Set(['fixed', 'resolved', 'verified', 'dismissed'])
const OPEN = new Set<string>(OPEN_REPORT_STATUSES)
const NEW_BUCKET = new Set<string>(NEW_BUCKET_STATUSES)

/** True for the console test report, the marketing seed and the new-project sample. */
export function isNonRealSource(metadataSource: string | null | undefined): boolean {
  return typeof metadataSource === 'string' && TEST_REPORT_SOURCES.has(metadataSource)
}

/**
 * Does a stored status pass the list's `status` filter? The JS twin of the
 * list route's status branch (api/routes/reports.ts).
 */
export function statusFilterMatches(filter: string, stored: string | null | undefined): boolean {
  const s = stored ?? ''
  if (!filter) return true
  if (filter === 'open') return OPEN.has(s)
  if (filter === 'classified') return LEGACY_CLASSIFIED.has(s)
  if (filter === 'fixed') return LEGACY_FIXED.has(s)
  if (filter === 'new') return NEW_BUCKET.has(s)
  if (filter === 'active') return s !== 'dismissed'
  if (filter === 'unresolved') return !CLOSED.has(s)
  return s === filter
}

/** `source=update` on GET /v1/admin/reports: the library updates (open-bugs.ts). */
export const LIBRARY_UPDATE_FILTER = 'update'

/** A status filter that lists a part of Open: new, classified, reopened. */
export const isOpenPart = (filter: string | null | undefined): boolean => OPEN.has(filter ?? '')

export interface ListFacetRow {
  status: string | null
  severity: string | null
  metadata_source?: string | null
  /** reports.source and environment.platform: where the row came from (report-source-kind.ts). */
  source?: string | null
  platform?: string | null
}

export interface ListFacets {
  /** Rows the list shows with every status ("All"). */
  total: number
  /** Rows under the Open chip. */
  openCount: number
  /** Canonical status buckets (legacy spellings folded); the open ones add up to openCount. */
  byStatus: Record<string, number>
  /** Every status, by severity. */
  bySeverity: Record<string, number>
  /** Open rows by severity: the severity chips under Open. */
  bySeverityOpen: Record<string, number>
  /** Rows under the active status filter that are test, seed or sample reports the list leaves out. */
  hiddenTest: number
  /**
   * Rows under the active status filter, by where they came from
   * (reportSourceKindOf): the line under the Bugs title, "0 from people ·
   * 4 from Sentry · 11 from checks and backlog" (re-check 2026-12-01 night:
   * the title said "Bugs your users ran into" over 10 backlog items). `update`: library updates, which
   * Open and "checks" leave out.
   */
  bySourceKind: Record<string, number>
}

/**
 * Count the facets from the filtered rows (status and severity filters not
 * applied). `includeNonReal` is the test-reports filter: then nothing is
 * hidden and the test rows count. `updatesApart`: the list leaves the library updates out of Open.
 */
export function listFacets(rows: ReadonlyArray<ListFacetRow>, statusFilter: string, includeNonReal: boolean, updatesApart = true): ListFacets {
  const out: ListFacets = { total: 0, openCount: 0, byStatus: {}, bySeverity: {}, bySeverityOpen: {}, hiddenTest: 0, bySourceKind: {} }
  for (const r of rows) {
    // The row behind an upkeep pull request is on neither list: no bug, and no test report.
    if (r.metadata_source === UPKEEP_REPORT_SOURCE) continue
    const status = r.status ?? ''
    if (!includeNonReal && isNonRealSource(r.metadata_source)) {
      if (statusFilterMatches(statusFilter, status)) out.hiddenTest++
      continue
    }
    out.total++
    const canon = STATUS_ALIAS[status] ?? status
    const update = isLibraryUpdate(r.source)
    const openBug = OPEN.has(status) && !(update && updatesApart)
    // New, Sorted and Reopened are parts of Open, so they add up to it.
    if (canon && (openBug || !OPEN.has(status))) out.byStatus[canon] = (out.byStatus[canon] ?? 0) + 1
    const sev = (r.severity ?? '').toLowerCase()
    if (sev) out.bySeverity[sev] = (out.bySeverity[sev] ?? 0) + 1
    if (openBug) {
      out.openCount++
      if (sev) out.bySeverityOpen[sev] = (out.bySeverityOpen[sev] ?? 0) + 1
    }
    if (statusFilterMatches(statusFilter, status)) {
      const kind = update ? LIBRARY_UPDATE_FILTER : reportSourceKindOf({ source: r.source ?? null, metadata_source: r.metadata_source ?? null, platform: r.platform ?? null })
      out.bySourceKind[kind] = (out.bySourceKind[kind] ?? 0) + 1
    }
  }
  return out
}

/**
 * ADR 0075 §10: an app with no real report in any status (every report is a
 * test, the sample or a seed) shows those rows on the Bugs list, tagged Test,
 * instead of an empty list. Only on the plain list (status and severity
 * aside, no other filter), and never in a count: the facets stay real-only.
 */
export function showTestFallback(facets: ListFacets | null, opts: { otherFilters: boolean; rows: number }): boolean {
  return !!facets && !opts.otherFilters && opts.rows === 0 && facets.total === 0 && facets.hiddenTest > 0
}
