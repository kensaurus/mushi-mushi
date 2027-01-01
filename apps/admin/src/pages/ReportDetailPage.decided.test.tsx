/**
 * @vitest-environment jsdom
 *
 * The open bug on a phone, drawn whole: which steps stand at its foot, and that the pane round it hears of a
 * decision only once the server took it (lib/bugPane onDecided). A refusal, an edit and a look are none.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPEN_BUG_FOOT_ID, type BugPane } from '../lib/bugPane'
import { NOT_SENT } from '../lib/connection'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const ID = 'c0e99783-a48f-43bf-9fd9-84708dec1a3c'
const FIX = 'd0e99783-a48f-43bf-9fd9-84708dec1a3d'
const m = vi.hoisted(() => ({ role: 'owner', report: null as unknown, refuse: '' as string, why: 'Not now.', sent: [] as { path: string; method: string; body: unknown }[], toasts: [] as string[], reload: vi.fn() }))

vi.mock('../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: vi.fn(), track: vi.fn(), presenceState: () => ({}) }
  const rows = { select: () => rows, eq: () => rows, order: () => rows, limit: () => rows, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(f) }
  const answer = async (path: string, init?: { method?: string; body?: string }) => {
    if (!init?.method || init.method === 'GET') return { ok: true, data: path.endsWith('/timeline') ? { review: null } : null }
    m.sent.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null })
    if (m.refuse && path.includes(m.refuse)) return { ok: false, error: { code: 'NO', message: m.why } }
    if (path.endsWith('/fixes/dispatch')) return { ok: true, data: { dispatchId: 'd-1', status: 'queued', createdAt: 'now' } }
    if (path.endsWith('/merge')) return { ok: true, data: { reportStatus: 'fixed' } }
    return { ok: true, data: {} }
  }
  return {
    apiFetch: vi.fn(answer),
    apiFetchMutate: vi.fn(answer),
    apiFetchRaw: vi.fn(async () => new Response(null, { status: 404 })),
    supabase: { from: () => rows, channel: () => channel, removeChannel: vi.fn(), auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }) } },
  }
})
vi.mock('../lib/track', () => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn(), track: vi.fn() }))
vi.mock('../lib/toast', () => {
  const say = (tone: string) => (title: string) => { m.toasts.push(`${tone}: ${title}`) }
  const toast = { success: say('success'), error: say('error'), info: say('info'), warn: say('warn'), push: vi.fn() }
  return { useToast: () => toast }
})
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path === `/v1/admin/reports/${ID}` ? m.report : null, loading: false, error: null, reload: m.reload }),
}))
vi.mock('../lib/useWhoPays', () => ({ useWhoPays: () => ({ state: 'none', ready: true, cursorKeyId: null }) }))
vi.mock('../components/fixes/WhoPaysField', () => ({ WhoPaysField: () => null }))
vi.mock('../components/fixes/FixCiFeedback', () => ({ FixCiFeedback: () => null }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: vi.fn() }))
vi.mock('../lib/reportPresence', () => ({ useReportPresence: () => ({ others: [] }) }))
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ checks: [{ key: 'github', ready: true }], failing: [], ready: true, loading: false }) }))
vi.mock('../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map() }) }))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isOperator: false, isSuperAdmin: false, projectRole: m.role, loading: false, error: null, canEditProject: m.role !== 'viewer', has: () => true }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => PROJECT }))

import { ReportDetailPage } from './ReportDetailPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const state = (over: object) => ({ state: 'diagnosed', label: 'Diagnosed', line: 'The cause is known and a fix can start.', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true, ...over })
const BUG = {
  id: ID, project_id: PROJECT, project_name: 'Tally', description: 'The total is wrong after I save.', user_category: 'bug', environment: { url: 'https://example.com/save' },
  console_logs: [{ level: 'error', message: 'TypeError: total is undefined at save.ts:4', stack: 'TypeError: total is undefined\n at save (src/save.ts:4:1)', timestamp: 1 }],
  stage1_classification: { category: 'bug' }, stage2_analysis: { rootCause: 'The list reads a replica.', suggestedFix: 'Read the primary.' },
  category: 'bug', severity: 'high', title: 'Total stale after save', summary: 'Total stale after save', status: 'classified', source: 'widget', reporter_kind: 'end_user',
  reporter_token_hash: 'rk1_' + 'a'.repeat(64), created_at: '2026-12-10T00:00:00Z', classified_at: '2026-12-10T00:01:00Z', fix_attempts: [], bug_state: state({}),
}
const PR = { id: FIX, agent: 'cursor_cloud', status: 'completed', pr_url: 'https://github.com/acme/tally/pull/7', pr_number: 7, pr_state: 'open', merged_at: null, check_run_conclusion: 'success', check_run_status: 'completed', started_at: '2026-12-10T01:00:00Z' }
const READY = { status: 'fixing', fix_attempts: [PR], bug_state: state({ state: 'ready_to_review', label: 'Ready to review', line: 'Its checks passed.', action: { kind: 'review_pr', label: 'Review the pull request', url: PR.pr_url }, fix_offered: false }) }

let host: HTMLDivElement
let root: Root
const pane = { onChanged: vi.fn(), onSeen: vi.fn(), onDecided: vi.fn(() => true) } satisfies BugPane
beforeEach(() => {
  Object.assign(m, { role: 'owner', refuse: '', why: 'Not now.', sent: [], toasts: [] })
  m.reload.mockClear()
  pane.onChanged.mockClear()
  pane.onSeen.mockClear()
  pane.onDecided.mockReset().mockReturnValue(true)
  localStorage.clear()
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media.includes('639.98'), media, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve() })
}
const Pane = () => <><Outlet context={pane} /><div id={OPEN_BUG_FOOT_ID} /></>
async function open(over: object = {}) {
  m.report = { ...BUG, ...over }
  await act(async () => root.render(<MemoryRouter initialEntries={[`/reports/${ID}?project=${PROJECT}`]}><Routes><Route path="/reports" element={<Pane />}><Route path=":id" element={<ReportDetailPage />} /></Route></Routes></MemoryRouter>))
  await settle()
}
const foot = () => host.querySelector<HTMLElement>(`#${OPEN_BUG_FOOT_ID}`)!
const words = (e: Element) => e.textContent!.replace(/\s+/g, ' ').trim()
const steps = () => [...foot().querySelectorAll('button, a')].map(words)
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')
const press = async (box: ParentNode | null, text: string) => {
  const b = [...(box?.querySelectorAll<HTMLElement>('button, a') ?? [])].find((x) => words(x) === text)
  expect(b, text).toBeTruthy()
  await act(async () => { b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
  await settle()
}

it('opening the bug itself counts as having read the reporter’s answer', async () => {
  await open()
  expect(pane.onSeen).toHaveBeenCalledWith(ID)
})

describe('at the foot of a bug that needs a decision', () => {
  it('Fix it leads, the other two stay in sight, and the app is named', async () => {
    await open()
    expect(steps()).toEqual(['Fix it', 'Not a code bug', 'Copy the fix prompt'])
    expect(foot().querySelectorAll('[data-button-strength="main"]')).toHaveLength(1)
    expect(host.querySelector('[data-testid="bug-app"]')?.textContent).toBe('Tally')
  })

  it('where no fix can start, copying the prompt is the first step', async () => {
    await open({ bug_state: state({ fix_offered: false }) })
    expect(steps()).toEqual(['Copy the fix prompt', 'Not a code bug'])
  })

  // A sentry bug with no stack: the line says "dismiss it", so the button here is named that.
  it('with nothing for an agent to change, the evidence leads and Dismiss is the one way to close it', async () => {
    await open({ console_logs: [], source: 'sentry', stage2_analysis: {}, reporter_kind: undefined })
    expect(steps()).toEqual(['Check the evidence', 'Dismiss'])
    await press(foot(), 'Dismiss')
    await press(dialog(), 'Dismiss')
    expect(pane.onDecided).toHaveBeenCalledWith({ reportId: ID, app: 'Tally', kind: 'closed', line: expect.stringMatching(/^Dismissed\./) })
    expect(m.toasts).toEqual([])
  })

  it('a viewer sees no step at all', async () => {
    m.role = 'viewer'
    await open()
    expect(steps()).toEqual([])
    await open(READY)
    expect(steps().join()).not.toContain('Merge')
    expect(steps().join()).not.toContain('Ask for changes')
  })
})

describe('a fix', () => {
  it('counts once the server has started it, with the run that Stop ends', async () => {
    await open()
    await press(foot(), 'Fix it')
    expect(pane.onDecided).not.toHaveBeenCalled()
    await press(dialog(), 'Start a fix')
    expect(pane.onDecided).toHaveBeenCalledTimes(1)
    expect(pane.onDecided).toHaveBeenCalledWith({ reportId: ID, app: 'Tally', kind: 'fix', dispatchId: 'd-1' })
  })

  it('does not count when the server refuses it', async () => {
    m.refuse = '/dispatch'
    await open()
    await press(foot(), 'Fix it')
    const note = () => document.querySelector<HTMLTextAreaElement>('[data-testid="dispatch-instructions"]')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note(), 'Keep the public API')
      note()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await press(dialog(), 'Start a fix')
    expect(m.sent.map((s) => s.path)).toEqual(['/v1/admin/fixes/dispatch'])
    expect(pane.onDecided).not.toHaveBeenCalled()
    // The note can be 8,000 characters long: it stays for another try, with the reason.
    expect(note()?.value).toBe('Keep the public API')
    expect(m.toasts).toEqual(['error: Fix not started'])
  })

  it('refused after the person went on, it says so', async () => {
    m.refuse = '/dispatch'
    await open()
    await press(foot(), 'Fix it')
    const b = [...dialog()!.querySelectorAll('button')].find((x) => words(x) === 'Start a fix')!
    act(() => { b.click() })
    act(() => root.render(<p>The next bug</p>))
    await settle()
    expect(m.toasts.filter((t) => t.startsWith('error'))).toHaveLength(1)
  })
})

describe('a close', () => {
  it('counts once the server took it, and the page does not say it a second time', async () => {
    await open()
    await press(foot(), 'Not a code bug')
    await press(dialog(), 'Close it')
    expect(pane.onDecided).toHaveBeenCalledWith({ reportId: ID, app: 'Tally', kind: 'closed', line: expect.stringContaining('Closed as not a code bug') })
    expect(m.toasts).toEqual([])
    expect(m.reload).not.toHaveBeenCalled()
  })

  it('stays open with the reason when the server refuses it', async () => {
    m.refuse = '/reports/'
    await open()
    await press(foot(), 'Not a code bug')
    await press(dialog(), 'Close it')
    expect(dialog()?.textContent).toContain('Not closed: Not now.')
    expect(pane.onDecided).not.toHaveBeenCalled()
  })

  it('says it and reads the bug again where nobody goes on to a next one', async () => {
    pane.onDecided.mockReturnValue(false)
    await open()
    await press(foot(), 'Not a code bug')
    await press(dialog(), 'Close it')
    expect(m.toasts).toHaveLength(1)
    expect(m.reload).toHaveBeenCalled()
  })

  it('opening a closed bug again is no decision', async () => {
    await open({ status: 'dismissed', bug_state: state({ state: 'closed', label: 'Closed', line: 'Closed.', action: { kind: 'none', label: '' }, fix_offered: false }) })
    expect(steps()).toEqual(['Reopen'])
    await press(foot(), 'Reopen')
    await press(dialog(), 'Reopen')
    expect(m.sent).toHaveLength(1)
    expect(pane.onDecided).not.toHaveBeenCalled()
  })
})

describe('a pull request that is ready', () => {
  it('Merge and Ask for changes stand at the foot, and Merge asks with everything it asks on a wide screen', async () => {
    await open(READY)
    expect(steps()).toEqual(['Merge', 'Ask for changes'])
    // Once on the page, not a second time further down.
    expect([...host.querySelectorAll('button')].filter((b) => /^Merge/.test(words(b)))).toHaveLength(1)
    expect(host.querySelectorAll('[data-testid="fix-ask-for-changes"]')).toHaveLength(1)
    await press(foot(), 'Merge')
    expect(dialog()?.textContent).toContain('Merge PR #7')
    expect(dialog()?.querySelector('[data-testid="fix-gate-checklist"], [data-testid="fix-gate-local"]') ?? dialog()?.textContent?.includes('checks')).toBeTruthy()
    await press(dialog(), 'Squash merge →')
    expect(pane.onDecided).toHaveBeenCalledWith({ reportId: ID, app: 'Tally', kind: 'merged' })
    expect(m.toasts).toEqual([])
  })

  it('a refused merge stays in its sheet with the reason', async () => {
    m.refuse = '/merge'
    await open(READY)
    await press(foot(), 'Merge')
    await press(dialog(), 'Squash merge →')
    expect(dialog()?.textContent).toContain('Not now.')
    expect(pane.onDecided).not.toHaveBeenCalled()
  })

  it('without a network its button still works, and the sheet says that nothing is sent later', async () => {
    Object.assign(m, { refuse: '/merge', why: NOT_SENT })
    await open(READY)
    await press(foot(), 'Merge')
    await press(dialog(), 'Squash merge →')
    expect(dialog()?.textContent).toContain('This is not sent later by itself')
    expect(pane.onDecided).not.toHaveBeenCalled()
  })

  it('while the review holds it, the foot leads to the reasons and never merges', async () => {
    await open({ ...READY, bug_state: state({ state: 'needs_you', label: 'Needs you', line: 'The review says not to merge.', action: { kind: 'review_pr', label: 'Read the review', url: PR.pr_url }, fix_offered: false }) })
    expect(steps()).toEqual(['Read the review'])
  })
})

describe('an answer from the coding agent', () => {
  it('its choices stand at the foot, and closing counts', async () => {
    await open({ bug_state: state({ state: 'needs_you', label: 'Needs you', line: 'The coding agent says it is fixed.', action: { kind: 'none', label: '' }, agent_verdict: 'already_fixed', fix_offered: false }) })
    expect(steps()[0]).toBe('It is fixed: close')
    await press(foot(), 'It is fixed: close')
    await press(dialog(), 'Close as fixed')
    expect(pane.onDecided).toHaveBeenCalledWith({ reportId: ID, app: 'Tally', kind: 'closed', line: expect.stringContaining('Closed as fixed') })
    expect(m.toasts).toEqual([])
  })

  it('leads with the close where the list did: Sentry is quiet since', async () => {
    await open({ bug_state: state({ state: 'needs_you', label: 'Needs you', line: 'It stopped.', action: { kind: 'none', label: '' }, agent_verdict: 'needs_human', sentry_quiet: { state: 'resolved', since: '2026-12-11T00:00:00Z' }, fix_offered: false }) })
    expect(steps()[0]).toMatch(/^Close: not seen since \d+ Dec( 2026)?$/)
    expect(document.querySelector('[data-testid="bug-state-sentry-quiet"]')?.textContent).toContain('Resolved in Sentry on')
  })

  it('a refused close does not count', async () => {
    m.refuse = '/reports/'
    await open({ bug_state: state({ state: 'needs_you', label: 'Needs you', line: 'The coding agent says it is fixed.', action: { kind: 'none', label: '' }, agent_verdict: 'already_fixed', fix_offered: false }) })
    await press(foot(), 'It is fixed: close')
    await press(dialog(), 'Close as fixed')
    expect(pane.onDecided).not.toHaveBeenCalled()
    expect(m.toasts).toEqual(['error: Not now.'])
  })

  it('an answer that starts the next try counts as a fix', async () => {
    await open({ bug_state: state({ state: 'needs_you', label: 'Needs you', line: 'It stopped.', action: { kind: 'none', label: '' }, agent_verdict: 'needs_human', fix_offered: false }) })
    await press(foot(), 'Retry')
    await press(dialog(), 'Retry')
    expect(pane.onDecided).toHaveBeenCalledWith({ reportId: ID, app: 'Tally', kind: 'fix', dispatchId: 'd-1' })
  })
})

it('a refused reopen keeps the dialog and the typed reason, and the bug stays closed', async () => {
  m.refuse = '/reports/'
  m.why = 'Your role can read this bug but not change it.'
  await open({ status: 'dismissed', bug_state: state({ state: 'dismissed', label: 'Closed', line: 'Closed: not a code bug.', action: { kind: 'none', label: '' }, fix_offered: false }) })
  await press(document, 'Reopen')
  const why = () => document.querySelector<HTMLTextAreaElement>('[data-testid="bug-state-reopen-reason"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(why(), 'It is back in 2.4')
    why()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press(dialog(), 'Reopen')
  expect(m.sent.at(-1)?.body).toEqual({ status: 'reopened', note: 'It is back in 2.4' })
  expect(why()?.value).toBe('It is back in 2.4')
  expect(m.toasts).toEqual(['error: Not saved'])
})
