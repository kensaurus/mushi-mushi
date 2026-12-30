/**
 * FILE: packages/server/supabase/functions/_shared/report-group-view.ts
 * PURPOSE: What GET /v1/admin/groups says about a group of reports that read alike, counted from the
 *          reports themselves. `report_groups.report_count` is not used: suggestGrouping writes the size of
 *          one match there, so it was wrong for 163 of 356 groups on 2026-12-24, and 78 groups held nothing.
 *
 *          A group is made by likeness of text (embeddings.ts suggestGrouping) or by a person, never by a
 *          checked cause, so nothing here claims one.
 *
 * Pure: no Deno or database imports.
 */

import { reportLane } from './report-signal.ts'

export interface GroupRow {
  id: string
  project_id: string
  title: string | null
  canonical_report_id: string | null
  created_at: string
  updated_at: string
}

export interface GroupReportRow {
  id: string
  report_group_id: string | null
  title: string | null
  summary: string | null
  component: string | null
  severity: string | null
  status: string
  created_at: string
  closed_reason: string | null
  source: string | null
  lane?: string | null
  reopened_at?: string | null
  regression_count?: number | null
  /** environment.url: a page of the app, or a tracker's address for an imported report. */
  url: string | null
  /** The report's own address in Sentry, for one that came from there. */
  sentry_issue_url?: string | null
}

/** Where a report stands. `guess`: a machine guess no person made a bug of (report-signal.ts); it keeps no group open. */
export type GroupReportState = 'open' | 'fixing' | 'fixed' | 'dismissed' | 'guess'

const FIXED = new Set(['fixed', 'resolved', 'verified', 'completed'])
const FIXING = new Set(['fixing', 'in_progress'])

/** @internal Exported for tests. A status this list does not know counts as open: better a second look than a bug nobody sees. */
export function groupReportState(row: Pick<GroupReportRow, 'status' | 'lane' | 'source'>): GroupReportState {
  if (FIXED.has(row.status)) return 'fixed'
  if (row.status === 'dismissed') return 'dismissed'
  if (FIXING.has(row.status)) return 'fixing'
  return reportLane(row) === 'signal' ? 'guess' : 'open'
}

/** Hosts whose address says where a report was filed, not where the bug is. */
const NOT_THE_APP = /(^|\.)(sentry\.io|github\.com|gitlab\.com|linear\.app|atlassian\.net|console\.aws\.amazon\.com|on\.aws|rollbar\.com|datadoghq\.(com|eu)|ddog-gov\.com|console\.firebase\.google\.com)$/i

function hostOf(url: string | null | undefined): string | null {
  try {
    return url ? new URL(url).host : null
  } catch {
    return null
  }
}

/**
 * @internal Exported for tests.
 * The page of the app a report names, or null for a tracker's address, a file path or nothing. `tracker` is
 * the report's address in Sentry: a self-hosted one is known by its host. An app that routes behind `#/`
 * has its page there, as the SDK reads it (discovery.ts deriveRoute).
 */
export function appPageOf(url: string | null | undefined, tracker?: string | null): string | null {
  if (!url || !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return null
  try {
    const u = new URL(url)
    if (NOT_THE_APP.test(u.hostname) || u.host === hostOf(tracker)) return null
    const path = u.hash.startsWith('#/')
      ? u.pathname.replace(/\/(index\.html)?$/, '') + u.hash.slice(1).split('?')[0]
      : u.pathname
    return path.replace(/\/+$/, '') || '/'
  } catch {
    return null
  }
}

/**
 * @internal Exported for tests.
 * The path the app itself lives under ("/glot-it"), from its stored address; '' where it has none or
 * none is stored. `/practice` and `/glot-it/practice` are one page, and only this says so.
 */
export function basePathOf(address: string | null | undefined): string {
  const path = appPageOf(address?.split('#')[0])
  return path && path !== '/' ? path : ''
}

function withoutBase(page: string | null, base: string): string | null {
  if (!page || !base) return page
  if (page === base) return '/'
  return page.startsWith(`${base}/`) ? page.slice(base.length) : page
}

/** The part of the app a report names; "Unknown component" names none. */
function partOf(component: string | null): string | null {
  const text = component?.trim()
  return text && !/^(unknown|n\/a|none|not known)\b/i.test(text) ? text : null
}

/** @internal Exported for tests. Reports sent with each group. The counts always cover all of them. */
export const GROUP_REPORTS_SENT = 60

const STATE_ORDER: Record<GroupReportState, number> = { open: 0, fixing: 1, guess: 2, fixed: 3, dismissed: 4 }

/**
 * Opened again after it was closed, by a person or because the problem was seen again. Wider than "came back"
 * on a fix (looked-again.ts), which needs the fix to have been live. `regressed_at` is left out: likeness of
 * text alone can set it (knowledge-graph.ts detectRegression).
 */
const cameBack = (r: Pick<GroupReportRow, 'reopened_at' | 'regression_count'>) => Boolean(r.reopened_at) || (r.regression_count ?? 0) > 0

/** Without its empty values: they were a tenth of the answer, and the console reads a missing one as empty. */
function filled<T extends object>(row: T): { [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== false)) as { [K in keyof T]?: NonNullable<T[K]> }
}

function groupView(group: GroupRow, rows: readonly GroupReportRow[], base: string) {
  const counts: Record<GroupReportState, number> = { open: 0, fixing: 0, fixed: 0, dismissed: 0, guess: 0 }
  const reports = rows.map((r) => {
    const state = groupReportState(r)
    counts[state] += 1
    return {
      id: r.id, status: r.status, created_at: r.created_at, state,
      ...filled({ title: r.title, summary: r.summary, severity: r.severity, closed_reason: r.closed_reason, part: partOf(r.component), page: withoutBase(appPageOf(r.url, r.sentry_issue_url), base), came_back: cameBack(r) }),
    }
  })
  reports.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.created_at.localeCompare(a.created_at))
  return {
    ...group,
    members: rows.length,
    /** The same number under its old name, for a console that is one release behind. */
    report_count: rows.length,
    ...counts,
    came_back: rows.filter(cameBack).length,
    newest_at: rows.reduce((max, r) => (r.created_at > max ? r.created_at : max), ''),
    reports: reports.slice(0, GROUP_REPORTS_SENT),
  }
}

export type GroupView = ReturnType<typeof groupView>

const stillOpen = (g: Pick<GroupView, 'open' | 'fixing'>) => g.open + g.fixing > 0

/**
 * Groups of two or more reports: the ones with something open first, then the biggest, then the newest.
 * `addresses`: each app's own stored address, for the path it lives under.
 */
export function groupsView(groups: readonly GroupRow[], reports: readonly GroupReportRow[], addresses: ReadonlyMap<string, string | null> = new Map()) {
  const byGroup = new Map<string, GroupReportRow[]>()
  for (const r of reports) {
    if (!r.report_group_id) continue
    const list = byGroup.get(r.report_group_id)
    if (list) list.push(r)
    else byGroup.set(r.report_group_id, [r])
  }
  const left_out = { empty: 0, single: 0 }
  const out: GroupView[] = []
  for (const g of groups) {
    const rows = byGroup.get(g.id) ?? []
    if (rows.length === 0) left_out.empty += 1
    else if (rows.length === 1) left_out.single += 1
    else out.push(groupView(g, rows, basePathOf(addresses.get(g.project_id))))
  }
  out.sort((a, b) => Number(stillOpen(b)) - Number(stillOpen(a)) || b.members - a.members || b.newest_at.localeCompare(a.newest_at))
  return { groups: out, total: out.length, still_open: out.filter(stillOpen).length, left_out }
}
