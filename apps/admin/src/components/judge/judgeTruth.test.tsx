/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/judge/judgeTruth.test.tsx
 * PURPOSE: The Judge page tells the truth about its own numbers (review 2026-12-14; North Star
 *          G3, T2, T3, T6), rendered together as the Overview shows them:
 *            M1 (T2): the header's breakdown agreement (every grade, 36%) and Promise health's
 *               "Breakdowns the grader agreed with" under Your users (Not measured) are the same
 *               number over two populations: each says whose rows it counts.
 *            M2 (T3): the time beside the header is when the grader last graded, never the page
 *               load; past half the window the header and the rows say stale, with the date.
 *            M5 (T6): every row that is not measured says why.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: { evaluations: [] }, loading: false, error: null, reload: vi.fn(), lastFetchedAt: new Date().toISOString(), isValidating: false }),
}))

import { JudgeSnapshotStrip } from './JudgeSnapshotStrip'
import { JudgeAgreementOverview } from './JudgeAgreementOverview'
import { PromiseHealthView } from './PromiseHealthSection'
import { EMPTY_JUDGE_STATS, type JudgeStats } from './JudgeStatsTypes'
import { breakdownAgreement, judgeStaleness } from '../../lib/judgeReview'
import type { PromiseHealthData, PromiseHealthMetric } from '../../lib/promiseHealth'

/**
 * What a row says on screen plus its tooltips: a metric's short name and a compact reason chip carry
 * the full words in `title` (text walls round 3), so the full name and reason are still checked here.
 */
function withTooltips(el: Element): string {
  return [el.textContent ?? '', ...[...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title') ?? '')].join(' ')
}
import { populationWords } from '../../lib/population'

const POPULATION_WORDS = { your_users: populationWords('your_users'), everyone: populationWords('everyone') }

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DAY = 86_400_000
const NOW = Date.now()
const ago = (days: number) => new Date(NOW - days * DAY).toISOString()

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** mushi-mushi on 2026-12-14: 11 of 14 agreed, 5 of 14 breakdowns, last graded days ago. */
const stats = (lastEvalAt: string, ungradedReports = 0): JudgeStats => ({
  ...EMPTY_JUDGE_STATS,
  hasAnyProject: true,
  projectId: 'p',
  totalEvaluations: 40,
  recentWindowDays: 14,
  recentEvaluations: 14,
  recentDisagreements: 3,
  recentToReview: 0,
  recentBreakdownGraded: 14,
  recentBreakdownAgreed: 5,
  ungradedReports,
  lastEvalAt,
})

const metric = (id: string, over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id, computed: true, planned: false, unit: 'share', value: null, of: 0, windowDays: 14, lastAt: null, producedLately: false,
  state: 'not_checked', n: 0, computedBy: 'grader', stale: false, ...over,
})

/** Promise health's N7 as the server sends it: Your users first, Everyone behind the switch. */
function promiseData(gradedAt: string, stale = false): PromiseHealthData {
  const users = [
    metric('diagnosis_agreement', { value: 0.786, of: 14, n: 14, population: 'everyone', lastAt: gradedAt, lastComputedAt: gradedAt, producedLately: true, stale, state: 'needs_you' }),
    metric('breakdown_agreement', { population: 'your_users', audience: 'users', reports: 0, lastComputedAt: gradedAt, notMeasuredReason: 'no_user_reports' }),
    metric('mushi_own_displays', { unit: 'count', population: 'everyone', computedBy: 'request', lastComputedAt: new Date(NOW).toISOString(), detail: { signed_in_checks: 0 }, of: null, notMeasuredReason: 'no_signed_in_check' }),
  ]
  const everyone = [
    users[0]!,
    metric('breakdown_agreement', { value: 0.357, of: 14, n: 14, population: 'everyone', audience: 'everyone', reports: 14, lastAt: gradedAt, lastComputedAt: gradedAt, producedLately: true, state: 'ok', stale }),
    users[2]!,
  ]
  const row = (metrics: PromiseHealthMetric[]) => [{ promise: 'N7' as const, state: 'needs_you' as const, measured: 1, total: 3, planned: 0, metrics }]
  return { projectId: 'p', generatedAt: new Date(NOW).toISOString(), freshDays: 7, audience: 'users', promises: row(users), everyone: row(everyone) }
}

function drawOverview(s: JudgeStats, data: PromiseHealthData) {
  act(() =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(JudgeSnapshotStrip, { stats: s }),
        createElement(JudgeAgreementOverview, { weeks: [], windowDays: 14, breakdown: breakdownAgreement(s) }),
        createElement(PromiseHealthView, { data }),
      ),
    ),
  )
}

const POPULATION = new RegExp(`\\b(${POPULATION_WORDS.your_users}|${POPULATION_WORDS.everyone})\\b`)

describe('M1 (T2): one number, two populations, never unlabelled on one screen', () => {
  it('the header, its breakdown line and every Promise health row say whose rows they count', () => {
    drawOverview(stats(ago(4)), promiseData(ago(4)))
    const header = host.querySelector('[aria-label="Triage grading status"]')!
    expect(header.textContent).toContain(`Agreed · ${POPULATION_WORDS.everyone} · 14 days`)
    const line = host.querySelector('[data-testid="judge-breakdown-agreement"]')!
    expect(line.textContent).toContain('36% agreed')
    expect(line.textContent).toContain(POPULATION_WORDS.everyone)

    const rows = Array.from(host.querySelectorAll('[data-testid="promise-health-metric"][data-computed="yes"]'))
    expect(rows.length).toBe(3)
    for (const r of rows) {
      const scope = r.querySelector('[data-testid="promise-health-scope"]')?.textContent ?? ''
      expect(scope, r.getAttribute('data-metric') ?? '').toMatch(POPULATION)
    }
    const users = host.querySelector('[data-metric="breakdown_agreement"]')!
    expect(users.getAttribute('data-population')).toBe('your_users')
    expect(users.textContent).toContain(POPULATION_WORDS.your_users)
    // The chip shows "Not measured: no graded user reports in 14 days"; the full reason is its tooltip (text walls round 3).
    expect(users.textContent).toContain('Not measured: no graded user reports in 14 days')
    expect(withTooltips(users)).toContain('Not measured: no graded reports from your users in 14 days')
    // The header's own number in Promise health: every grade, labelled so, whichever switch is on.
    expect(host.querySelector('[data-metric="diagnosis_agreement"]')!.getAttribute('data-population')).toBe('everyone')
  })

  it('a key shown twice with two populations shows both labels', () => {
    drawOverview(stats(ago(4)), promiseData(ago(4)))
    const byKey = new Map<string, Set<string>>()
    const add = (key: string, pop: string) => byKey.set(key, (byKey.get(key) ?? new Set()).add(pop))
    // The header's two numbers are everyone's; each Promise health row says its own.
    add('diagnosis_agreement', 'everyone')
    add('breakdown_agreement', 'everyone')
    for (const r of host.querySelectorAll('[data-testid="promise-health-metric"]')) add(r.getAttribute('data-metric')!, r.getAttribute('data-population')!)
    const mixed = [...byKey].filter(([, pops]) => pops.size > 1).map(([k]) => k)
    expect(mixed).toEqual(['breakdown_agreement'])
    // …and so the screen carries both words for it.
    const text = host.textContent ?? ''
    expect(text).toContain(POPULATION_WORDS.everyone)
    expect(text).toContain(POPULATION_WORDS.your_users)
  })
})

describe('M2 (T3): when the grader last graded, and stale past half the window', () => {
  it('shows "Last graded", not the page load, and no stale line while fresh', () => {
    drawOverview(stats(ago(4)), promiseData(ago(4)))
    const header = host.querySelector('[aria-label="Triage grading status"]')!
    expect(header.textContent).toContain('Last graded')
    expect(header.textContent).not.toContain('Updated')
    expect(header.textContent).not.toMatch(/stale/i)
    expect(host.querySelector('[data-metric="diagnosis_agreement"]')!.textContent).toMatch(/last graded \d{1,2} [A-Z][a-z]{2}/)
  })

  it('past half the 14-day window it says stale, the date and why; the row reads Needs you', () => {
    drawOverview(stats(ago(8)), promiseData(ago(8), true))
    const header = host.querySelector('[aria-label="Triage grading status"]')!
    expect(header.textContent).toMatch(/These numbers are stale: last graded \d{1,2} [A-Z][a-z]{2}/)
    expect(header.textContent).toContain('nothing to grade')
    const row = host.querySelector('[data-metric="diagnosis_agreement"]')!
    expect(row.getAttribute('data-stale')).toBe('yes')
    expect(row.querySelector('[data-testid="promise-health-note"]')!.textContent).toMatch(/^Stale: last graded \d{1,2} [A-Z][a-z]{2}(?: \d{4})?, more than half its 14 days ago$/)
  })

  it('says the grader is behind when diagnosed reports wait', () => {
    expect(judgeStaleness(stats(ago(8), 3), NOW)!.sentence).toContain('3 diagnosed reports wait for the grader.')
    expect(judgeStaleness(stats(ago(6.9)), NOW)).toBeNull()
    expect(judgeStaleness({ ...stats(ago(8)), lastEvalAt: null }, NOW)).toBeNull()
  })
})

describe('M5 (T6): nothing reads Not measured without a reason', () => {
  it("Mushi Mushi's own screens say they need a signed-in check", () => {
    drawOverview(stats(ago(4)), promiseData(ago(4)))
    expect(host.querySelector('[data-metric="mushi_own_displays"]')!.textContent).toContain('Not measured: needs a signed-in Screens check')
    for (const r of host.querySelectorAll('[data-testid="promise-health-metric"]')) {
      expect(r.textContent).not.toMatch(/Not measured(?!:)|Nothing measured yet|No value lately/)
    }
  })
})
