/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/menuRowLands.test.tsx
 * PURPOSE: ADR 0176: every counted row of "Needs you" opens the list with that number. The rows come from the
 *          server's own function, the page is drawn at the row's own address, and the number the page says and the
 *          rows it lists are compared with the row's. One case for each kind of row.
 *
 * REGRESSION (2027-01-01): "3 code checks fail" opened a page that listed the last two hours, pull requests included,
 * and the two rows about requests opened a tab without them.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '22222222-2222-4222-8222-222222222222'
const mocks = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, asked: [] as string[] }))
vi.mock('./usePageData', () => ({
  usePageData: (path: string | null) => {
    if (path) mocks.asked.push(path)
    return { data: path ? (mocks.answers[path.split('?')[0]!] ?? null) : null, loading: false, error: null, errorCode: null, isValidating: false, lastFetchedAt: null, reload: () => {} }
  },
}))
vi.mock('./supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })), apiFetchMutate: vi.fn() }))
vi.mock('./realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('./pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('./useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true, projectRole: 'owner', loading: false, error: null }) }))
vi.mock('./useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'Shop' } }) }))
vi.mock('./useWideBody', () => ({ useWideBody: () => [{ current: null }, false] }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: ReactNode }) => strip ?? null }))

import { ciOverviewFixture } from '../components/ci/__fixtures__/ciOverview'
import { brokeIn, CiStatusBoard } from '../components/ci/CiStatusBoard'
import { EMPTY_LESSONS_STATS } from '../components/lessons/LessonsStatsTypes'
import { ApprovalsPage } from '../pages/ApprovalsPage'
import { FixesHeldPage } from '../pages/FixesHeldPage'
import { FixesQueuePage } from '../pages/FixesQueuePage'
import { LessonsPage } from '../pages/LessonsPage'
import { homeList, menuNeeds, type HomeListInput, type MenuNeed } from './homeList'
import { ToastProvider } from './toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.answers = {}
  mocks.asked = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** The rows as the menu says them, from the server's own list. Loaded at run time: src/ must not import outside itself. */
async function rows(input: object, over: Partial<HomeListInput> = {}): Promise<Map<string, MenuNeed>> {
  const server = (await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../../packages/server/supabase/functions/_shared/project-home.ts')).href)) as { buildNeedsYou: (i: object) => never[] }
  const items = server.buildNeedsYou({ projectId: P, health: [], criticalWaiting: null, pipeline: null, sdk: null, ...input })
  const setup = { known: true, openStep: null, openStepAt: null, firstReport: false }
  const list = homeList({
    projectId: P,
    home: { data: { needsYou: { status: 'ok', data: items, connect: null, error: null }, fixFirst: null as never, ownerGates: [], partial: [] }, failed: false },
    security: { data: null, failed: false },
    held: { kind: 'pending' },
    role: { canAct: true, operator: false, known: true, failed: false },
    setup,
    ...over,
  })
  return new Map(menuNeeds(list, setup).map((n) => [n.id, n]))
}

function open(need: MenuNeed, page: ReactNode): string {
  act(() => root.render(createElement(MemoryRouter, { initialEntries: [need.to] }, createElement(ToastProvider, null, page))))
  return host.textContent ?? ''
}
const shown = (selector: string) => host.querySelectorAll(selector).length

describe('the number in the box is the number on the page it opens', () => {
  it('failing code checks: the jobs the server counted, and no others', async () => {
    const need = (await rows({ health: [{ id: 'ci', status: 'ok', light: 'bad', failing: 3 }] })).get('ci_red')!
    const base = ciOverviewFixture()
    const failed = base.jobs.find((j) => j.ciKind === 'code_failure')!
    const job = (n: number, over = {}) => ({ ...failed, id: `j${n}`, jobId: n, runId: n, jobName: `check-${n}`, headBranch: 'main', prNumber: null, failedStep: `Step ${n}`, completedAt: '2026-10-18T00:30:00Z', createdAt: '2026-10-18T00:30:00Z', ...over })
    const overview = { ...base, jobs: [job(1, { failsNow: true }), job(2, { failsNow: true }), job(3, { failsNow: true }), job(4), job(5, { notLive: true })] }
    open(need, createElement(CiStatusBoard, { overview, broke: brokeIn(new URLSearchParams(need.to.split('?')[1]!.split('#')[0]).get('broke')) }))
    const section = host.querySelector('[aria-labelledby="ci-broke"]')!
    expect([need.count, need.words]).toEqual([3, 'code checks fail'])
    expect(section.querySelector('h3')!.textContent).toBe('Failing on your main branch3 code checks fail')
    expect([1, 2, 3, 4, 5].filter((n) => section.textContent!.includes(`check-${n}`))).toEqual([1, 2, 3])
  })

  it('bugs to decide: the first group of Fixes', async () => {
    const need = (await rows({ fixQueue: { needs_you: 2 } })).get('fixes_need_you')!
    const bug = (id: string, state: string) => ({ report_id: id, title: `Bug ${id}`, attempt: null, at: '2026-12-05T09:48:27Z', bug_state: { state, label: state, line: '', action: { kind: 'none', label: '' }, fix_offered: true } })
    mocks.answers['/v1/admin/fixes/queue'] = { projectId: P, needs_you: [bug('a', 'ready_to_review'), bug('b', 'needs_you')], working: [bug('w', 'drafting')], done: [], counts: { needs_you: 2, working: 1, done: 0 } }
    open(need, createElement(FixesQueuePage))
    expect([need.count, need.words]).toEqual([2, 'bugs to decide in Fixes'])
    expect(host.querySelector('[data-testid="fixes-queue-needs_you"]')!.textContent).toContain('2 need your decision')
    expect(shown('[data-testid="fixes-queue-needs_you"] [data-testid="fixes-queue-row"]')).toBe(need.count)
  })

  it('live changes to read: the ones not read yet', async () => {
    const counts = { shipped: 3, unreviewed: 2, high: 2, highUnreviewed: 2, leadUnreviewed: 2, riskUnknown: 0, riskUnknownUnreviewed: 0, highUnreadLeastMinutes: 20 }
    const need = (await rows({}, { held: { kind: 'ready', counts } as HomeListInput['held'] })).get('gate_held_ships')!
    const fix = (n: number, person: string | null) => ({ attemptId: `f${n}`, reportId: `r${n}`, reportTitle: `Fix ${n}`, prNumber: n, prUrl: null, diffUrl: null, batchPrNumber: null, batchPrUrl: null, shippedAt: '2026-12-10T09:00:00Z', verdict: 'hold', reviewSummary: null, high: true, areas: [], highFiles: [], person, decidedAt: person ? '2026-12-11T09:00:00Z' : null, note: null, cameBack: false, pending: false })
    mocks.answers[`/v1/admin/projects/${P}/held-fixes`] = { projectId: P, days: 30, rows: [fix(1, null), fix(2, null), fix(3, 'cleared')], counts }
    open(need, createElement(FixesHeldPage))
    expect([need.count, need.words]).toEqual([2, 'live changes to read'])
    expect(shown('[data-testid="fixes-held-title"]')).toBe(need.count)
  })

  it('requests: the ones that wait', async () => {
    const need = (await rows({ approvalsWaiting: 2 })).get('approvals_waiting')!
    const request = (id: string) => ({ id, projectId: P, kind: 'fix_merge', target: { fixAttemptId: 'f1', prNumber: 42, repo: 'acme/app', headSha: 's' }, summary: `Merge ${id}`, status: 'pending', requestedBy: { keyPrefix: 'k', userId: 'u', via: 'mcp' }, approverUserId: null, decidedVia: null, reason: null, result: null, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), decidedAt: null })
    mocks.answers['/v1/admin/approvals'] = { approvals: [request('a'), request('b')] }
    open(need, createElement(ApprovalsPage))
    expect([need.count, need.words]).toEqual([2, 'requests need your OK'])
    expect(mocks.asked).toContain('/v1/admin/approvals?status=pending')
    expect(shown('[data-testid="approval-a"], [data-testid="approval-b"]')).toBe(need.count)
  })

  it('new rules: the page says how many wait, over the rules in use', async () => {
    const need = (await rows({ lessonsWaiting: 2 })).get('lessons_waiting')!
    const rule = (id: string, approved_at: string | null) => ({ id, project_id: P, rule_text: `Rule ${id}`, severity: 'info', frequency: 1, cluster_id: null, retired_at: null, approved_at, created_at: '2026-12-01T00:00:00Z' })
    mocks.answers['/v1/admin/lessons/stats'] = { ...EMPTY_LESSONS_STATS, hasAnyProject: true, activeLessons: 3, waitingApproval: 2 }
    mocks.answers['/v1/admin/lessons'] = [rule('a', null), rule('b', null), rule('c', '2026-12-02T00:00:00Z')]
    const text = open(need, createElement(LessonsPage))
    expect([need.count, need.words]).toEqual([2, 'new rules need your OK'])
    expect(text).toContain('2 waiting for approval')
  })

  it('bugs and security problems: the Bugs list with the same filter, nothing wider', async () => {
    const line = { open: 9, reproduced: 0, verified: 9, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 2, waitingForRelease: 0, notStarted: 7, notStartedCritical: 1, notStartedHigh: 3, unsorted: 0 }
    const all = await rows({ criticalWaiting: 2 }, { security: { data: line, failed: false } })
    const some = await rows({}, { security: { data: { ...line, fixWaiting: 0, notStartedCritical: 0, notStartedHigh: 0 }, failed: false } })
    const filter = (n: MenuNeed) => Object.fromEntries([...new URLSearchParams(n.to.split('?')[1])].filter(([k]) => !['project', 'sort', 'dir', 'risk_kind'].includes(k)))
    // The server lists by these (security-fix-state-list.test.ts, open-bugs.test.ts) and counts by the same functions.
    expect(filter(all.get('critical_waiting')!)).toEqual({ status: 'open', severity: 'critical' })
    expect(filter(all.get('security_critical_not_started')!)).toEqual({ status: 'unresolved', fix_state: 'not_started', severity: 'critical' })
    expect(filter(all.get('security_high_not_started')!)).toEqual({ status: 'unresolved', fix_state: 'not_started', severity: 'high' })
    expect(filter(all.get('security_fixes_waiting')!)).toEqual({ status: 'unresolved', fix_state: 'fix_waiting' })
    expect(filter(some.get('security_not_started')!)).toEqual({ status: 'unresolved', fix_state: 'not_started' })
    expect([...all.values(), ...some.values()].map((n) => `${n.count} ${n.words}`)).toEqual([
      '1 critical security problem', '3 serious security problems', '2 security fixes to merge', '2 critical bugs are open', '7 possible security problems',
    ])
  })

  it('clean-ups and runner changes open the view that holds their requests', async () => {
    const got = await rows({ cleanupWaiting: 1, placementWaiting: 1 })
    expect([...got.values()].map((n) => [n.count, n.words, n.to])).toEqual([
      [1, 'repo clean-up waits for your OK', `/fixes?view=prs&tab=cleanup&project=${P}`],
      [1, 'CI runner change waits for your OK', `/ci?view=settings&project=${P}`],
    ])
  })
})
