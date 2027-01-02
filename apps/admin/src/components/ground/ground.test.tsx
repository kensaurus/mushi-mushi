// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/components/ground/ground.test.tsx
 * PURPOSE: The pictures over Home, All apps and one bug draw only what was counted, and the numbers under them
 *          count what the pages they open count (ADR 0168; the counting rules are from 2026-12-25).
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSignals } from '../../lib/appSignals'
import { queueLook, queueStatus, type FixQueueRow } from '../../lib/fixQueue'
import type { HomeRelease } from '../../lib/projectHome'
import type { PromiseHealthData } from '../../lib/promiseHealth'
import { AppsGround } from './AppsGround'
import { BugGround } from './BugGround'
import { resetGroundEntrance } from './GroundBand'
import { HomeGround } from './HomeGround'

vi.mock('../fixes/FixStartLine', () => ({ FixStartLine: ({ projectId }: { projectId: string }) => <span>What starts a fix in {projectId}</span> }))

const station = (id: HomeRelease['stations'][number]['id'], count: number, stuck = 0) => ({ id, label: id, count, stuck, failed: 0, reverts: 0 })
const release = (over: Partial<HomeRelease> = {}): HomeRelease => ({
  stations: [station('waiting', 57), station('fix', 5, 1), station('ci', 2), station('train', 2), station('merged', 4), station('deployed', 9)],
  train: null, lastDeploy: null, waitingError: null, fixing: 5,
  waiting: { counts: { critical: 8, high: 16, medium: 22, low: 11, unrated: 0 }, total: 57 },
  ...over,
})
const promises = (detail: Record<string, number>) => ({
  promises: [{ promise: 'N4', state: 'ok', measured: 1, total: 1, metrics: [{ id: 'confirmed_after_ship', windowDays: 30, detail }] }],
}) as unknown as PromiseHealthData
const SHIPPED = promises({ confirmed: 9, confirmed_quiet: 0, not_seen: 5, no_chance: 6, came_back: 0 })

let root: Root
let host: HTMLDivElement
const draw = (el: ReactNode) => act(() => root.render(<MemoryRouter>{el}</MemoryRouter>))
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? ''
const bugs = () => host.querySelectorAll('.ground-land .ground-bug').length
/** Flags and trees: both stand up. */
const standing = () => host.querySelectorAll('.ground-land .ground-up').length

function home(r: HomeRelease, p: PromiseHealthData | null = SHIPPED, over: Partial<Parameters<typeof HomeGround>[0]> = {}) {
  draw(<HomeGround lead={null} reading={false} purpose="What this page is for." release={{ status: 'ok', data: r, connect: null, error: null }} promises={p} promisesRead watched canEdit canPause projectId="p1" ready {...over} />)
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // jsdom lays nothing out: every element is this wide and high.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
  resetGroundEntrance()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('HomeGround', () => {
  // REGRESSION (review, 2026-12-27): a read that failed was drawn as "0 live" and "0 confirmed, None yet".
  it('says a count that could not be read, and never calls it 0', () => {
    const failed = { promises: [{ metrics: [{ id: 'confirmed_after_ship', windowDays: 30, value: null, state: 'not_checked', notMeasuredReason: 'read_failed' }] }] } as unknown as PromiseHealthData
    home(release(), failed)
    expect(text('ground-live')).toBe('live in 30 days: could not be counted')
    expect(text('ground-confirmed')).toBe('confirmed: could not be counted')
    expect(standing()).toBe(0)
    // Only the second look failed: how many are live is not known, how many are confirmed is.
    home(release(), promises({ confirmed: 3, confirmed_quiet: 0, shipped: 12 }))
    expect(text('ground-live')).toBe('live in 30 days: could not be counted')
    expect(text('ground-confirmed')).toBe('3 confirmedIn the last 30 daysSomeone saw it work')
  })

  // REGRESSION (2027-01-02): "Someone saw it work" stood under bugs where the error had only stayed away.
  it('says how the bugs were confirmed, and claims nothing an older server does not say', () => {
    const under = (detail: Record<string, number>) => {
      home(release(), promises({ confirmed: 3, ...detail }))
      return text('ground-confirmed').replace('3 confirmedIn the last 30 days', '')
    }
    expect(under({ confirmed_quiet: 0 })).toBe('Someone saw it work')
    expect(under({ confirmed_quiet: 3 })).toBe('The error has not come back for 3 days')
    expect(under({ confirmed_quiet: 2 })).toBe('1 seen to work, 2 with no error for 3 days')
    expect(under({})).toBe('')
  })

  // REGRESSION (live walk, 2027-01-01): Home said "11 open bugs" while All apps said "3 open bugs, 8 library updates".
  it('counts library updates beside the bugs, as All apps does', () => {
    const none = { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 }
    home(release({ waiting: { counts: { ...none, high: 2, medium: 9 }, total: 11, updates: { ...none, medium: 8 } } }))
    expect(text('ground-open')).toBe('3 open bugs2 high1 medium8 library updates')
    // The Bugs page lists them there; its Open tab is the 3 bugs.
    expect(host.querySelector('[data-testid="ground-updates"]')!.getAttribute('href')).toBe('/reports?status=open&source=update')
    home(release({ waiting: { counts: { ...none, medium: 1 }, total: 1, updates: { ...none, medium: 1 } } }), SHIPPED, { watched: false })
    expect(text('ground-open')).toBe('0 open bugs1 library update')
  })

  it('counts bugs like the tabs of the Bugs page, one drawn thing for each', () => {
    home(release())
    const to = (id: string) => host.querySelector(`[data-testid="${id}"] a`)?.getAttribute('href')
    expect(text('ground-open')).toContain('57 open bugs')
    expect(to('ground-open')).toBe('/reports?status=open')
    // Before 2026-12-25 this read "13 being fixed": the fixes, beside "Fixing 5" on Bugs.
    expect(text('ground-fixing')).toBe('5 being fixed1 is stuck1 with a fix that waitsWatch or pause fixes')
    expect(to('ground-fixing')).toBe('/reports?status=fixing')
    expect(text('ground-live')).toBe('11 live in 30 daysNot confirmed yetTried one? Say if it works')
    expect(to('ground-live')).toBe('/reports?status=fixed')
    expect(text('ground-confirmed')).toBe('9 confirmedIn the last 30 daysSomeone saw it work')
    expect(to('ground-confirmed')).toBe('/reports?status=verified')
    const unit = Number(/up to (\d+) bugs/.exec(text('home-ground-rule'))?.[1] ?? 1)
    const drawn = (n: number) => Math.ceil(n / unit)
    expect(bugs()).toBe([8, 16, 22, 11, 5].reduce((n, c) => n + drawn(c), 0))
    expect(standing()).toBe(drawn(11) + drawn(9))
  })

  // REGRESSION (2027-01-01): "0 being fixed" beside open bugs did not say that a fix waits for somebody to press Fix.
  it('says what starts a fix when bugs are open and none is being fixed', () => {
    home(release({ fixing: 0 }))
    expect(text('ground-fixing')).toContain('What starts a fix in p1')
    home(release({ fixing: 2 }))
    expect(text('ground-fixing')).not.toContain('What starts a fix')
    home(release({ fixing: 0, waiting: { counts: { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 }, total: 0 } }))
    expect(text('ground-fixing')).not.toContain('What starts a fix')
  })

  it.each([undefined, null])('says a count nobody has in words, and draws nothing for it (%s)', (fixing) => {
    home(release({ fixing }))
    expect(text('ground-fixing')).toContain('being fixed: not counted')
    home(release({ fixing, waiting: null }), null)
    expect(text('ground-open')).toBe('open bugs: could not be counted')
    expect(text('ground-live')).toBe('live: could not be counted')
    expect(bugs() + standing()).toBe(0)
  })

  it('plants no tree while nothing is confirmed', () => {
    home(release({ fixing: 0, waiting: { counts: { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 }, total: 0 }, stations: [] }), promises({ confirmed: 0, not_seen: 0, no_chance: 0, came_back: 0 }))
    expect(text('ground-confirmed')).toBe('0 confirmedIn the last 30 days')
    // Nothing to open under a zero.
    expect(host.querySelector('[data-testid="home-way-numbers"] a')).toBeNull()
    expect(text('ground-open')).toBe('0 open bugsNone is waiting for a fix')
    expect(bugs() + standing()).toBe(0)
  })

  // REGRESSION (review, 2026-12-27): an app with no repo has counts that were read, and they were called uncounted.
  it('says the counts of an app with nothing connected yet', () => {
    const none = release({ fixing: 0, stations: [], waiting: { counts: { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 }, total: 0 } })
    home(none, SHIPPED, { release: { status: 'not_connected', data: none, connect: { label: 'Connect GitHub', to: '/connect' }, error: null } })
    expect(text('ground-open')).toBe('0 open bugsNone is waiting for a fix')
    expect(text('ground-fixing')).toContain('0 being fixed')
    home(none, SHIPPED, { release: { status: 'error', data: null, connect: null, error: 'no' } })
    expect(text('ground-open')).toBe('open bugs: could not be counted')
  })

  // "5 fixes are stuck" stood beside "3 need you" on Fixes, and 3 of the 5 had no fix at all (2026-12-28).
  it('says how many of the stuck bugs have a fix, and calls none of them a fix', () => {
    home(release({ stations: [station('waiting', 18, 3), station('fix', 4, 2)] }))
    expect(text('ground-fixing')).toContain('5 are stuck3 without a fix, 2 with a fix that waits')
    home(release({ stations: [station('waiting', 1, 1)] }))
    expect(text('ground-fixing')).toContain('1 is stuck1 without a fix')
  })

  it('asks a person only for what they may do', () => {
    home(release(), SHIPPED, { canEdit: false, canPause: false })
    expect(text('ground-live')).toBe('11 live in 30 daysNot confirmed yet')
    expect(text('ground-fixing')).toContain('Watch them on Fixes')
    expect(host.textContent).not.toContain('pause')
  })

  // Walk of 2026-12-27: "1 live" stood over a list of 10. A goal leaves the 9 found in code out; Home may not.
  it('counts the live fixes a goal leaves out, as the list behind the number does', () => {
    home(release(), promises({ confirmed: 0, not_seen: 0, no_chance: 1, came_back: 0, from_code_live: 9, from_code_confirmed: 2 }))
    expect(text('ground-live')).toContain('10 live in 30 days')
    expect(text('ground-confirmed')).toContain('2 confirmedIn the last 30 days')
  })

  it('opens the fixes that came back', () => {
    home(release(), promises({ confirmed: 9, not_seen: 5, no_chance: 6, came_back: 2 }))
    expect(text('ground-confirmed')).toContain('2 came back after a fix')
    expect(host.querySelector('[data-testid="ground-confirmed"] a[href="/promises"]')).not.toBeNull()
  })

  it('does not call an app that never sent a report free of bugs', () => {
    home(release({ waiting: { counts: { critical: 0, high: 0, medium: 0, low: 0, unrated: 0 }, total: 0 } }), SHIPPED, { watched: false })
    expect(text('ground-open')).toBe('0 open bugsNo report has come in yet')
  })

  it('groups the bugs when there is no room for one each, and says so', () => {
    home(release({ waiting: { counts: { critical: 1, high: 99, medium: 180, low: 120, unrated: 0 }, total: 400 } }))
    expect(text('home-ground-rule')).toMatch(/^One drawn bug, flag or tree is up to \d+ bugs\.$/)
  })

  it('says the task with the one filled button, and what the page is for to a screen reader', () => {
    home(release(), SHIPPED, { lead: { headline: 'Read this first.', facts: 'It waits.', action: { label: 'Read it', to: '/x', projectId: 'p1' } } })
    expect(host.querySelector('h2')?.textContent).toBe('Read this first.')
    expect(host.querySelectorAll('[data-button-strength="main"]')).toHaveLength(1)
    expect(text('home-say')).toContain('What this page is for.')
  })

  it('enters once: a new count is drawn without a second entrance', () => {
    vi.useFakeTimers()
    try {
      home(release())
      const band = () => host.querySelector('[data-testid="home-ground"]')!
      expect(band().hasAttribute('data-entering')).toBe(true)
      act(() => { vi.advanceTimersByTime(2500) })
      expect(band().hasAttribute('data-entering')).toBe(false)
      home(release({ fixing: 6 }))
      expect(band().hasAttribute('data-entering')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('BugGround beside the fix queue', () => {
  const fix = (state: string) => {
    const row = {
      attempt: { id: 'a1' } as FixQueueRow['attempt'],
      bug_state: { state, label: state, line: 'A line.', action: { kind: 'none' }, fix_offered: false } as unknown as FixQueueRow['bug_state'],
    }
    draw(<BugGround id="fixes" bug={{ status: queueStatus(row), bug_state: row.bug_state, severity: 'high' }} look={queueLook(row)} title="The page is empty" />)
  }
  const current = () => host.querySelector('[data-testid="bug-way"] [data-current]')?.textContent ?? ''

  it.each([
    ['ready_to_review', 'FixingWritten, waits for your review'],
    ['fix_failed', 'FixingThe fix failed'],
    ['needs_you', 'FixingStopped, waits for you'],
    ['live', 'LiveNot confirmed yet'],
  ])('says at its step what holds a bug that is %s', (state, words) => {
    fix(state)
    expect(current().startsWith(words)).toBe(true)
  })

  it('draws a bug until the fix is live, then a flag, and never a tree for a fix nobody confirmed', () => {
    fix('drafting')
    expect([bugs(), standing()]).toEqual([1, 0])
    fix('live')
    expect([bugs(), standing()]).toEqual([0, 1])
    expect(host.querySelector('.fill-ground-leaf')).toBeNull()
  })
})

describe('AppsGround', () => {
  const app = (i: number, bugsOpen: number, reason?: { id: string; short: string; to: string }) => ({
    card: { projectId: `p${i}`, name: `app-${i}` }, openBugs: { value: bugsOpen, atLeast: false },
    reasons: reason ? [reason] : [{ id: 'bugs', short: `${bugsOpen} open bugs`, to: '/reports' }],
  }) as unknown as AppSignals
  const show = (ranked: AppSignals[]) => draw(<AppsGround lead={null} reading={false} purpose="p" ranked={ranked} iconFor={(id) => ({ project_id: id, project_name: id, project_slug: '' })} />)

  it('gives every app its number, and says why an app stands first when it is not its bugs', () => {
    show([app(1, 2, { id: 'ci', short: '4 code checks failing', to: '/ci' }), app(2, 9), app(3, 0)])
    expect(text('ground-app-p1')).toBe('2 open bugsapp-14 code checks failing')
    expect(text('ground-app-p2')).toBe('9 open bugsapp-2')
    expect(text('ground-app-p3')).toContain('0 open bugs')
    expect(bugs()).toBe(11)
    expect(host.querySelector('[data-testid="ground-app-p2"] a')?.getAttribute('href')).toBe('/reports?status=open&project=p2')
  })

  it('says how many apps it left out', () => {
    show(Array.from({ length: 14 }, (_, i) => app(i, 1)))
    const drawn = host.querySelectorAll('[data-testid^="ground-app-"]').length
    expect(drawn).toBeLessThan(14)
    expect(text('apps-ground-notes')).toContain(`${14 - drawn} more app`)
  })
})
