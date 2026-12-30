/**
 * FILE: panels.overviewA11y.test.tsx
 * PURPOSE: Rewards overview keeps the 24 h counts readable (no low-contrast text-ok) and
 *          shows the 24h activity list as rows with a Show all toggle, not an inner scroll box
 *          whose last row was half cut (2026-11-19).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  pages: {} as Record<string, unknown>,
  /** Reads that failed, and reads still on the way, by path. */
  errors: {} as Record<string, string>,
  loading: new Set<string>(),
  reload: vi.fn(),
}))

vi.mock('../../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path ? (mocks.pages[path] ?? null) : null,
    loading: !!path && mocks.loading.has(path),
    error: path ? (mocks.errors[path] ?? null) : null,
    reload: () => mocks.reload(path),
    lastFetchedAt: null,
    isValidating: false,
  }),
}))
vi.mock('../../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../../../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../../../lib/useEntitlements', () => ({ useEntitlements: () => ({ has: () => false }) }))
vi.mock('../../../lib/toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}))

import { OverviewTab } from './panels'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  mocks.errors = {}
  mocks.loading.clear()
  mocks.reload.mockClear()
  mocks.pages = {
    '/v1/admin/rewards/overview': {
      active_contributors_30d: 0,
      points_awarded_30d: 0,
      tier_distribution: {},
      pending_payout_liability_usd: 0,
    },
    '/v1/admin/rewards/activity': {
      events: [
        {
          id: 'ev-1',
          action: 'report_submitted',
          points_awarded: 10,
          rejected_reason: null,
          metadata: null,
          created_at: new Date().toISOString(),
          end_users: { external_user_id: 'user-1', display_name: 'Ada' },
        },
      ],
      stats_24h: {
        total: 20,
        accepted: 17,
        rejected: 3,
        points_awarded: 40,
        rejection_rate_pct: 15,
        top_actions: [],
      },
    },
    '/v1/admin/rewards/leaderboard?range=30d&limit=25&offset=0': { data: [] },
    '/v1/admin/rewards/quests': [],
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function classes(el: Element): string[] {
  return (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
}

const FEED = '/v1/admin/rewards/activity'
const NOTHING = 'Nothing came in'

describe('the 24 h feed says what it knows (BL-443)', () => {
  const show = () => act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(OverviewTab)))
  })

  it('names the app when the testers were counted for one app', async () => {
    const overview = mocks.pages['/v1/admin/rewards/overview'] as Record<string, unknown>
    mocks.pages['/v1/admin/rewards/overview'] = { ...overview, project_id: 'app-1', active_contributors_30d: 2 }
    await show()
    expect(container.textContent).toContain('2 testers earned points in this app')
  })

  it('says a failed read failed and offers to try again, never "Nothing came in"', async () => {
    delete mocks.pages[FEED]
    mocks.errors[FEED] = 'The server did not answer. (HTTP_500)'
    await show()
    expect(container.textContent).not.toContain(NOTHING)
    const alert = container.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('What earned points could not be read')
    const retry = Array.from(alert.querySelectorAll('button')).find((b) => /try again|retry/i.test(b.textContent ?? ''))!
    act(() => retry.click())
    expect(mocks.reload).toHaveBeenCalledWith(FEED)
  })

  it('does not say "Nothing came in" while the feed is still being read', async () => {
    delete mocks.pages[FEED]
    mocks.loading.add(FEED)
    await show()
    expect(container.textContent).not.toContain(NOTHING)
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('keeps the rows it has when a later read fails', async () => {
    mocks.errors[FEED] = 'The server did not answer. (HTTP_500)'
    await show()
    expect(container.querySelector('[aria-label="Activity in the last 24 hours"]')!.textContent).toContain('Ada')
  })

  it.each([
    ['empty', []],
    ['older than a day', [{ id: 'old', action: 'session_minute', points_awarded: 1, rejected_reason: null, metadata: null, created_at: new Date(Date.now() - 30 * 3_600_000).toISOString(), end_users: null }]],
  ])('says a later read failed when the feed it has is %s', async (_name, events) => {
    ;(mocks.pages[FEED] as { events: unknown[] }).events = events
    mocks.errors[FEED] = 'The server did not answer. (HTTP_500)'
    await show()
    expect(container.textContent).not.toContain(NOTHING)
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('What earned points could not be read')
  })

  it('still says "Nothing came in" for a feed that was read and is empty', async () => {
    ;(mocks.pages[FEED] as { events: unknown[] }).events = []
    await show()
    expect(container.textContent).toContain(NOTHING)
  })
})

describe('rewards overview accessibility', () => {
  it('shows the 24 h counts as one inline strip in readable ink, not grey boxes or text-ok', async () => {
    // 2026-11-18: the four grey stat boxes became one strip (one level of card).
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(OverviewTab)))
    })
    const strip = container.querySelector('[data-testid="rewards-feed-strip"]')
    expect(strip).toBeTruthy()
    expect(strip!.querySelector('.bg-surface-overlay')).toBeNull()
    const accepted = Array.from(strip!.querySelectorAll('span')).find((el) => el.textContent === '17')
    expect(accepted).toBeTruthy()
    expect(classes(accepted!)).toContain('text-fg')
    expect(strip!.querySelector('.text-ok')).toBeNull()
    expect(strip!.textContent).toContain('+40 pts')
  })

  it('lists the 24h activity without an inner scroll box', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(OverviewTab)))
    })
    const list = container.querySelector('[aria-label="Activity in the last 24 hours"]')
    expect(list).toBeTruthy()
    expect(list!.getAttribute('role')).toBe('region')
    expect(list!.className).not.toContain('overflow-y-auto')
    expect(list!.className).not.toContain('max-h-')
    expect(list!.textContent).toContain('Ada')
    // One group needs no toggle.
    expect(container.querySelector('[data-testid="rewards-feed-toggle"]')).toBeNull()
  })

  it('shows five feed groups, then all of them on Show all', async () => {
    const now = Date.now()
    ;(mocks.pages['/v1/admin/rewards/activity'] as { events: unknown[] }).events = Array.from({ length: 7 }, (_, i) => ({
      id: `ev-${i}`,
      action: 'session_minute',
      points_awarded: 1,
      rejected_reason: null,
      metadata: null,
      created_at: new Date(now - i * 60_000).toISOString(),
      end_users: { external_user_id: `user-${i}`, display_name: `Tester ${i}` },
    }))
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(OverviewTab)))
    })
    expect(container.querySelectorAll('[data-testid="rewards-feed-group"]')).toHaveLength(5)
    const toggle = container.querySelector('[data-testid="rewards-feed-toggle"]') as HTMLButtonElement
    expect(toggle.textContent).toBe('Show all 7')
    await act(async () => { toggle.click() })
    expect(container.querySelectorAll('[data-testid="rewards-feed-group"]')).toHaveLength(7)
    // Words on the chip. The raw key stays on the title so it still matches Activity rules.
    const chip = container.querySelector('[data-testid="rewards-feed-group"] span')
    expect(chip!.textContent).toBe('Session minute')
    expect(chip!.getAttribute('title')).toBe('session_minute')
    expect(chip!.className).not.toContain('ok-')
    expect(container.textContent).toContain('all apps')
  })

  it('names the open app only for what was counted for it', async () => {
    Object.assign(mocks.pages['/v1/admin/rewards/activity'] as object, { project_id: 'p1' })
    mocks.pages['/v1/admin/rewards/leaderboard?range=30d&limit=25&offset=0'] = { data: [], meta: { project_id: 'p1' } }
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(OverviewTab)))
    })
    expect(container.textContent).toContain('What earned points in the last 24 hours, this app')
    expect(container.textContent).toContain('Top testers in 30 days, this app')
    expect(container.textContent).not.toContain('24 hours, all apps')
  })
})
