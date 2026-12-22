/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/ux-runs/FreshEyesPanel.test.tsx
 * PURPOSE: The First-time user test (fresh-eyes runs, ADR 0053 and its
 *          2026-10-28 amendment):
 *            - Run now starts from the app's own address and a plain goal (an
 *              app with no runs never gets Mushi's landing, goal or
 *              `--mint-account`), and posts one request;
 *            - with no computer that can run it, it says so in plain words
 *              with one setup action, and Run now is off;
 *            - test accounts are offered only when the server says they work, and
 *              when they are not, the server's reason shows in plain words;
 *            - a test can play one of the app's personas (ADR 0073): picking one
 *              fills its goal and sends its id, and ?persona=<id> picks it;
 *            - a waiting test can be cancelled; a failed one says why;
 *            - a finished test leads with time to first value, then each step
 *              with its screenshot, the stall and the filed reports.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const LIST = `/v1/admin/projects/${P}/fresh-eyes`
const mocks = vi.hoisted(() => ({ usePageData: vi.fn(), calls: [] as Array<{ path: string; method: string; body: unknown }>, reply: null as unknown }))
vi.mock('../../lib/usePageData', () => ({ usePageData: mocks.usePageData }))
vi.mock('../../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { method?: string; body?: string } = {}) => {
    mocks.calls.push({ path, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
    return mocks.reply ?? { ok: true, data: { runId: '20261028-090000-ab12', runner: { state: 'ready', hostname: 'alienware', lastSeenAt: null } } }
  },
}))

import { FreshEyesPanel } from './FreshEyesPanel'
import { DEFAULT_FRESH_EYES_GOAL, formatSeconds, freshEyesGoalForMode, freshEyesStatus, goalNeedsAccount, isStartUrl, PRE_SIGNUP_FRESH_EYES_GOAL, runHeadline, runMark, runNowBlocker, runnerFix, runnerMessage, stepNotes, ttfvTrend, type FreshEyesStep } from '../../lib/freshEyes'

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
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(list: unknown, detail: Record<string, unknown> = {}, entry = '/first-user-test') {
  mocks.usePageData.mockImplementation((path: string | null) => (path === LIST ? data(list) : path && detail[path] ? data(detail[path]) : data(null)))
  act(() => root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(FreshEyesPanel, { projectId: P }))))
}

const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
const field = (label: string) => [...host.querySelectorAll('label')].find((l) => l.textContent?.includes(label))?.querySelector('input') as HTMLInputElement

describe('Run now', () => {
  it("starts from the app's own address and a plain goal: never Mushi Mushi's landing, goal or --mint-account", () => {
    render(GLOT)
    expect(field('Start page').value).toBe('https://glot.it/')
    // Look around stops at the sign-up page, so the default task does not ask the visitor to sign up.
    expect(field('What a new visitor came to do').value).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    const text = host.textContent ?? ''
    expect(text).not.toContain('kensaur.us/mushi-mushi')
    expect(text).not.toContain('--mint-account')
    expect(text).not.toContain('get my first bug explained')
    expect(text).not.toMatch(/not built yet/i)
    expect(button('Sign up with test accounts')).toBeUndefined()
    // One place says how to start; the empty list says what will show.
    expect(text).toContain('No tests yet')
    expect(text.match(/Run now/g)).toHaveLength(1)
  })

  // axe 2026-11-21: "1 / 2 / 3" were 18 px targets (WCAG 2.5.8 asks for 24 px).
  it('names the visitor counts in words, wide enough to hit', () => {
    render(GLOT)
    const picker = host.querySelector('[role="radiogroup"][aria-label="Visitors"]')!
    expect([...picker.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(['1 visitor', '2 visitors', '3 visitors'])
  })

  it('posts one request and shows that it started', async () => {
    render(GLOT)
    await act(async () => button('Run now')!.click())
    expect(mocks.calls).toEqual([
      { path: LIST, method: 'POST', body: { url: 'https://glot.it/', goal: PRE_SIGNUP_FRESH_EYES_GOAL, sessions: 3, successText: null, dryRun: true, withAccount: false } },
    ])
    expect(host.textContent).toContain('Started.')
  })

  it('files what stops them when asked, with the words that mean done', async () => {
    render(GLOT)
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
    render({ ...GLOT, canUseTestAccount: true })
    expect(field('What a new visitor came to do').value).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    act(() => button('Sign up with test accounts')!.click())
    expect(field('What a new visitor came to do').value).toBe(DEFAULT_FRESH_EYES_GOAL)
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ goal: DEFAULT_FRESH_EYES_GOAL, withAccount: true, dryRun: false })
    act(() => button('Look around, file nothing')!.click())
    expect(field('What a new visitor came to do').value).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
  })

  it('offers test accounts only when the server says they work', async () => {
    render({ ...GLOT, canUseTestAccount: true, defaults: { url: 'https://kensaur.us/mushi-mushi/', urlSource: 'mushi', goal: 'get my first bug explained', sessions: 3 } })
    act(() => button('Sign up with test accounts')!.click())
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ url: 'https://kensaur.us/mushi-mushi/', withAccount: true, dryRun: false })
  })

  it('with no computer of yours, says so with one setup action, and Run now is off', () => {
    render({ ...GLOT, runner: { state: 'none', hostname: null, lastSeenAt: null } })
    expect(host.querySelector('[data-testid="fresh-eyes-runner"]')!.textContent).toContain('Install the Mushi Mushi worker there once')
    expect(host.textContent).toContain('mushi worker install')
    expect(host.querySelector('a[href="/pipeline?tab=workers"]')).not.toBeNull()
    expect(button('Run now')!.disabled).toBe(true)
    // The off button points at the status block instead of repeating it.
    expect(host.querySelector('[data-testid="fresh-eyes-run-blocker"]')!.textContent).toBe('Fix your computer first (top of the page).')
    // The status block carries the computer's state mark, so the pointer lands on something marked not done (2026-11-19).
    const mark = host.querySelector('[data-testid="fresh-eyes-status"] [data-testid="status-pill"]')!
    expect(mark.textContent).toContain('No worker online')
    expect(mark.getAttribute('data-status')).toBe('idle')
  })

  it('leads with the computer and its fix, above the form, said once (2026-11-19)', async () => {
    render({ ...GLOT, runner: { state: 'none', hostname: null, lastSeenAt: null } })
    const status = host.querySelector('[data-testid="fresh-eyes-status"]')!
    const startPage = field('Start page')
    expect(status.compareDocumentPosition(startPage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The instruction is said once on the page, never again in the Run card.
    expect((host.textContent ?? '').split('Install the Mushi Mushi worker').length - 1).toBe(1)
    expect(host.querySelector('[data-testid="fresh-eyes-run-now"]')!.textContent).not.toContain('mushi worker install')
    // A computer you had that is now offline is a warning (amber waiting mark), with its start command in one click.
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render({ ...GLOT, runner: { state: 'offline', hostname: 'alienware', lastSeenAt: null } })
    expect(host.querySelector('[data-testid="fresh-eyes-status"] [data-testid="status-pill"]')!.getAttribute('data-status')).toBe('waiting')
    expect(host.querySelector('[data-testid="fresh-eyes-fix"]')!.textContent).toContain('mushi work --daemon')
    await act(async () => (host.querySelector('[data-testid="fresh-eyes-fix-copy"]') as HTMLButtonElement).click())
    expect(writeText).toHaveBeenCalledWith('mushi work --daemon')
    expect(host.querySelector('[data-testid="fresh-eyes-fix-copy"]')!.textContent).toBe('Copied')
  })

  it('a paused computer gets Open Workers as the one action, no command', () => {
    render({ ...GLOT, runner: { state: 'paused', hostname: 'alienware', lastSeenAt: null } })
    expect(host.querySelector('[data-testid="fresh-eyes-fix"]')).toBeNull()
    expect(host.querySelector('[data-testid="fresh-eyes-status"] a[href="/pipeline?tab=workers"]')).not.toBeNull()
  })

  it('names an old or offline computer and what to do', () => {
    render({ ...GLOT, runner: { state: 'outdated', hostname: 'alienware', lastSeenAt: null } })
    expect(host.textContent).toContain('The Mushi Mushi on alienware is too old')
    expect(button('Run now')!.disabled).toBe(true)
  })

  // mushi-report a6d9bfee: switching the mode refilled an address the person had just cleared.
  it('keeps a cleared start page empty when the mode changes', () => {
    render({ ...GLOT, canUseTestAccount: true })
    const input = Array.from(host.querySelectorAll('input')).find((i) => i.value === GLOT.defaults.url)!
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
    render({ ...GLOT, testAccounts: { mode: 'off', unavailable } })
    expect(button('Sign up with test accounts')).toBeUndefined()
    const hint = host.querySelector('[data-testid="fresh-eyes-accounts-unavailable"]')!
    expect(hint.textContent).toContain(unavailable)
    expect(hint.querySelector('a[href="/personas"]')).not.toBeNull()
    // Never the old copy that tied test accounts to Mushi Mushi's own app.
    expect(host.textContent).not.toContain('Only for Mushi Mushi itself')
  })

  it('times the visit only with words to look for, whatever the start page', () => {
    render({ ...GLOT, defaults: { ...GLOT.defaults, url: 'https://kensaur.us/mushi-mushi/' } })
    expect(host.textContent).toContain('cannot time how long it took')
  })

  it('says how much AI budget a started test holds', async () => {
    mocks.reply = { ok: true, data: { runId: '20261028-090000-ab12', runner: READY, personaId: null, reservedUsd: 0.6 } }
    render(GLOT)
    await act(async () => button('Run now')!.click())
    expect(host.querySelector('[data-testid="fresh-eyes-reserved"]')!.textContent).toContain('Holding up to $0.60 of AI budget for this test')
  })

  it("shows the server's refusal in plain words", async () => {
    mocks.reply = { ok: false, error: { code: 'NO_WORKER', message: 'Your computer alienware is not online, so nothing can run the test.' } }
    render(GLOT)
    await act(async () => button('Run now')!.click())
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('alienware is not online')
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
  const radio = (id: string) => host.querySelector(`[data-testid="persona-picker"] [role="radio"][data-persona="${id}"]`) as HTMLButtonElement

  it('a plain first-time visitor by default, sending no persona', async () => {
    render({ ...GLOT, personas: [JA] })
    expect(radio('plain').getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[data-testid="persona-picker"] a[href="/personas"]')!.textContent).toBe('Manage personas')
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).not.toHaveProperty('personaId')
  })

  it('picking one fills its goal, shows its brief and sends its id', async () => {
    render({ ...GLOT, personas: [JA] })
    act(() => radio(JA.id).click())
    expect(radio(JA.id).getAttribute('aria-checked')).toBe('true')
    expect(field('What a new visitor came to do').value).toBe('find a lesson and start it')
    expect(host.querySelector('[data-testid="persona-picker-brief"]')!.textContent).toContain('You read Japanese (ja-JP) best')
    await act(async () => button('Run now')!.click())
    expect(mocks.calls[0]!.body).toMatchObject({ personaId: JA.id, goal: 'find a lesson and start it' })
  })

  it('keeps a goal the person typed', async () => {
    render({ ...GLOT, personas: [JA] })
    const goal = field('What a new visitor came to do')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(goal, 'buy a plan')
      goal.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => radio(JA.id).click())
    expect(field('What a new visitor came to do').value).toBe('buy a plan')
  })

  it('?persona=<id> from the studio picks it', () => {
    render({ ...GLOT, personas: [JA] }, {}, `/first-user-test?persona=${JA.id}`)
    expect(radio(JA.id).getAttribute('aria-checked')).toBe('true')
    expect(field('What a new visitor came to do').value).toBe('find a lesson and start it')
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
    expect(host.querySelector('[data-testid="fresh-eyes-history-persona"]')!.textContent).toContain('Japanese visitor')
    expect(host.querySelector('[data-testid="fresh-eyes-run-persona"]')!.textContent).toContain('Played by Japanese visitor')
  })
})

describe('tests in the list', () => {
  const QUEUED = { ...RUN, local_run_id: '20261028-090000-ab12', status: 'queued', ttfv_seconds: null, steps: null, reached: null, stalled_at: null, findings: null, counts: { sessions: 3 }, dry_run: true, finished_at: null }

  it('a waiting test says so and can be cancelled', async () => {
    render({ ...GLOT, runs: [QUEUED] }, { [`${LIST}/${QUEUED.local_run_id}`]: { run: { ...QUEUED, timeline: null }, shots: {}, reports: [] } })
    expect(host.textContent).toContain('Waiting for your computer')
    // The history row is a state mark, not a badge: waiting.
    expect(host.querySelector('[data-testid="fresh-eyes-history"] button')!.getAttribute('data-status')).toBe('waiting')
    expect(host.querySelector('[data-testid="fresh-eyes-run-state"]')!.textContent).toContain('Waiting for alienware to start it')
    await act(async () => button('Cancel')!.click())
    expect(mocks.calls).toEqual([{ path: `${LIST}/${QUEUED.local_run_id}/cancel`, method: 'POST', body: null }])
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
    expect(host.querySelector('[data-testid="fresh-eyes-history"] button')!.textContent).toContain('Stopped at the sign-up page (/signup)')
    const timeline = host.querySelector('[data-testid="fresh-eyes-timeline"]')!
    expect(timeline.textContent).toContain('as far as looking around goes')
    expect(timeline.querySelector('[data-stalled="true"]')).toBeNull()
  })

  it('a look-around test shows in the list but never drives the numbers', () => {
    const look = { ...RUN, local_run_id: '20261028-100000-cd34', dry_run: true, reached: 0, ttfv_seconds: null, steps: 30 }
    render({ ...GLOT, runs: [look] }, { [`${LIST}/${look.local_run_id}`]: { run: { ...look, timeline: [] }, shots: {}, reports: [] } })
    expect(host.textContent).not.toContain('Time to first value')
    expect(host.textContent).toContain('Look around')
    render({ ...GLOT, runs: [look, RUN] }, { [`${LIST}/${look.local_run_id}`]: { run: { ...look, timeline: [] }, shots: {}, reports: [] } })
    expect(host.textContent).toContain('6 min 12 s')
  })

  it('a failed test says why', () => {
    const failed = { ...QUEUED, status: 'failed', counts: null, detail: 'mushi-ux could not start on this computer: spawn npx ENOENT' }
    render({ ...GLOT, runs: [failed] }, { [`${LIST}/${failed.local_run_id}`]: { run: { ...failed, timeline: null }, shots: {}, reports: [] } })
    // In words, not Node's "spawn npx ENOENT" (consistency pass 2026-12-06).
    expect(host.querySelector('[data-testid="fresh-eyes-run-state"]')!.textContent).toBe(
      'It failed: mushi-ux could not start on this computer: the npx command was not found on that computer (install Node.js 20 or newer there, then try again)',
    )
  })

  it('a finished test leads with time to first value, then each step with its screenshot, the stall and the filed reports', () => {
    render(
      { ...GLOT, runs: [RUN], trend: [{ metric_name: 'fresh_eyes.ttfv_seconds', dimension: 'a', value: 500, ts: '2026-10-20T00:00:00Z' }, { metric_name: 'fresh_eyes.ttfv_seconds', dimension: 'b', value: 372, ts: '2026-10-27T00:00:00Z' }] },
      { [`${LIST}/${RUN.local_run_id}`]: DETAIL },
    )
    expect(host.textContent).toContain('Time to first value')
    expect(host.textContent).toContain('6 min 12 s')
    expect(host.querySelector('[data-testid="fresh-eyes-trend"] svg')).not.toBeNull()
    const timeline = host.querySelector('[data-testid="fresh-eyes-timeline"]')!
    expect(timeline.querySelectorAll('img')).toHaveLength(2)
    // The steps are a strip with a wait/reading bar each; the history marks the test reached.
    expect(timeline.querySelectorAll('[data-testid="fresh-eyes-steps"] > li')).toHaveLength(2)
    // The strip scrolls sideways: a keyboard reaches it even when no step has a screenshot link (axe, Screens check r8).
    expect(timeline.querySelector('[data-testid="fresh-eyes-steps"]')!.getAttribute('tabindex')).toBe('0')
    expect(host.querySelector('[data-testid="fresh-eyes-history"] button')!.getAttribute('data-status')).toBe('passed')
    expect(host.querySelector('[data-testid="fresh-eyes-status"]')!.textContent).toContain('2 of 3 visitors reached the goal')
    expect(timeline.textContent).toContain('Reached the goal in 1 steps')
    expect(timeline.textContent).toContain('Went back · Needs a terminal')
    expect(timeline.textContent).toContain('is not counted')
    expect(host.querySelector('a[href="/reports/rep-1"]')).not.toBeNull()
    act(() => button('Visitor 2')!.click())
    expect(host.querySelector('[data-testid="fresh-eyes-timeline"]')!.textContent).toContain('Did not know what to do next at /mushi-mushi/admin/onboarding, step 1.')
    expect(host.textContent).toContain('Felt too many choices: Nine frameworks')
    // The stalled step is marked red in the strip.
    expect(host.querySelector('[data-testid="fresh-eyes-steps"] li[data-stalled="true"] [data-status="failed"]')).not.toBeNull()
  })
})

describe('freshEyes helpers', () => {
  it('format durations people read', () => {
    expect(formatSeconds(null)).toBe('not reached')
    expect(formatSeconds(45)).toBe('45 s')
    expect(formatSeconds(360)).toBe('6 min')
    expect(formatSeconds(3780)).toBe('1 h 3 min')
  })

  it('summarize a test in one line, waiting and stopped ones too', () => {
    expect(runHeadline(RUN as never)).toBe('2 of 3 reached the goal · 6 min 12 s · 11 steps')
    expect(runHeadline({ ...RUN, reached: 0, stalled_at: { screen: '/x', reason: 'signup_wall', sessions: 3 } } as never)).toBe('Stalled at /x: needs an account to go on')
    expect(runHeadline({ ...RUN, dry_run: true, reached: 0, stalled_at: { screen: '/signup', reason: 'signup_wall', sessions: 1 } } as never)).toBe('Stopped at the sign-up page (/signup), as far as looking around goes')
    expect(freshEyesGoalForMode('look', DEFAULT_FRESH_EYES_GOAL)).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('file', DEFAULT_FRESH_EYES_GOAL)).toBe(PRE_SIGNUP_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('account', DEFAULT_FRESH_EYES_GOAL)).toBe(DEFAULT_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('account', PRE_SIGNUP_FRESH_EYES_GOAL)).toBe(DEFAULT_FRESH_EYES_GOAL)
    expect(freshEyesGoalForMode('look', 'get my first bug explained')).toBe('get my first bug explained')
    expect(runHeadline({ ...RUN, status: 'queued' } as never)).toBe('Waiting for your computer')
    expect(runHeadline({ ...RUN, status: 'stopped', detail: 'Cancelled before a computer started it.' } as never)).toBe('Cancelled before a computer started it.')
  })

  it('say what a computer can do in plain words', () => {
    const now = Date.parse('2026-10-28T12:00:00Z')
    expect(runnerMessage({ state: 'offline', hostname: 'alienware', lastSeenAt: '2026-10-28T09:00:00Z' }, now)).toMatchObject({ canRun: false, setup: 'workers', text: expect.stringContaining('alienware is offline (last seen 3 h ago)') })
    expect(runnerMessage({ state: 'busy', hostname: 'alienware', lastSeenAt: null }, now)).toMatchObject({ canRun: true })
    expect(runnerMessage(null, now)).toMatchObject({ canRun: true, setup: null })
    expect(runnerMessage({ state: 'paused', hostname: 'alienware', lastSeenAt: null }, now).setup).toBe('workers')
  })

  it('say why Run now is off: the computer first, then the start page, then the goal', () => {
    const ok = { runnerCanRun: true, runnerSetup: null, url: 'https://glot.it', goal: 'sign up' } as const
    expect(runNowBlocker(ok)).toBeNull()
    expect(runNowBlocker({ ...ok, runnerCanRun: false, runnerSetup: 'install', url: '' })).toBe('Fix your computer first (top of the page).')
    expect(runNowBlocker({ ...ok, url: '' })).toBe('Add a start page.')
    expect(runNowBlocker({ ...ok, url: 'ftp://x' })).toContain('https://')
    expect(runNowBlocker({ ...ok, goal: '  ' })).toContain('came to do')
  })

  it('will not run a goal that needs an account in a mode that stops at the sign-up page (Screens check 2026-12-04)', () => {
    const ok = { runnerCanRun: true, runnerSetup: null, url: 'https://glot.it' } as const
    const goal = 'sign up for Mushi Mushi and get to the first plain-English diagnosis of a bug report'
    expect(runNowBlocker({ ...ok, goal, mode: 'look' })).toContain('needs an account')
    expect(runNowBlocker({ ...ok, goal, mode: 'file' })).toContain('needs an account')
    expect(runNowBlocker({ ...ok, goal, mode: 'account' })).toBeNull()
    expect(runNowBlocker({ ...ok, goal: PRE_SIGNUP_FRESH_EYES_GOAL, mode: 'look' })).toBeNull()
    expect(goalNeedsAccount('Log in and open the dashboard')).toBe(true)
    expect(goalNeedsAccount('find the pricing page')).toBe(false)
    expect(goalNeedsAccount('read the sign-up terms')).toBe(true)
  })

  it('take only http(s) start pages and keep the trend to time', () => {
    expect(isStartUrl('https://glot.it')).toBe(true)
    expect(isStartUrl('javascript:alert(1)')).toBe(false)
    expect(isStartUrl('https://u:p@glot.it')).toBe(false)
    expect(ttfvTrend([{ metric_name: 'fresh_eyes.steps', dimension: 'a', value: 3, ts: '' }, { metric_name: 'fresh_eyes.ttfv_seconds', dimension: 'a', value: 9, ts: '' }])).toEqual([9])
    expect(stepNotes({ ...step(1), outcome: 'refused', note: 'refused: "Upgrade" reads as destructive' })).toEqual(['refused: "Upgrade" reads as destructive'])
  })

  it('give the one command that fixes a computer, per state', () => {
    expect(runnerFix({ state: 'offline', hostname: 'alienware', lastSeenAt: null })).toMatchObject({ command: 'mushi work --daemon', after: 'Run it on alienware.' })
    expect(runnerFix({ state: 'none', hostname: null, lastSeenAt: null })!.command).toBe('mushi worker install')
    // The runner does not say its platform: the plain update, plus the docs for a Linux service (lib/workerUpdate.ts).
    expect(runnerFix({ state: 'outdated', hostname: 'alienware', lastSeenAt: null })).toMatchObject({
      command: 'npm i -g @mushi-mushi/cli@latest',
      after: 'Run this on the machine, then restart the worker.',
      docs: { label: 'How to update a worker', href: expect.stringMatching(/\/sdks\/cli#updating-a-worker$/) },
    })
    // Paused is a switch in Workers; ready and busy need nothing; unknown is not a guess.
    expect(runnerFix({ state: 'paused', hostname: 'alienware', lastSeenAt: null })).toBeNull()
    expect(runnerFix({ state: 'ready', hostname: 'alienware', lastSeenAt: null })).toBeNull()
    expect(runnerFix(null)).toBeNull()
  })

  it('mark each test by how it ended', () => {
    expect(runMark({ status: 'queued', reached: null, dry_run: false, stalled_at: null })).toBe('waiting')
    expect(runMark({ status: 'running', reached: null, dry_run: false, stalled_at: null })).toBe('running')
    expect(runMark({ status: 'failed', reached: null, dry_run: false, stalled_at: null })).toBe('failed')
    expect(runMark({ status: 'stopped', reached: null, dry_run: false, stalled_at: null })).toBe('cancelled')
    expect(runMark({ status: 'done', reached: 1, dry_run: false, stalled_at: null })).toBe('passed')
    expect(runMark({ status: 'done', reached: 0, dry_run: false, stalled_at: { screen: '/x', reason: 'dead_end', sessions: 3 } })).toBe('failed')
    // A look-around test stops at sign-up by design: no verdict. An error on the way is still a failure.
    expect(runMark({ status: 'done', reached: 0, dry_run: true, stalled_at: { screen: '/signup', reason: 'signup_wall', sessions: 3 } })).toBe('idle')
    expect(runMark({ status: 'done', reached: 0, dry_run: true, stalled_at: { screen: '/x', reason: 'error', sessions: 1 } })).toBe('failed')
  })

  it('lead with the computer, then the last test', () => {
    const now = Date.parse('2026-10-28T12:00:00Z')
    expect(freshEyesStatus({ state: 'offline', hostname: 'alienware', lastSeenAt: null }, RUN as never, now)).toMatchObject({ tone: 'warn', sentence: expect.stringContaining('alienware is offline') })
    expect(freshEyesStatus({ state: 'none', hostname: null, lastSeenAt: null }, null, now).sentence).toMatch(/Install the Mushi Mushi worker there once\.$/)
    expect(freshEyesStatus(READY as never, null, now).tone).toBe('neutral')
    expect(freshEyesStatus(READY as never, RUN as never, now)).toEqual({ tone: 'warn', sentence: '2 of 3 visitors reached the goal in the last test.' })
    expect(freshEyesStatus(READY as never, { ...RUN, reached: 3 } as never, now).tone).toBe('ok')
    expect(freshEyesStatus(READY as never, { ...RUN, reached: 0 } as never, now)).toMatchObject({ tone: 'danger', sentence: expect.stringContaining('stuck at /mushi-mushi/admin/onboarding') })
  })
})
