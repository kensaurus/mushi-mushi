/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/ReportsPage.breakdownEmpty.test.tsx
 * PURPOSE: A "How it broke" filter that matches nothing says why (breakdowns are recorded only for
 *          reports diagnosed from release 1 on) and offers to clear just that filter, instead of the
 *          generic "No reports match" (live walk 2026-12-08).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_REPORTS_STATS } from '../components/reports/ReportsStatsTypes'

const PINNED = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'


const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; scope?: string }> }))

vi.mock('../lib/supabase', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    apiFetch: async (path: string, opts: { scope?: string } = {}) => {
      calls.list.push({ path, scope: opts.scope })
      if (path.startsWith('/v1/admin/reports?')) return { ok: true, data: { reports: [], total: 0 } }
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
