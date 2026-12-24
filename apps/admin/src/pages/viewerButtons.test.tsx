/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/viewerButtons.test.tsx
 * PURPOSE: Each page here once offered a viewer buttons the server refuses. One walk per role: a viewer
 *          finds nothing that writes, a member finds what the server lets a member do, an owner finds
 *          everything. A page that gains a button without asking for the role fails here. Add a page
 *          with a line in PAGES and its made-up answer.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
type Role = 'owner' | 'admin' | 'member' | 'viewer'
const state = vi.hoisted(() => ({ role: 'owner' as string, answers: {} as Record<string, unknown> }))
const answer = (path: string | null) => (path ? (state.answers[path.replace('/v1/admin/', '').split('?')[0]!] ?? null) : null)

vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ projectRole: state.role, canEditProject: state.role !== 'viewer', loading: false, error: null, has: () => true }),
}))
vi.mock('../components/ProjectSwitcher', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useActiveProjectId: () => '1000000f-0000-4000-8000-000000000000' }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: answer(path), loading: false, error: null, errorCode: null, reload: () => {}, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/supabase', async (orig) => {
  const read = async (path: string) => ({ ok: true, data: answer(path) ?? {} })
  return { ...(await orig<Record<string, unknown>>()), apiFetch: read, apiFetchMutate: read }
})
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, true] }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip, children }: { title: string; strip?: ReactNode; children?: ReactNode }) => createElement('div', null, title, strip, children) }))
vi.mock('../components/security/VerifyItsYouDialog', () => ({ useVerifyItsYou: () => ({ ask: async () => 'verified', dialog: null }) }))

import { PrCheckSettings } from '../components/fixes/PrCheckSettings'
import { SignalsList } from '../components/reports/SignalsList'
import { OpenPullRequests } from '../components/repo/OpenPullRequests'
import { ProjectReposCard } from '../components/repo/ProjectReposCard'
import { ApprovalsPage } from './ApprovalsPage'
import { CreditsPage } from './CreditsPage'
import { FirstUserTestPage } from './FirstUserTestPage'
import { FixesHeldPage } from './FixesHeldPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= () => {}

const AT = '2026-12-20T09:00:00Z'
const SHA = 'a'.repeat(40)
const held = (n: number, over: object = {}) => ({
  attemptId: `6000000e-0000-4000-8000-00000000000${n}`, reportId: `4000000e-0000-4000-8000-00000000000${n}`, reportTitle: `Fix ${n}`, prNumber: n,
  prUrl: 'https://github.com/o/web/pull/1', diffUrl: null, batchPrNumber: 9, batchPrUrl: null, shippedAt: AT, verdict: 'hold', reviewSummary: null, high: false,
  areas: [], highFiles: [], person: null, decidedAt: null, note: null, cameBack: false, pending: false, ...over,
})
const check = { id: 'c1', headSha: SHA, stale: false, status: 'done', outcome: 'hold', reasons: ['x'], checks: [{ id: 'destructive', status: 'fail', label: 'x', detail: 'x', hits: [] }], postError: null, override: null, checkedAt: AT, hasScreens: true }
const pull = (number: number, over: object = {}) => ({
  repo: 'o/web', number, title: `Change ${number}`, url: `https://github.com/o/web/pull/${number}`, draft: false, author: 'sam', headRef: `b/${number}`, baseRef: 'main', updatedAt: AT,
  checks: { required: ['ci'], items: [{ name: 'ci', status: 'completed', conclusion: 'success', url: null, required: true }], passing: true, pending: 0, failing: 0 }, ...over,
})
const cursorKey = { id: 'k1', label: 'spare', keyHint: 'crsr_a…1', scope: 'project', status: 'active', enabled: false, creditsExpireAt: '2099-01-01T00:00:00Z', model: null, dailyLimit: 30, windowDays: 14, state: 'off', startsAt: null, dispatchedToday: 0, remainingToday: 0, projects: [{ id: P, name: 'Shop' }], lastRunAt: null, lastSummary: null }
const audit = { id: 'a1', enabled: true, base_url: 'https://shop.test', page_limit: 50, cadence_days: 7, next_run_at: null, batch_id: null, last_run_at: AT, last_error: null, last_summary: null }

const waiting = { local_run_id: '20261220-090000-ab12', status: 'queued', model: 'm', goal: 'look around', start_url: 'https://shop.test/', ttfv_seconds: null, steps: 0, reached: 0, stalled_at: null, findings: [], dry_run: false, has_account: false, counts: { sessions: 3 }, started_at: AT, finished_at: null }

const ANSWERS: Record<string, unknown> = {
  [`projects/${P}/pull-requests`]: { pullRequests: [pull(1), pull(2, { mushiCheck: check })], repos: ['o/web'], mushiCheckMode: 'warn' },
  [`projects/${P}/pr-checks`]: { mode: 'warn', floor: 6, scoreDrop: 2, checkName: 'Mushi check', checks: [], setup: { repos: [], serveCommand: true, branchWorker: true } },
  'repo/repos': [{ id: 'r1', repo_url: 'https://github.com/o/web', role: 'frontend', is_primary: true, default_branch: 'main', path_globs: [], github_app_installation_id: '1', indexing_enabled: true, last_indexed_at: null, created_at: AT, updated_at: null }],
  [`projects/${P}/fresh-eyes`]: {
    runs: [waiting],
    trend: [], defaults: { url: 'https://shop.test/', urlSource: 'site_watch', goal: 'look around', sessions: 3 }, canUseTestAccount: false, runner: { state: 'ready', hostname: 'desk', lastSeenAt: AT },
  },
  [`projects/${P}/fresh-eyes/${waiting.local_run_id}`]: { run: { ...waiting, timeline: [] }, shots: {}, reports: [] },
  approvals: { approvals: [{ id: 'a1', projectId: P, kind: 'fix_merge', target: { fixAttemptId: 'f1', prNumber: 42, repo: 'o/web', headSha: SHA }, summary: 'Merge 42', status: 'pending', requestedBy: { keyPrefix: 'mushi_t', userId: 'u1', via: 'mcp' }, approverUserId: null, decidedVia: null, reason: null, result: null, createdAt: AT, expiresAt: '2099-01-01T00:00:00Z', decidedAt: null }] },
  [`projects/${P}/held-fixes`]: { projectId: P, days: 30, rows: [held(1, { high: true, areas: ['payments'] }), held(2), held(3)], counts: { shipped: 9, unreviewed: 3, high: 1, highUnreviewed: 1 } },
  [`projects/${P}/held-fixes/sample`]: { population: 2, options: [{ limit: 0.1, sampleSize: 2, atMost: 1 }], run: null },
  reports: { reports: [{ id: 's1', project_id: P, project_name: 'Shop', source: 'sentry', title: 'A guess', summary: null, description: 'Seen', created_at: AT }], total: 1 },
  projects: { projects: [{ id: P, name: 'Shop' }] },
  'byok/credits': { keys: [{ id: 'fc', provider: 'firecrawl', credits: { kind: 'credits', remaining: 10, limit: 100, used: null, periodEnd: '2099-01-01T00:00:00Z', unit: 'credits', source: 'x' } }] },
  'byok/spend-down': { projectId: P, keys: [cursorKey] },
  'byok/review-followups': { available: true, canManage: false, settings: { enabled: true, keyId: null, model: 'm', escalationModel: 'm', dailyLimit: 20 } },
  'firecrawl/apps': { apps: [{ projectId: P, watch: { base_url: 'https://shop.test', page_limit: 30, status: 'active', estimated_credits_per_month: 900 }, openPages: [], suggestedUrl: null, firecrawlReady: true, audit, auditFindings: 0, ranks: [{ id: 'r1', query: 'shop', country: 'US', last_rank: 2, last_top: [], last_checked_at: AT, last_error: null, history: [] }], rankTarget: 'shop.test', failed: [] }] },
  'skill-runs': { skills: [{ slug: 'audit-accessibility', label: 'Accessibility', measure: 'x', inCatalog: true }], runs: [{ id: 'run1', project_id: P, skill_slug: 'audit-accessibility', scope: 'checkout', rounds_max: 3, round: 1, auto_merge: false, status: 'active', stop_reason: null, current_report_id: null, history: [], created_at: AT, updated_at: AT }] },
}

/** `member`: words a member must find on a control. `settle`: words only an owner or admin may find. */
const PAGES: Array<{ name: string; at: string; page: () => ReactNode; member: string[]; settle: string[] }> = [
  {
    name: 'Pull requests', at: '/pull-requests#mushi-check-c1', member: ['Merge', 'Check again', '+ Add repo', 'Edit https', 'Remove https'], settle: ['Override…', 'Block'],
    page: () => createElement('div', null, createElement(OpenPullRequests, { projectId: P, settings: createElement(PrCheckSettings, { projectId: P }) }), createElement(ProjectReposCard, { projectId: P })),
  },
  { name: 'First-time user test', at: '/first-user-test', page: () => createElement(FirstUserTestPage), member: ['New test', 'Cancel'], settle: [] },
  { name: 'Approvals', at: '/approvals', page: () => createElement(ApprovalsPage), member: ['Approve', 'Decline'], settle: [] },
  { name: 'Sign-offs', at: '/sign-offs', page: () => createElement(FixesHeldPage), member: ['Needs a fix'], settle: ['I read it: fine', 'Revert it', 'Pick'] },
  { name: 'Signals', at: '/signals', page: () => createElement(SignalsList, { scope: 'project', enabled: true, onChanged: () => {} }), member: ['Promote', 'Dismiss'], settle: [] },
  { name: 'Spend credits', at: '/credits', page: () => createElement(CreditsPage), member: ['Run now', 'Check now', 'Stop', 'Audit links'], settle: ['Turn on spend-down', 'Fix open bugs'] },
]

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  state.answers = ANSWERS
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const said = (el: Element) => (el.getAttribute('aria-label') ?? (el.textContent?.trim() || el.closest('label')?.textContent) ?? '').trim()
/** Every control on the page that would change something: not a link, a filter, a copy or a closed switch. */
function writes(): string[] {
  const live = [...host.querySelectorAll('[data-button-kind], [role="switch"], input[type="checkbox"]')]
    .filter((el) => !['open', 'quiet', 'bring'].includes(el.getAttribute('data-button-kind') ?? ''))
  const modes = [...host.querySelectorAll('[aria-label^="Mushi check on pull requests"] button')]
  return [...live, ...modes].filter((el) => !(el as HTMLButtonElement).disabled).map(said)
}
async function walk(role: Role, { at, page }: (typeof PAGES)[number]): Promise<string[]> {
  state.role = role
  // A link to a check opens its pull request.
  window.location.hash = at.split('#')[1] ?? ''
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, page())))
  await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
  // What waits behind "⋯" counts too.
  for (const more of host.querySelectorAll<HTMLElement>('[aria-label="More Mushi check actions"]')) await act(async () => more.click())
  return writes()
}

describe.each(PAGES)('$name, by role', (one) => {
  const has = (found: string[], words: string) => found.some((f) => f.startsWith(words))
  it('a viewer finds no control that writes, and the page says who can help', async () => {
    expect(await walk('viewer', one)).toEqual([])
    expect(host.querySelectorAll('[data-testid="read-only-line"]')).toHaveLength(1)
  })
  it('a member keeps what the server lets a member do, and no more', async () => {
    const found = await walk('member', one)
    for (const words of one.member) expect(has(found, words), `${words} in ${JSON.stringify(found)}`).toBe(true)
    for (const words of one.settle) expect(has(found, words), `${words} in ${JSON.stringify(found)}`).toBe(false)
  })
  it.each(['admin', 'owner'] as const)('an %s finds all of it', async (role) => {
    const found = await walk(role, one)
    for (const words of [...one.member, ...one.settle]) expect(has(found, words), `${words} in ${JSON.stringify(found)}`).toBe(true)
    expect(host.querySelector('[data-testid="read-only-line"]')).toBeNull()
  })
})
