/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/RewardsPage.test.tsx
 * PURPOSE: What Tester rewards does, apart from how it looks: the one thing it says first and its button, which
 *          part a link opens, and what turning rewards on or off sends. Who may change what is in
 *          viewerButtons.test.tsx.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_REWARDS_STATS, type RewardsStats } from '../components/rewards/types'

const P = '1000000f-0000-4000-8000-000000000000'
const mocks = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  /** A path whose answer is on its way, and one that failed. */
  waits: '',
  fails: '',
  role: 'owner',
  plan: true,
  planLoading: false,
  reload: vi.fn(),
  sent: vi.fn(async (_path: string, _init?: { method?: string; body?: string }): Promise<unknown> => ({ ok: true, data: {} })),
}))

vi.mock('../lib/supabase', async (orig) => ({ ...(await orig<Record<string, unknown>>()), apiFetch: mocks.sent }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path ? (mocks.answers[path.split('?')[0]!] ?? null) : null,
    loading: path === mocks.waits, error: path === mocks.fails ? 'The server did not answer.' : null, errorCode: null, reload: () => mocks.reload(path), lastFetchedAt: null, isValidating: false,
  }),
}))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ has: () => mocks.plan, planName: mocks.plan ? 'Studio' : 'Free', loading: mocks.planLoading, projectRole: mocks.role, canEditProject: mocks.role !== 'viewer', error: null }),
}))
vi.mock('../lib/activeOrg', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useActiveOrgSignal: () => 'org-1' }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }), useRealtime: () => undefined }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip, children }: { title: string; strip?: ReactNode; children?: ReactNode }) => createElement('div', null, title, strip, children) }))

import { RewardsPage } from './RewardsPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
let at = ''
const Where = () => {
  const l = useLocation()
  at = l.pathname + l.search
  return null
}

function answer(over: Partial<RewardsStats> = {}, more: Record<string, unknown> = {}) {
  mocks.answers = {
    '/v1/admin/rewards/stats': {
      ...EMPTY_REWARDS_STATS, organizationId: 'org-1', organizationName: 'Shop team', projectId: P, projectName: 'Shop', projectRewardsEnabled: true,
      enabledRulesCount: 3, enabledTiersCount: 2, activeContributors30d: 4, pointsAwarded30d: 1200, topPriority: 'healthy', ...over,
    },
    '/v1/admin/rewards/overview': { active_contributors_30d: 4, points_awarded_30d: 1200, tier_distribution: { champion: 1, explorer: 3 }, pending_payout_liability_usd: 0 },
    '/v1/admin/rewards/tiers': [
      { id: 't1', slug: 'explorer', display_name: 'Explorer', display_order: 1, points_threshold: 0, perks: {}, host_credit_payload: null, monetary_reward_usd: null, enabled: true },
      { id: 't2', slug: 'champion', display_name: 'Champion', display_order: 2, points_threshold: 500, perks: {}, host_credit_payload: null, monetary_reward_usd: null, enabled: true },
    ],
    '/v1/admin/rewards/rules': [],
    ...more,
  }
}
async function render(url = '/rewards') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ToastProvider, null, createElement(RewardsPage), createElement(Where))))
  })
}
const named = (name: string) => [...host.querySelectorAll<HTMLElement>('button, a')].filter((b) => (b.textContent ?? '').trim() === name)
async function press(name: string) {
  expect(named(name), `no control "${name}"`).not.toHaveLength(0)
  await act(async () => named(name)[0]!.click())
}
const calls = () => mocks.sent.mock.calls.map(([path, init]) => [init?.method ?? 'GET', path, init?.body ? JSON.parse(init.body) : null])
const panel = () => host.querySelector('[role="tabpanel"]')?.id

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(mocks, { waits: '', fails: '', role: 'owner', plan: true, planLoading: false })
  mocks.reload.mockClear()
  mocks.sent.mockReset()
  mocks.sent.mockResolvedValue({ ok: true, data: {} })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Thank-you points: what it says first', () => {
  it('counts nobody as climbed before the ladder is read, and says when it could not be', async () => {
    const tiers = '/v1/admin/rewards/tiers'
    answer({}, { [tiers]: null })
    mocks.waits = tiers
    await render()
    expect(host.textContent).not.toContain('climbed')
    Object.assign(mocks, { waits: '', fails: tiers })
    await render()
    expect(host.textContent).toContain('The steps could not be read')
    expect(host.textContent).not.toContain('climbed')
  })

  it('a program that runs says who earned what in one line, with no tiles and no banner', async () => {
    answer()
    await render()
    const text = host.textContent ?? ''
    expect(text).toContain('Rewards are on: 4 testers earned 1,200 points in 30 days')
    // Nothing owed is not said.
    expect(text).not.toContain('$0.00')
    expect(text).not.toContain('Rewards loop active')
  })

  it('rewards that are off are said once, with the one button that turns them on', async () => {
    answer({ projectRewardsEnabled: false, topPriority: 'project_disabled' })
    await render('/rewards?tab=settings')
    expect((host.textContent ?? '').match(/Rewards are off/g)).toHaveLength(1)
    expect(named('Turn on rewards')).toHaveLength(1)
    await press('Turn on rewards')
    expect(calls()).toEqual([['PUT', '/v1/admin/rewards/project-status', { project_id: P, enabled: true }]])
    expect(mocks.reload).toHaveBeenCalledWith('/v1/admin/rewards/stats')
  })

  it('turns them off on Settings only', async () => {
    answer()
    await render()
    expect(named('Turn off')).toHaveLength(0)
    await act(async () => root.render(null))
    await render('/rewards?tab=settings')
    await press('Turn off')
    expect(calls()).toEqual([['PUT', '/v1/admin/rewards/project-status', { project_id: P, enabled: false }]])
  })

  it('reads nothing again when the server refuses the change', async () => {
    answer({ projectRewardsEnabled: false, topPriority: 'project_disabled' })
    mocks.sent.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can do this.' } })
    await render()
    await press('Turn on rewards')
    expect(mocks.reload).not.toHaveBeenCalled()
  })

  it.each([
    ['no rules', { topPriority: 'no_rules' }, 'No activity rules enabled', 'Add rules', 'rewards-panel-rules'],
    ['a failing webhook', { topPriority: 'webhooks_failing', webhooksFailing: 2, topPriorityTo: '/rewards?tab=settings' }, '2 reward webhooks failing: your app does not hear', 'Fix webhooks', 'rewards-panel-settings'],
    ['an open dispute', { topPriority: 'open_disputes', openDisputesCount: 1, topPriorityTo: '/rewards?tab=settings' }, '1 open dispute', 'Review disputes', 'rewards-panel-settings'],
    ['nobody with points', { topPriority: 'no_contributors', activeContributors30d: 0 }, 'nobody has earned points yet', 'Run simulator', 'rewards-panel-sandbox'],
  ] as const)('%s leads to the part that settles it', async (_what, over, words, name, opened) => {
    answer(over)
    await render()
    expect(host.textContent).toContain(words)
    await press(name)
    expect(panel()).toBe(opened)
  })
})

describe('Thank-you points: the plan', () => {
  it('without the plan it leads to the plans, and offers no switch', async () => {
    mocks.plan = false
    answer({ projectRewardsEnabled: false, topPriority: 'project_disabled' })
    await render()
    expect(host.textContent).toContain('Rewards program needs Builder or higher')
    expect(named('View plans')[0]!.getAttribute('href')).toBe('/billing')
    expect(named('Turn on rewards')).toHaveLength(0)
  })

  it('claims no lock while the plan is still being read', async () => {
    mocks.plan = false
    mocks.planLoading = true
    answer()
    await render()
    expect(host.textContent).not.toContain('needs Builder')
  })
})

describe('Thank-you points: its parts', () => {
  it('opens the part a link names, and an old name is rewritten to the new one', async () => {
    answer()
    await render('/rewards?tab=webhooks&project=p')
    expect(at).toBe('/rewards?tab=settings&project=p')
    expect(panel()).toBe('rewards-panel-settings')
    await act(async () => root.render(null))
    await render('/rewards?tab=nonsense')
    expect(at).toBe('/rewards')
    expect(panel()).toBe('rewards-panel-overview')
  })

  it('keeps the rest of the address when a part is chosen', async () => {
    answer()
    await render('/rewards?project=p')
    await press('Tier ladder')
    expect(at).toBe('/rewards?project=p&tab=tiers')
    await press('Overview')
    expect(at).toBe('/rewards?project=p')
  })

  it('shows how many people stand on each step, in the order of the ladder', async () => {
    answer()
    await render()
    expect(host.textContent).toContain('4 tier holders')
    const steps = [...host.querySelectorAll('[data-testid="rewards-tier-step"]')].map((el) => el.textContent)
    expect(steps).toEqual(['3 Explorerfrom 0 points', '1 Championfrom 500 points'])
  })

  it('fills in the recommended rules when there are none', async () => {
    answer()
    await render('/rewards?tab=rules')
    await press('Use recommended defaults')
    expect(calls()).toEqual([['POST', '/v1/admin/rewards/presets/apply', null]])
    expect(mocks.reload).toHaveBeenCalledWith('/v1/admin/rewards/rules')
  })
})
