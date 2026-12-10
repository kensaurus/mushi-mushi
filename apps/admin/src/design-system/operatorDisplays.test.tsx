/**
 * @vitest-environment jsdom
 *
 * Review r7 S1 (2026-12-11, the lead, on the owner's delegation): Mushi Mushi's own displays get
 * the "unknown is not zero" rule its user-facing pages have (docs/DESIGN-SYSTEM.md). Every review
 * round found a new false status on an operator page: Home, Judge, Promise health, Supervision,
 * Fixes.
 *
 * The render contract: each operator surface is drawn with every value it could not read set to
 * null and every value it did read set to something other than 0. Then a "0", "0%" or "of 0" on
 * screen can only have come from a null, which is the false status; and the surface must say
 * "Not measured", "Not checked" or that it "could not be read". Each surface also passes the
 * comprehension check (lib/comprehension.ts).
 *
 * A surface that breaks the contract today is in OWED, with the file:line to fix and who owns it.
 * An owed surface must still break it (fixed → remove the line); the list only shrinks. The
 * source-level rules ("Fixed" in server text, one undo rule) are scripts/check-operator-displays.mjs.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: null })),
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
  syncAccessToken: vi.fn(),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => '11111111-1111-4111-8111-111111111111' }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
// Fixes › Shipped past a hold, from a server that sent the rows but not the counts.
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: { projectId: 'p', days: 30, rows: [] }, loading: false, error: null, reload: () => {} }),
}))

import { comprehensionProblems, visibleText } from '../lib/comprehension'
import { NeedsYouCard } from '../components/home/NeedsYouCard'
import { FixSupervisionStrip } from '../components/fixes/FixSupervisionStrip'
import { PromiseHealthView } from '../components/judge/PromiseHealthSection'
import { JudgeStatusBanner } from '../components/judge/JudgeStatusBanner'
import type { JudgeStats } from '../components/judge/JudgeStatsTypes'
import { FixesHeldPage } from '../pages/FixesHeldPage'
import type { PromiseHealthMetric } from '../lib/promiseHealth'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** "0", "0%", "of 0", "0/3" as a number on its own; never inside 10, 0.5, 2026 or a time. */
function zerosShown(text: string): string[] {
  return [...text.matchAll(/(?<![\d.,:])0(?:%|\/\d+)?(?![\d.,:])/g)].map((m) => {
    const at = m.index ?? 0
    return text.slice(Math.max(0, at - 24), at + m[0].length + 8).replace(/\s+/g, ' ').trim()
  })
}

const SAYS_UNREAD = /Not measured|Not checked|could not be read/i

const at = '2026-12-10T12:00:00Z'
const metric = (over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id: 'x', computed: true, planned: false, unit: 'count', value: 2, of: 7, windowDays: 30, lastAt: at, producedLately: true, state: 'needs_you', ...over,
})

const judgeStats = (over: Partial<JudgeStats>): JudgeStats => ({
  hasAnyProject: true,
  projectId: 'p',
  projectName: 'app',
  projectCount: 1,
  totalEvaluations: 9,
  latestWeekScore: 0.7,
  latestWeekEvalCount: 4,
  weekOverWeekDriftPct: 3,
  disagreementCount: 4,
  disagreementRatePct: 44,
  recentWindowDays: 14,
  recentEvaluations: 9,
  recentDisagreements: 4,
  recentToReview: 2,
  ungradedReports: 3,
  topPriority: 'disagreements',
  ...over,
} as JudgeStats)

interface Surface {
  name: string
  page: 'Home' | 'Judge' | 'Promise health' | 'Supervision' | 'Fixes'
  el: () => ReactElement
}

/** Every value read is non-zero; every value not read is null. */
const SURFACES: Surface[] = [
  {
    name: "Home Needs you: the person's gates could not be read",
    page: 'Home',
    el: () =>
      createElement(NeedsYouCard, {
        section: { status: 'ok', data: [{ id: 'critical_waiting', impact: 90, text: '2 critical bugs are open.', action: { label: 'Open', to: '/reports' } }], connect: null, error: null },
        gates: [],
        partial: ['factors', 'holds'],
        hasReports: true,
      }),
  },
  {
    name: 'Home Needs you: nothing else waits and a gate read failed',
    page: 'Home',
    el: () => createElement(NeedsYouCard, { section: { status: 'ok', data: [], connect: null, error: null }, gates: [], partial: ['holds'], hasReports: true }),
  },
  {
    name: 'Supervision: unread fixes, regressions and hand fixes not read',
    page: 'Supervision',
    el: () =>
      createElement(FixSupervisionStrip, {
        data: { days: 30, shipped: 12, shippedUnread: null, byKind: { person: 2, agent: 1, fold_agent: 7, mushi_policy: 3, external: 4 }, consoleUnverified: 1, regressed: null, byAuthor: null },
      }),
  },
  {
    name: 'Promise health: a count whose total was not read',
    page: 'Promise health',
    el: () =>
      createElement(PromiseHealthView, {
        data: {
          projectId: 'p',
          generatedAt: at,
          freshDays: 7,
          promises: [{ promise: 'N6', state: 'needs_you', measured: 1, total: 1, planned: 0, metrics: [metric({ id: 'held_shipped_without_person', of: null })] }],
        },
      }),
  },
  {
    name: 'Promise health: a rate whose total was not read',
    page: 'Promise health',
    el: () =>
      createElement(PromiseHealthView, {
        data: {
          projectId: 'p',
          generatedAt: at,
          freshDays: 7,
          promises: [{ promise: 'N6', state: 'needs_you', measured: 1, total: 1, planned: 0, metrics: [metric({ id: 'ai_vs_hand_regression', unit: 'rate', value: 0.2, of: null, detail: { hand_rate: 0.1 } })] }],
        },
      }),
  },
  {
    name: 'Promise health: a value not produced lately',
    page: 'Promise health',
    el: () =>
      createElement(PromiseHealthView, {
        data: {
          projectId: 'p',
          generatedAt: at,
          freshDays: 7,
          promises: [
            {
              promise: 'N6',
              state: 'partly_checked',
              measured: 1,
              total: 2,
              planned: 0,
              metrics: [metric({ id: 'held_shipped_without_person' }), metric({ id: 'high_risk_unread', value: null, of: null, producedLately: false, state: 'not_checked' })],
            },
          ],
        },
      }),
  },
  {
    name: 'Judge banner: disagreements first, the rate not read',
    page: 'Judge',
    el: () => createElement(JudgeStatusBanner, { stats: judgeStats({ disagreementRatePct: null }) }),
  },
  {
    name: 'Fixes, Shipped past a hold: the counts not sent',
    page: 'Fixes',
    el: () => createElement(FixesHeldPage),
  },
]

/**
 * Surfaces that break the contract today, by name: where to fix and who owns it. Never add one
 * for a surface you own; fix it.
 */
const OWED: Record<string, { where: string; owner: string }> = {
  'Promise health: a count whose total was not read': {
    where: 'apps/admin/src/lib/promiseHealth.ts:118 (`of ${m.of ?? 0} fixes shipped`)',
    owner: 'Promise health (r7 promise-health agent)',
  },
  'Promise health: a rate whose total was not read': {
    where: 'apps/admin/src/lib/promiseHealth.ts:141, :145, :150 (`m.of ?? 0` in the AI vs hand, rage-tap and veto lines)',
    owner: 'Promise health (r7 promise-health agent)',
  },
  'Judge banner: disagreements first, the rate not read': {
    where: 'apps/admin/src/components/judge/JudgeStatusBanner.tsx:127 (`disagreementRatePct ?? 0` → "0% of grades disagree")',
    owner: 'Judge page (lead)',
  },
  'Fixes, Shipped past a hold: the counts not sent': {
    where: 'apps/admin/src/pages/FixesHeldPage.tsx:79 (`data?.counts ?? { shipped: 0, … }` → "0 shipped past a hold, 0 not read yet")',
    owner: 'Fixes › Shipped past a hold (lead)',
  },
}

/** What breaks the contract on the rendered surface. */
function contractProblems(host: Element): string[] {
  const text = visibleText(host)
  const problems = zerosShown(text).map((z) => `zero from an unread value: "${z}"`)
  if (!SAYS_UNREAD.test(text)) problems.push('does not say "Not measured", "Not checked" or "could not be read"')
  return problems
}

async function draw(el: ReactElement) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
}

describe('the zero finder', () => {
  it('finds a standalone 0, 0%, "of 0" and 0/3, never 10, 0.5, 2026 or a clock time', () => {
    expect(zerosShown('3 of 0 fixes shipped').length).toBe(1)
    expect(zerosShown('Agreed 0%').length).toBe(1)
    expect(zerosShown('Shipped unread 0/3').length).toBe(1)
    expect(zerosShown('10 fixes, 0.5 s, 2026-12-10 10:05, 100%')).toEqual([])
  })
})

describe('operator displays: unknown is not zero (review r7 S1)', () => {
  it.each(SURFACES.map((s) => [s.name, s] as const))('%s', async (_name, s) => {
    await draw(s.el())
    const problems = contractProblems(container)
    const owed = OWED[s.name]
    if (owed) {
      // Still broken, as listed; when it passes, remove its OWED line.
      expect(problems.length, `${s.name} now keeps the contract: remove it from OWED`).toBeGreaterThan(0)
      return
    }
    expect(problems).toEqual([])
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('every OWED entry names a surface above, a file:line and an owner', () => {
    for (const [name, o] of Object.entries(OWED)) {
      expect(SURFACES.some((s) => s.name === name), name).toBe(true)
      expect(o.where).toMatch(/\.tsx?:\d+/)
      expect(o.owner.length).toBeGreaterThan(3)
    }
  })

  it('covers each operator page the review named', () => {
    expect(new Set(SURFACES.map((s) => s.page))).toEqual(new Set(['Home', 'Judge', 'Promise health', 'Supervision', 'Fixes']))
  })
})
