/**
 * @vitest-environment jsdom
 */

/**
 * Growth read the funnel's weeks as oldest first while the endpoint sends
 * them newest first (round-2 sweep 2026-11-18): the tiles showed the oldest
 * week ("Signups 0, week of Sep 28"), the chart ran "Nov 16 … Sep 28", and
 * drop-offs were red. Normal attrition is neutral; all-zero columns and an
 * empty 0–0 chart are not drawn.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const data = vi.hoisted(() => ({ byPath: {} as Record<string, { data?: unknown; error?: string; errorCode?: string }> }))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const hit = path ? Object.entries(data.byPath).find(([p]) => path.startsWith(p))?.[1] : undefined
    return {
      data: hit?.data ?? null,
      loading: false,
      error: hit?.error ?? null,
      errorCode: hit?.errorCode ?? null,
      reload: vi.fn(),
      lastFetchedAt: null,
      isValidating: false,
    }
  },
}))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ isOperator: true, loading: false }) }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title }: { title: string }) => createElement('h1', null, title),
}))

import { GrowthPage } from './GrowthPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const week = (week_start: string, over: Record<string, number> = {}) => ({
  week_start, visits: 0, signups: 0, projects: 0, keys: 0, sdk_installed: 0, activated: 0, fix_pulled: 0, habit: 0, paid: 0, ...over,
})

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(GrowthPage)))
  })
  return container.textContent ?? ''
}

describe('GrowthPage', () => {
  it('reads the current week from a newest-first response and draws attrition neutral', async () => {
    data.byPath = {
      '/v1/admin/growth/funnel': {
        data: {
          // Newest first, as company_funnel_weekly returns it.
          weeks: [week('2026-11-16', { visits: 19, signups: 1 }), week('2026-11-09', { visits: 88, signups: 2, projects: 1 }), week('2026-09-28', { signups: 7 })],
          by_source: [{ source: 'unknown', signups: 10, activated: 0 }],
          generated_at: '2026-11-18T13:27:15Z',
        },
      },
      '/v1/admin/growth/daily': { data: { days: [], by_src: [] } },
    }
    const text = await render()
    // The console's one date format (N7): "16 Nov", with the year only when it is not this one.
    expect(text).toMatch(/week of 16 Nov( 2026)?/)
    // The newest week heads the table.
    const firstRow = container.querySelector('tbody tr')!
    expect(firstRow.textContent).toMatch(/16 Nov/)
    // Empty chart: one line, no 0–0 axes.
    expect(container.querySelector('[data-testid="growth-activated-empty"]')).toBeTruthy()
    // All-zero stages are not columns.
    const heads = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent)
    expect(heads).toContain('Signups')
    expect(heads).not.toContain('Paid')
    expect(heads).not.toContain('Habit')
    // Drop-off is neutral, never red.
    expect(container.querySelector('tbody .text-danger, tbody .text-warn')).toBeNull()
    expect(text).toContain('Signups (3 wk)')
  })

  // Page views count views, not people: 47 views and 1 signup is no 98% drop-off.
  it('shows no drop-off from page views to signups', async () => {
    data.byPath = {
      '/v1/admin/growth/funnel': {
        data: {
          weeks: [week('2026-11-16', { visits: 47, signups: 1, projects: 1 })],
          by_source: [],
          generated_at: '2026-11-18T13:27:15Z',
        },
      },
      '/v1/admin/growth/daily': { data: { days: [], by_src: [] } },
    }
    const text = await render()
    const heads = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent)
    const cells = Array.from(container.querySelectorAll('tbody tr td')).map((td) => td.textContent)
    expect(cells[heads.indexOf('Signups')]).toBe('1')
    expect(text).not.toContain('−98%')
    expect(container.querySelector('[data-testid="growth-funnel-phone"]')!.textContent).not.toMatch(/Page views \d+ →/)
  })

  // Round-3 sweep 2026-11-19: four 0 tiles, and empty weeks filling the table.
  it('folds an all-zero week into one line and hides empty weeks behind a toggle', async () => {
    data.byPath = {
      '/v1/admin/growth/funnel': {
        data: {
          weeks: [week('2026-11-16', { visits: 19 }), week('2026-11-09', { visits: 88, signups: 2 }), week('2026-10-19')],
          by_source: [],
          generated_at: '2026-11-18T13:27:15Z',
        },
      },
      '/v1/admin/growth/daily': { data: { days: [], by_src: [] } },
    }
    await render()
    expect(container.querySelector('[data-testid="growth-week-empty"]')!.textContent).toContain('2 signups in the last 3 weeks')
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="growth-empty-weeks-toggle"]')!
    expect(toggle.textContent).toBe('Show 1 empty week')
    await act(async () => toggle.click())
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3)
  })

  // ADR 0075 §10: the headline activation measure, for accounts created in the last 30 days.
  it('shows the median minutes from sign-up to the first diagnosis, and says so when nobody got there', async () => {
    data.byPath = {
      '/v1/admin/growth/funnel': {
        data: {
          weeks: [],
          by_source: [],
          activation: { window_days: 30, accounts: 4, reached_a1: 3, median_minutes_to_a1: 7.5 },
          generated_at: '2026-11-30T13:27:15Z',
        },
      },
      '/v1/admin/growth/daily': { data: { days: [], by_src: [] } },
    }
    await render()
    expect(container.querySelector('[data-testid="growth-signup-to-a1"]')!.textContent).toBe(
      'Sign-up to first diagnosis: median 7.5 min · 3 of 4 accounts from the last 30 days',
    )
    act(() => root.unmount())
    root = createRoot(container)
    data.byPath['/v1/admin/growth/funnel'] = {
      data: { weeks: [], by_source: [], activation: { window_days: 30, accounts: 2, reached_a1: 0, median_minutes_to_a1: null }, generated_at: '2026-11-30T13:27:15Z' },
    }
    await render()
    expect(container.querySelector('[data-testid="growth-signup-to-a1"]')!.textContent).toContain('no new account has reached it yet')
  })

  it.each([[119, '119 min'], [120, '2 hours'], [47 * 60, '47 hours'], [48 * 60, '2 days'], [27_950, '19 days']])('says %s minutes as "%s"', async (minutes, words) => {
    data.byPath = {
      '/v1/admin/growth/funnel': { data: { weeks: [], by_source: [], activation: { window_days: 30, accounts: 3, reached_a1: 1, median_minutes_to_a1: minutes, by_goal: [{ goal: 'none', accounts: 3, reached_a1: 1, median_minutes_to_a1: minutes }] }, generated_at: '2027-01-02T08:00:00Z' } },
      '/v1/admin/growth/daily': { data: { days: [], by_src: [] } },
    }
    await render()
    expect(container.querySelector('[data-testid="growth-signup-to-a1"]')!.textContent).toContain(`median ${words} ·`)
    expect(container.querySelector('[data-testid="growth-signup-to-a1-by-goal"]')!.textContent).toBe(`By starting point: Not picked ${words} (1 of 3)`)
  })

  // ADR 0128 decision 8: the same measure per starting point, under the headline line.
  it('breaks sign-up to first diagnosis down by starting point when the server sends it', async () => {
    data.byPath = {
      '/v1/admin/growth/funnel': {
        data: {
          weeks: [],
          by_source: [],
          activation: {
            window_days: 30,
            accounts: 3,
            reached_a1: 2,
            median_minutes_to_a1: 6,
            by_goal: [
              { goal: 'agent', accounts: 2, reached_a1: 2, median_minutes_to_a1: 6 },
              { goal: 'none', accounts: 1, reached_a1: 0, median_minutes_to_a1: null },
            ],
          },
          generated_at: '2026-11-30T13:27:15Z',
        },
      },
      '/v1/admin/growth/daily': { data: { days: [], by_src: [] } },
    }
    await render()
    expect(container.querySelector('[data-testid="growth-signup-to-a1-by-goal"]')!.textContent).toBe(
      'By starting point: Coding agent 6 min (2 of 2) · Not picked – (0 of 1)',
    )
    // The headline line is unchanged.
    expect(container.querySelector('[data-testid="growth-signup-to-a1"]')!.textContent).toBe(
      'Sign-up to first diagnosis: median 6 min · 2 of 3 accounts from the last 30 days',
    )
  })

  it('says the daily scorecard was not checked when its read timed out', async () => {
    data.byPath = {
      '/v1/admin/growth/funnel': { data: { weeks: [], by_source: [], generated_at: '2026-11-18T13:27:15Z' } },
      '/v1/admin/growth/daily': { error: 'The server took too long to answer.', errorCode: 'TIMEOUT' },
    }
    await render()
    expect(container.querySelector('[data-testid="scorecard-not-checked"]')!.textContent).toContain('not checked')
  })
})
