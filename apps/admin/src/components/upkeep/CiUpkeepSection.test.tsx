/**
 * @vitest-environment jsdom
 */

/** What upkeep finds in the CI by itself (ADR 0162): off, waiting, the list, the answers, a rule that went off, and what could not be read. */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ error: null as string | null, reload: vi.fn() }))
const mocks = vi.hoisted(() => ({ send: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.send }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: mocks.success, error: mocks.error }) }))

import { findNumber, findTitle, moreNumbers, type CiFindEntry, type CiUpkeepView } from '../../lib/ciUpkeep'
import { CiUpkeepSection } from './CiUpkeepSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const find = (n: number, over: Partial<CiFindEntry> = {}): CiFindEntry => ({
  findingId: `f${n}`, rule: 'often_red', repo: 'example/shop', workflow: 'Checks', job: `Job ${n}`, machineHoursWeek: 2.34, earlierHoursWeek: 0.5, waitingHoursWeek: 0.01,
  title: `Job ${n} is often red`, facts: ['14 of 20 runs were red.'], advice: 'Repair it, or remove it.', fixPrompt: `Repair job ${n}`, runs: [71, 70].map((id, i) => ({ id, attempt: i + 1, url: `https://github.com/example/shop/actions/runs/${id}/attempts/${i + 1}` })), drawn: [...'rrgrrrgrgrrrgrrrgrrg'].map((c) => ({ is: c === 'r' ? 'red' as const : 'green' as const })), answer: null, ...over,
})
const rules = (over: Record<string, unknown> = {}) => (['tiny_job', 'repeated_on_main', 'often_red', 'time_limit'] as const).map((rule) => ({ rule, answers: 0, notUseful: 0, off: false, ...(rule === 'often_red' ? over : {}) }))
const view = (over: Partial<CiUpkeepView> = {}): CiUpkeepView => ({ enabled: true, look: { at: '2027-02-14T08:00:00Z', days: 14, jobs: 900, reposLeftOut: 0, unjudged: [] }, failedAt: null, finds: [find(1)], rules: rules(), ...over })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.clearAllMocks()
  state.error = null
  mocks.send.mockResolvedValue({ ok: true, data: {} })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = (data: CiUpkeepView | null, mayChange = true, filled = true) => {
  act(() => root.render(createElement(MemoryRouter, null, createElement(CiUpkeepSection, { projectId: 'p1', mayChange, filled, ci: { data, ...state } }))))
}
const text = () => host.textContent ?? ''
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === name || b.getAttribute('aria-label') === name)
const press = async (name: string) => {
  const b = button(name)
  if (!b) throw new Error(`no button "${name}" in: ${text()}`)
  await act(async () => b.click())
}
const sent = () => mocks.send.mock.calls.map(([path, init]) => [init.method, path, JSON.parse(init.body)])

describe('the switch', () => {
  it('off: says what it would do, and one press turns it on', async () => {
    render(view({ enabled: false, look: null, finds: [] }))
    expect(text()).toContain('It only reads.')
    for (const what of ['Checks that run twice', 'Checks that are often red', 'Jobs stopped at their time limit', 'Very short jobs']) expect(text()).toContain(what)
    await press('Look every day')
    expect(sent()).toEqual([['PUT', '/v1/admin/projects/p1/ci-upkeep/settings', { enabled: true }]])
    expect(state.reload).toHaveBeenCalled()
  })
  it('on, before the first look', () => {
    render(view({ look: null, finds: [] }))
    expect(text()).toContain('The first daily look comes within the hour.')
    render(view({ look: null, finds: [], queue: { ahead: 2 } }))
    expect(text()).toContain('The first daily look comes within about 30 minutes.')
    render(view({ look: null, finds: [], queue: { ahead: 40 } }))
    expect(text()).toContain('comes in about 7 hours')
  })
  it('without a single job it says where jobs come from', () => {
    render(view({ look: { at: '2027-02-14T08:00:00Z', days: 0, jobs: 0, reposLeftOut: 0, unjudged: [] }, finds: [] }))
    expect(text()).toContain('through the GitHub connection')
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/integrations/config?project=p1#platform-card-github')
    expect(text()).not.toContain('Nothing found')
  })
  it('jobs that did not count: it says how many and why, and not that there were none', () => {
    render(view({ look: { at: '2027-02-14T08:00:00Z', days: 0, jobs: 0, jobsLeftOut: 12, reposLeftOut: 0, unjudged: [] }, finds: [] }))
    expect(text()).toContain('There was no job that counts yet.')
    expect(text()).toContain('12 jobs did not count. Only runs of branches in the repository itself do')
    expect(text()).not.toContain('There were no GitHub Actions jobs')
    expect(text()).not.toContain('real hours')
    render(view({ look: { at: '2027-02-14T08:00:00Z', days: 14, jobs: 640, jobsLeftOut: 12, reposLeftOut: 0, unjudged: [] } }))
    expect(text()).toContain('it is not known where they came from. So the real hours can be higher.')
  })
  it('not every run is checked yet: it says so with the numbers, also when nothing was found', () => {
    const look = { at: '2027-02-14T08:00:00Z', days: 14, jobs: 640, reposLeftOut: 0, unjudged: [], runs: { checked: 900, of: 1687 } }
    render(view({ look, finds: [] }))
    expect(text()).toContain('Checked 900 of 1,687 runs so far. The rest follows with the next look.')
    render(view({ look: { ...look, jobs: 0 }, finds: [] }))
    expect(text()).toContain('Checked 900 of 1,687 runs so far.')
    // Nothing follows when nobody looks any more.
    render(view({ look, finds: [], enabled: false }))
    expect(text()).toContain('Checked 900 of 1,687 runs so far.')
    expect(text()).not.toContain('The rest follows')
  })
  it('more jobs than it can read: it does not say that nothing was found', () => {
    render(view({ look: { at: '2027-02-14T08:00:00Z', days: 14, jobs: 52000, reposLeftOut: 0, unjudged: [], tooManyJobs: true }, finds: [] }))
    expect(text()).toContain('52,000 jobs in two weeks')
    expect(text()).not.toContain('Nothing found')
  })
  it('switched off again, the last list stays', async () => {
    render(view({ enabled: false }))
    expect(text()).toContain('The daily look is off.')
    expect(text()).toContain('Job 1 is often red')
    expect(button('Look every day')).toBeTruthy()
  })
  it('a viewer sees the list and no buttons that change something', async () => {
    render(view({ connected: true }), false)
    await press('More on Job 1 is often red')
    for (const b of ['Check now', 'Stop looking every day', 'Useful', 'Not useful']) expect(button(b), b).toBeUndefined()
  })
  it('a server without it shows nothing, another error says so', () => {
    state.error = 'No such route. (NOT_FOUND)'
    render(null)
    expect(host.innerHTML).toBe('')
    state.error = 'The database did not answer. (DB_ERROR)'
    render(null)
    expect(text()).toContain('could not be loaded')
  })
})

describe('Check now', () => {
  const LOOK = '/v1/admin/projects/p1/ci-upkeep/look'
  const STARTED = '2027-02-15T09:00:00.000Z'
  const ready = (over: Partial<CiUpkeepView> = {}) => view({ connected: true, running: null, restUntil: null, queue: null, ...over })
  const state_ = () => host.querySelector('[data-testid="ci-look-state"]')!.textContent
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-02-15T09:00:23Z') })
    mocks.send.mockResolvedValue({ ok: true, data: { running: { startedAt: STARTED } } })
  })
  afterEach(() => void vi.useRealTimers())

  it('starts one look, shows at once that it runs, and asks again until it has ended', async () => {
    render(ready({ enabled: false, look: null, finds: [] }))
    expect(button('Check now')!.dataset.buttonStrength).toBe('main')
    await press('Check now')
    expect(sent()).toEqual([['POST', LOOK, {}]])
    // Before any new reading of the page.
    expect(state_()).toContain('Looking at your checks now 0:23.')
    expect(button('Checking')!.disabled).toBe(true)
    state.reload.mockClear()
    await act(async () => void vi.advanceTimersByTime(9_000))
    expect(state_()).toContain('0:32')
    expect(state.reload).toHaveBeenCalledTimes(2)
    // The database spells the same moment in another way.
    render(ready({ enabled: false, look: { at: '2027-02-15T09:00:30+00:00', days: 14, jobs: 900, reposLeftOut: 0, unjudged: [] }, finds: [] }))
    expect(state_()).not.toContain('Looking')
    // The press has an answer of its own, not only a newer list.
    expect(host.querySelector('[data-testid="ci-look-result"]')!.textContent).toContain('Checked just now. Nothing wastes time here.')
    expect(text()).toContain('Nothing found in 900 jobs')
    state.reload.mockClear()
    await act(async () => void vi.advanceTimersByTime(20_000))
    expect(state.reload).not.toHaveBeenCalled()
  })
  it('one that runs is still shown after a reload, over the older list', () => {
    render(ready({ running: { startedAt: STARTED } }))
    expect(state_()).toContain('Looking at your checks now 0:23.')
    expect(text()).toContain('Job 1 is often red')
    expect(host.querySelector('[data-testid="ci-look-result"]')).toBeNull()
    expect(button('Check now')).toBeUndefined()
  })
  it.each([['github', 'GitHub did not answer'], ['never_ended', 'It stopped before it was done.'], ['mushi', 'could not read or save everything']] as const)('failed (%s): the reason, and it can be started again', async (failedWhy, words) => {
    render(ready({ enabled: false, look: null, finds: [], failedAt: '2027-02-15T09:00:00+00:00', failedWhy }))
    expect(state_()).toContain(words)
    expect(state_()).not.toContain('within the hour')
    await press('Check now')
    expect(sent()).toHaveLength(1)
    // The same failure as before must not read as the end of the new look.
    mocks.send.mockResolvedValue({ ok: true, data: { running: { startedAt: STARTED } } })
  })
  it('just checked: says from when it can be pressed again', async () => {
    render(ready({ restUntil: '2027-02-15T09:01:00Z' }))
    expect(button('Check now')!.disabled).toBe(true)
    expect(state_()).toMatch(/You can check again from \d\d:\d\d\./)
    await act(async () => void vi.advanceTimersByTime(38_000))
    expect(button('Check now')!.disabled).toBe(false)
  })
  it('what the server refuses stands in its words, and a look of somebody else is no error', async () => {
    mocks.send.mockResolvedValue({ ok: false, error: { code: 'RATE_LIMITED', message: 'This app was checked just now.' } })
    render(ready())
    await press('Check now')
    expect(state_()).toContain('Not started. This app was checked just now.')
    mocks.send.mockResolvedValue({ ok: false, error: { code: 'TASK_ALREADY_RUNNING', message: 'x' } })
    await press('Check now')
    expect(state_()).not.toContain('Not started')
    expect(state.reload).toHaveBeenCalled()
  })
  it('no repository: where to connect one, and no button that can only be refused', () => {
    render(ready({ connected: false, look: null, finds: [] }))
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/integrations/config?project=p1#platform-card-github')
    expect(button('Check now')).toBeUndefined()
  })
  it('switching the daily look on also starts one, unless one runs or has just ended', async () => {
    render(ready({ enabled: false, look: null, finds: [] }))
    await press('Look every day')
    expect(sent()).toEqual([['PUT', '/v1/admin/projects/p1/ci-upkeep/settings', { enabled: true }], ['POST', LOOK, {}]])
    expect(mocks.error).not.toHaveBeenCalled()
    mocks.send.mockClear()
    render(ready({ enabled: false, restUntil: '2027-02-15T09:02:00Z', look: { at: STARTED, days: 14, jobs: 900, reposLeftOut: 0, unjudged: [] } }))
    await press('Look every day')
    expect(sent()).toHaveLength(1)
  })
})

describe('the list', () => {
  it('shows the hours, and in the open row the facts and the advice', async () => {
    render(view())
    expect(text()).toContain('1 found in 900 jobs from 14 days')
    // One number in the row, the others in the open one.
    expect(host.querySelector('[data-list-row-sub]')!.textContent).toBe('About 2.3 machine hours a week')
    await press('More on Job 1 is often red')
    expect(text()).toContain('14 of 20 runs were red. It also makes your runs end later: about 0.5 hours a week, all runs together.')
    expect(text()).not.toContain('waited')
    expect(text()).toContain('Repair it, or remove it.')
    expect(text()).toContain('Workflow: Checks')
    expect(text()).not.toContain('example/shop')
  })
  it('has the runs and a fix prompt to copy, for a viewer too', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    render(view(), false)
    await press('More on Job 1 is often red')
    expect([...host.querySelectorAll('a')].map((a) => [a.textContent, a.href])).toEqual([['71', 'https://github.com/example/shop/actions/runs/71/attempts/1'], ['70 (attempt 2)', 'https://github.com/example/shop/actions/runs/70/attempts/2']])
    // The one filled button of the open row; the answers are quiet beside it.
    render(view())
    expect(['Copy the fix prompt', 'Useful', 'Not useful'].map((b) => button(b)!.dataset.buttonStrength)).toEqual(['main', 'third', 'third'])
    // Not where the page has a filled button of its own.
    render(view(), true, false)
    expect(button('Copy the fix prompt')!.dataset.buttonStrength).toBe('second')
    render(view(), false)
    await press('Copy the fix prompt')
    expect(writeText).toHaveBeenCalledWith('Repair job 1')
    expect(button('Copied')).toBeTruthy()
  })
  it('with several rows open, only the one opened last has the filled button', async () => {
    render(view({ finds: [find(1), find(2), find(3, { answer: 'not_useful' })] }))
    const strengths = () => [...host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Copy the fix prompt').map((b) => b.dataset.buttonStrength)
    await press('More on Job 2 is often red')
    expect(strengths()).toEqual(['main'])
    await press('More on Job 1 is often red')
    expect(strengths()).toEqual(['main', 'second'])
    await press('More on Job 1 is often red')
    expect(strengths()).toEqual(['main'])
    // Nobody is pushed to a find that was called not useful.
    await press('More on Job 3 is often red')
    expect(strengths()).toEqual(['second', 'second'])
  })
  it('sends the answer', async () => {
    render(view())
    await press('More on Job 1 is often red')
    await press('Not useful')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/ci-upkeep/answers', { findingId: 'f1', answer: 'not_useful' }]])
    expect(mocks.success).toHaveBeenCalledWith('Thank you')
  })
  it('says when the answer switched the rule off', async () => {
    mocks.send.mockResolvedValue({ ok: true, data: { rule: { rule: 'often_red', answers: 20, notUseful: 3, off: true } } })
    render(view())
    await press('More on Job 1 is often red')
    await press('Not useful')
    expect(mocks.success.mock.calls[0]![1]).toContain('Checks that are often red')
  })
  it('shows ten, then all', async () => {
    render(view({ finds: Array.from({ length: 13 }, (_, i) => find(i + 1)) }))
    expect(host.querySelectorAll('[data-list-row]')).toHaveLength(10)
    await press('Show 3 more')
    expect(host.querySelectorAll('[data-list-row]')).toHaveLength(13)
  })
  it('names the repository when there are several', async () => {
    render(view({ finds: [find(1), find(2, { repo: 'example/api' })] }))
    await press('More on Job 2 is often red')
    expect(text()).toContain('Workflow: Checks, in example/api')
  })
})

describe('what is missing', () => {
  it('a rule that went off says why and can be switched on again', async () => {
    render(view({ finds: [], rules: rules({ answers: 20, notUseful: 3, off: true }) }))
    expect(text()).toContain('“Checks that are often red” switched itself off: 3 of 20 answers')
    await press('Switch it on again')
    expect(sent()).toEqual([['POST', '/v1/admin/projects/p1/ci-upkeep/rules/often_red/on', {}]])
  })
  it('names what could not be judged, and what a person can do', () => {
    const unjudged = ['a', 'b', 'c', 'd', 'a'].map((job) => ({ rule: 'tiny_job' as const, job, why: 'no_workflow_file' as const }))
    render(view({ look: { at: '2027-02-14T08:00:00Z', days: 3, jobs: 5, reposLeftOut: 2, unjudged: [...unjudged, { rule: 'often_red', job: 'Lint', why: 'required_unknown' }] } }))
    expect(text()).toContain('a, b, c and 1 more')
    expect(text()).toContain('which checks are required: Lint')
    expect(text()).toContain('2 repositories were left out')
    expect(text()).toContain('more may show up later')
  })
  it('a look that failed leaves the list and says when it is tried again', () => {
    render(view({ failedAt: '2027-02-15T08:00:00Z' }))
    expect(text()).toContain('It is also tried again within the hour')
    expect(text()).toContain('Job 1 is often red')
  })
})

describe('the drawing of a find', () => {
  const drawing = () => host.querySelector('[data-testid="ci-find-picture"]')
  const marks = () => [...host.querySelectorAll('[data-run]')].map((m) => m.getAttribute('data-run'))
  const heights = () => [...host.querySelectorAll('rect[data-run]')].map((m) => Number(m.getAttribute('height')))
  const show = (over: Partial<CiFindEntry>) => render(view({ finds: [find(1, over)] }))

  it('often red: a line for each run, the red ones higher, and the counts in words', async () => {
    show({})
    expect(drawing()!.getAttribute('aria-label')).toBe('20 runs: 14 red, 6 green.')
    expect(marks().slice(-3)).toEqual(['red', 'red', 'green'])
    expect(heights().at(-2)).toBeGreaterThan(heights().at(-1)!)
    await press('More on Job 1 is often red')
    expect(text()).toContain('the high ones were red')
  })
  it('the marks are thin with air between, and the first find is drawn higher than the others', () => {
    render(view({ finds: [find(1, { drawn: Array.from({ length: 60 }, () => ({ is: 'red' as const })) }), find(2)] }))
    const [first, second] = [...host.querySelectorAll('[data-testid="ci-find-picture"]')]
    const [a, b] = [...first!.querySelectorAll('rect')]
    expect(Number(a!.getAttribute('width'))).toBeLessThanOrEqual(3)
    expect(Number(b!.getAttribute('x')) - Number(a!.getAttribute('x')) - Number(a!.getAttribute('width'))).toBeGreaterThanOrEqual(2)
    const tall = (svg: Element) => Number(svg.getAttribute('viewBox')!.split(' ')[3])
    expect(tall(first!)).toBeGreaterThan(tall(second!))
  })
  it('twice: three heights, for new files, files that were green before, and red on those', () => {
    show({ rule: 'repeated_on_main', drawn: [{ is: 'first' }, { is: 'again' }, { is: 'red' }] })
    expect(drawing()!.getAttribute('aria-label')).toBe('3 runs after the merge: 2 on files that were green before, 1 of them red.')
    expect(heights()).toEqual([...heights()].sort((a, b) => a - b))
    expect(new Set(heights()).size).toBe(3)
    // Nothing is broken in a run that was green again: an outline. Only a red run is a filled strong mark.
    expect([...host.querySelectorAll('rect[data-run]')].map((m) => m.getAttribute('fill'))).toEqual(['currentColor', 'none', 'currentColor'])
  })
  it('time limit: the longest run is the highest, the stopped ones are triangles, and the line is the limit', () => {
    show({ rule: 'time_limit', limitMinutes: 20, drawn: [{ is: 'green', seconds: 300 }, { is: 'green', seconds: 900 }, { is: 'limit', seconds: 1200 }, { is: 'green', seconds: 1500 }] })
    expect(drawing()!.getAttribute('aria-label')).toBe('3 green runs, and 1 stopped after about 20 min.')
    const at = [...host.querySelectorAll('circle[data-run]')].map((c) => Number(c.getAttribute('cy')))
    const line = Number(host.querySelector('[data-testid="ci-find-picture"] line')!.getAttribute('y1'))
    expect(at[0]!).toBeGreaterThan(at[1]!)
    expect(at[1]!).toBeGreaterThan(line)
    expect(at[2]!).toBeLessThan(line)
    expect(at[2]!).toBeGreaterThan(0)
    expect(host.querySelectorAll('path[data-run="limit"]')).toHaveLength(1)
  })
  it('says when these are not all of its runs', () => {
    const sixty = (is: 'red' | 'green') => Array.from({ length: 60 }, () => ({ is, seconds: 60 }))
    show({ drawn: sixty('red') })
    expect(drawing()!.getAttribute('aria-label')).toBe('The last 60 runs: 60 red, 0 green.')
    show({ rule: 'time_limit', limitMinutes: 20, drawn: sixty('green') })
    expect(drawing()!.getAttribute('aria-label')).toBe('60 green runs, and 0 stopped after about 20 min. Not every green run is drawn.')
  })
  it('very short: the wait beside the work, and work of a second can still be seen', () => {
    show({ rule: 'tiny_job', drawn: [], waitSeconds: 824, runSeconds: 1 })
    expect(drawing()!.getAttribute('aria-label')).toBe('Waits 14 min for a machine on average, then works 1 s.')
    expect(Number(host.querySelector('rect[data-run]')!.getAttribute('width'))).toBeGreaterThan(2)
  })
  it('without the runs there is no drawing, and no words about one', async () => {
    show({ drawn: [] })
    expect(drawing()).toBeNull()
    await press('More on Job 1 is often red')
    expect(text()).not.toContain('In the drawing')
  })
})

it('the number of a row is never empty, and nothing is said twice', () => {
  const f = (machineHoursWeek: number, earlierHoursWeek: number, waitingHoursWeek: number) => ({ machineHoursWeek, earlierHoursWeek, waitingHoursWeek })
  expect(findNumber(f(0.01, 2.1, 5))).toBe('Runs end about 2.1 hours later a week')
  expect(moreNumbers(f(0.01, 2.1, 5))).toEqual(['That your runs end 2.1 hours later is added up over all runs of a week.', 'Its runs waited about 5.0 hours a week for a machine.'])
  expect(findNumber(f(0, 0, 0))).toBe('Less than 0.1 machine hours a week')
  expect(moreNumbers(f(3, 0, 0))).toEqual([])
})

describe('a long job name', () => {
  const job = 'Browser tests on every supported device and orientation (shard 3 of 8)'
  const long = find(1, { job, title: `“${job}” is often red and stops nothing` })

  it('is cut in its middle, so what is wrong with the job and which shard it is still stand on the line', () => {
    expect(findTitle(long, 28)).toBe('“Browser tests…(shard 3 of 8)” is often red and stops nothing')
    expect(findTitle(long, 40)).toBe('“Browser tests on…(shard 3 of 8)” is often red and stops nothing')
    expect(findTitle(find(3, { job: 'integration-tests-postgres-node-22', title: '“integration-tests-postgres-node-22” is often red' }), 28)).toBe('“integration-t…stgres-node-22” is often red')
    expect(findTitle(find(2, { job: '$& and $1', title: '“$& and $1” is often red' }), 28)).toBe('“$& and $1” is often red')
  })

  it('stands in full in the open row, and only there when it was cut', async () => {
    render(view({ finds: [long, find(2)] }))
    expect(text()).not.toContain('Job: ')
    await press(`More on ${long.title}`)
    expect(text()).toContain(`Job: ${job}`)
    await press('More on Job 2 is often red')
    expect(text().match(/Job: /g)).toHaveLength(1)
  })
})
