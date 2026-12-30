/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ScreensPage.stale.test.tsx
 * PURPOSE: Owner 2026-12-04, on the console's own Screens page: "why are all
 *          the screens still so low score though? what is going on?". Its only
 *          check was 12 days old, taken at the console's old address, with 48
 *          fixes merged since; the age was a muted line under the scores and
 *          "Check new screens" stayed the header's button. Now the out-of-date
 *          check leads the page with one "Check again" (the header's button
 *          goes quiet), the numbers say which day they are from, and a check
 *          of an address the app moved away from offers to check the new one.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: null }),
  apiFetchMutate: async () => ({ ok: true, data: null }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.includes('/ux-scorecard') ? state.data : path === '/v1/admin/projects' ? { projects: [{ id: 'p1', name: 'mushi-mushi' }] } : null,
    loading: false,
    error: null,
    isValidating: false,
    reload: () => {},
    lastFetchedAt: null,
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return { PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => h('header', null, h('h1', null, title), children as never) }
})

import { ScreensPage } from './ScreensPage'

const DAY = 86_400_000
const run = (startedAt: string) => ({
  local_run_id: '20261121-130357-tfwt',
  status: 'done',
  started_at: startedAt,
  platform: 'web',
  start_url: 'https://kensaur.us/mushi-mushi/admin/',
  env_url: null,
  saved: 2,
  counts: { typical: 7, pages: 2 },
})
const scorecard = (over: Record<string, unknown> = {}) => {
  const r = run(new Date(Date.now() - 12 * DAY).toISOString())
  return {
    run: r,
    runs: [r],
    rows: [
      { key: '/credits', label: 'Spend credits', overall: 3, issues: [], history: [], sameAs: null, scores: {}, why: {} },
      { key: '/ci', label: 'CI runners', overall: 4, issues: [], history: [], sameAs: null, scores: {}, why: {} },
    ],
    causes: [],
    reports: [],
    viewport: '1440x900',
    fixesSince: { count: 48, latestAt: new Date().toISOString() },
    moved: null,
    ...over,
  }
}

let host: HTMLDivElement
let root: Root
let path = ''
function Where() {
  const l = useLocation()
  path = `${l.pathname}${l.search}`
  return null
}
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const mount = () => act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/screens'] }, createElement(ScreensPage), createElement(Where))))
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const buttons = () => [...host.querySelectorAll('button')]

describe('the score chart', () => {
  it('the bar counts the scores the chart draws, not the stored summary', () => {
    state.data = scorecard({ summary: { screens: 2, duplicates: 0, typical: 4, bands: { needsWork: 9, ok: 35, good: 16 }, serious: 0, other: 0, manyScreens: 0, contradictions: 0 } })
    mount()
    // ADR 0147: the three bands are the parts of one bar, once, in the first tile.
    const bar = byTest('screens-bands')!.querySelector('[role="img"]')!.getAttribute('aria-label')!
    expect(bar).toContain('need work 2')
    expect(bar).toContain('OK with problems 0')
    expect(bar).toContain('good 0')
    // Both screens are scored, so the bar has no grey part.
    expect(bar).not.toContain('not scored')
    expect(byTest('screens-score-spread')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Screens by score')
  })
})

describe('a check that did not reach every screen', () => {
  it('shows the screens it did not reach as their own part of the bar', () => {
    state.data = scorecard({ unscored: [{ key: '/cam', label: 'Camera', status: 'blocked', note: null, notReached: true, deepLink: 'app://camera' }] })
    mount()
    const bar = byTest('screens-bands')!.querySelector('[role="img"]')!
    expect(bar.getAttribute('aria-label')).toContain('not reached 1')
    expect(bar.getAttribute('aria-label')).not.toContain('not scored')
    expect(bar.querySelector('[data-segment="notReached"]')).toBeTruthy()
  })
})

describe('Screens with an out-of-date check', () => {
  it('dates its numbers, then says the age and the fixes since, and "Check again" is the one main button', () => {
    state.data = scorecard()
    mount()
    const lead = byTest('screens-stale')!
    expect(lead.textContent).toContain('Your last check is 12 days old, and 48 fixes shipped since.')
    expect(lead.textContent).toMatch(/These scores are from \d+ \w+, before those fixes\./)
    // ADR 0147: numbers first. They say the day they are from, so an old score never reads as today's.
    const numbers = byTest('screens-summary')!
    expect(byTest('screens-bands')!.textContent).toMatch(/, from \d+ \w+/)
    expect(numbers.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const again = byTest('screens-check-again')!
    expect(again.textContent).toBe('Check again')
    // One dark button: the header's "Check new screens" goes quiet.
    const header = buttons().find((b) => b.textContent === 'Check new screens')!
    expect(again.className).not.toBe(header.className)
    act(() => again.click())
    expect(path).toContain('view=add')
  })

  it('offers to check where a moved app runs now', () => {
    state.data = scorecard({
      moved: { from: 'https://kensaur.us/mushi-mushi/admin/', to: 'https://mushi.kensaur.us', lastSeenFrom: '2026-10-22T00:52:06Z', lastSeenTo: new Date().toISOString() },
    })
    mount()
    expect(byTest('screens-stale')!.textContent).toContain('This check looked at kensaur.us/mushi-mushi/admin. Your app runs at mushi.kensaur.us now.')
    const go = byTest('screens-check-again')!
    expect(go.textContent).toBe('Check mushi.kensaur.us')
    act(() => go.click())
    expect(new URLSearchParams(path.split('?')[1]).get('site')).toBe('https://mushi.kensaur.us')
  })

  it('stays quiet for a recent check, however many other fixes merged since', () => {
    // An active app merges several fixes a day: they alone never make a check out of date.
    state.data = scorecard({ run: run(new Date(Date.now() - DAY).toISOString()), fixesSince: { count: 5, latestAt: null } })
    mount()
    expect(byTest('screens-stale')).toBeNull()
  })

  it('leads again once one of a recent check’s own problems was fixed', () => {
    const started = new Date(Date.now() - DAY).toISOString()
    const fixedCause = {
      patternKey: 'ux:copy:x',
      dimension: 'copy',
      severity: 'high',
      kind: 'shared',
      title: 'Labels read as codes',
      problem: 'p',
      fix: 'f',
      pages: [{ key: '/credits', label: 'Spend credits', issueTitle: 'Labels read as codes', evidence: 'seen' }],
      confidence: 0.9,
      evidenceSeen: true,
      mark: { verdict: 'bug', reason: null, note: null, at: started, reportId: 'r1', fixed: { pr: 1400, url: null, at: new Date().toISOString() } },
    }
    state.data = scorecard({ run: run(started), fixesSince: { count: 5, latestAt: null }, causes: [fixedCause] })
    mount()
    expect(byTest('screens-stale')!.textContent).toContain('Your last check is from yesterday, and 1 of its problems was fixed since.')
  })
})

describe('Screens with a phone capture of only the launch screen (live re-score 2026-12-04)', () => {
  it('says why the other planned screens are missing, and links the steps', () => {
    const r = { ...run(new Date(Date.now() - DAY).toISOString()), platform: 'android', capture_source: 'adb', start_url: null, saved: 1, appCapture: { planned: 25, known: 53 } }
    state.data = scorecard({ run: r, runs: [r], rows: [scorecard().rows[0]], fixesSince: { count: 0, latestAt: null } })
    mount()
    const line = byTest('screens-launch-only')!
    expect(line.textContent).toContain('Only the launch screen was taken. Mushi Mushi could not open the other 24 planned screens')
    expect(line.querySelector('a')!.getAttribute('href')).toContain('/docs/admin/screens#only-the-launch-screen')
    expect(byTest('screens-coverage')!.textContent).toBe('1 of 53 screens')
  })

  it('stays quiet for a website check', () => {
    state.data = scorecard({ run: run(new Date(Date.now() - DAY).toISOString()), fixesSince: { count: 0, latestAt: null } })
    mount()
    expect(byTest('screens-launch-only')).toBeNull()
  })
})

describe('Screens with a phone capture that opened screens by their links (ADR 0113)', () => {
  it('shows a screen its link did not reach as Not checked, with why, and counts it on the check line', () => {
    const r = { ...run(new Date(Date.now() - DAY).toISOString()), platform: 'android', capture_source: 'adb', start_url: null, saved: 3, appCapture: { planned: 3, known: 3 } }
    const why = 'The app showed Launch screen instead. It may need sign-in or onboarding first.'
    state.data = scorecard({
      run: r,
      runs: [r],
      rows: scorecard().rows,
      unscored: [{ key: '/settings/data', label: 'Settings data', status: 'blocked', note: `Not checked: ${why}`, notChecked: true }],
      shots: { '/credits': 'https://x/1.png', '/ci': 'https://x/2.png', '/settings/data': 'https://x/3.png' },
      fixesSince: { count: 0, latestAt: null },
    })
    mount()
    expect(byTest('screens-coverage')!.textContent).toBe('3 of 3 screens · 1 not checked')
    expect(byTest('screens-launch-only')).toBeNull()
    expect(byTest('screens-bands')!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('not scored 1')
    const card = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Settings data'))!
    expect(card.textContent).toContain('Not checked')
    // jsdom has no scrollIntoView; the review scrolls itself into view when it opens.
    Element.prototype.scrollIntoView = () => {}
    act(() => card.click())
    expect(byTest('screen-not-ready')!.textContent).toBe(`Not checked: ${why} It has no score and is not counted in the scores above.`)
  })
})

// hhtp 2026-12-05: a check that stopped before grouping said "Serious problems 0" above pages marked "2 serious".
describe('a check whose problems were never grouped', () => {
  it('says the problem counts are not known, never 0', () => {
    const r = { ...run(new Date(Date.now() - DAY).toISOString()), error: 'Grouping did not finish: This check used all the AI budget held for it when it started. Check again to review what it left out.' }
    state.data = scorecard({ run: r, runs: [r], fixesSince: { count: 0, latestAt: null } })
    mount()
    const summary = byTest('screens-summary')!.textContent!
    expect(summary).toContain('Not grouped: this check stopped early')
    expect(byTest('screens-cause-filter')).toBeNull()
    // Once the problems are grouped, their list counts them again.
    act(() => root.unmount())
    root = createRoot(host)
    state.data = scorecard({ run: { ...r, error: null }, runs: [{ ...r, error: null }], fixesSince: { count: 0, latestAt: null }, causes: [{ patternKey: 'ux:copy:x', dimension: 'copy', severity: 'high', kind: 'shared', title: 'One problem', problem: 'p', fix: 'f', pages: [], confidence: 1, evidenceSeen: true, serious: true, mark: null }] })
    mount()
    expect(byTest('screens-summary')!.textContent).not.toContain('Not grouped')
    expect(byTest('screens-cause-filter')!.textContent).toMatch(/Serious\s*1/)
  })
})
