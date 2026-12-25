/**
 * FILE: apps/admin/src/components/screens/ScreensCoverage.tsx
 * PURPOSE: Screens' coverage map (ADR 0137, operators' feature screens_explore).
 *          After an explore run (a computer of yours signs in as a persona
 *          and opens every page it can reach, and the tabs, dialogs, menus
 *          and sections each one opens), one line says how much of the app it
 *          reached: "41 of 58 app routes reached as Alice · 6 need a role ·
 *          3 not found · 2 orphans · 12 public pages". The routes are behind
 *          a closed disclosure, filterable by why each was or was not seen,
 *          with the click path that reached each state.
 *
 *          The routes come from the app's code (read on the worker's own
 *          clone), its sitemap and the routes real visitors opened. A page
 *          only the sitemap lists is a public page, never "your app".
 *
 *          Nothing shows while the flag is off for this app (the server says
 *          available: false) or before the first explore run.
 */

import { useState } from 'react'
import { usePageData } from '../../lib/usePageData'
import { FilterChip } from '../ui'
import { StatusWord } from '../ui/StatusWord'
import type { StatusWordState } from '../../lib/statusWords'
import { screensDate } from '../../lib/uxScorecard'

type CoverageStatus = 'reached' | 'redirected' | 'needs_sign_in' | 'needs_role' | 'needs_example' | 'not_found' | 'error' | 'orphan' | 'not_in_code' | 'not_tried'

/** @internal Exported for tests. */
export interface CoverageRow {
  route_key: string
  sources: Array<'code' | 'sitemap' | 'visitor' | 'explored'>
  status: CoverageStatus
  reason: string | null
  final_path: string | null
  reached_via: Array<{ label: string; kind: string; steps: string[]; surfaceKey: string | null }>
  surface_key: string | null
}

/** What GET /ux-captures/coverage answers. */
export interface CoverageData {
  available: boolean
  /** signedIn: the claim made a test account (true) or not (false); null when the run did not record it. */
  run: { runId: string; persona: string | null; at: string; signedIn: boolean | null } | null
  summary: { appRoutes: number; reached: number; publicPages: number; counts: Record<CoverageStatus, number>; line: string } | null
  rows: CoverageRow[]
}

/** Why a route was or was not seen, in plain words. These are reasons, never status words (ADR 0118). */
const COVERAGE_REASON_WORDS: Record<CoverageStatus, string> = {
  reached: 'Reached',
  redirected: 'Opens another page',
  needs_sign_in: 'Needs a sign-in',
  needs_role: 'Needs a role',
  needs_example: 'Needs an example value',
  not_found: 'Not found',
  error: 'Did not load',
  orphan: 'Not in the code or sitemap',
  not_in_code: 'Public page, not in the code',
  not_tried: 'Not tried',
}

/** What needs a person first, then what was not tried, then what was reached. */
const ORDER: CoverageStatus[] = ['error', 'not_found', 'needs_role', 'needs_sign_in', 'needs_example', 'redirected', 'not_tried', 'orphan', 'reached', 'not_in_code']

const isPublic = (r: CoverageRow) => !r.sources.includes('code') && !r.sources.includes('visitor') && r.sources.includes('sitemap')

/**
 * @internal Exported for tests only. Pure: the map's one status word. OK when
 * every app route was reached; Needs you when a route did not load, was not
 * found, or needs a role, a sign-in or an example value; Not checked when the
 * only gap is routes the budget did not reach.
 */
export function coverageState(s: NonNullable<CoverageData['summary']>): StatusWordState {
  const c = s.counts
  if (c.error + c.not_found + c.needs_role + c.needs_sign_in + c.needs_example > 0) return 'needs_you'
  if (c.not_tried > 0 || s.appRoutes === 0) return 'not_checked'
  return 'ok'
}

/** @internal Exported for tests only. Pure: the filters a person can pick, with counts, in ORDER; only statuses that occur. */
export function coverageFilters(rows: readonly CoverageRow[]): Array<{ status: CoverageStatus; n: number }> {
  const n = new Map<CoverageStatus, number>()
  for (const r of rows) n.set(r.status, (n.get(r.status) ?? 0) + 1)
  return ORDER.filter((s) => n.has(s)).map((s) => ({ status: s, n: n.get(s)! }))
}

/** @internal Exported for tests only. Pure: the rows to list for a filter, needing-a-person first, then by route. */
export function coverageRows(rows: readonly CoverageRow[], filter: CoverageStatus | null): CoverageRow[] {
  return rows
    .filter((r) => !filter || r.status === filter)
    .slice()
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || (a.route_key < b.route_key ? -1 : a.route_key > b.route_key ? 1 : 0))
}

/**
 * @internal Exported for tests only. Pure: which check made the map and who it explored as, said
 * once before the line. With the run's start it names that check (review r8 #24): the map can come
 * from a later signed-out check than the one "This check" below describes, and "1 of 75 app routes
 * reached" above "72 of 72 screens" read as a contradiction.
 */
export function coverageScope(run: { persona: string | null; signedIn: boolean | null; at?: string | null }, opts: { timeZone?: string } = {}): string {
  // null is not signed out: the run did not record whether it signed in (review r8 follow-up).
  if (run.at) {
    const who = run.persona ? ` as ${run.persona}` : ''
    const when = screensDate(run.at, { time: true, ...opts })
    if (run.signedIn == null) return `Route map from the check of ${when}${who}, sign-in not recorded`
    return `Route map from the ${run.signedIn ? 'signed-in' : 'signed-out'} check of ${when}${who}`
  }
  if (run.signedIn == null) return run.persona ? `Your app as ${run.persona}, sign-in not recorded` : 'Your app, sign-in not recorded'
  if (!run.signedIn) return run.persona ? `Your app as ${run.persona}, signed out` : 'Your app, signed out'
  return run.persona ? `Your app as ${run.persona}` : 'Your app, signed in'
}

/** @internal Exported for tests. The rendered map, for a given answer (tests render this). */
export function ScreensCoverageView({ data }: { data: CoverageData }) {
  const [filter, setFilter] = useState<CoverageStatus | null>(null)
  if (!data.available || !data.run || !data.summary) return null
  const s = data.summary
  const filters = coverageFilters(data.rows)
  const list = coverageRows(data.rows, filter)
  const scope = coverageScope(data.run)
  return (
    <section className="flex flex-col gap-1.5 border-t border-rule-subtle pt-2" aria-label="Coverage" data-testid="screens-coverage-map">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg" data-testid="screens-coverage-line">
        <StatusWord state={coverageState(s)} />
        <span className="font-medium">{scope}:</span>
        <span className="min-w-0">{s.line}</span>
      </p>
      {data.rows.length ? (
        <details className="text-sm" data-testid="screens-coverage-details">
          <summary className="cursor-pointer text-fg-secondary">Every route ({data.rows.length})</summary>
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show routes that are">
              <FilterChip label="All" count={data.rows.length} active={filter === null} onClick={() => setFilter(null)} />
              {filters.map((f) => (
                <FilterChip key={f.status} label={COVERAGE_REASON_WORDS[f.status]} count={f.n} active={filter === f.status} onClick={() => setFilter(f.status)} />
              ))}
            </div>
            <ul className="flex flex-col divide-y divide-rule-subtle" data-testid="screens-coverage-rows">
              {list.map((r) => (
                <li key={r.route_key} className="flex flex-col gap-0.5 py-1.5" data-status={r.status}>
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium text-fg">{r.route_key}</span>
                    <span className="text-fg-secondary">{COVERAGE_REASON_WORDS[r.status]}</span>
                    {isPublic(r) && r.status !== 'not_in_code' ? <span className="text-xs text-fg-muted">public page</span> : null}
                  </span>
                  {r.reason ? <span className="text-xs text-fg-muted">{r.reason}</span> : null}
                  {r.reached_via.filter((v) => v.kind !== 'page').length ? (
                    <span className="text-xs text-fg-secondary">
                      {r.reached_via
                        .filter((v) => v.kind !== 'page')
                        .slice(0, 3)
                        .map((v) => v.label)
                        .join('; ')}
                      {r.reached_via.filter((v) => v.kind !== 'page').length > 3 ? `; ${r.reached_via.filter((v) => v.kind !== 'page').length - 3} more` : ''}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </details>
      ) : null}
    </section>
  )
}

/** The map for the app's newest explore run; nothing while explore is off for the app or before its first run. */
export function ScreensCoverage({ projectId }: { projectId: string }) {
  const q = usePageData<CoverageData>(`/v1/admin/projects/${projectId}/ux-captures/coverage`)
  if (!q.data) return null
  return <ScreensCoverageView data={q.data} />
}
