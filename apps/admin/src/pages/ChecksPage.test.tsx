/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ChecksPage.test.tsx
 * PURPOSE: /checks answers "is my app OK, and which check is red?"
 *   - one card per check, with the registry label and description, linking
 *     to the registry path, so the grid can never drift from the sidebar;
 *   - each card has its own state (bug 011fd428: 10 of 11 cards showed no
 *     status), failing first, then findings, then the rest;
 *   - one status sentence and one action: open the failing check;
 *   - a plan-gated check stays visible with an upgrade pill;
 *   - a Lab page the user has not turned on is not offered;
 *   - a nav-meta read that failed is "Status unavailable", never a pass;
 *   - signals (2026-11-18): failed / findings / stale checks lead, with their number and
 *     change since the last visit, and the passing checks folded into one line; every check
 *     once, the same row in every list (2026-12-24);
 *   - the one that needs you most has the page's one filled button, beside one mark per
 *     check that opens it, with how many are in each state (2026-12-25).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_NAV_STAT_SLICES, type NavStatSlices } from '../lib/extendedNavMeta'
import { NAV_REGISTRY } from '../lib/navRegistry'

const state = vi.hoisted(() => ({
  slices: null as unknown,
  navError: null as string | null,
  recipe: null as unknown,
  firstUserTest: { runs: [], trend: [] } as unknown,
  features: new Set<string>(),
  operator: false,
  noApp: false,
}))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const base = { reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error: null }
    if (path?.startsWith('/v1/admin/workspace/nav-meta')) {
      return state.navError ? { ...base, data: null, error: state.navError } : { ...base, data: { generatedAt: '', slices: state.slices, projects: null } }
    }
    if (path?.endsWith('/recipe')) return { ...base, data: state.recipe }
    if (path?.endsWith('/fresh-eyes')) return { ...base, data: state.firstUserTest }
    return { ...base, data: null }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/NoAppState', () => ({
  NoAppState: ({ purpose }: { purpose: string }) => createElement('p', { 'data-testid': 'no-app' }, purpose),
  useAppPresence: () => (state.noApp ? 'none' : 'some'),
}))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isSuperAdmin: false, isOperator: state.operator, has: (flag: string) => state.features.has(flag) }),
}))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title }: { title: string }) => createElement('h1', null, title),
}))
vi.mock('../components/billing/UpgradeNudge', () => ({
  UpgradePill: ({ flag }: { flag: string }) => createElement('span', { 'data-testid': `upgrade-${flag}` }, 'Pro'),
}))

import { checksStatus, sortCheckCards } from '../lib/checkCards'
import { ChecksPage } from './ChecksPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CORE_PATHS = ['/qa-coverage', '/health', '/fullstack-audit', '/inventory', '/recipe', '/design', '/content', '/first-user-test', '/lessons']
// CI runners and AI prompts: Operator pages (ADR 0148), Labs before it; a builder never had their cards.
const OPERATOR_CARD_PATHS = ['/judge', '/ci', '/prompt-lab']
const RECENT = new Date(Date.now() - 3_600_000).toISOString()

function slices(over: Partial<NavStatSlices> = {}): NavStatSlices {
  return {
    ...EMPTY_NAV_STAT_SLICES,
    qaCoverage: { totalStories: 4, failingStories: 1, pendingRuns: 0, lastRunAt: RECENT, topPriority: 'failing' as never },
    fullstackAudit: { errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: RECENT, topPriority: 'healthy' },
    ...over,
  }
}

let container: HTMLDivElement
let root: Root

function render() {
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/checks'] }, createElement(ChecksPage)))
  })
}

beforeEach(() => {
  window.localStorage.clear()
  state.slices = slices()
  state.navError = null
  state.recipe = null
  state.firstUserTest = { runs: [], trend: [] }
  state.features = new Set()
  state.operator = false
  state.noApp = false
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** The check that needs you most. */
const lead = () => container.querySelector('ol[data-testid="checks-alert"] > li')
/** "Full-stack audit: failed" per mark, and the counts under them. */
const marks = () => [...container.querySelectorAll('[data-testid="state-marks"] button')].map((b) => b.getAttribute('aria-label')!)
const counts = () => container.querySelector('[data-testid="state-marks"] figcaption')!.textContent!

function cardOrder(): string[] {
  return [...container.querySelectorAll<HTMLElement>('li[data-testid^="checks-card-"]')].map((li) => `/${li.dataset.testid!.replace('checks-card-', '')}`)
}

describe('ChecksPage', () => {
  // A team without an app read "Status unavailable" seven times under "Add your first app".
  it('with no app, shows the first step alone', () => {
    state.noApp = true
    render()
    expect(container.querySelector('[data-testid="no-app"]')).not.toBeNull()
    expect(container.querySelectorAll('li')).toHaveLength(0)
  })

  it('renders one card per core check with the registry label and description, linking to its path', () => {
    render()
    expect(container.querySelector('h1')?.textContent).toBe('All checks in one list')
    for (const path of CORE_PATHS) {
      const entry = NAV_REGISTRY.find((e) => e.path === path)!
      const li = container.querySelector(`[data-testid="checks-card-${path.slice(1)}"]`)
      const alert = container.querySelector(`[data-testid="checks-alert-${path.slice(1)}"]`)
      // Each check shows once: on top when it needs you, otherwise under its state (2026-11-18).
      expect(Boolean(li) !== Boolean(alert), path).toBe(true)
      const row = (li ?? alert)!
      expect(row.querySelector(`a[href="${path}"]`)?.textContent).toBe(row === lead() ? `Open ${entry.label}` : entry.label)
      // What the check does stands only where there is no result yet.
      const unread = ['not_set_up', 'not_checked'].includes(row.getAttribute('data-state')!)
      if (unread) expect(row.textContent, path).toContain(entry.paletteDescription)
      else expect(row.textContent, path).not.toContain(entry.paletteDescription)
    }
  })

  it('gives every card a state and puts the failing check first', () => {
    render()
    // The check with findings leads and is not repeated below.
    expect(container.querySelector('[data-testid="checks-alert-qa-coverage"]')).not.toBeNull()
    expect(cardOrder()).not.toContain('/qa-coverage')
    expect(container.querySelector('[data-testid="checks-card-fullstack-audit"]')?.getAttribute('data-state')).toBe('pass')
    // Every card says something; none is blank once its read is done.
    for (const li of container.querySelectorAll('li[data-testid^="checks-card-"]')) {
      if (li.getAttribute('data-testid')?.match(/recipe|design/)) continue
      expect(li.getAttribute('data-state'), li.getAttribute('data-testid')!).not.toBe('loading')
    }
    // A card whose read is still running says so instead of leaving its corner blank (2026-10-30).
    const waiting = container.querySelector('[data-testid="checks-card-recipe"]')!
    if (waiting.getAttribute('data-state') === 'loading') expect(waiting.textContent).toContain('Checking…')
    // Each state is a mark (colour plus shape) and its word, never colour alone (2026-11-18).
    const row = container.querySelector('[data-testid="checks-card-fullstack-audit"]')!
    expect(row.querySelector('[data-status]')?.getAttribute('data-status')).toBe('passed')
    expect(row.querySelector('[data-testid="checks-state"]')?.textContent).toBe('Pass')
  })

  it('never cuts a check name: it wraps beside its state, and what it covers takes the line below on a phone (2026-11-22)', () => {
    render()
    const rows = [...container.querySelectorAll('li[data-testid^="checks-"]')]
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.querySelector('a')!.className).not.toMatch(/truncate|line-clamp/)
    }
    // A passing or loading check has no line: its name and state say all.
    const lines = [...container.querySelectorAll('[data-testid="checks-about"]')]
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line.className).toContain('row-start-2')
  })

  it('has one mark per check that opens it, and one filled button for the check that needs you most', () => {
    render()
    expect(marks()).toHaveLength(container.querySelectorAll('li[data-testid^="checks-"]').length)
    expect(marks()[0]).toBe('Robot tests: with findings')
    expect(marks()).toContain('Front to back check: passing')
    expect(counts()).toContain('1 with findings')
    expect([...container.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)).toEqual(['Open Robot tests'])
  })

  it('counts every state once, and the counts agree with the rows', () => {
    state.slices = slices({ inventory: { hasInventory: false } as never })
    render()
    const words = { failed: 'failed', unavailable: 'could not be read', not_checked: 'not run yet', not_set_up: 'not set up', pass: 'passing', watching: 'watching' }
    for (const [is, word] of Object.entries(words)) {
      const n = container.querySelectorAll(`li[data-state="${is}"]`).length
      expect(marks().filter((m) => m.endsWith(`: ${word}`)), is).toHaveLength(n)
      if (n > 0) expect(counts(), is).toContain(`${n} ${word}`)
    }
    expect(container.querySelector('li[data-state="not_set_up"]')).not.toBeNull()
  })

  it('lists the checks that are not running yet under their state, named once in the heading', () => {
    state.slices = slices({ inventory: { hasInventory: false } as never })
    render()
    const lists = [...container.querySelectorAll('[data-testid="checks-idle"]')]
    expect(lists.map((l) => l.querySelector('h2')!.textContent!)).toEqual(['Not set up', 'Not run yet'])
    for (const [i, state] of ['not_set_up', 'not_checked'].entries()) {
      const rows = [...lists[i]!.querySelectorAll('li[data-testid^="checks-card-"]')]
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) expect(row.getAttribute('data-state')).toBe(state)
      // Round 3: the heading names the state, so no row says it again.
      expect(lists[i]!.querySelectorAll('[data-testid="checks-state"]')).toHaveLength(0)
      expect((container.textContent!.match(new RegExp(state === 'not_set_up' ? 'Not set up' : 'Not run yet', 'g')) ?? []).length).toBe(1)
    }
    // No idle check among those that need a look; the idle ones live in their lists only.
    const top = container.querySelectorAll('[data-testid="checks-alert"] li, [data-testid="checks-open"] li')
    expect(top.length).toBeGreaterThan(0)
    for (const li of top) expect(['not_checked', 'not_set_up']).not.toContain(li.getAttribute('data-state'))
  })

  it('does not say "Not run yet" over a check that has a last run', () => {
    // Walk of 2026-12-27: the heading said "Not run yet", the row under it "9d ago".
    state.slices = slices({ fullstackAudit: { errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: RECENT, topPriority: 'incomplete' as never } })
    render()
    const row = container.querySelector('li[data-testid="checks-card-fullstack-audit"]')!
    expect(row.closest('section')!.querySelector('h2')!.textContent).toBe('Checked in part, or long ago')
    expect(counts()).toContain('1 checked in part, or long ago')
  })

  it('has no heading for an idle state that no check is in', () => {
    render()
    expect(container.querySelector('li[data-state="not_set_up"]')).toBeNull()
    expect(container.querySelector('#checks-idle-not_set_up')).toBeNull()
    expect(container.textContent).not.toContain('Not set up')
  })

  it('never spins: a read with no answer after 20 s reads as not checked, with Retry', () => {
    vi.useFakeTimers()
    try {
      render()
      expect(container.querySelector('[data-testid="checks-not-checked"]')).toBeNull()
      act(() => {
        vi.advanceTimersByTime(20_000)
      })
      const row = container.querySelector('[data-testid="checks-not-checked"]')!
      expect(row.textContent).toContain('not checked')
      expect(row.querySelector('button')?.textContent).toBe('Retry')
      // The recipe read never answered: its card is "could not read", not "Checking…".
      expect(container.querySelector('[data-testid="checks-card-recipe"]')?.getAttribute('data-state')).toBe('unavailable')
      expect(container.textContent).not.toContain('Checking…')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a plan-gated check visible with an upgrade pill', () => {
    render()
    expect(container.querySelector('[data-testid="upgrade-inventory_v2"]')).not.toBeNull()
    state.features = new Set(['inventory_v2'])
    render()
    expect(container.querySelector('[data-testid="upgrade-inventory_v2"]')).toBeNull()
  })

  it('lists CI runners, AI prompts and Triage grading for an operator only', () => {
    render()
    for (const path of OPERATOR_CARD_PATHS) expect(container.querySelector(`a[href="${path}"]`), path).toBeNull()
    state.operator = true
    render()
    for (const path of OPERATOR_CARD_PATHS) expect(container.querySelector(`a[href="${path}"]`), path).not.toBeNull()
  })

  it('reads a failed nav-meta as Status unavailable, never as a pass', () => {
    state.navError = 'timeout'
    render()
    const qa = container.querySelector('[data-testid="checks-card-qa-coverage"]')!
    expect(qa.getAttribute('data-state')).toBe('unavailable')
    expect(qa.textContent).toContain('Status unavailable')
    expect(container.querySelector('[data-state="pass"]')).toBeNull()
    // Never "nothing needs you" over checks that could not be read.
    expect(container.querySelector('[data-testid="checks-status"]')?.textContent).not.toContain('No check needs you')
    expect(container.querySelector('[data-testid="checks-status"]')?.textContent).toContain('could not be read')
  })
})

describe('ChecksPage signals (2026-11-18)', () => {
  const DAYS = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  const q = (id: string) => container.querySelector(`[data-testid="${id}"]`)

  it('leads with the check with findings, with its number, what is wrong and when it ran', () => {
    render()
    const alert = q('checks-alert-qa-coverage')!
    expect(alert).toBe(lead())
    expect(alert.textContent).toContain('Robot tests: 1 finding')
    // The count is said once (2026-11-18 round 2: "2 to fix" beside "2 findings").
    expect(alert.textContent!.match(/finding/g)).toHaveLength(1)
    expect(alert.textContent).toContain('1 of 4 tests failed too often in the last 24 hours. Last run 1 hour ago.')
    expect(alert.querySelectorAll('a')).toHaveLength(1)
    expect(alert.getAttribute('data-tone')).toBe('warn')
    // A passing check is not an alert.
    expect(q('checks-alert-fullstack-audit')).toBeNull()
  })

  it('a failed check goes first and says what failed; the next one is a row that opens its check', () => {
    state.slices = slices({ fullstackAudit: { errorCount: 3, warnCount: 1, failedGateCount: 2, lastRunAt: RECENT, topPriority: 'failures' } as never })
    render()
    expect(lead()!.getAttribute('data-tone')).toBe('danger')
    expect(lead()!.textContent).toContain('Front to back check: failed')
    expect(lead()!.textContent).toContain('2 parts of the audit failed, with 3 errors and 1 warning.')
    const next = q('checks-alert-qa-coverage')!
    // The whole row opens the check: one link, laid over the row.
    expect(next.querySelectorAll('a')).toHaveLength(1)
    expect(next.querySelector('a[href="/qa-coverage"]')?.className).toContain('after:inset-0')
    expect(next.querySelector('[data-testid="checks-about"]')?.textContent).toBe('1 of 4 tests failed too often in the last 24 hours')
    expect(next.querySelector('svg')!.getAttribute('data-tone')).toBe('warn')
  })

  it('shows the change since the last visit against the remembered count, and keeps it while a check is unread', () => {
    window.localStorage.setItem('mushi:checks-baseline:p1', JSON.stringify({ '/qa-coverage': 0 }))
    render()
    expect(q('checks-alert-qa-coverage')!.textContent).toContain('▲ +1 since your last visit')
    // Several slices are unread in this fixture, so the remembered count is not overwritten.
    expect(window.localStorage.getItem('mushi:checks-baseline:p1')).toBe(JSON.stringify({ '/qa-coverage': 0 }))
  })

  it('never shows a change without a remembered count', () => {
    render()
    expect(container.querySelector('[data-testid="checks-change"]')).toBeNull()
  })

  it('says the age of a run in words, and never as a fault under a week', () => {
    render()
    const age = () => q('checks-card-fullstack-audit')!.querySelector('[data-testid="checks-age"]')!
    expect(age().textContent).toBe('Last run 1h ago')
    // An age is not a failure: a 4-day-old pass is not red (2026-11-18).
    state.slices = slices({ fullstackAudit: { errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: DAYS(4), topPriority: 'healthy' } })
    render()
    expect(age().textContent).toMatch(/^Last run [34]d ago$/) // the page clock is set at mount
    expect(age().className).not.toMatch(/danger|warn|ci-/)
  })

  it('raises a stale alert for a pass whose run is over a week old', () => {
    state.slices = slices({ fullstackAudit: { errorCount: 0, warnCount: 0, failedGateCount: 0, lastRunAt: DAYS(10), topPriority: 'healthy' } })
    render()
    const alert = q('checks-alert-fullstack-audit')!
    expect(alert.textContent).toContain('Run too old')
    expect(alert.textContent).toContain('10d')
    expect(alert.textContent).toContain('Run it again to trust it')
    // Said once: not among the passing checks as well, and counted at the top.
    expect(q('checks-card-fullstack-audit')).toBeNull()
    expect(counts()).toContain('1 run too long ago')
  })

  it('folds passing checks into one line, keeping the checks that need you open', () => {
    render()
    const fold = q('checks-passing') as HTMLDetailsElement
    expect(fold.tagName).toBe('DETAILS')
    expect(fold.open).toBe(false)
    // How many there are stands at the top, once.
    expect(fold.querySelector('summary')!.textContent).toBe('Passing and watchingShowHide')
    expect(counts()).toContain('1 passing')
    expect(fold.querySelector('[data-testid="checks-card-fullstack-audit"]')).not.toBeNull()
    expect(fold.querySelector('[data-testid="checks-card-qa-coverage"]')).toBeNull()
    // The summary itself never claims a state.
    expect(fold.querySelector('summary')!.hasAttribute('data-state')).toBe(false)
  })
})

describe('sortCheckCards + checksStatus', () => {
  const item = (label: string) => ({ label }) as never
  const view = (state: string, chip: string) => ({ state, chip, detail: null, setupTo: null, tone: 'neutral' }) as never

  it('orders failed, findings, unknown, not set up, then pass, keeping registry order within a state', () => {
    const cards = [
      { path: '/a', item: item('A'), view: view('pass', 'Pass') },
      { path: '/b', item: item('B'), view: view('findings', '2 findings') },
      { path: '/c', item: item('C'), view: view('not_set_up', 'Not set up') },
      { path: '/d', item: item('D'), view: view('failed', 'Failed') },
      { path: '/e', item: item('E'), view: null },
    ]
    expect(sortCheckCards(cards).map((c) => c.path)).toEqual(['/d', '/b', '/c', '/a', '/e'])
  })

  it('says nothing needs you only when every card has been read', () => {
    const done = [{ path: '/a', item: item('A'), view: view('pass', 'Pass') }]
    expect(checksStatus(done)).toEqual({ tone: 'ok', sentence: 'No check needs you right now. 1 passes.' })
    expect(checksStatus([...done, { path: '/b', item: item('B'), view: null }]).sentence).toBe('Reading your checks…')
  })
})
