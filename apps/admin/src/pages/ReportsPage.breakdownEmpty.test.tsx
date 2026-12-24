/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/ReportsPage.breakdownEmpty.test.tsx
 * PURPOSE: A "How it broke" filter that matches nothing says why (breakdowns are recorded only for
 *          reports diagnosed from release 1 on) and offers to clear just that filter, instead of the
 *          generic "No reports match" (live walk 2026-12-08). An app without breakdowns has neither the
 *          column nor the filter; the server says which (`breakdownsShown`).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_REPORTS_STATS } from '../components/reports/ReportsStatsTypes'

const PINNED = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'


const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; scope?: string }> }))
/** What the list answers: its rows, and whether it has a "How it broke" to show. `wait` holds the answer back. */
const list = vi.hoisted(() => ({ reports: [] as unknown[], shown: true as boolean | undefined, wait: null as Promise<void> | null }))

vi.mock('../lib/supabase', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    apiFetch: async (path: string, opts: { scope?: string } = {}) => {
      calls.list.push({ path, scope: opts.scope })
      if (path.startsWith('/v1/admin/reports?')) {
        await list.wait
        return { ok: true, data: { reports: list.reports, total: list.reports.length, breakdownsShown: list.shown } }
      }
      if (path.startsWith('/v1/admin/reports/stats')) {
        return { ok: true, data: { ...EMPTY_REPORTS_STATS, hasAnyProject: true, projectCount: 2, totalAllTime: 5 } }
      }
      if (path.startsWith('/v1/admin/reports/severity-stats')) {
        return {
          ok: true,
          data: {
            window_days: 14,
            bySeverity: { critical: 1, high: 1, medium: 0, low: 0 },
            total: 2,
            byDay: [],
          },
        }
      }
      if (path.startsWith('/v1/admin/setup')) return { ok: true, data: { has_any_project: true, projects: [] } }
      if (path.startsWith('/v1/admin/stats')) return { ok: true, data: { byStatus: {}, bySeverity: {}, total: 2, openCount: 2 } }
      return { ok: true, data: {} }
    },
  }
})

vi.mock('../lib/useDispatchPreflight', () => ({
  useDispatchPreflight: () => ({
    loading: false,
    ready: false,
    checks: [],
    failing: [{ key: 'github', ready: false, label: 'GitHub connected', hint: '', fixHref: '/connect' }],
    error: null,
    reload: () => {},
    repoUrl: 'https://github.com/acme/pinned',
  }),
}))

vi.mock('../lib/useStagedRealtime', () => ({
  useStagedRealtime: () => ({ stagedCount: 0, apply: () => {}, discard: () => {}, channelState: 'idle' }),
}))

vi.mock('../lib/realtime', () => ({
  useRealtimeReload: () => ({ channelState: 'idle' }),
}))

import { ReportsPage } from './ReportsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  calls.list = []
  Object.assign(list, { reports: [], shown: true, wait: null })
  window.localStorage.clear()
  window.matchMedia = ((q: string) => ({
    matches: true,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

async function render(url: string) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ReportsPage)))
  })
  await settle()
}



describe('ReportsPage breakdown filter with no matches', () => {
  it('says why older bugs have no breakdown and clears only that filter', async () => {
    await render(`/reports?project=${PINNED}&breakdown=T`)
    expect(host.textContent).toContain('No bugs here broke as "Time".')
    expect(host.textContent).toContain('How a bug broke is recorded from 8 Dec 2026')
    expect(host.textContent).not.toContain('No reports match the selected filters.')
    const clear = host.querySelector<HTMLButtonElement>('[data-testid="reports-empty-clear-breakdown"]')!
    expect(clear.textContent).toContain('Clear this filter')
    calls.list = []
    await act(async () => {
      clear.click()
    })
    await settle()
    const refetch = calls.list.find((c) => c.path.startsWith('/v1/admin/reports?'))
    expect(refetch?.path).not.toContain('breakdown=')
  })
})

describe('ReportsPage with no app', () => {
  it('says it once, with one button', async () => {
    await render('/reports')
    expect(host.textContent!.split('No apps yet').length - 1).toBe(1)
    expect(host.textContent).not.toContain('No reports yet')
    expect(host.querySelector('[data-testid="mushi-reports-sentry-import-toggle"]')).toBeNull()
    expect([...host.querySelectorAll('a')].filter((a) => a.getAttribute('href') === '/onboarding')).toHaveLength(1)
  })
})

describe('ReportsPage where breakdowns are off', () => {
  const BUG = {
    id: 'c0e99783-a48f-43bf-9fd9-84708dec1a3c', project_id: PINNED, description: 'Pay button dead', summary: 'Pay button dead', category: 'bug',
    severity: 'high', status: 'classified', created_at: '2026-12-02T10:00:00Z', user_category: 'bug', confidence: 0.9, component: null,
  }
  const column = () => [...host.querySelectorAll('thead th')].some((th) => th.textContent === 'How it broke')
  const filter = () => host.querySelector<HTMLSelectElement>('[data-testid="reports-filter-breakdown"]')

  it.each([
    ['none stored: neither column nor filter', false, false],
    ['on, or a bug still has one: both', true, true],
    ['a server that does not say yet: both, as before', undefined, true],
  ])('%s', async (_name, shown, both) => {
    Object.assign(list, { reports: [BUG], shown })
    await render(`/reports?project=${PINNED}`)
    expect(host.textContent).toContain('Pay button dead')
    expect([column(), Boolean(filter())]).toEqual([both, both])
  })

  it('has no column while the list loads, so none appears and vanishes', async () => {
    let answer = () => {}
    Object.assign(list, { reports: [BUG], shown: false, wait: new Promise<void>((r) => { answer = r }) })
    await render(`/reports?project=${PINNED}`)
    expect(host.querySelector('[aria-label="Loading reports"]')).toBeTruthy()
    expect([column(), Boolean(filter())]).toEqual([false, false])
    await act(async () => answer())
    await settle()
    expect(host.textContent).toContain('Pay button dead')
    expect(column()).toBe(false)
  })

  it('an old link with the filter set says why the list is empty, and lets it be cleared', async () => {
    list.shown = false
    await render(`/reports?project=${PINNED}&breakdown=T`)
    expect(filter()!.value).toBe('T')
    expect(host.textContent).toContain('How a bug broke is not recorded for this app, so this filter finds nothing here.')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="reports-empty-clear-breakdown"]')!.click())
    await settle()
    expect(filter()).toBeNull()
  })
})
