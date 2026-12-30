/**
 * @vitest-environment jsdom
 */

/** The look at the CI for all apps of a team (ADR 0162): what each line says, who is ticked, three at a time, a reload in between, and what was refused. All names are made up. */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown, error: null as string | null, reload: vi.fn() }))
const mocks = vi.hoisted(() => ({ send: vi.fn(), started: vi.fn(), read: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.send }))
vi.mock('../../lib/usePageData', () => ({ usePageData: (...args: unknown[]) => { mocks.read(...args); return state } }))

const idle = vi.hoisted(() => ({ paused: false }))
// A person who is away: the gated reload does nothing.
vi.mock('../../lib/userIdle', () => ({ useIdleGatedReload: (reload: () => void) => (idle.paused ? nothing : reload) }))
const nothing = vi.hoisted(() => () => {})

import { AT_ONCE } from '../../lib/ciAllApps'
import type { CiAppLine } from '../../lib/ciUpkeep'
import { CiAllApps } from './CiAllApps'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = (n: number, over: Partial<CiAppLine> = {}): CiAppLine => ({ projectId: `p${n}`, name: `App ${n}`, slug: `app-${n}`, enabled: true, connected: true, mayChange: true, running: null, restUntil: null, failed: null, look: null, finds: 0, machineHoursWeek: 0, ...over })
const look = (over = {}) => ({ at: '2027-02-15T08:00:00+00:00', jobs: 900, ...over })

let host: HTMLDivElement
let root: Root
const mount = () => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) }
const unmount = () => { act(() => root.unmount()); host.remove() }
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-02-15T09:00:23Z') })
  window.sessionStorage.clear()
  vi.clearAllMocks()
  idle.paused = false
  Object.assign(state, { data: null, error: null })
  mocks.send.mockResolvedValue({ ok: true, data: { running: { startedAt: '2027-02-15T09:00:23.000Z' } } })
  mount()
})
afterEach(() => { unmount(); vi.useRealTimers() })

const render = async (apps?: CiAppLine[]) => {
  if (apps) state.data = { apps }
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(CiAllApps, { orgId: 'o1', openApp: 'p2', onStarted: mocks.started }))))
}
const row = (n: number) => host.querySelector(`[data-app="p${n}"]`)!
const box = (n: number) => row(n).querySelector<HTMLInputElement>('input')!
const button = () => [...host.querySelectorAll('button')].find((b) => /^Check/.test(b.textContent ?? ''))
const press = () => act(async () => button()!.click())
const asked = () => mocks.send.mock.calls.map(([path]) => String(path).split('/')[4])
const say = () => host.querySelector('[data-testid="ci-all-state"]')!.textContent

describe('one line for each app', () => {
  it('says how it stands, and leads to its own page', async () => {
    await render([
      app(1, { look: look(), finds: 3, machineHoursWeek: 4.25 }), app(2, { look: look() }), app(3, { look: look({ jobs: 0 }) }), app(4), app(5, { enabled: false }),
      app(6, { failed: { at: '2027-02-15T08:00:00Z', why: 'github' }, look: look() }), app(7, { running: { startedAt: '2027-02-15T09:00:00Z' } }), app(8, { connected: false }),
    ])
    const says = ['3 found', 'Nothing found', 'No jobs to look at', 'Waits for its first daily look', 'Not checked yet', 'GitHub did not answer', 'Looking now 0:23', 'No GitHub repository']
    says.forEach((words, i) => expect(row(i + 1).textContent, String(i + 1)).toContain(words))
    expect(row(1).textContent).toContain('About 4.3 machine hours a week')
    expect(row(5).textContent).toContain('Daily look off')
    // Nothing can be looked at without a repository, so the line promises no daily look (2026-12-30).
    expect(row(8).textContent).not.toContain('Every day')
    // A phone shows the whole reason, not "GitHub did n…".
    expect(row(6).querySelector('[data-testid="ci-app-state"]')!.className).toContain('max-sm:whitespace-normal')
    expect(row(1).querySelector('a')!.getAttribute('href')).toBe('/health?view=checks&project=p1')
    expect([...row(8).querySelectorAll('a')].at(-1)!.getAttribute('href')).toBe('/integrations/config?project=p8#platform-card-github')
    // Not narrowed to the open app.
    expect(mocks.read).toHaveBeenLastCalledWith('/v1/admin/orgs/o1/ci-upkeep', expect.objectContaining({ scope: 'enumeration' }))
  })
  it('nothing for a team with one app, and on a server without the list', async () => {
    await render([app(1)])
    expect(host.innerHTML).toBe('')
    Object.assign(state, { data: null, error: 'No such route. (NOT_FOUND)' })
    await render()
    expect(host.innerHTML).toBe('')
    state.error = 'The database did not answer. (DB_ERROR)'
    await render()
    expect(host.textContent).toContain('could not be loaded')
  })
})

describe('one button for all', () => {
  it('ticks the apps it can check, but not the one with sample data', async () => {
    await render([app(1), app(2, { name: 'Demo (sample data)' }), app(3, { mayChange: false }), app(4, { connected: false })])
    expect([1, 2, 3, 4].map((n) => [box(n).checked, box(n).disabled])).toEqual([[true, false], [false, false], [false, true], [false, true]])
    expect(button()!.textContent).toBe('Check 1 app now')
    expect(button()!.dataset.buttonStrength).toBe('second')
    await act(async () => box(2).click())
    expect(button()!.textContent).toBe('Check 2 apps now')
  })
  it('a viewer has the list and no button', async () => {
    await render([app(1, { mayChange: false }), app(2, { mayChange: false })])
    expect(button()).toBeUndefined()
  })
  it('three at a time, the others wait and follow, and the end says how many', async () => {
    const all = [1, 2, 3, 4, 5].map((n) => app(n))
    await render(all)
    await press()
    expect(asked()).toEqual(['p1', 'p2', 'p3'])
    expect(AT_ONCE).toBe(3)
    expect(mocks.started).toHaveBeenCalledTimes(1)
    expect(say()).toContain('Looking at 3 apps now, and 2 more wait.')
    expect(row(4).textContent).toContain('Waits its turn')
    expect(button()!.disabled).toBe(true)
    state.reload.mockClear()
    await act(async () => void vi.advanceTimersByTime(4_100))
    expect(state.reload).toHaveBeenCalled()
    const done = { look: look({ at: '2027-02-15T09:01:10+00:00' }) }
    await render([app(1, done), ...all.slice(1)])
    expect(asked()).toEqual(['p1', 'p2', 'p3', 'p4'])
    await render([1, 2, 3].map((n) => app(n, done)).concat(all.slice(3)))
    expect(asked()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
    await render([...[1, 2, 3, 4].map((n) => app(n, done)), app(5, { failed: { at: '2027-02-15T09:00:23+00:00', why: 'never_ended' } })])
    expect(say()).toContain('Done. 4 of 5 apps checked.')
    expect(button()!.disabled).toBe(false)
  })
  it('goes on after a reload of the page, but not a quarter of an hour later', async () => {
    const all = [1, 2, 3, 4].map((n) => app(n))
    await render(all)
    await press()
    unmount()
    mount()
    mocks.send.mockClear()
    const run = { running: { startedAt: '2027-02-15T09:00:23Z' } }
    await render([app(1, run), app(2, run), app(3, run), app(4)])
    expect(say()).toContain('Looking at 3 apps now, and 1 more waits.')
    expect(asked()).toEqual([])
    unmount()
    mount()
    vi.setSystemTime(new Date('2027-02-15T09:20:00Z'))
    await render(all)
    expect(asked()).toEqual([])
    expect(say()).toBe('')
  })
  it('goes on for a person who is away, until the last one has ended', async () => {
    idle.paused = true
    const all = [1, 2, 3, 4].map((n) => app(n))
    await render(all)
    await press()
    state.reload.mockClear()
    await act(async () => void vi.advanceTimersByTime(4_100))
    expect(state.reload).toHaveBeenCalledTimes(1)
    const done = { look: look({ at: '2027-02-15T09:01:10+00:00' }) }
    await render([app(1, done), ...all.slice(1)])
    expect(asked()).toHaveLength(4)
    state.reload.mockClear()
    await act(async () => void vi.advanceTimersByTime(4_100))
    expect(state.reload).toHaveBeenCalled()
    await render([1, 2, 3, 4].map((n) => app(n, done)))
    state.reload.mockClear()
    await act(async () => void vi.advanceTimersByTime(20_000))
    expect(state.reload).not.toHaveBeenCalled()
  })
  it('leaves out apps that were checked just now, and says from when they can be checked again', async () => {
    const rests = { look: look({ at: '2027-02-15T09:00:10Z' }), finds: 3, restUntil: '2027-02-15T09:02:10Z' }
    await render([app(1, rests), app(2)])
    expect(button()!.textContent).toBe('Check 1 app now')
    await press()
    expect(asked()).toEqual(['p2'])
    window.sessionStorage.clear()
    unmount()
    mount()
    await render([app(1, rests), app(2, rests)])
    expect(button()!.disabled).toBe(true)
    expect(host.querySelector('[data-testid="ci-all-rest"]')!.textContent).toMatch(/You can check again from \d\d:\d\d\./)
    await act(async () => void vi.advanceTimersByTime(108_000))
    expect(button()!.textContent).toBe('Check 2 apps now')
    expect(host.querySelector('[data-testid="ci-all-rest"]')).toBeNull()
  })
  it('a newer look takes the place of what was refused', async () => {
    mocks.send.mockResolvedValue({ ok: false, error: { code: 'RATE_LIMITED', message: 'This app was checked just now.' } })
    await render([app(1), app(2)])
    await press()
    expect(row(1).textContent).toContain('Not started')
    await render([app(1, { look: look({ at: '2027-02-15T09:05:00Z' }), finds: 3 }), app(2)])
    expect(row(1).textContent).toContain('3 found')
    expect(say()).toContain('1 of 2 apps checked')
  })
  it('one that was refused says why, and the others go on', async () => {
    mocks.send.mockImplementation(async (path: string) => path.includes('/p1/') ? { ok: false, error: { code: 'RATE_LIMITED', message: 'This app was checked just now.' } } : { ok: false, error: { code: 'TASK_ALREADY_RUNNING', message: 'x' } })
    await render([app(1), app(2)])
    await press()
    expect(row(1).textContent).toContain('Not started. This app was checked just now.')
    expect(row(2).textContent).not.toContain('Not started')
  })
})
