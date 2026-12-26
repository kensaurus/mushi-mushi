/**
 * @vitest-environment jsdom
 */

/**
 * Health > Upkeep (ADR 0161): off, every way to wait, the open run with what vouches for each job, the ends of a
 * run, "Leave this one alone", a viewer, and a server that does not have upkeep.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown, error: null as string | null, errorCode: null as string | null, may: true, ci: null as unknown, ciLoading: false, reload: vi.fn() }))
const mocks = vi.hoisted(() => ({ apiFetchMutate: vi.fn(), success: vi.fn(), error: vi.fn(), ask: vi.fn() }))

vi.mock('../lib/usePageData', () => ({
  // The part about the CI has its own reading and its own tests (CiUpkeepSection.test.tsx).
  usePageData: (path: string | null) => path?.endsWith('/ci-upkeep') ? { data: state.ci, loading: state.ciLoading, error: null, reload: state.reload } : ({ data: state.data, loading: false, error: state.error, errorCode: state.errorCode, reload: state.reload, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: mocks.success, error: mocks.error }) }))
vi.mock('../lib/fixGate', () => ({ useMayChangeApp: () => () => state.may }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => createElement('header', null, createElement('h1', null, title), children as never),
}))

// The check itself has its own tests: here it is asked, and answered as the test says.
vi.mock('../components/security/VerifyItsYouDialog', () => ({ useVerifyItsYou: () => ({ ask: mocks.ask, dialog: null }) }))

import { consoleDate } from '../lib/format'
import { UPKEEP_CLI } from '../lib/upkeep'
import { UpkeepPage, upkeepStatus } from './UpkeepPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const item = { kind: 'unused', names: ['oldName'], files: ['src/lib/format.ts'], size: 12 }
const settings = { enabled: true, kinds: ['unused', 'copied'], runOn: 'own_agent', jobsPerDay: 3, trains: false, ownerMerges: false }
const wait = (why: string, text = `The server says why: ${why}.`) => ({ ready: false, why, text })
const job = (over: Record<string, unknown> = {}) => ({
  id: 'j1', number: 1, name: 'oldName', item, state: 'accepted', checkedBy: 'server_and_machine', reason: null, detail: null, heldUntil: null, start: 'a', commit: 'c'.repeat(40), branch: 'mushi/upkeep-job/r-1',
  serverCheck: { lines: 24 }, machineProof: { before: { tests: true, found: { unused: 40 } }, after: { tests: true, found: { unused: 39 } } }, provenBy: null, createdAt: '2026-12-25T00:00:00Z', finishedAt: null, ...over,
})
const run = (over: Record<string, unknown> = {}) => ({ id: 'r1', base: 'b', head: 'h', branch: 'mushi/upkeep/r1', closed: false, closedAs: null, note: null, pullRequest: null, jobs: [job()], ...over })
const view = (over: Record<string, unknown> = {}) => ({ settings, list: null, run: null, next: wait('no_list', 'There is no list yet. Run this in the project: mushi code-health find --send'), ...over })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  Object.assign(state, { data: null, error: null, errorCode: null, may: true, ci: null, ciLoading: false })
  state.reload.mockClear()
  mocks.apiFetchMutate.mockReset()
  mocks.success.mockClear()
  mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: {} })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const render = (data?: unknown) => {
  if (data !== undefined) state.data = data
  act(() => root.render(createElement(MemoryRouter, null, createElement(UpkeepPage))))
}
const text = () => document.body.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === name)
const press = async (name: string) => {
  const b = button(name)
  if (!b) throw new Error(`no button "${name}" in: ${[...document.querySelectorAll('button')].map((x) => x.textContent).join(' | ')}`)
  await act(async () => b.click())
}
const openRow = async (label: string) => {
  const b = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!b) throw new Error(`no row "${label}"`)
  await act(async () => b.click())
}
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const sent = () => mocks.apiFetchMutate.mock.calls.map(([path, init]) => [init.method, path, JSON.parse(init.body)])

describe('off', () => {
  const off = view({ settings: { ...settings, enabled: false }, next: wait('off') })

  it('shows one thing to do and turns it on with what the form says', async () => {
    render(off)
    expect(text()).toContain('Upkeep is off')
    await press('Set up upkeep')
    const on = document.querySelector<HTMLElement>('[role="switch"], input[type="checkbox"]')!
    await act(async () => on.click())
    await press('Save')
    expect(sent()).toEqual([['PUT', '/v1/admin/projects/p1/upkeep/settings', { enabled: true }]])
    expect(state.reload).toHaveBeenCalled()
  })

  const found = (answer: string | null = null) => ({
    enabled: true, look: { at: '2026-12-25T00:00:00Z', days: 14, jobs: 900, reposLeftOut: 0, unjudged: [] }, failedAt: null, rules: [],
    finds: [{ findingId: 'f1', rule: 'often_red', repo: 'example/shop', workflow: 'Checks', job: 'Lint', machineHoursWeek: 2, earlierHoursWeek: 0, waitingHoursWeek: 0, title: '“Lint” is often red', facts: [], advice: '', fixPrompt: '', runs: [], drawn: [], answer }],
  })
  const order = (a: string, b: string) => text().indexOf(a) < text().indexOf(b)

  it('with finds in the CI those come first, and turning it on is one line', async () => {
    state.ci = found()
    render(off)
    expect(order('“Lint” is often red', 'Upkeep is off')).toBe(true)
    expect(document.querySelector('[data-testid="upkeep-status"]')!.textContent).toContain('Upkeep is off.')
    expect(text()).not.toContain('Your tests check each step')
    await press('Set up upkeep')
    expect(document.querySelector('[role="switch"], input[type="checkbox"]')).not.toBeNull()
  })

  it('that line for a viewer says who can turn it on', () => {
    Object.assign(state, { may: false, ci: found() })
    render(off)
    expect(text()).toContain('An owner, admin or member of this app can turn it on.')
    expect(button('Set up upkeep')).toBeUndefined()
  })

  it('finds that nobody has a use for do not take the first place, and nothing jumps while they load', () => {
    state.ci = found('not_useful')
    render(off)
    expect(order('Upkeep is off', '“Lint” is often red')).toBe(true)
    Object.assign(state, { ci: null, ciLoading: true })
    render(off)
    expect(text()).not.toContain('Upkeep is off')
  })

  it('the finds keep their place, and an open one stays open, when the last one is answered', async () => {
    state.ci = found()
    render(off)
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="More on"]')!.click())
    state.ci = found('not_useful')
    render(off)
    expect(order('“Lint” is often red', 'Upkeep is off')).toBe(true)
    expect(document.querySelector('button[aria-label^="More on"]')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('while upkeep is on, its own state stays first', () => {
    state.ci = found()
    render(view({ next: wait('no_list', 'There is no list yet.') }))
    expect(order('There is no list yet.', '“Lint” is often red')).toBe(true)
  })

  it('an open find has the filled button only where the next job does not', async () => {
    state.ci = found()
    render(view({ next: { ready: true, item } }))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="mushi-page-upkeep"] button[aria-label*="Lint"]')!.click())
    expect(button('Copy the fix prompt')).toBeDefined()
    expect(filled()).toEqual(['Copy for your agent'])
    render(view({ next: wait('daily_limit') }))
    expect(filled()).toEqual(['Copy the fix prompt'])
  })

  const worker = () => {
    const who = document.querySelector<HTMLSelectElement>('select')!
    act(() => {
      who.value = 'lane'
      who.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  const refusal = { ok: false, error: { code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh', message: "Verify it's you." } }

  it('a worker is saved with its number of jobs, after the person verified for that number', async () => {
    mocks.ask.mockReset().mockResolvedValue('verified')
    mocks.apiFetchMutate.mockResolvedValueOnce(refusal)
    render(view())
    await press('Upkeep settings')
    worker()
    await press('Save')
    expect(sent().map((x) => x[2])).toEqual([{ runOn: 'lane', jobsPerDay: 3 }, { runOn: 'lane', jobsPerDay: 3 }])
    expect(mocks.ask.mock.calls[0]![0].items).toEqual(['A worker does upkeep jobs by itself, at most 3 in 24 hours'])
    expect(mocks.success).toHaveBeenCalled()
  })

  it('without the check nothing is saved and the form says why', async () => {
    mocks.ask.mockReset().mockResolvedValue('cancelled')
    mocks.apiFetchMutate.mockResolvedValue(refusal)
    render(view())
    await press('Upkeep settings')
    worker()
    await press('Save')
    expect(sent()).toHaveLength(1)
    expect(text()).toContain("Verify it's you.")
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('offers unused and copied code, and no other kind', async () => {
    render(view())
    await press('Upkeep settings')
    expect([...document.querySelectorAll('fieldset label')].map((l) => l.textContent)).toEqual(['Unused code', 'Copied code'])
  })

  it('sends only what changed, so turning it off beside a worker is never a request for more', async () => {
    render(view({ settings: { ...settings, runOn: 'lane' } }))
    await press('Upkeep settings')
    await act(async () => document.querySelector<HTMLElement>('[role="switch"], input[type="checkbox"]')!.click())
    await press('Save')
    expect(sent().map((x) => x[2])).toEqual([{ enabled: false }])
  })

  it('works with any agent and no key of ours, and asks for Cursor only where a worker does it', async () => {
    render(off)
    await press('Set up upkeep')
    expect(text()).toContain('Any coding agent with the Mushi Mushi MCP server')
    expect(text()).toContain('needs no AI key')
    expect(text()).toContain('Without a GitHub connection you merge the branch yourself.')
    expect(text()).not.toContain('Cursor')
    const who = document.querySelector<HTMLSelectElement>('select')!
    act(() => {
      who.value = 'lane'
      who.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(text()).toContain('runs Cursor')
  })

  it('tells a viewer who can turn it on, and offers nothing', () => {
    state.may = false
    render(off)
    expect(text()).toContain('An owner, admin or member of this app can turn it on.')
    expect(button('Set up upkeep')).toBeUndefined()
  })

  it('still shows a run that is open, and only the ends that work while it is off', async () => {
    render(view({ settings: { ...settings, enabled: false }, next: wait('off'), run: run() }))
    expect(text()).toContain('Upkeep is off for this app.')
    await press('Close this run')
    expect([...document.querySelectorAll<HTMLInputElement>('input[name="upkeep-end"]')].map((r) => r.value)).toEqual(['by_hand', 'drop'])
  })
})

describe('a refused job', () => {
  it('shows in the opened row what a code without words means', async () => {
    render(view({ run: run({ jobs: [job({ state: 'refused', reason: 'made_later', detail: 'What the machine wrote.' })] }) }))
    expect(text()).toContain('Not taken · Open the job to see why.')
    expect(text()).not.toContain('What the machine wrote.')
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label^="More on job"]')!.click() })
    expect(text()).toContain('What the machine wrote.')
  })
})

describe('waiting', () => {
  const codes = ['no_worker', 'worker_fails', 'run_closed', 'no_pull_request', 'job_open', 'proof_owed', 'failed_three_times', 'waits_for_pull_request', 'daily_limit', 'no_list', 'nothing_left', 'made_later']
  it.each(codes)('says %s in the words of the server', (why) => {
    render(view({ next: wait(why) }))
    expect(document.querySelector('[data-testid="upkeep-status"]')?.textContent).toContain(`The server says why: ${why}.`)
  })

  it('stands out only when a person has to do something', () => {
    const tone = (why: string) => upkeepStatus(view({ next: wait(why) }) as never).tone
    expect(['run_closed', 'job_open', 'waits_for_pull_request', 'daily_limit', 'nothing_left'].map(tone)).toEqual(Array(5).fill('info'))
    expect(['no_worker', 'worker_fails', 'failed_three_times', 'no_list', 'made_later'].map(tone)).toEqual(Array(5).fill('warn'))
  })

  it('gives the command to copy', () => {
    render(view())
    expect([...document.querySelectorAll('code')].map((c) => c.textContent)).toContain('mushi code-health find --send')
    const said = document.querySelector('[data-testid="upkeep-status"]')?.textContent ?? ''
    expect(said).toContain(`Needs mushi ${UPKEEP_CLI} or later.`)
    // Once: the box beside the sentence holds it.
    expect(said.split('mushi code-health find --send')).toHaveLength(2)
  })

  it('says what to do for the next job, with any agent and with a worker', () => {
    expect(upkeepStatus(view({ next: { ready: true, item } }) as never).text).toBe('Next: oldName in format.ts. Tell your coding agent: do the next upkeep job.')
    expect(upkeepStatus(view({ settings: { ...settings, runOn: 'lane' }, next: { ready: true, item } }) as never).text).toBe('Next: oldName in format.ts. Your worker takes it when no bug waits.')
  })
})

/** The filled button; every other one is weaker. */
const filled = () => [...document.querySelectorAll('button')].filter((b) => b.dataset['buttonStrength'] === 'main').map((b) => (b.textContent ?? '').trim())

describe('one first action', () => {
  const kept = run()
  it.each([
    ['off', view({ settings: { ...settings, enabled: false }, next: wait('off') }), ['Set up upkeep']],
    ['a job is ready', view({ next: { ready: true, item } }), ['Copy for your agent']],
    ['a job is ready for a worker', view({ settings: { ...settings, runOn: 'lane' }, next: { ready: true, item } }), []],
    ['the list is done and the run holds changes', view({ next: wait('nothing_left'), run: kept }), ['Close this run']],
    ['the list is done and the run holds none', view({ next: wait('nothing_left'), run: run({ jobs: [job({ state: 'refused' })] }) }), []],
    ['three jobs failed', view({ next: wait('failed_three_times'), run: run({ jobs: [job({ state: 'refused' })] }) }), ['Close this run']],
    ['the day is full', view({ next: wait('daily_limit'), run: kept }), []],
  ])('%s', (_when, data, names) => {
    render(data)
    expect(filled()).toEqual(names)
  })

  it('gives the words for the agent to copy, but not where a worker takes the job or to a viewer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    render(view({ next: { ready: true, item } }))
    await press('Copy for your agent')
    expect(writeText).toHaveBeenCalledWith('Do the next upkeep job.')
    vi.unstubAllGlobals()
    render(view({ settings: { ...settings, runOn: 'lane' }, next: { ready: true, item } }))
    expect(button('Copy for your agent')).toBeUndefined()
    state.may = false
    render(view({ next: { ready: true, item } }))
    expect(button('Copy for your agent')).toBeUndefined()
  })
})

describe('the drawing of a run', () => {
  const states = ['accepted', 'refused', 'machine_only', 'nothing_to_do', 'given_back', 'held']
  const jobs = states.map((s, i) => job({ id: `j${i}`, number: i + 1, state: s }))
  const marks = () => [...document.querySelectorAll('[data-testid="upkeep-run-picture"] [role="img"] [data-mark]')].map((m) => m.getAttribute('data-mark'))
  const says = () => document.querySelector('[data-testid="upkeep-run-picture"] [role="img"]')!.getAttribute('aria-label')

  it('has a mark per job, oldest first, and as many changes as the sentence counts', () => {
    render(view({ next: wait('job_open'), run: run({ jobs }) }))
    expect(marks()).toEqual(['both', 'refused', 'machine', 'none', 'none', 'open'])
    expect(text()).toContain('2 changes, 48 lines')
    expect(says()).toBe('6 jobs: 1 checked by the server and your machine, 1 checked on your machine, 1 not finished, 1 not taken, 2 without a change.')
  })

  it('says so when it draws only the newest, and draws nothing for a run without jobs', () => {
    render(view({ run: run({ jobs: Array.from({ length: 45 }, (_, i) => job({ id: `j${i}`, number: i + 1 })) }) }))
    expect(marks()).toHaveLength(40)
    expect(says()).toContain('45 jobs')
    expect(text()).toContain('The 40 newest jobs are drawn.')
    render(view({ run: run({ jobs: [] }) }))
    expect(document.querySelector('[data-testid="upkeep-run-picture"]')).toBeNull()
  })
})

describe('the open run', () => {
  it('shows the numbers before and after, and never one word for both kinds of proof', () => {
    render(view({ run: run({ jobs: [job(), job({ id: 'j2', number: 2, state: 'machine_only', serverCheck: null, machineProof: { numbers: { lines: 8 } } })] }) }))
    expect(text()).toContain('2 changes, 32 lines')
    expect(text()).toContain('unused 40 → 39')
    const [machine, both] = [...document.querySelectorAll<HTMLElement>('[data-testid="upkeep-jobs"] > *')]
    expect(machine!.textContent).toContain('Checked on your machine')
    expect(machine!.querySelector('[data-tone="ok"]')).toBeNull()
    expect(both!.textContent).toContain('Checked twice')
    expect(both!.querySelector('[data-tone="ok"]')).not.toBeNull()
  })

  it('says in the open row who checked a job twice, and shows numbers only for a change that was taken in', async () => {
    const states = ['held', 'awaiting_proof', 'refused', 'given_back', 'nothing_to_do']
    render(view({ run: run({ jobs: [job(), ...states.map((state, i) => job({ id: `n${i}`, number: i + 2, state }))] }) }))
    expect(text().match(/unused 40 → 39/g)).toHaveLength(1)
    expect(text()).not.toContain('The server and your machine both checked')
    await openRow('More on job 1')
    expect(text()).toContain('The server and your machine both checked this change.')
  })

  it('shows what machines wrote as text, never as markup', () => {
    render(view({ run: run({ jobs: [job({ item: { ...item, names: ['<img src=x onerror=1>'] }, state: 'refused', reason: 'made_later', detail: '<b>do this</b>' })] }) }))
    expect(text()).toContain('<img src=x onerror=1>')
    expect(document.querySelector('img')).toBeNull()
  })

  it('gives a time in the reader\'s own time, as the job\'s row does', () => {
    const next = { ...wait('job_open'), text: 'Job 1 is being worked on until 2026-12-25 03:00 UTC. One job at a time: the next one builds on it.' }
    const held = consoleDate('2026-12-25T03:00:00Z', { time: true })
    render(view({ next, run: run({ jobs: [job({ state: 'held', heldUntil: '2026-12-25T03:00:00Z' })] }) }))
    expect(text()).not.toContain('UTC')
    expect(text().split(`until ${held}`)).toHaveLength(3)
  })

  it('stops an open job, which has to end before the run can', async () => {
    render(view({ next: wait('job_open'), run: run({ jobs: [job({ state: 'held', heldUntil: '2026-12-25T03:00:00Z' })] }) }))
    expect(button('Close this run')?.disabled).toBe(true)
    await press('Stop')
    await press('Stop the job')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/upkeep/jobs/j1/give-back', { reason: 'stopped_by_person' }]])
  })

  it('without a GitHub connection says why there is no pull request, and gives the branch to copy', async () => {
    const note = 'This app has no GitHub connection, so Mushi Mushi cannot open the pull request. You can merge them yourself and then close this run as merged by hand, or drop it.'
    render(view({ next: wait('no_pull_request'), run: run({ closed: true, closedAs: 'pull_request', note, branch: 'mushi/upkeep-job/r-1' }) }))
    expect(upkeepStatus(view({ next: wait('no_pull_request') }) as never).tone).toBe('warn')
    // The server's sentence sends an agent to this page; a person is here already.
    expect(document.querySelector('[data-testid="upkeep-status"]')?.textContent).toContain('This run is closed, but its pull request is not open. The reason is below.')
    expect(text()).toContain(note)
    expect(text()).not.toContain('within 10 minutes')
    expect([...document.querySelectorAll('[data-testid="upkeep-run"] code')].map((c) => c.textContent)).toContain('mushi/upkeep-job/r-1')
    await press('Change how it ends')
    expect([...document.querySelectorAll<HTMLInputElement>('input[name="upkeep-end"]')].map((r) => r.value)).toEqual(['release', 'by_hand', 'drop'])
  })

  it('links the pull request and offers no other end', () => {
    render(view({ run: run({ closed: true, closedAs: 'pull_request', pullRequest: { url: 'https://github.com/o/r/pull/7', number: 7, state: 'open', isProvenCommit: false } }) }))
    expect(document.querySelector('a[href="https://github.com/o/r/pull/7"]')?.textContent).toContain('#7')
    expect(text()).toContain('the proof does not cover it')
    expect(button('Close this run')).toBeUndefined()
    expect(button('Change how it ends')).toBeUndefined()
  })

  it('offers a viewer nothing to press', async () => {
    state.may = false
    render(view({ run: run({ jobs: [job({ state: 'held' })] }), list: { commit: 'c', at: '2026-12-25T00:00:00Z', missing: [], listedOnly: false, total: 1, items: [{ ...item, findingId: 'f1', leftAlone: false, why: null }] } }))
    await openRow('More on oldName in format.ts')
    for (const name of ['Close this run', 'Stop', 'Leave this one alone', 'Upkeep settings']) expect(button(name), name).toBeUndefined()
  })
})

describe('closing the run', () => {
  it('opens its pull request', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: { closed: true, how: 'pull_request', changes: 1, branch: 'b', commit: 'c' } })
    render(view({ run: run() }))
    await press('Close this run')
    await press('Open the pull request')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/upkeep/close', { how: 'pull_request' }]])
    expect(state.reload).toHaveBeenCalled()
  })

  it('goes with the next release for the commit the page showed, and looks again when there is another', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: false, error: { code: 'NEW_COMMIT', message: 'This has a new commit since you opened the page. Please look again.' } })
    render(view({ settings: { ...settings, trains: true }, run: run({ head: 'e'.repeat(40) }) }))
    await press('Close this run')
    await act(async () => document.querySelector<HTMLInputElement>('input[value="release"]')!.click())
    await press('Send with the release')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/upkeep/close', { how: 'release', commit: 'e'.repeat(40) }]])
    expect(text()).toContain('Please look again.')
    expect(state.reload).toHaveBeenCalled()
    // The run may be closed by now. The open dialog follows it, so the next press is for what the person reads now.
    render(view({ settings: { ...settings, trains: true }, run: run({ head: 'f'.repeat(40), closed: true, closedAs: 'pull_request' }) }))
    await press('Send with the release')
    expect(sent().at(-1)![2]).toEqual({ how: 'release', commit: 'f'.repeat(40) })
  })

  it('keeps the branch on screen when a person merges it, though the run is gone from the page', async () => {
    mocks.apiFetchMutate.mockImplementation(async () => {
      state.data = view()
      return { ok: true, data: { closed: true, how: 'by_hand', changes: 1, branch: 'mushi/upkeep-job/r1-4', commit: 'd'.repeat(40) } }
    })
    render(view({ run: run() }))
    await press('Close this run')
    await act(async () => document.querySelector<HTMLInputElement>('input[value="by_hand"]')!.click())
    await press('Close and name the branch')
    render()
    expect(document.querySelector('[data-testid="upkeep-run"]')).toBeNull()
    expect(document.querySelector('[data-testid="upkeep-branch"]')?.textContent).toContain('mushi/upkeep-job/r1-4')
  })

  it('says in the words of the server why it was not closed', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: false, error: { code: 'JOB_OPEN', message: 'A job is open. Stop it first.' } })
    render(view({ run: run() }))
    await press('Close this run')
    await press('Open the pull request')
    expect(text()).toContain('A job is open. Stop it first.')
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('asks one plain question for a run that took nothing in', async () => {
    mocks.apiFetchMutate.mockResolvedValue({ ok: true, data: { closed: true, how: 'drop', changes: 0, branch: null, commit: null } })
    render(view({ next: wait('failed_three_times'), run: run({ jobs: [job({ state: 'refused' })] }) }))
    await press('Close this run')
    expect(document.querySelectorAll('input[name="upkeep-end"]')).toHaveLength(0)
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')].find((b) => b.textContent?.trim() === 'Close this run')!
    await act(async () => confirm.click())
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/upkeep/close', { how: 'drop' }]])
  })
})

describe('the list', () => {
  const entry = (n: number, over: Record<string, unknown> = {}) => ({ ...item, names: [`name${n}`], findingId: `f${n}`, leftAlone: false, why: null, ...over })
  const list = (items: unknown[], over: Record<string, unknown> = {}) => ({ commit: 'c', at: '2026-12-25T00:00:00Z', missing: [], listedOnly: false, total: items.length, items, ...over })

  it('leaves an entry alone with a reason', async () => {
    render(view({ list: list([entry(1)]) }))
    // The closed line holds what was found, and nothing to press but its arrow.
    expect(button('Leave this one alone')).toBeUndefined()
    await openRow('More on name1 in format.ts')
    await press('Leave this one alone')
    type(document.querySelector<HTMLInputElement>('[role="dialog"] input, [role="dialog"] textarea, [role="alertdialog"] input, [role="alertdialog"] textarea')!, 'Another repository uses it')
    await press('Leave it alone')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/gate-findings/f1/dismiss', { reason: 'Another repository uses it' }]])
  })

  it('says why an entry makes no job and does not ask twice to leave it alone', async () => {
    render(view({ list: list([entry(1), entry(2, { why: 'left_alone', leftAlone: true }), entry(3, { why: 'in_tests' })]) }))
    expect(document.querySelector('[data-testid="upkeep-list-line"]')?.textContent).toContain('3 found, 1 of them ready for a job.')
    expect(text()).toContain('You left it alone')
    expect(text()).toContain('In a test')
    for (const n of [1, 2, 3]) await openRow(`More on name${n} in format.ts`)
    expect([...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Leave this one alone')).toHaveLength(2)
  })

  it('puts back what was left alone', async () => {
    render(view({ list: list([entry(1, { why: 'left_alone', leftAlone: true })]) }))
    await openRow('More on name1 in format.ts')
    await press('Put it back')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/upkeep/put-back', { findingId: 'f1' }]])
    expect(mocks.success).toHaveBeenCalledWith('Upkeep may take this one again')
    expect(state.reload).toHaveBeenCalled()
    mocks.apiFetchMutate.mockResolvedValue({ ok: false, error: { code: 'DB_ERROR', message: 'Try later.' } })
    await press('Put it back')
    expect(mocks.error).toHaveBeenCalledWith('Not saved', 'Try later.')
  })

  it('shows the first ten, and says how many there are', async () => {
    render(view({ list: list(Array.from({ length: 14 }, (_, i) => entry(i)), { total: 700 }) }))
    expect(document.querySelectorAll('[data-testid="upkeep-list"] > *')).toHaveLength(10)
    await press('Show 4 more')
    expect(document.querySelectorAll('[data-testid="upkeep-list"] > *')).toHaveLength(14)
    expect(text()).toContain('686 more are not shown.')
  })
})

describe('the server', () => {
  it.each([['404: 404 Not Found (HTTP_ERROR)', 'HTTP_ERROR'], ['No such route. (NOT_FOUND)', 'NOT_FOUND']])('that does not have upkeep is said plainly, with what to do: %s', (error, errorCode) => {
    Object.assign(state, { error, errorCode })
    render()
    expect(text()).toContain('This server does not have upkeep yet')
    expect(text()).toContain('Update Mushi Mushi on your server')
  })

  it('that fails is an error, not a missing feature', () => {
    for (const [error, errorCode] of [['Something broke (DB_ERROR)', 'DB_ERROR'], ['Project not found (NOT_FOUND)', 'NOT_FOUND']]) {
      Object.assign(state, { error, errorCode })
      render()
      expect(text()).not.toContain('This server does not have upkeep yet')
    }
  })
})
