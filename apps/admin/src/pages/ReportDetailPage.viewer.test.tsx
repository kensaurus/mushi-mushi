/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ReportDetailPage.viewer.test.tsx
 * PURPOSE: The server refuses a viewer every change (api/shared.ts: "in a changing request, never an app
 *          where the caller is a viewer"), so an open bug shows a viewer no button that sends one. The
 *          page is drawn whole, with its real parts: a new button that forgets the rule fails here.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportDetail } from '../components/report-detail/types'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const me = vi.hoisted(() => ({ role: 'viewer' as string | null, loading: false }))
const answers = vi.hoisted(() => ({ guards: { guards: [{ id: 'g1', state: 'active', testPath: 'e2e/save.spec.ts', proofHeadSha: 'abcdef1234', reasonChecked: true }] } }))

vi.mock('../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: vi.fn(), track: vi.fn(), presenceState: () => ({}) }
  const rows = { select: () => rows, eq: () => rows, order: () => rows, limit: () => rows, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(f) }
  return {
    apiFetch: vi.fn(async () => ({ ok: true, data: null })),
    apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
    supabase: { from: () => rows, channel: () => channel, removeChannel: vi.fn(), auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }) } },
  }
})
vi.mock('../lib/track', () => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn(), track: vi.fn() }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn() }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.endsWith('/guards') ? answers.guards : null, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: vi.fn() }))
vi.mock('../lib/reportPresence', () => ({ useReportPresence: () => ({ others: [] }) }))
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ checks: [{ key: 'github', ready: true }], failing: [], ready: true, loading: false }) }))
vi.mock('../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map() }) }))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isOperator: false, isSuperAdmin: false, projectRole: me.role, loading: me.loading, error: null, canEditProject: me.role !== 'viewer', has: () => true }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => PROJECT }))

import { ReportDetailView } from './ReportDetailPage'
import type { BUTTON_KINDS } from '../lib/buttonKind'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BUG = {
  id: 'c0e99783-a48f-43bf-9fd9-84708dec1a3c',
  project_id: PROJECT,
  description: 'The total is wrong after I save.',
  user_category: 'bug',
  user_intent: 'save my expense',
  screenshot_url: null,
  environment: { url: 'https://example.com/save' },
  console_logs: [{ level: 'error', message: 'TypeError: total is undefined at save.ts:4', stack: 'TypeError: total is undefined\n at save (src/save.ts:4:1)', timestamp: 1 }],
  network_logs: null,
  performance_metrics: null,
  repro_timeline: null,
  stage1_classification: { category: 'bug' },
  stage2_model: 'claude-sonnet',
  stage2_analysis: { rootCause: 'The list reads a replica that lags the write.', suggestedFix: 'Read the primary after a save.' },
  category: 'bug',
  severity: 'medium',
  title: 'Total stale after save',
  summary: 'Total stale after save',
  status: 'classified',
  source: 'widget',
  reporter_kind: 'end_user',
  reporter_token_hash: 'rk1_' + 'a'.repeat(64),
  created_at: '2026-12-10T00:00:00Z',
  classified_at: '2026-12-10T00:01:00Z',
  processing_error: null,
  eb_primary: 'reg',
  experience: { source: 'stage2', layer_trace: [] },
  fix_attempts: [],
  sentry_links: [{ external_id: 'APP-1', external_url: 'https://example.sentry.io/issues/1', resolved_at: null, archived_at: null }],
  recommended_skills: [{ slug: 'enhance-web-ux', title: 'Page UX', rationale: 'Heuristics on the page' }],
  bug_state: { state: 'diagnosed', label: 'Diagnosed', line: 'The cause is known and a fix can start.', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true },
} as unknown as ReportDetail

const PR = { id: '6000000e-0000-4000-8000-000000000001', agent: 'cursor_cloud', status: 'completed', pr_url: 'https://github.com/acme/tally/pull/7', pr_number: 7, pr_state: 'open', merged_at: null, check_run_conclusion: 'success', check_run_status: 'completed', started_at: '2026-12-10T01:00:00Z' }
/** The same bug in the states whose button sends a change. */
const STATES: Array<[string, Partial<Record<string, unknown>>]> = [
  ['a diagnosed bug', {}],
  ['a machine guess', { lane: 'signal', bug_state: { state: 'new', label: 'New', line: 'A guess.', action: { kind: 'promote', label: 'Promote to bug' }, fix_offered: false } }],
  ['a failed fix', { bug_state: { state: 'fix_failed', label: 'Fix failed', line: 'It stopped.', action: { kind: 'retry', label: 'Try again' }, fix_offered: true, close_offered: true, repo_check: { checks: ['lint'], others: 1, since: '2026-12-01T00:00:00Z' } } }],
  ['a refused key', { bug_state: { state: 'fix_failed', label: 'Fix failed', line: 'The key was refused.', action: { kind: 'connect_key', label: 'Connect a key', provider: 'openai' }, fix_offered: true } }],
  ['a merged batch', { bug_state: { state: 'needs_you', label: 'Needs you', line: 'It merged without this fix.', action: { kind: 'link_shipped', label: 'Say which PR shipped it' }, fix_offered: false } }],
  ['a pull request to merge', { status: 'fixing', fix_attempts: [PR], bug_state: { state: 'ready_to_review', label: 'Ready to review', line: 'Its checks passed.', action: { kind: 'review_pr', label: 'Review the pull request', url: PR.pr_url }, fix_offered: false } }],
  ['a fix that failed its checks', { status: 'fixing', fix_attempts: [{ ...PR, check_run_conclusion: 'failure' }], bug_state: { state: 'needs_you', label: 'Needs you', line: 'Its checks failed.', action: { kind: 'review_pr', label: 'Review the pull request', url: PR.pr_url }, fix_offered: false } }],
  ['a fix being written', { status: 'fixing', fix_attempts: [{ ...PR, status: 'running', pr_url: null, pr_number: null, pr_state: null, check_run_conclusion: null, check_run_status: null }], bug_state: { state: 'drafting', label: 'Drafting', line: 'A coding agent is writing a fix.', action: { kind: 'none', label: '' }, fix_offered: false } }],
  ['a closed bug', { status: 'dismissed', bug_state: { state: 'closed', label: 'Closed', line: 'Closed as expected.', action: { kind: 'none', label: '' }, fix_offered: false } }],
]

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  me.role = 'viewer'
  me.loading = false
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function render(over: Partial<Record<string, unknown>> = {}) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/reports/x'] }, createElement(ReportDetailView, { report: { ...BUG, ...over } as unknown as ReportDetail, onTriage: vi.fn(async () => {}), saving: false, savedAt: null, onReload: vi.fn() })))
  })
}

/** The kinds that only look: they open something, close it, copy it or read it again. */
const LOOKS = new Set<keyof typeof BUTTON_KINDS>(['open', 'quiet', 'bring'])
const words = (e: Element) => e.textContent!.replace(/\s+/g, ' ').trim()
const changes = () => [...container.querySelectorAll('[data-button-kind]')].filter((b) => !LOOKS.has(b.getAttribute('data-button-kind') as never)).map(words)
const pressable = () => [...container.querySelectorAll('button, a')].map(words).join(' | ')

// Newcomer test, 2026-12-27: "I tried it and it works" had no button on the bug's own page.
describe('a fix that is live', () => {
  const live = (label: string) => ({ status: label === 'Live' ? 'fixed' : 'verified', bug_state: { state: 'live', label, line: 'The fix is live.', action: { kind: 'none', label: '' }, fix_offered: false } })
  const asked = () => container.querySelectorAll('[data-testid="tried-it-works"]').length

  it('asks an editor if it works, until somebody said so', async () => {
    me.role = 'admin'
    await render(live('Live'))
    expect(asked()).toBe(1)
    expect(container.querySelector('[data-testid="tried-it-back"]')).toBeNull()
    expect(pressable()).toContain('Reopen')
    await render(live('Confirmed'))
    expect(asked()).toBe(0)
  })

  it('asks nothing of a viewer, and nothing while the bug is open', async () => {
    await render(live('Live'))
    expect(asked()).toBe(0)
    me.role = 'admin'
    await render()
    expect(asked()).toBe(0)
  })
})

describe('an open bug as a viewer', () => {
  it.each(STATES)('%s offers no button that sends a change, and says who can', async (_name, over) => {
    await render(over)
    expect(changes()).toEqual([])
    const all = pressable()
    for (const gone of ['Not a code bug', 'Copy the fix prompt', 'Copy fix prompt', 'Correct severity', 'Connect a destination', 'Not how it broke?', 'Close without proof']) expect(all).not.toContain(gone)
    // Nothing to write in, nothing to pick that would be saved.
    expect(container.querySelectorAll('textarea, select, input:not([type="search"])').length).toBe(0)
    expect(container.querySelectorAll('[data-testid="bug-state-viewer"]').length).toBe(1)
  })

  it('still shows everything there is to read', async () => {
    await render()
    for (const read of ['The list reads a replica that lags the write.', 'Read the primary after a save.', 'The cause is known and a fix can start.']) expect(container.textContent).toContain(read)
    expect(container.querySelector('#report-evidence')).not.toBeNull()
  })

  it('an owner and a member keep every one of them', async () => {
    for (const role of ['owner', 'admin', 'member']) {
      me.role = role
      await render()
      const all = pressable()
      for (const kept of ['Not a code bug', 'Copy the fix prompt', 'Correct severity', 'Not how it broke?', 'Fix it', 'Post', 'Run pipeline']) expect(all, role).toContain(kept)
      expect(container.querySelector('[data-testid="bug-state-viewer"]')).toBeNull()
    }
  })

  // "Start a fix" stood in the triage row; "Fix it" in What now took its place and asks the same way (ADR 0169).
  it('Fix it says what it will do before it starts, and starts nothing by itself', async () => {
    me.role = 'owner'
    await render()
    const follows = (a: string, b: string) => Boolean(container.querySelector(`[data-testid="${a}"]`)!.compareDocumentPosition(container.querySelector(`[data-testid="${b}"]`)!) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows('bug-way', 'bug-state-bar')).toBe(true)
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="bug-state-fix-it"]')!.click())
    const asked = document.querySelector('[role="dialog"]')!
    expect(asked.textContent).toContain('Start a fix for this report?')
    expect(asked.textContent).toContain('opens a draft PR on')
    expect(asked.textContent).toContain('Your app changes only when that PR is merged.')
    expect(asked.querySelector('[data-testid="dispatch-instructions"]')).not.toBeNull()
    expect([...asked.querySelectorAll('button')].map(words)).toContain('Start a fix')
  })

  it('while the role is still being read, neither the buttons nor the line show', async () => {
    me.role = null
    me.loading = true
    await render()
    expect(changes()).toEqual([])
    expect(container.querySelector('[data-testid="bug-state-viewer"]')).toBeNull()
  })
})
