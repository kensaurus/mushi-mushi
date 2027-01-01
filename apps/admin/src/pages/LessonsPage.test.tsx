/**
 * @vitest-environment jsdom
 */

/**
 * Console journeys 2026-10-27, Lessons: the page opened on six tiles and
 * cluster cards reading "coherence: 35%". It now leads with recurring
 * patterns, most reports first, each with its report count and suggested
 * rule, and Promote only where promoting can succeed.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_LESSONS_STATS, type LessonsStats } from '../components/lessons/LessonsStatsTypes'

const mocks = vi.hoisted(() => ({
  stats: null as LessonsStats | null,
  clusters: [] as unknown[],
  lessons: [] as unknown[],
  allApps: null as unknown,
  role: undefined as string | undefined,
}))

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true })) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const base = { reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error: null }
    if (path === '/v1/admin/lessons/stats') return { ...base, data: mocks.stats }
    if (path?.startsWith('/v1/admin/clusters')) return { ...base, data: mocks.clusters }
    if (path === '/v1/admin/lessons?limit=100') return { ...base, data: mocks.lessons }
    if (path === '/v1/admin/lessons?limit=500') return { ...base, data: mocks.allApps }
    return { ...base, data: [] }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'App' } }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true, projectRole: mocks.role }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../lib/useNavCounts', () => ({ refreshNavCounts: vi.fn() }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: ReactNode }) => strip ?? null }))

import { LessonsPage } from './LessonsPage'
import { ToastProvider } from '../lib/toast'
import { apiFetch } from '../lib/supabase'

function cluster(id: string, size: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    project_id: 'p1',
    cluster_size: size,
    severity_distribution: {},
    first_seen_at: '2026-10-01T00:00:00Z',
    last_seen_at: '2026-10-20T00:00:00Z',
    status: 'candidate',
    name: `Pattern ${id}`,
    summary: null,
    suggested_rule: `Rule for ${id}`,
    judge_coherence_score: 0.35,
    ...extra,
  }
}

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

async function render(url: string) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ToastProvider, null, createElement(LessonsPage))))
  })
}

describe('LessonsPage recurring patterns', () => {
  it('lists patterns by report count with their suggested rule, no "coherence", and Promote only where it can work', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, candidateClusters: 3, readyToPromote: 1, topPriority: 'candidates_ready' }
    mocks.clusters = [
      cluster('small', 2),
      cluster('big', 7),
      cluster('norule', 5, { suggested_rule: null }),
    ]
    await render('/lessons?tab=clusters')
    const text = host.textContent ?? ''
    expect(text).not.toMatch(/coherence/i)
    expect(text).toContain('Recurring patterns')
    // Most reports first.
    const names = [...host.querySelectorAll('[data-testid="pattern-name"]')].map((p) => p.textContent)
    expect(names.slice(0, 3)).toEqual(['Pattern big', 'Pattern norule', 'Pattern small'])
    expect(text).toContain('7 reports')
    expect(host.querySelector('[data-testid="suggested-rule"]')?.textContent).toBe('Rule for big')
    // One Promote, on the only pattern with 3+ reports and a rule.
    const promotes = [...host.querySelectorAll('button')].filter((b) => b.textContent === 'Promote')
    expect(promotes).toHaveLength(1)
    expect(text).toContain('Ready to promote')
    expect(text).toContain('Still growing')
  })

  it('draws each pattern from its first to its last report on one line, larger with more reports', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, candidateClusters: 2, readyToPromote: 1, topPriority: 'candidates_ready' }
    mocks.clusters = [cluster('old', 8, { first_seen_at: '2026-09-01T00:00:00Z' }), cluster('young', 1, { suggested_rule: null })]
    // A date of another year names its year, so "today" stays in the year of these reports.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-01T00:00:00Z') })
    try {
      await render('/lessons?tab=clusters')
    } finally {
      vi.useRealTimers()
    }
    const bars = [...host.querySelectorAll('[data-testid="span-bar"]')]
    expect(bars.map((b) => b.getAttribute('aria-label'))).toEqual(['8 reports, from 1 Sep to 20 Oct', '1 report, from 1 Oct to 20 Oct'])
    const size = (b: Element) => parseFloat(b.querySelector<HTMLElement>('[data-end="last"]')!.style.width)
    expect(size(bars[0]!)).toBeGreaterThan(size(bars[1]!))
    // Nothing stands over the rows: no sentence, no numbers that repeat them.
    expect(host.querySelector('[data-testid="page-status"]')).toBeNull()
    expect([...host.querySelectorAll('button.btn-primary, button.bg-brand')].map((b) => b.textContent)).toEqual(['Promote'])
  })

  it('folds identical unnamed patterns into one row', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, candidateClusters: 3, topPriority: 'candidates_ready' }
    mocks.clusters = [
      cluster('a', 1, { name: null, suggested_rule: null }),
      cluster('b', 1, { name: null, suggested_rule: null, last_seen_at: '2026-10-25T00:00:00Z' }),
      cluster('named', 1, { suggested_rule: null }),
    ]
    await render('/lessons?tab=clusters')
    const groups = host.querySelectorAll('[data-testid="lessons-cluster-group"]')
    expect(groups).toHaveLength(1)
    expect(groups[0].textContent).toContain('2 patterns still growing (1 report each)')
    expect(host.textContent).not.toContain('Unnamed pattern')
    expect(host.textContent).toContain('Pattern named')
  })
})

describe('LessonsPage round-2 sweep', () => {
  // Screens check r8 (run b8b5a817, /lessons): with no app the tabs still said "No rules in use yet",
  // as if an app had been checked. The no-app banner is the page.
  it('with no app, shows the no-app banner and no empty results', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: false }
    mocks.clusters = []
    await render('/lessons?tab=lessons')
    const text = host.textContent ?? ''
    expect(host.querySelector('[data-testid="no-app-state"]')).not.toBeNull()
    expect(text).toContain('No apps yet')
    expect(text).not.toContain('No rules in use yet')
    expect(text).not.toContain('No recurring patterns yet')
    expect(host.querySelector('[role="tablist"]')).toBeNull()
  })

  it('with nothing learned yet, says it once in a sans heading', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, topPriority: 'no_lessons' }
    mocks.clusters = []
    await render('/lessons?tab=lessons')
    const text = host.textContent ?? ''
    // Named like its tab (2026-11-19): "No rules in use yet", said once.
    expect(text.split('No rules in use yet').length - 1).toBe(1)
    expect(text).not.toContain('No lessons yet')
    expect(host.querySelector('[data-testid="page-status"]')).toBeNull()
    expect(host.querySelector('.font-serif')).toBeNull()
  })

  it('a folded group row says "still growing" once', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, candidateClusters: 2, topPriority: 'candidates_ready' }
    mocks.clusters = [cluster('a', 1, { name: null, suggested_rule: null }), cluster('b', 1, { name: null, suggested_rule: null })]
    await render('/lessons?tab=clusters')
    const row = host.querySelector('[data-testid="lessons-cluster-group"]')!.textContent ?? ''
    expect(row.toLowerCase().split('still growing').length - 1).toBe(1)
  })

  // 2026-11-19: "Query lessons" was enabled with nothing to match against.
  it('turns Query lessons off with its reason while there are no lessons', async () => {
    mocks.stats = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, activeLessons: 0, topPriority: 'no_lessons' }
    mocks.clusters = []
    await render('/lessons?tab=query')
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Query lessons')) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(host.querySelector('[data-testid="lessons-query-blocked"]')?.textContent).toBe('No lessons to match yet.')
  })
})

// 2026-12-04: a waiting lesson offered "Retire", with no confirm, no reason and no way back.
describe('LessonsPage reject a waiting lesson', () => {
  const waiting = {
    id: 'l-wait', rule_text: 'Grant the app role access to every table', anti_pattern: null, severity: 'warn', frequency: 3,
    last_reinforced_at: '2026-12-01T00:00:00Z', retired_at: null, approved_at: null, cluster_id: null, summary_paragraph: null,
  }
  afterEach(() => {
    mocks.lessons = []
  })

  it('says Reject, asks first with an optional reason, and offers Undo', async () => {
    mocks.lessons = [waiting]
    const fetchMock = vi.mocked(apiFetch)
    fetchMock.mockClear()
    await render('/lessons?tab=lessons')
    // Reject waits in the row's ⋯ menu (ADR 0147: one action a row); it asks first, as before.
    await act(async () => (host.querySelector('[data-testid="lesson-row-more"]') as HTMLButtonElement).click())
    const reject = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reject')
    expect(reject, 'a waiting row says Reject, not Retire').toBeTruthy()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Retire')).toBe(false)
    await act(async () => reject!.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Reject this lesson?')
    const box = document.body.querySelector('textarea') as HTMLTextAreaElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(box, 'Widens database grants.')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const confirm = document.body.querySelector('button[data-primary]') as HTMLButtonElement
    expect(confirm.textContent).toContain('Reject')
    await act(async () => confirm.click())
    expect(fetchMock).toHaveBeenCalledWith('/v1/admin/lessons/l-wait', {
      method: 'PATCH',
      body: JSON.stringify({ retired: true, reason: 'Widens database grants.' }),
    })
    expect(document.body.textContent).toContain('Lesson rejected')
    const undo = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Undo')) as HTMLButtonElement
    await act(async () => undo.click())
    expect(fetchMock).toHaveBeenLastCalledWith('/v1/admin/lessons/l-wait', {
      method: 'PATCH',
      body: JSON.stringify({ retired: false, reason: 'Undo' }),
    })
  })
})

// 2026-12-04: 58 waiting lessons across 7 apps were reviewed one app at a time.
describe('LessonsPage All apps', () => {
  const row = (id: string, project_id: string, rule: string) => ({
    id, project_id, rule_text: rule, anti_pattern: null, severity: 'warn', frequency: 3,
    last_reinforced_at: '2026-12-01T00:00:00Z', retired_at: null, approved_at: null, cluster_id: null, summary_paragraph: null,
  })
  afterEach(() => {
    mocks.allApps = null
    mocks.role = undefined
    window.localStorage.clear()
  })

  it('lists every app’s lessons with the app named, filters to one app, and rejects the shown ones at once', async () => {
    mocks.role = 'owner'
    mocks.allApps = {
      data: [row('a1', 'p1', 'Rule in glot'), row('b1', 'p2', 'Rule in tsumagoi'), row('b2', 'p2', 'Another tsumagoi rule')],
      meta: { total: 3, projects: [{ id: 'p1', name: 'glot.it' }, { id: 'p2', name: 'tsumagoi' }] },
    }
    const fetchMock = vi.mocked(apiFetch)
    fetchMock.mockClear()
    await render('/lessons?tab=lessons&apps=all')
    const apps = () => [...host.querySelectorAll('[data-testid="lesson-app"]')].map((e) => e.textContent)
    expect(apps().sort()).toEqual(['glot.it', 'tsumagoi', 'tsumagoi'])

    const filter = host.querySelector('select[data-testid="lessons-app-filter"]') as HTMLSelectElement
    await act(async () => {
      filter.value = 'p2'
      filter.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(apps()).toEqual(['tsumagoi', 'tsumagoi'])

    fetchMock.mockResolvedValueOnce({ ok: true, data: { rejected: ['b1', 'b2'], alreadyRetired: [], failed: [] } } as never)
    const reject = host.querySelector('[data-testid="lessons-reject-many"]') as HTMLButtonElement
    expect(reject.textContent).toBe('Reject all 2 shown')
    await act(async () => reject.click())
    expect(document.body.textContent).toContain('Reject 2 lessons?')
    await act(async () => (document.body.querySelector('button[data-primary]') as HTMLButtonElement).click())
    expect(fetchMock).toHaveBeenCalledWith('/v1/admin/lessons/reject-many', { method: 'POST', body: JSON.stringify({ ids: ['b1', 'b2'] }) })
    expect(document.body.textContent).toContain('Rejected 2 lessons.')

    // Undo that brings back only one of the two says so, and tries only the other again.
    fetchMock.mockResolvedValueOnce({ ok: true } as never).mockResolvedValueOnce({ ok: false, error: { code: 'X', message: 'The lesson is locked.' } } as never)
    const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label)) as HTMLButtonElement
    await act(async () => button('Undo').click())
    expect(document.body.textContent).toContain('Brought back 1 of 2')
    expect(document.body.textContent).toContain('1 could not be brought back and is still rejected.')
    fetchMock.mockClear()
    await act(async () => button('Try again').click())
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/v1/admin/lessons/b2'])
  })
})
