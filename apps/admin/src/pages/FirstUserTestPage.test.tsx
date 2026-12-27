/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/FirstUserTestPage.test.tsx
 * PURPOSE: The First-time user test (fresh-eyes runs, ADR 0053 and its
 *          2026-10-28 amendment):
 *            - the tests are a list beside the one being read; ?run=<id> opens one,
 *              and a phone shows the list first;
 *            - New test starts from the app's own address and a plain goal (an
 *              app with no runs never gets Mushi's landing, goal or
 *              `--mint-account`), and posts one request;
 *            - with no computer that can run it, the page says so in plain words
 *              with one command, and Run now is off;
 *            - test accounts are offered only when the server says they work, and
 *              when they are not, the server's reason shows in plain words;
 *            - a test can play one of the app's personas (ADR 0073): picking one
 *              fills its goal and sends its id, and ?persona=<id> opens the form with it;
 *            - a waiting test can be cancelled; a failed one says why; a viewer can do neither;
 *            - a finished test leads with how it ended and what it found, then each
 *              step with its screenshot, and the step that stopped a visitor.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = vi.hoisted(() => '1000000f-0000-4000-8000-000000000000')
const mocks = vi.hoisted(() => ({ usePageData: vi.fn(), wide: true as boolean | null, canEdit: true, toast: vi.fn(), calls: [] as Array<{ path: string; method: string; body: unknown }>, reply: null as unknown }))
vi.mock('../lib/usePageData', () => ({ usePageData: mocks.usePageData }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, mocks.wide] }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: mocks.canEdit }) }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: mocks.toast }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, children }: { title: string; children?: ReactNode }) => createElement('header', null, createElement('h1', null, title), children) }))
vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { method?: string; body?: string } = {}) => {
    mocks.calls.push({ path, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
    return mocks.reply ?? { ok: true, data: { runId: '20261028-090000-ab12', runner: { state: 'ready', hostname: 'alienware', lastSeenAt: null } } }
  },
}))

import { FirstUserTestPage } from './FirstUserTestPage'
import { DEFAULT_FRESH_EYES_GOAL, PRE_SIGNUP_FRESH_EYES_GOAL, type FreshEyesStep } from '../lib/freshEyes'

const LIST = `/v1/admin/projects/${P}/fresh-eyes`
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RUN = {
  local_run_id: '20261027-210000-ab12',
  status: 'done',
  model: 'grok-4.7-high-fast',
  goal: 'get my first bug explained',
  start_url: 'https://kensaur.us/mushi-mushi/',
  ttfv_seconds: 372,
  steps: 11,
  reached: 2,
  stalled_at: { screen: '/mushi-mushi/admin/onboarding', reason: 'model_gave_up', sessions: 1 },
  findings: [{ fingerprint: 'abcdef0123456789', severity: 'medium', basis: 'measured', summary: 'Setting up needs a terminal at /mushi-mushi/admin/onboarding', sessions: [1, 2] }],
  dry_run: false,
  has_account: true,
  counts: { sessions: 3 },
  started_at: '2026-10-27T21:00:00Z',
  finished_at: '2026-10-27T21:20:00Z',
}

const step = (n: number, over: Partial<FreshEyesStep> = {}): FreshEyesStep => ({
  n,
  action: n === 0 ? 'Open https://kensaur.us/mushi-mushi/' : `Click the button "Next ${n}"`,
  path: '/mushi-mushi/',
  screen: '/mushi-mushi/',
  model_ms: 40_000,
  app_ms: 1500,
  read_ms: n === 0 ? 60_000 : 0,
  outcome: 'ok',
  note: null,
  opinion: null,
  backtrack: false,
  dead_end: false,
  requirements: [],
  signals: [],
  shot: `s1-step0${n}.png`,
  ...over,
})

const DETAIL = {
  run: {
    ...RUN,
    timeline: [
      { index: 1, outcome: 'reached', stall: null, ttfv_seconds: 372, app_seconds: 30, read_seconds: 342, model_seconds: 600, backtracks: 1, steps: [step(0), step(1, { backtrack: true, requirements: ['terminal'] })] },
      {
        index: 2,
        outcome: 'stalled',
        stall: { step: 1, screen: '/mushi-mushi/admin/onboarding', reason: 'model_gave_up', detail: 'Did not know which framework to pick.' },
        ttfv_seconds: null,
        app_seconds: 3,
        read_seconds: 60,
        model_seconds: 80,
        backtracks: 0,
        steps: [step(0, { shot: 's2-step00.png' }), step(1, { shot: 's2-step01.png', opinion: { category: 'too_many_choices', why: 'Nine frameworks' } })],
      },
    ],
  },
  shots: { 's1-step00.png': 'https://storage.test/s1-step00.png', 's1-step01.png': 'https://storage.test/s1-step01.png' },
  reports: [{ id: 'rep-1', title: '/mushi-mushi/admin/onboarding: Setting up needs a terminal', status: 'new', severity: 'medium', created_at: '2026-10-27T21:20:00Z' }],
}

const READY = { state: 'ready', hostname: 'alienware', lastSeenAt: '2026-10-28T08:59:00Z' }
const GLOT = { runs: [], trend: [], defaults: { url: 'https://glot.it/', urlSource: 'site_watch', goal: 'sign up and start using the app', sessions: 3 }, canUseTestAccount: false, runner: READY }

const data = (d: unknown) => ({ data: d, loading: false, error: null, reload: vi.fn() })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.usePageData.mockReset()
  mocks.calls = []
  mocks.reply = null
  mocks.wide = true
  mocks.canEdit = true
  mocks.toast.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

let where = ''
function Where() {
  const at = useLocation()
  where = at.pathname + at.search
  return null
}

function render(list: unknown, detail: Record<string, unknown> = {}, entry = '/first-user-test') {
  // The same answer object on every draw, as the real hook gives.
  const answers = new Map([[LIST, data(list)], ...Object.entries(detail).map(([path, d]) => [path, data(d)] as const)])
  const none = data(null)
  mocks.usePageData.mockImplementation((path: string | null) => (path && answers.get(path)) || none)
  act(() => root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(FirstUserTestPage), createElement(Where))))
}

// The form is a drawer beside the page, so buttons and fields are looked up in the whole document.
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
const field = (label: string) => [...document.querySelectorAll('label')].find((l) => l.textContent?.includes(label))?.querySelector('input') as HTMLInputElement
const form = () => document.querySelector('[data-testid="fresh-eyes-run-now"]')
const openForm = (list: unknown) => {
  render(list)
  act(() => button('New test')!.click())
}
const none = (runner: unknown) => ({ ...GLOT, runner })

describe('Run now', () => {
  it("starts from the app's own address and a plain goal: never Mushi Mushi's landing, goal or --mint-account", () => {
    openForm(GLOT)
    expect(field('Start page').value).toBe('https://glot.it/')
    // Look around stops at the sign-up page, so the default task does not ask the visitor to sign up.
    expect(field('What a new visitor came to do').value).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('kensaur.us/mushi-mushi')
    expect(text).not.toContain('--mint-account')
    expect(text).not.toContain('get my first bug explained')
    expect(text).not.toMatch(/not built yet/i)
    expect(button('Sign up with test accounts')).toBeUndefined()
    // One place says how to start; the page behind says what will show.
    expect(text).toContain('No tests yet')
    expect(text.match(/Run now/g)).toHaveLength(1)
    expect(host.querySelectorAll('input')).toHaveLength(0)
  })

  // axe 2026-11-21: "1 / 2 / 3" were 18 px targets (WCAG 2.5.8 asks for 24 px).
  it('names the visitor counts in words, wide enough to hit', () => {
    openForm(GLOT)
    const picker = document.querySelector('[role="radiogroup"][aria-label="Visitors"]')!
    expect([...picker.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(['1 visitor', '2 visitors', '3 visitors'])
  })

  it('posts one request, closes the form and opens the new test', async () => {
    openForm(GLOT)
    await act(async () => button('Run now')!.click())
    expect(mocks.calls).toEqual([
      { path: LIST, method: 'POST', body: { url: 'https://glot.it/', goal: PRE_SIGNUP_FRESH_EYES_GOAL, sessions: 3, successText: null, dryRun: true, withAccount: false } },
    ])
    expect(form()).toBeNull()
    expect(mocks.toast).toHaveBeenCalledWith('Test started', 'It is in the list and updates by itself.')
    expect(where).toBe('/first-user-test?run=20261028-090000-ab12')
    // The list has it a moment later: no "not among the newest" for a test just started.
    expect(host.querySelector('[data-testid="fresh-eyes-missing"]')).toBeNull()
  })

  it('files what stops them when asked, with the words that mean done', async () => {
    openForm(GLOT)
    act(() => button('File what stops them')!.click())
    const done = field('Done when the page shows')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(done, 'Your lessons')
      done.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ dryRun: false, withAccount: false, successText: 'Your lessons', goal: PRE_SIGNUP_FRESH_EYES_GOAL })
  })

  it('asks the visitor to sign up only in the mode that can, and puts the look-around task back', async () => {
    openForm({ ...GLOT, canUseTestAccount: true })
    expect(field('What a new visitor came to do').value).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    act(() => button('Sign up with test accounts')!.click())
    expect(field('What a new visitor came to do').value).toBe(DEFAULT_FRESH_EYES_GOAL)
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ goal: DEFAULT_FRESH_EYES_GOAL, withAccount: true, dryRun: false })
    act(() => button('New test')!.click())
    act(() => button('Sign up with test accounts')!.click())
    act(() => button('Look around, file nothing')!.click())
    expect(field('What a new visitor came to do').value).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
  })

  it('offers test accounts only when the server says they work', async () => {
    openForm({ ...GLOT, canUseTestAccount: true, defaults: { url: 'https://kensaur.us/mushi-mushi/', urlSource: 'mushi', goal: 'get my first bug explained', sessions: 3 } })
    act(() => button('Sign up with test accounts')!.click())
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ url: 'https://kensaur.us/mushi-mushi/', withAccount: true, dryRun: false })
  })

  it('with no computer of yours, says so with the one command above the form, and Run now is off', () => {
    openForm(none({ state: 'none', hostname: null, lastSeenAt: null }))
    const drawer = form()!
    expect(drawer.querySelector('[data-testid="fresh-eyes-runner"]')!.textContent).toContain('Install the Mushi Mushi worker there once')
    expect(drawer.textContent).toContain('mushi worker install')
    expect(drawer.querySelector('a[href="/pipeline?tab=workers"]')).not.toBeNull()
    const mark = drawer.querySelector('[data-testid="fresh-eyes-computer"] [data-testid="status-pill"]')!
    expect(mark.textContent).toContain('No worker online')
    expect(mark.getAttribute('data-status')).toBe('idle')
    expect(drawer.querySelector('[data-testid="fresh-eyes-computer"]')!.compareDocumentPosition(field('Start page')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(button('Run now')!.disabled).toBe(true)
    // The off button points at the computer above instead of repeating it.
    expect(drawer.querySelector('[data-testid="fresh-eyes-run-blocker"]')!.textContent).toBe('Get your computer ready first (above).')
    expect(drawer.textContent!.split('Install the Mushi Mushi worker').length - 1).toBe(1)
  })

  it('names an old or offline computer and what to do', () => {
    openForm({ ...GLOT, runner: { state: 'outdated', hostname: 'alienware', lastSeenAt: null } })
    expect(document.body.textContent).toContain('The Mushi Mushi on alienware is too old')
    expect(button('Run now')!.disabled).toBe(true)
  })

  // mushi-report a6d9bfee: switching the mode refilled an address the person had just cleared.
  it('keeps a cleared start page empty when the mode changes', () => {
    openForm({ ...GLOT, canUseTestAccount: true })
    const input = Array.from(document.querySelectorAll('input')).find((i) => i.value === GLOT.defaults.url)!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('')
    act(() => button('Sign up with test accounts')!.click())
    expect(input.value).toBe('')
  })

  it('says why test accounts are not offered, with the way to turn them on', () => {
    const unavailable = 'Test accounts are off for this app. An owner or admin can turn them on under Personas → Test accounts.'
    openForm({ ...GLOT, testAccounts: { mode: 'off', unavailable } })
    expect(button('Sign up with test accounts')).toBeUndefined()
    const hint = document.querySelector('[data-testid="fresh-eyes-accounts-unavailable"]')!
    expect(hint.textContent).toContain(unavailable)
    expect(hint.querySelector('a[href="/personas"]')).not.toBeNull()
    // Never the old copy that tied test accounts to Mushi Mushi's own app.
    expect(document.body.textContent).not.toContain('Only for Mushi Mushi itself')
  })

  it('says that a visit is timed only with words to look for, whatever the start page', () => {
    openForm({ ...GLOT, defaults: { ...GLOT.defaults, url: 'https://kensaur.us/mushi-mushi/' } })
    expect(document.body.textContent).toContain('cannot time how long it took')
  })

  it('a viewer reads the tests and cannot start one, and one line says who can help', () => {
    mocks.canEdit = false
    render(GLOT, {}, '/first-user-test?persona=x')
    expect(button('New test')).toBeFalsy()
    expect(host.querySelectorAll('[data-testid="read-only-line"]')).toHaveLength(1)
    expect(form()).toBeNull()
  })

  it('says how much AI budget a started test holds', async () => {
    mocks.reply = { ok: true, data: { runId: '20261028-090000-ab12', runner: READY, personaId: null, reservedUsd: 0.6 } }
    openForm(GLOT)
    await act(async () => button('Run now')!.click())
    expect(mocks.toast).toHaveBeenCalledWith('Test started', 'It holds up to $0.60 of AI budget. What it does not use comes back when it ends.')
  })

  it("shows the server's refusal in plain words", async () => {
    mocks.reply = { ok: false, error: { code: 'NO_WORKER', message: 'Your computer alienware is not online, so nothing can run the test.' } }
    openForm(GLOT)
    await act(async () => button('Run now')!.click())
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('alienware is not online')
    // The form stays open with what was typed.
    expect(field('Start page').value).toBe('https://glot.it/')
  })
})

describe('personas', () => {
  const JA = {
    id: '2000000f-0000-4000-8000-000000000001',
    name: 'Japanese visitor',
    preset: 'japanese_user',
    goal: 'find a lesson and start it',
    locale: 'ja-JP',
    device: 'mobile',
    expertise: 'casual',
    accessibility: [],
    patienceSteps: 30,
    costCapUsd: 1,
    notes: null,
  }
  const radio = (id: string) => document.querySelector(`[data-testid="persona-picker"] [role="radio"][data-persona="${id}"]`) as HTMLButtonElement

  it('a plain first-time visitor by default, sending no persona', async () => {
    openForm({ ...GLOT, personas: [JA] })
    expect(radio('plain').getAttribute('aria-checked')).toBe('true')
    expect(document.querySelector('[data-testid="persona-picker"] a[href="/personas"]')!.textContent).toBe('Manage test people')
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).not.toHaveProperty('personaId')
  })

  it('picking one fills its goal, shows its brief and sends its id', async () => {
    openForm({ ...GLOT, personas: [JA] })
    act(() => radio(JA.id).click())
    expect(radio(JA.id).getAttribute('aria-checked')).toBe('true')
    expect(field('What a new visitor came to do').value).toBe('find a lesson and start it')
    expect(document.querySelector('[data-testid="persona-picker-brief"]')!.textContent).toContain('You read Japanese (ja-JP) best')
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ personaId: JA.id, goal: 'find a lesson and start it' })
  })

  it('keeps a goal the person typed', async () => {
    openForm({ ...GLOT, personas: [JA] })
    const goal = field('What a new visitor came to do')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(goal, 'buy a plan')
      goal.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => radio(JA.id).click())
    expect(field('What a new visitor came to do').value).toBe('buy a plan')
  })

  it('?persona=<id> from Personas opens the form with it, and closing the form takes it out of the address', () => {
    render({ ...GLOT, personas: [JA] }, {}, `/first-user-test?persona=${JA.id}`)
    expect(radio(JA.id).getAttribute('aria-checked')).toBe('true')
    expect(field('What a new visitor came to do').value).toBe('find a lesson and start it')
    act(() => (document.querySelector('[aria-label^="Close"]') as HTMLButtonElement).click())
    expect(where).toBe('/first-user-test')
    expect(form()).toBeNull()
  })

  it('picks the asked-for persona when a fresher list brings it (the first paint can be cached)', () => {
    const entry = `/first-user-test?persona=${JA.id}`
    render({ ...GLOT, personas: [] }, {}, entry)
    expect(radio('plain').getAttribute('aria-checked')).toBe('true')
    render({ ...GLOT, personas: [JA] }, {}, entry)
    expect(radio(JA.id).getAttribute('aria-checked')).toBe('true')
    expect(field('What a new visitor came to do').value).toBe('find a lesson and start it')
  })

  it('shows who a test played in the list', () => {
    const played = { ...RUN, persona_id: JA.id }
    render({ ...GLOT, personas: [JA], runs: [played] }, { [`${LIST}/${played.local_run_id}`]: { ...DETAIL, run: { ...DETAIL.run, persona_id: JA.id } } })
    expect(document.querySelector('[data-testid="fresh-eyes-history-persona"]')!.textContent).toContain('Japanese visitor')
    expect(document.querySelector('[data-testid="fresh-eyes-run-persona"]')!.textContent).toContain('Japanese visitor, with a test account')
  })
})

describe('tests in the list', () => {
  const QUEUED = { ...RUN, local_run_id: '20261028-090000-ab12', status: 'queued', ttfv_seconds: null, steps: null, reached: null, stalled_at: null, findings: null, counts: { sessions: 3 }, dry_run: true, finished_at: null }

  it('a waiting test says so and can be cancelled', async () => {
    render({ ...GLOT, runs: [QUEUED] }, { [`${LIST}/${QUEUED.local_run_id}`]: { run: { ...QUEUED, timeline: null }, shots: {}, reports: [] } })
    expect(host.textContent).toContain('Waiting for your computer')
    // The history row is a state mark, not a badge: waiting.
    expect(host.querySelector('[data-testid="fresh-eyes-test-row"] [data-status]')!.getAttribute('data-status')).toBe('waiting')
    expect(host.querySelector('[data-testid="fresh-eyes-test-row"]')!.textContent).toContain('Waiting')
    expect(host.querySelector('[data-testid="fresh-eyes-run-state"]')!.textContent).toContain('Waiting for alienware to start it')
    await act(async () => button('Cancel')!.click())
    expect(mocks.calls).toEqual([{ path: `${LIST}/${QUEUED.local_run_id}/cancel`, method: 'POST', body: null }])
    mocks.canEdit = false
    render({ ...GLOT, runs: [QUEUED] })
    expect(button('Cancel')).toBeFalsy()
  })

  it('a look-around that stops at sign-up is the end of that visit, not a failed signup', () => {
    const look = {
      ...RUN,
      local_run_id: '20261028-100000-cd34',
      dry_run: true,
      reached: 0,
      ttfv_seconds: null,
      goal: PRE_SIGNUP_FRESH_EYES_GOAL,
      stalled_at: { screen: '/signup', reason: 'signup_wall' as const, sessions: 1 },
    }
    const stall = {
      index: 1,
      outcome: 'stalled' as const,
      stall: { step: 1, screen: '/signup', reason: 'signup_wall' as const, detail: 'The visitor has no account and the next step needs one.' },
      ttfv_seconds: null,
      app_seconds: 2,
      read_seconds: 10,
      model_seconds: 4,
      backtracks: 0,
      steps: [step(0), step(1, { screen: '/signup', path: '/signup' })],
    }
    render({ ...GLOT, runs: [look] }, { [`${LIST}/${look.local_run_id}`]: { run: { ...look, timeline: [stall] }, shots: {}, reports: [] } })
    expect(host.querySelector('[data-testid="fresh-eyes-test-row"]')!.textContent).toContain('Stopped at the sign-up page (/signup)')
    const timeline = host.querySelector('[data-testid="fresh-eyes-timeline"]')!
    expect(timeline.textContent).toContain('as far as looking around goes')
    expect(timeline.querySelector('[data-stalled="true"]')).toBeNull()
  })

  it('a look-around test shows in the list but never drives the numbers', () => {
    const look = { ...RUN, local_run_id: '20261028-100000-cd34', dry_run: true, reached: 0, ttfv_seconds: null, steps: 30 }
    render({ ...GLOT, runs: [look] }, { [`${LIST}/${look.local_run_id}`]: { run: { ...look, timeline: [] }, shots: {}, reports: [] } })
    expect(host.textContent).not.toContain('Time to the goal')
    expect(host.textContent).toContain('Look around')
    render({ ...GLOT, runs: [look, RUN] }, { [`${LIST}/${look.local_run_id}`]: { run: { ...look, timeline: [] }, shots: {}, reports: [] } })
    expect(host.textContent).toContain('6 min 12 s')
  })

  it('a failed test says why, once', () => {
    const failed = { ...QUEUED, status: 'failed', counts: null, detail: 'mushi-ux could not start on this computer: spawn npx ENOENT' }
    render({ ...GLOT, runs: [failed] }, { [`${LIST}/${failed.local_run_id}`]: { run: { ...failed, timeline: null }, shots: {}, reports: [] } })
    // In words, not Node's "spawn npx ENOENT" (consistency pass 2026-12-06).
    const open = host.querySelector('[data-testid="fresh-eyes-run"]')!
    expect(open.querySelector('h3')!.textContent).toBe(
      'mushi-ux could not start on this computer: the npx command was not found on that computer (install Node.js 20 or newer there, then try again)',
    )
    expect(open.textContent!.split('npx command').length - 1).toBe(1)
    expect(open.textContent).toContain('Did not run')
    expect(open.textContent).not.toContain('What it found')
  })

  it('a test that failed on the way keeps its reason beside what it did reach', () => {
    const failed = { ...RUN, status: 'failed', detail: 'The AI budget of this test ran out.' }
    render({ ...GLOT, runs: [failed] }, { [`${LIST}/${failed.local_run_id}`]: { ...DETAIL, run: { ...failed, timeline: DETAIL.run.timeline } } })
    expect(host.querySelector('[data-testid="fresh-eyes-run-state"]')!.textContent).toBe('It failed: The AI budget of this test ran out.')
    expect(host.querySelectorAll('[data-testid="fresh-eyes-steps"] > li')).toHaveLength(2)
  })

  it('leads with how the last test went, its time against the test before, and the computer that runs it', () => {
    render({ ...GLOT, runs: [RUN, { ...RUN, local_run_id: '20261020-210000-ef56', ttfv_seconds: 500 }] })
    const status = host.querySelector('[data-testid="fresh-eyes-status"]')!
    expect(status.textContent).toContain('2 of 3 visitors reached the goal in the last test.')
    expect(status.textContent).toContain('Time to the goal 6 min 12 s, 2 min 8 s faster than the time before')
    // The times of the tests stand in their rows, on one scale.
    expect([...host.querySelectorAll<HTMLElement>('[data-testid="fresh-eyes-row-time"] [data-testid="bar-cell-fill"]')].map((b) => Math.round(parseFloat(b.style.width)))).toEqual([74, 100])
    expect(status.querySelector('[data-testid="status-pill"]')!.textContent).toContain('alienware')
    expect(host.querySelector('[data-testid="fresh-eyes-fix"]')).toBeNull()
  })

  it('an offline computer is a warning with its start command to copy, above the tests; a paused one is a switch in Workers', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render({ ...GLOT, runs: [RUN], runner: { state: 'offline', hostname: 'alienware', lastSeenAt: null } })
    expect(host.querySelector('[data-testid="fresh-eyes-computer"] [data-testid="status-pill"]')!.getAttribute('data-status')).toBe('waiting')
    const fix = host.querySelector('[data-testid="fresh-eyes-fix"]')!
    expect(fix.textContent).toContain('mushi work --daemon')
    await act(async () => (fix.querySelector('button') as HTMLButtonElement).click())
    expect(writeText).toHaveBeenCalledWith('mushi work --daemon')
    render({ ...GLOT, runs: [RUN], runner: { state: 'paused', hostname: 'alienware', lastSeenAt: null } })
    expect(host.querySelector('[data-testid="fresh-eyes-fix"]')).toBeNull()
    expect(host.querySelector('[data-testid="fresh-eyes-computer"] a[href="/pipeline?tab=workers"]')).not.toBeNull()
    render({ ...GLOT, runs: [RUN], runner: { state: 'outdated', hostname: 'alienware', lastSeenAt: null } })
    expect(host.querySelector('[data-testid="fresh-eyes-update"]')!.textContent).toContain('npm i -g @mushi-mushi/cli@latest')
  })

  it('a finished test says how it ended and what it found, then each step of the visitor who got stuck', () => {
    render({ ...GLOT, runs: [RUN] }, { [`${LIST}/${RUN.local_run_id}`]: DETAIL })
    const open = host.querySelector('[data-testid="fresh-eyes-run"]')!
    expect(open.querySelector('h3')!.textContent).toBe('2 of 3 reached the goal · 6 min 12 s · 11 steps')
    expect(open.textContent).toContain('get my first bug explained')
    expect(open.querySelector('a[href="/reports/rep-1"]')).not.toBeNull()
    const steps = () => open.querySelector('[data-testid="fresh-eyes-steps"]')!
    const timeline = () => open.querySelector('[data-testid="fresh-eyes-timeline"]')!
    // What it found stands before the steps that show it.
    expect(open.querySelector('[aria-label="What it found"]')!.compareDocumentPosition(steps()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Visitor 2 got stuck: that visit opens first, with the step that stopped them marked.
    expect(timeline().textContent).toContain('Did not know what to do next at /mushi-mushi/admin/onboarding, step 1.')
    expect(timeline().textContent).toContain('Felt too many choices: Nine frameworks')
    expect(steps().querySelector('li[data-stalled="true"] [data-status="failed"]')!.textContent).toContain('Got stuck here')
    // Each visitor's try is one line, every step on it, ending at the goal or where it stopped.
    const tries = () => [...open.querySelectorAll('[data-testid="fresh-eyes-tries"] button')] as HTMLButtonElement[]
    expect(tries().map((b) => b.querySelector('.justify-between')!.textContent)).toEqual(['Visitor 1Reached the goal in 6 min 12 s', 'Visitor 2Stopped at step 1'])
    expect(tries().map((b) => b.querySelectorAll('[data-testid="fresh-eyes-try"] > span').length)).toEqual([2, 2])
    expect(tries().map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
    act(() => tries()[0]!.click())
    expect(steps().querySelectorAll('li')).toHaveLength(2)
    expect(steps().querySelectorAll('a[target="_blank"] img')).toHaveLength(2)
    expect(timeline().textContent).toContain('Reached the goal in 1 step, 6 min 12 s to first value.')
    expect(timeline().textContent).toContain('Went back 1 time')
    const notes = [...steps().querySelectorAll('li')][1]!
    expect(notes.textContent).toContain('Went back')
    expect(notes.textContent).toContain('Needs a terminal')
    expect(steps().textContent).toContain('Goal reached')
    expect(steps().querySelector('[data-stalled="true"]')).toBeNull()
    expect(timeline().querySelector('[title*="is not counted"]')).not.toBeNull()
  })

  it('opens the test in the link, and says when it is not among the newest', () => {
    const older = { ...RUN, local_run_id: '20261020-210000-ef56', goal: 'find the pricing page' }
    render({ ...GLOT, runs: [RUN, older] }, {}, `/first-user-test?run=${older.local_run_id}`)
    expect(host.querySelector('[data-testid="fresh-eyes-run"]')!.textContent).toContain('find the pricing page')
    render({ ...GLOT, runs: [RUN, older] })
    act(() => root.unmount())
    root = createRoot(host)
    render({ ...GLOT, runs: [RUN, older] }, {}, '/first-user-test?run=gone')
    expect(host.querySelector('[data-testid="fresh-eyes-missing"]')!.textContent).toContain('not among the newest 30')
  })

  it('on a phone shows the list first and reads no steps until a test is opened', () => {
    mocks.wide = false
    render({ ...GLOT, runs: [RUN] }, { [`${LIST}/${RUN.local_run_id}`]: DETAIL })
    expect(host.querySelector('[data-testid="fresh-eyes-run"]')).toBeNull()
    expect(mocks.usePageData.mock.calls.some(([path]) => path === `${LIST}/${RUN.local_run_id}`)).toBe(false)
    act(() => (host.querySelector('[data-testid="fresh-eyes-test-row"] a') as HTMLAnchorElement).click())
    expect(where).toBe(`/first-user-test?run=${RUN.local_run_id}`)
    expect(host.querySelector('[data-testid="fresh-eyes-run"]')).not.toBeNull()
    act(() => [...host.querySelectorAll('button, a')].find((b) => b.textContent?.includes('Back to tests') || b.getAttribute('aria-label') === 'Back to tests')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
    expect(where).toBe('/first-user-test')
  })
})
