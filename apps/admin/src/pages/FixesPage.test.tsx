/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/FixesPage.test.tsx
 * PURPOSE: /fixes console QA group C, on the real page.
 *   94   `/fixes?status=failed` (banner, alert, tile) opens the failed list.
 *        `?tab=pipeline` (server link, old bookmarks) opens In flight.
 *   96   A single-row Retry asks first; it spends LLM budget.
 *   241  The retry dialog defaults to the failed attempt's own agent and
 *        sends it as `agentOverride`.
 *   92   Each row has its own selection checkbox.
 *   93   A "Common causes" chip narrows the failed list to that cause.
 *        PR open counts attempts with an open PR whatever CI says, as /repo does.
 *   91   The header counts every attempt, and older ones can be loaded.
 *   Journeys 2026-10-27: Ready to merge (a merge verdict on the current
 *        commit, CI green) with "Merge when ready", and stopped reports grouped
 *        by reason with Retry beside each reason; the header has no bulk paid
 *        Retry.
 *   ADR 0069 (2026-11-24): Fixes is a list of fixes. Ready to merge shows only
 *        when there are any; the release train, merge queue, "Decide for me",
 *        the stopped reasons and the requests stopped without a PR sit in one
 *        "Automation" section, closed by default and remembered; each row has
 *        one action; tab labels carry no model names.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixAttempt } from '../components/fixes/types'
import { EMPTY_FIXES_STATS } from '../components/fixes/FixesStatsTypes'

function fix(over: Partial<FixAttempt>): FixAttempt {
  return {
    id: 'f1',
    report_id: 'r1',
    agent: 'cursor_cloud',
    status: 'failed',
    started_at: '2026-10-03T09:00:00Z',
    report_fix_state: 'failed',
    is_latest_attempt: true,
    retryable: true,
    error: 'Cursor API error 500: upstream',
    report_title: 'Checkout button does nothing',
    ...over,
  } as FixAttempt
}

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  projectId: 'p1',
  fixes: [] as unknown[],
  total: 0,
  dispatches: [] as unknown[],
  summary: null as Record<string, unknown> | null,
  pageSummary: null as string | null,
  renderPosture: false,
  stats: null as Record<string, unknown> | null,
  pipeline: null as unknown,
}))

vi.mock('../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    // The stats read, and the pipeline read (null unless a test sets it).
    data: path?.startsWith('/v1/admin/pipeline')
      ? mocks.pipeline
      : { ...EMPTY_FIXES_STATS, hasAnyProject: true, ...(mocks.stats ?? {}) },
    loading: false,
    error: null,
    reload: vi.fn(),
    lastFetchedAt: null,
    isValidating: false,
  }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({
  usePublishPageContext: (ctx: { summary?: string } | null) => {
    mocks.pageSummary = ctx?.summary ?? null
  },
}))
vi.mock('../lib/usePlatformIntegrations', () => ({ usePlatformIntegrations: () => ({ traceUrl: () => null }) }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'App' } }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => mocks.projectId }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/track', () => ({ trackSelf: vi.fn() }))
// The "How a fix starts" card (0 fixes) reads the dispatch preflight.
vi.mock('../lib/useDispatchPreflight', () => ({
  useDispatchPreflight: () => ({ loading: false, ready: false, error: null, checks: [{ key: 'github', ready: false }], failing: [], reload: vi.fn(), repoUrl: null }),
}))
vi.mock('../components/PagePosture', () => ({
  PagePosture: ({ slots }: { slots: Array<{ show?: boolean; children?: unknown }> }) => {
    if (!mocks.renderPosture) return null
    return createElement(
      'div',
      { 'data-testid': 'posture' },
      slots
        .filter((slot) => slot.show !== false)
        .map((slot, i) => createElement('div', { key: i }, slot.children as never)),
    )
  },
  POSTURE_PRIORITY: { status: 0, recommended: 10, heroOrSnapshot: 20, guide: 30, nudge: 5 },
}))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ children }: { children?: unknown }) => createElement('div', { 'data-testid': 'header' }, children as never),
}))

import { FixesPage } from './FixesPage'
import { ToastProvider } from '../lib/toast'
import { comprehensionProblems } from '../lib/comprehension'

Element.prototype.scrollIntoView ??= () => {}

let host: HTMLDivElement
let root: Root
let currentSearch = ''

function LocationProbe() {
  const loc = useLocation()
  currentSearch = loc.search
  return null
}

beforeEach(() => {
  mocks.dispatches = []
  mocks.summary = null
  mocks.pageSummary = null
  mocks.renderPosture = false
  mocks.stats = null
  mocks.pipeline = null
  // Automation remembers open/closed in localStorage: start every test closed.
  window.localStorage.clear()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia
  mocks.projectId = 'p1'
  mocks.apiFetch.mockReset()
  mocks.apiFetch.mockImplementation(async (path: string) => {
    if (path.startsWith('/v1/admin/fixes?')) {
      const offset = Number(new URLSearchParams(path.split('?')[1]).get('offset') ?? 0)
      return { ok: true, data: { fixes: offset === 0 ? mocks.fixes : [fix({ id: 'old1', report_id: 'r9', retryable: false })], total: mocks.total } }
    }
    if (path === '/v1/admin/fixes/dispatches') return { ok: true, data: { dispatches: mocks.dispatches } }
    if (path === '/v1/admin/fixes/summary') return { ok: true, data: mocks.summary }
    if (path === '/v1/admin/fixes/dispatch') return { ok: true, data: { dispatchId: 'd1' } }
    if (path.includes('/cursor-payers')) return { ok: true, data: { cursor: true, auto: true, note: null, accounts: [{ id: 'k1', label: 'First', remaining: 80 }, { id: 'k2', label: 'Second', remaining: 12 }] } }
    // R4-2: "Verify it's you" reads the person's authenticator apps (none here; hosted offers no passkeys).
    if (path === '/v1/admin/me/person-proof') return { ok: true, data: { factors: [], hasFactor: false, canProve: false, pending: [], windowSeconds: 120, alertsSent: 0, passkeys: false, agent: false } }
    return { ok: true, data: null }
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function flush() {
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve() })
}

async function render(url: string) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [url] },
        createElement(
          ToastProvider,
          null,
          createElement(Routes, null, createElement(Route, {
            path: '/fixes',
            element: createElement('div', null, createElement(LocationProbe), createElement(FixesPage)),
          })),
        ),
      ),
    )
  })
  await flush()
}

const EMPTY_SUMMARY = {
  total: 1,
  completed: 0,
  failed: 0,
  inProgress: 0,
  prsOpen: 0,
  prsCiPassing: 0,
  days: [] as { day: string; total: number; completed: number; failed: number }[],
  failureBreakdown: [] as { category: string; count: number }[],
}

function buttons(label: string): HTMLButtonElement[] {
  return [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label) as HTMLButtonElement[]
}
function click(el: Element | undefined | null) {
  if (!el) throw new Error('element not found')
  act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}
/** The Automation section's toggle (ADR 0069). */
function automationToggle(): HTMLButtonElement | null {
  return document.querySelector('[data-testid="fixes-automation"] button[aria-expanded]')
}
async function openAutomation() {
  const toggle = automationToggle()
  if (toggle?.getAttribute('aria-expanded') !== 'true') click(toggle)
  await flush()
}

describe('FixesPage — switching apps (2026-11-16, live)', () => {
  it("drops the old app's attempts and loads the new app's", async () => {
    mocks.fixes = [fix({ id: 'a1', report_title: 'Old app bug' })]
    mocks.total = 1
    await render('/fixes')
    expect(document.body.textContent).toContain('Old app bug')
    const loadsBefore = mocks.apiFetch.mock.calls.filter(([p]) => String(p).startsWith('/v1/admin/fixes?')).length
    mocks.projectId = 'p2'
    mocks.fixes = [fix({ id: 'b1', report_id: 'r2', report_title: 'New app bug' })]
    await render('/fixes')
    const loadsAfter = mocks.apiFetch.mock.calls.filter(([p]) => String(p).startsWith('/v1/admin/fixes?')).length
    expect(loadsAfter).toBeGreaterThan(loadsBefore)
    expect(document.body.textContent).toContain('New app bug')
    expect(document.body.textContent).not.toContain('Old app bug')
  })
})

describe('FixesPage', () => {
  it('QA 94: a status link opens the failed list on Attempts', async () => {
    mocks.fixes = [fix({})]
    mocks.total = 1
    await render('/fixes?status=failed')
    expect(document.querySelector('[data-testid="fixes-bulk-action-bar"]')).not.toBeNull()
    expect(document.body.textContent).toContain('Checkout button does nothing')
  })

  it('QA 96 + 241: row Retry asks first and sends the failed attempt’s agent', async () => {
    mocks.fixes = [fix({})]
    mocks.total = 1
    await render('/fixes')
    const rowRetry = buttons('Retry').find((b) => b.closest('tr'))
    click(rowRetry)
    expect(document.body.textContent).toContain('Retry this fix?')
    const select = document.querySelector('select[aria-label="Agent for the retry"]') as HTMLSelectElement
    expect(select.value).toBe('cursor_cloud')
    expect(mocks.apiFetch.mock.calls.some(([p]) => p === '/v1/admin/fixes/dispatch')).toBe(false)

    await flush()
    click(buttons('Retry').find((b) => !b.closest('tr')))
    await flush()
    const call = mocks.apiFetch.mock.calls.find(([p]) => p === '/v1/admin/fixes/dispatch')
    expect(JSON.parse((call?.[1] as RequestInit).body as string)).toMatchObject({ reportId: 'r1', agentOverride: 'cursor_cloud' })
  })

  it('a fix row names the Cursor account that paid', async () => {
    mocks.fixes = [fix({ payer_label: 'Second' })]
    mocks.total = 1
    await render('/fixes')
    expect(document.querySelector('tr [data-testid="fix-row-payer"]')?.textContent).toMatch(/ · Second$/)
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('Retry sends the Cursor account the person picks, and an agent that is not Cursor sends none', async () => {
    mocks.fixes = [fix({})]
    mocks.total = 1
    await render('/fixes')
    expect(mocks.apiFetch.mock.calls.some(([p]) => String(p).includes('/cursor-payers'))).toBe(false)
    const sent = () => mocks.apiFetch.mock.calls.filter(([p]) => p === '/v1/admin/fixes/dispatch').map(([, i]) => JSON.parse((i as RequestInit).body as string))
    const set = (label: string, value: string) =>
      act(() => {
        const el = document.querySelector(label) as HTMLSelectElement
        el.value = value
        el.dispatchEvent(new Event('change', { bubbles: true }))
      })
    click(buttons('Retry').find((b) => b.closest('tr')))
    await flush()
    set('[data-testid="who-pays"]', 'k2')
    click(buttons('Retry').find((b) => !b.closest('tr')))
    await flush()
    expect(sent()[0]).toMatchObject({ agentOverride: 'cursor_cloud', cursorKeyId: 'k2' })
    click(buttons('Retry').find((b) => b.closest('tr')))
    await flush()
    set('select[aria-label="Agent for the retry"]', 'claude_code')
    expect(document.querySelector('[data-testid="who-pays"]')).toBeNull()
    click(buttons('Retry').find((b) => !b.closest('tr')))
    await flush()
    expect(sent()[1]).toEqual({ reportId: 'r1', projectId: 'p1', agentOverride: 'claude_code' })
  })

  it('QA 92: each row can be selected on its own', async () => {
    mocks.fixes = [fix({ id: 'a', report_id: 'r1' }), fix({ id: 'b', report_id: 'r2', report_title: 'Login loops' })]
    mocks.total = 2
    await render('/fixes')
    const box = document.querySelector('input[aria-label="Select the fix for Login loops"]') as HTMLInputElement
    click(box)
    expect(document.body.textContent).toContain('1 selected')
  })

  it('freezes row selection while a bulk retry runs against its start-time selection', async () => {
    mocks.fixes = [fix({ id: 'a', report_id: 'r1' }), fix({ id: 'b', report_id: 'r2', report_title: 'Login loops' })]
    mocks.total = 2
    let release: (v: unknown) => void = () => {}
    const base = mocks.apiFetch.getMockImplementation()!
    mocks.apiFetch.mockImplementation(async (path: string, init?: RequestInit) =>
      path === '/v1/admin/fixes/dispatch'
        ? new Promise((resolve) => { release = () => resolve({ ok: true, data: { dispatchId: 'd1' } }) })
        : base(path, init),
    )
    await render('/fixes')
    const box = () => document.querySelector('input[aria-label="Select the fix for Login loops"]') as HTMLInputElement
    click(box())
    click(buttons('Retry 1').find((b) => b.closest('[data-testid="fixes-bulk-action-bar"]')))
    await flush()
    click(buttons('Retry').find((b) => !b.closest('tr')))
    await flush()
    expect(box().disabled).toBe(true)
    await act(async () => { release(null) })
    await flush()
    expect(box().disabled).toBe(false)
  })

  it('a selection sent again says how many went and why the rest did not, and tries only those again', async () => {
    mocks.fixes = [fix({ id: 'a', report_id: 'r1' }), fix({ id: 'b', report_id: 'r2', report_title: 'Login loops' })]
    mocks.total = 2
    const sent: string[] = []
    let refuse = true
    const base = mocks.apiFetch.getMockImplementation()!
    mocks.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path !== '/v1/admin/fixes/dispatch') return base(path, init)
      const { reportId } = JSON.parse(init!.body as string) as { reportId: string }
      sent.push(reportId)
      return refuse && reportId === 'r2' ? { ok: false, error: { code: 'BUSY', message: 'A fix is already running for this report.' } } : { ok: true, data: { dispatchId: 'd1' } }
    })
    await render('/fixes')
    for (const box of document.querySelectorAll<HTMLInputElement>('input[aria-label^="Select the fix for"]')) click(box)
    click(buttons('Retry 2').find((b) => b.closest('[data-testid="fixes-bulk-action-bar"]')))
    await flush()
    click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim().startsWith('Retry')))
    await flush()
    expect(sent.sort()).toEqual(['r1', 'r2'])
    expect(document.body.textContent).toContain('Sent 1 of 2 fixes again')
    expect(document.body.textContent).toContain('1 was not sent. A fix is already running for this report.')
    refuse = false
    sent.length = 0
    click(buttons('Try again→')[0])
    await flush()
    expect(sent).toEqual(['r2'])
    expect(document.body.textContent).toContain('Sent 1 fix again')
  })

  it('the tab title counts every attempt, not the loaded page (2026-11-20)', async () => {
    // It read "200 fixes · 228 failed": 200 loaded of 639 attempts, beside a count of stopped reports.
    mocks.fixes = [fix({ id: 'a', status: 'pending', report_fix_state: 'in_flight', retryable: false })]
    mocks.total = 639
    mocks.summary = { ...EMPTY_SUMMARY, inProgress: 1 }
    await render('/fixes')
    expect(mocks.pageSummary).toMatch(/^639 attempts: 1 running now, \d+ stopped$/)
  })

  it('a pending attempt is in flight in the tab title and the filter', async () => {
    mocks.fixes = [fix({ id: 'a', status: 'pending', report_fix_state: 'in_flight', retryable: false })]
    mocks.total = 1
    mocks.summary = { ...EMPTY_SUMMARY, inProgress: 1 }
    await render('/fixes')
    expect(mocks.pageSummary).toContain('1 running now')
    const segments = [...document.querySelectorAll('[aria-label="Filter fix attempts by status"] [role="radio"]')]
    expect(segments.find((b) => b.textContent?.startsWith('Running'))?.textContent).toBe('Running1')
    click(segments.find((b) => b.textContent?.startsWith('Running')))
    const selected = document.querySelector('[aria-label="Filter fix attempts by status"] [aria-checked="true"]')
    expect(selected?.textContent).toContain('Running')
    expect(document.body.textContent).toContain('Checkout button does nothing')
  })

  it('a live attempt on an already-resolved report stays in the In flight filter', async () => {
    mocks.fixes = [fix({
      id: 'a',
      status: 'running',
      report_fix_state: 'resolved',
      report_status: 'fixed',
      retryable: false,
      report_title: 'Still running',
    })]
    mocks.total = 1
    mocks.summary = { ...EMPTY_SUMMARY, inProgress: 0 }
    await render('/fixes?status=inflight')
    expect(mocks.pageSummary).toContain('1 running now')
    expect(document.body.textContent).toContain('Still running')
  })

  it('a queued dispatch with no attempt yet counts in the title', async () => {
    mocks.fixes = [fix({ id: 'a', status: 'failed' })]
    mocks.total = 1
    mocks.summary = { ...EMPTY_SUMMARY, inProgress: 0 }
    mocks.dispatches = [{
      id: 'd1',
      project_id: 'p1',
      report_id: 'r-queued',
      status: 'queued',
      created_at: '2026-10-31T00:00:00Z',
    }]
    await render('/fixes')
    expect(mocks.pageSummary).toContain('1 running now')
  })

  it('a running fix is in the tab title, and the status line has nothing to say', async () => {
    mocks.renderPosture = true
    mocks.fixes = [fix({ id: 'a', status: 'pending', report_fix_state: 'in_flight', retryable: false })]
    mocks.total = 1
    mocks.summary = { ...EMPTY_SUMMARY, inProgress: 0 }
    await render('/fixes')
    expect(mocks.pageSummary).toContain('1 running now')
    expect(document.querySelector('[aria-label="Fixes status"]')).toBeNull()
  })

  it('the All list does not call shipped or failed rows drafts', async () => {
    mocks.fixes = [
      fix({
        id: 'a',
        status: 'completed',
        pr_state: 'merged',
        merged_at: '2026-10-04T00:00:00Z',
        report_fix_state: 'resolved',
        retryable: false,
        report_title: 'Shipped fix',
      }),
      fix({ id: 'b', report_id: 'r2', report_title: 'Still broken' }),
    ]
    mocks.total = 2
    await render('/fixes')
    expect(document.body.textContent).toContain('2 fixes — tap a row for details')
    expect(document.body.textContent).not.toContain('draft fix')
  })

  it('QA 94: the old pipeline tab link opens the Running (in flight) filter', async () => {
    mocks.fixes = [fix({ id: 'a', status: 'running', report_fix_state: 'in_flight' }), fix({ id: 'b', report_id: 'r2', report_title: 'Login loops' })]
    mocks.total = 2
    await render('/fixes?tab=pipeline')
    const inflight = document.querySelector('[role="radiogroup"][aria-label="Filter fix attempts by status"] [aria-checked="true"]')
    expect(inflight?.textContent).toContain('Running')
    expect(document.body.textContent).not.toContain('Login loops')
  })

  it('PR open counts an open PR with red CI, like Pull requests', async () => {
    mocks.fixes = [fix({ id: 'a', status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_state: 'open', check_run_conclusion: 'failure', report_fix_state: 'failed' })]
    mocks.total = 1
    await render('/fixes')
    const segments = [...document.querySelectorAll('[aria-label="Filter fix attempts by status"] [role="radio"]')]
    expect(segments.find((b) => b.textContent?.startsWith('PR open'))?.textContent).toBe('PR open1')
    expect(segments.find((b) => b.textContent?.startsWith('Stopped'))?.textContent).toBe('Stopped1')
  })

  // ADR 0118 comprehension guard, ADR 0131 N4: the queue with a red PR, a
  // green PR, a PR whose CI still runs and a stopped attempt reads.
  it('the Fixes queue reads: no sentence twice, no raw id, no off-vocabulary status word', async () => {
    mocks.renderPosture = true
    const open = (id: string, n: number, conclusion: string | null, title: string) =>
      fix({ id, report_id: `r-${id}`, status: 'completed', pr_url: `https://github.com/o/r/pull/${n}`, pr_state: 'open', check_run_conclusion: conclusion, report_fix_state: 'pr_open', retryable: false, error: undefined, report_title: title })
    mocks.fixes = [
      open('a', 1, 'failure', 'Checkout button does nothing'),
      open('b', 2, 'success', 'Login loops'),
      open('c', 3, null, 'Avatar upload hangs'),
      fix({ id: 'd', report_id: 'r-d', report_title: 'Search returns nothing' }),
    ]
    mocks.total = 4
    mocks.summary = { ...EMPTY_SUMMARY, total: 4 }
    await render('/fixes')
    expect(document.body.textContent).toContain('Avatar upload hangs')
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('Approved lists only open PRs the review said to merge (?status=review_merge)', async () => {
    const pr = (n: number) => ({ status: 'completed', pr_url: `https://github.com/o/r/pull/${n}`, pr_state: 'open' as const, report_fix_state: 'pr_open' as const })
    mocks.fixes = [
      fix({ id: 'a', report_id: 'r1', report_title: 'Approved fix', review_verdict: 'merge', ...pr(1) }),
      fix({ id: 'b', report_id: 'r2', report_title: 'Held fix', review_verdict: 'hold', ...pr(2) }),
      fix({ id: 'c', report_id: 'r3', report_title: 'Merged fix', review_verdict: 'merge', status: 'completed', pr_url: 'https://github.com/o/r/pull/3', pr_state: 'merged' as const, merged_at: '2026-10-22T00:00:00Z' }),
    ]
    mocks.total = 3
    await render('/fixes?status=review_merge')
    const segments = [...document.querySelectorAll('[aria-label="Filter fix attempts by status"] [role="radio"]')]
    expect(segments.find((b) => b.textContent?.startsWith('Approved'))?.textContent).toBe('Approved1')
    // ADR 0069: no model names in the tab labels.
    expect(segments.some((b) => /Opus|Claude|GPT/.test(b.textContent ?? ''))).toBe(false)
    expect(document.body.textContent).toContain('Approved fix')
    expect(document.body.textContent).not.toContain('Held fix')
    expect(document.body.textContent).not.toContain('Merged fix')
  })

  it('?report= (Report by voice link) narrows the list to that report', async () => {
    mocks.fixes = [fix({ id: 'a', report_id: 'r1' }), fix({ id: 'b', report_id: 'r2', report_title: 'Login loops' })]
    mocks.total = 2
    await render('/fixes?report=r2')
    expect(document.body.textContent).toContain('Login loops')
    expect(document.body.textContent).not.toContain('Checkout button does nothing')
  })

  it('QA 93: a cause chip narrows the failed list to it', async () => {
    mocks.fixes = [
      fix({ id: 'a', report_id: 'r1', failure_category: 'ci_failed' } as Partial<FixAttempt>),
      fix({ id: 'b', report_id: 'r2', report_title: 'Login loops', error: 'Embedding API error: 401', failure_category: 'credential' } as Partial<FixAttempt>),
    ]
    mocks.total = 2
    await render('/fixes?status=failed')
    const chip = [...document.querySelectorAll('button')].find((b) => b.getAttribute('title')?.startsWith('Show the 1 failed fix'))
    click(chip)
    await flush()
    expect(new URLSearchParams(currentSearch).get('status')).toBe('failed')
    expect(new URLSearchParams(currentSearch).get('cause')).not.toBeNull()
    expect(document.body.textContent).toContain('Cause')
  })

  it('QA 91: counts every attempt and loads older ones', async () => {
    mocks.fixes = [fix({})]
    mocks.total = 2
    await render('/fixes')
    expect(document.querySelector('[data-testid="header"]')?.textContent).toContain('1 of 2 attempts')
    expect(document.querySelector('[aria-label="Filter fix attempts by status"]')?.textContent).toMatch(/^Newest1/)
    click(buttons('Load 1 older')[0])
    await flush()
    expect(mocks.apiFetch.mock.calls.some(([p]) => String(p).includes('offset=1'))).toBe(true)
    // The whole list is loaded: the "All 2" filter says it, the header does not repeat it.
    expect(document.querySelector('[data-testid="header"]')?.textContent).not.toContain('attempts')
    expect(document.querySelector('[aria-label="Filter fix attempts by status"]')?.textContent).toMatch(/^All2/)
  })

  describe('what the page shows first (journeys 2026-10-27)', () => {
    const open = (n: number, over: Partial<FixAttempt> = {}) =>
      fix({
        id: `pr${n}`,
        report_id: `r${n}`,
        report_title: `Fix ${n}`,
        status: 'completed',
        pr_url: `https://github.com/o/r/pull/${n}`,
        pr_number: n,
        pr_state: 'open',
        report_fix_state: 'pr_open',
        retryable: false,
        commit_sha: `head${n}`,
        check_run_conclusion: 'success',
        review_verdict: 'merge',
        review_head_sha: `head${n}`,
        ...over,
      })

    it('lists Ready to merge only for an Opus merge on the current commit with CI green, and queues them', async () => {
      mocks.fixes = [
        open(1),
        open(2, { review_head_sha: 'older' }),
        open(3, { check_run_conclusion: 'failure' }),
        open(4, { review_verdict: 'hold' }),
      ]
      mocks.total = 4
      await render('/fixes')
      const list = document.querySelector('[data-testid="fixes-ready-list"]')!
      expect(list.textContent).toContain('Fix 1')
      expect(list.textContent).not.toContain('Fix 2')
      expect(list.textContent).not.toContain('Fix 3')
      expect(list.textContent).not.toContain('Fix 4')
      click(document.querySelector('[data-testid="fixes-ready-queue-all"]'))
      await flush()
      // Behaviour change (R4-2): "Verify it's you" lists the fixes first; nothing is queued until the
      // person verifies or saves without it (then the merges are unverified).
      expect(mocks.apiFetch.mock.calls.some(([p]) => p === '/v1/admin/merge-queue')).toBe(false)
      expect(document.querySelector('[data-testid="verify-its-you-items"]')!.textContent).toContain('#1')
      click(document.querySelector('[data-testid="verify-its-you-skip"]'))
      await flush()
      const call = mocks.apiFetch.mock.calls.find(([p]) => p === '/v1/admin/merge-queue')
      expect(JSON.parse((call?.[1] as RequestInit).body as string)).toEqual({ fixIds: ['pr1'] })
    })

    it('draws the merge queue as a stage train, with a held reason as a plain-word chip (2026-11-18)', async () => {
      mocks.fixes = [open(1)]
      mocks.total = 1
      const base = mocks.apiFetch.getMockImplementation()!
      mocks.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
        if (path.startsWith('/v1/admin/merge-queue?')) {
          return {
            ok: true,
            data: {
              rows: [
                { id: 'q1', fix_attempt_id: 'pr1', project_id: 'p1', repo: 'o/r', pr_number: 1, state: 'blocked', detail: 'The follow-up Cursor key cannot be used here (key_used_up).', head_sha: null, queued_at: '2026-11-18T00:00:00Z', updated_at: '2026-11-18T00:00:00Z', merged_at: null, conflict_agents: 0 },
                { id: 'q2', fix_attempt_id: 'pr2', project_id: 'p1', repo: 'o/r', pr_number: 2, state: 'queued', detail: null, head_sha: null, queued_at: '2026-11-18T00:00:00Z', updated_at: '2026-11-18T00:00:00Z', merged_at: null, conflict_agents: 0 },
              ],
              trains: [],
              release: [],
            },
          }
        }
        return base(path, init)
      })
      await render('/fixes')
      await openAutomation()
      const train = document.querySelector('[data-testid="merge-queue-train"]')!
      expect(train.querySelector('figcaption')!.textContent).toContain('Queued 1')
      expect(train.querySelector('[data-testid="train-stage-held"]')!.getAttribute('data-tone')).toBe('warn')
      expect(document.querySelector('[data-testid="merge-queue-row-q1-why"]')!.textContent).toBe('key used up')
      expect(document.querySelector('section[aria-label="Merge queue"]')!.textContent).not.toContain('(key_used_up)')
    })

    it('groups stopped reports by reason, with Retry beside a reason a retry can clear', async () => {
      mocks.fixes = [
        fix({ id: 'a', report_id: 'r1', failure_category: 'sandbox_timeout' } as Partial<FixAttempt>),
        fix({ id: 'b', report_id: 'r2', report_title: 'Ops task', failure_category: 'needs_human', retryable: false } as Partial<FixAttempt>),
      ]
      mocks.total = 2
      await render('/fixes')
      expect(buttons('Retry 1 unfixed')).toHaveLength(0)
      await openAutomation()
      const timeout = document.querySelector('[data-testid="fixes-stopped-sandbox_timeout"]')!
      expect(timeout.textContent).toContain('Ran out of time')
      // A needs-a-person stop is not retried as-is; it may go to another agent (user-walk 2026-12-06).
      expect(document.querySelector('[data-testid="fixes-stopped-needs_human-retry"]')!.textContent).toBe('Retry 1 with another agent')
      // Each cause says what to do instead, in its own words (not one shared "not a code change").
      expect(document.querySelector('[data-testid="fixes-stopped-needs_human-no-retry"]')!.textContent).toContain('a person must decide')
      click(document.querySelector('[data-testid="fixes-stopped-sandbox_timeout-retry"]'))
      expect(document.body.textContent).toContain('stopped by "Ran out of time"')
      expect(mocks.apiFetch.mock.calls.some(([p]) => p === '/v1/admin/fixes/dispatch')).toBe(false)
      await flush()
      click(buttons('Retry').find((b) => b.closest('[role="dialog"]')))
      await flush()
      const calls = mocks.apiFetch.mock.calls.filter(([p]) => p === '/v1/admin/fixes/dispatch')
      expect(calls).toHaveLength(1)
      expect(JSON.parse((calls[0][1] as RequestInit).body as string)).toMatchObject({ reportId: 'r1' })
    })
  })

  describe('Fixes is a list of fixes (ADR 0069)', () => {
    const ready = () =>
      fix({
        id: 'pr1', report_id: 'r1', report_title: 'Fix 1', status: 'completed', pr_url: 'https://github.com/o/r/pull/1', pr_number: 1,
        pr_state: 'open', report_fix_state: 'pr_open', retryable: false, commit_sha: 'head1', check_run_conclusion: 'success',
        review_verdict: 'merge', review_head_sha: 'head1',
      })
    const queueWithDecide = () => {
      const base = mocks.apiFetch.getMockImplementation()!
      mocks.apiFetch.mockImplementation(async (path: string, init?: RequestInit) =>
        path.startsWith('/v1/admin/merge-queue?')
          ? { ok: true, data: { rows: [], trains: [], release: [{ projectId: 'p1', mode: 'train', intervalMinutes: 1440, maxMembers: 10, autoDecide: true }] } }
          : base(path, init),
      )
    }

    it('keeps the merge queue, Decide for me and the stopped reasons in a closed Automation section', async () => {
      queueWithDecide()
      mocks.fixes = [fix({ id: 'a', report_id: 'r1', failure_category: 'sandbox_timeout' } as Partial<FixAttempt>)]
      mocks.total = 1
      mocks.stats = { failed: 1, topPriority: 'failed' }
      await render('/fixes')
      expect(automationToggle()?.getAttribute('aria-expanded')).toBe('false')
      expect(document.querySelector('section[aria-label="Merge queue"]')).toBeNull()
      expect(document.querySelector('[data-testid="fixes-stopped-reasons"]')).toBeNull()
      expect(document.body.textContent).not.toContain('Decide for me')
      // The collapsed row still says what is inside that needs you.
      expect(document.querySelector('[data-testid="fixes-automation-summary"]')?.textContent).toContain('1 stopped')
      // No merge-queue read (or 30 s poll) until it is opened.
      expect(mocks.apiFetch.mock.calls.some(([p]) => String(p).startsWith('/v1/admin/merge-queue'))).toBe(false)
      await openAutomation()
      expect(document.querySelector('section[aria-label="Merge queue"]')).not.toBeNull()
      expect(document.body.textContent).toContain('Decide for me')
      expect(document.querySelector('[data-testid="fixes-stopped-sandbox_timeout"]')).not.toBeNull()
    })

    // BL-324: "Set how your app is served" led to a Fixes page without the setting while no fix existed.
    describe('the quality gate, by its link', () => {
      beforeEach(() => {
        const base = mocks.apiFetch.getMockImplementation()!
        mocks.apiFetch.mockImplementation(async (path: string, init?: RequestInit) =>
          path.includes('/quality-policy')
            ? { ok: true, data: { policy: { mode: 'block', uiModels: [], scoreDrop: 2 }, installed: true, rollbackWorkflow: null } }
            : base(path, init),
        )
      })
      const gate = () => document.querySelector('[data-testid="quality-gate-settings"]')
      const row = () => [...document.querySelectorAll('button[aria-expanded]')].find((b) => b.textContent?.includes('Quality gate'))

      it('is there before the first fix, closed until it is asked for', async () => {
        mocks.fixes = []
        mocks.total = 0
        await render('/fixes')
        expect(row()?.getAttribute('aria-expanded')).toBe('false')
        expect(gate()).toBeNull()
      })

      it('opens before the first fix', async () => {
        mocks.fixes = []
        mocks.total = 0
        await render('/fixes?view=attempts#quality-gate')
        await flush()
        expect(row()?.getAttribute('aria-expanded')).toBe('true')
        expect(gate()).not.toBeNull()
      })

      it('opens inside Automation once there are fixes, and only there', async () => {
        queueWithDecide()
        mocks.fixes = [fix({})]
        mocks.total = 1
        await render('/fixes?view=attempts#quality-gate')
        await flush()
        expect(automationToggle()?.getAttribute('aria-expanded')).toBe('true')
        expect(document.querySelectorAll('[data-testid="quality-gate-settings"]')).toHaveLength(1)
        expect(row()).toBeUndefined()
      })
    })

    it('the collapsed row counts PRs the merge queue holds for a person', async () => {
      mocks.fixes = [fix({})]
      mocks.total = 1
      mocks.pipeline = {
        stages: [{ id: 'train', label: 'Release train', count: 2, stuck: 2, oldestAt: null, groups: [
          { id: 'held_hold', stage: 'train', tone: 'stuck', label: '', count: 2, oldestAt: null, actions: [], settings: null, items: [{ id: 'x1' }, { id: 'x2' }] },
          { id: 'not_queued', stage: 'train', tone: 'ok', label: '', count: 1, oldestAt: null, actions: [], settings: null, items: [{ id: 'x3' }] },
        ] }],
        trains: [],
      }
      await render('/fixes')
      expect(document.querySelector('[data-testid="fixes-automation-summary"]')?.textContent).toContain('2 held in the merge queue')
    })

    it('puts the one Automation row above the list', async () => {
      mocks.fixes = [fix({})]
      mocks.total = 1
      await render('/fixes')
      const automation = document.querySelector('[data-testid="fixes-automation"]')!
      const table = document.querySelector('table')!
      expect(automation.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('remembers that Automation was opened', async () => {
      mocks.fixes = [fix({})]
      mocks.total = 1
      await render('/fixes')
      await openAutomation()
      act(() => root.unmount())
      root = createRoot(host)
      await render('/fixes')
      expect(automationToggle()?.getAttribute('aria-expanded')).toBe('true')
    })

    it('an old link into a section inside Automation opens it', async () => {
      mocks.fixes = [fix({ id: 'a', report_id: 'r1', failure_category: 'sandbox_timeout' } as Partial<FixAttempt>)]
      mocks.total = 1
      await render('/fixes#fixes-stopped')
      await flush()
      expect(automationToggle()?.getAttribute('aria-expanded')).toBe('true')
      expect(document.querySelector('[data-testid="fixes-stopped-reasons"]')).not.toBeNull()
      // A section anchor is not read as a fix id ("That fix is not in this project's…").
      expect(document.body.textContent).not.toContain('not in this project')
    })

    it('shows Ready to merge only when a fix is ready', async () => {
      mocks.fixes = [fix({})]
      mocks.total = 1
      await render('/fixes')
      expect(document.getElementById('fixes-ready')).toBeNull()
      mocks.fixes = [ready()]
      mocks.projectId = 'p2'
      await render('/fixes')
      expect(document.getElementById('fixes-ready')).not.toBeNull()
      // The ready row names the review in plain words, no model.
      expect(document.querySelector('[data-testid="fixes-ready-pr1"]')?.textContent).toContain('Approved')
    })

    it('a new app with no fixes shows how a fix starts and none of the machinery', async () => {
      mocks.renderPosture = true
      mocks.fixes = []
      mocks.total = 0
      mocks.stats = { topPriority: 'no_github' }
      await render('/fixes')
      expect(document.querySelector('[data-testid="fixes-start"]')).not.toBeNull()
      expect(document.querySelector('[data-testid="fixes-automation"]')).toBeNull()
      expect(document.querySelector('section[aria-label="Merge queue"]')).toBeNull()
      expect(document.getElementById('fixes-release')).toBeNull()
      expect(document.querySelector('[aria-label="Filter fix attempts by status"]')).toBeNull()
      // How Autofix works is there, closed.
      expect((document.querySelector('[data-testid="fixes-autofix-how"]') as HTMLDetailsElement | null)?.open).toBe(false)
    })

    it('a missing code index is one line inside Automation, not a banner over the list', async () => {
      mocks.renderPosture = true
      mocks.fixes = [fix({})]
      mocks.total = 1
      mocks.stats = { topPriority: 'no_index', topPriorityTo: '/integrations/config' }
      await render('/fixes')
      expect(document.body.textContent).not.toContain('Index your codebase first')
      expect(document.querySelector('[data-testid="fixes-automation-summary"]')?.textContent).toContain('code not indexed')
      expect(document.querySelector('[data-testid="fixes-codebase-unindexed-banner"]')).toBeNull()
      await openAutomation()
      expect(document.querySelector('[data-testid="fixes-codebase-unindexed-banner"]')?.textContent).toContain('stub PRs')
    })

    it('a row offers one action: Retry when it can help, otherwise the PR', async () => {
      mocks.fixes = [
        fix({ id: 'a', report_id: 'r1', pr_url: 'https://github.com/o/r/pull/7', pr_number: 7 }),
        fix({ id: 'b', report_id: 'r2', report_title: 'Login loops', status: 'completed', retryable: false, pr_url: 'https://github.com/o/r/pull/8', pr_number: 8, pr_state: 'open', report_fix_state: 'pr_open' }),
      ]
      mocks.total = 2
      await render('/fixes')
      const rows = [...document.querySelectorAll('tbody tr')]
      const retryRow = rows.find((r) => r.textContent?.includes('Checkout button does nothing'))!
      const prRow = rows.find((r) => r.textContent?.includes('Login loops'))!
      expect([...retryRow.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Retry')).toBe(true)
      expect(retryRow.querySelector('a[href="https://github.com/o/r/pull/7"]')).toBeNull()
      expect(prRow.querySelector('a[href="https://github.com/o/r/pull/8"]')).not.toBeNull()
      expect([...prRow.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Retry')).toBe(false)
    })
  })
})

// ADR 0163: the page's job is what the agent tried. Its picture is the attempts as marks on one line, and its one
// filled button opens the newest failed one.
describe('the attempts as marks', () => {
  const three = [
    fix({ id: 'f3', report_id: 'r2', status: 'completed', report_fix_state: 'pr_open', pr_url: 'https://github.com/o/r/pull/3', pr_state: 'open', started_at: '2026-10-05T09:00:00Z', retryable: false }),
    fix({ id: 'f2', report_id: 'r1', started_at: '2026-10-04T09:00:00Z' }),
    fix({ id: 'f1', report_id: 'r1', started_at: '2026-10-03T09:00:00Z', is_latest_attempt: false, retryable: false }),
  ]
  const marks = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="try-line"] button')]
  const opened = () => document.querySelector('[data-testid="fix-detail-panel"]')?.closest('tr')?.previousElementSibling?.id

  it('time runs to the right, and a mark opens its row, out of any filter', async () => {
    mocks.fixes = three
    await render('/fixes?status=failed')
    expect(marks().map((m) => m.dataset.status)).toEqual(['failed', 'failed', 'waiting'])
    click(marks()[2]!)
    expect(opened()).toBe('fix-f3')
  })

  it('with nothing ready, the first step opens the newest failed attempt, and is the only filled button', async () => {
    mocks.fixes = three
    await render('/fixes')
    const first = document.querySelector('[data-testid="open-failed-try"]')
    expect(first?.textContent).toBe('Open the newest failed attempt')
    expect(document.querySelectorAll('[data-button-strength="main"]')).toHaveLength(1)
    click(first)
    expect(opened()).toBe('fix-f2')
  })

  // 2026-12-25: "3 ready to merge" stood under a filled "Open the newest failed attempt".
  it('with a fix ready, merging is the only filled button, and the failed one goes', async () => {
    mocks.fixes = [fix({ id: 'f4', report_id: 'r4', status: 'completed', report_fix_state: 'pr_open', pr_url: 'https://github.com/o/r/pull/4', pr_state: 'open', check_run_conclusion: 'success', review_verdict: 'merge', retryable: false, commit_sha: 'abc', review_head_sha: 'abc' }), ...three]
    await render('/fixes')
    expect(document.querySelector('[data-testid="open-failed-try"]')).toBeNull()
    const main = [...document.querySelectorAll('[data-button-strength="main"]')]
    expect(main.map((b) => b.textContent)).toEqual(['Merge it when ready'])
  })

  it('a row draws every attempt on its bug, its own one underlined; one attempt draws nothing', async () => {
    mocks.fixes = three
    await render('/fixes')
    const tries = [...document.querySelectorAll('[data-testid="bug-tries"]')]
    expect(tries.map((t) => [...t.querySelectorAll('[data-try]')].map((m) => m.getAttribute('data-try')))).toEqual([['other', 'this'], ['this', 'other']])
    expect(tries[0]!.getAttribute('aria-label')).toBe('2 attempts on this bug here, oldest first: failed; failed. This is number 2.')
  })
})
