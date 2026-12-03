/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/UsersPage.test.tsx
 * PURPOSE: The /users snapshot must not paint zero defaults while the metrics
 *          request is in flight, and a failed first request must not stay on
 *          "Loading…". Goes through UsersPage so a `metrics ?? EMPTY_USERS_STATS`
 *          fallback fails this test.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearLastGood } from '../lib/lastGoodCache'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch: api.apiFetch }))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isSuperAdmin: true, loading: false }),
}))

import { UsersPage } from './UsersPage'

const METRIC_KEYS = ['total-signups', 'paid-users', 'mrr', 'signups-7d', 'signups-30d', 'churn-30d']
const METRICS = {
  total_users: 42,
  paid_users: 7,
  mrr_usd: 19,
  signups_last_7d: 3,
  signups_last_30d: 11,
  churn_last_30d: 1,
}

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

function metric(key: string): HTMLElement {
  const item = host.querySelector(`[data-testid="users-snapshot"] [data-testid="stat-${key}"]`)
  expect(item, key).not.toBeNull()
  return item as HTMLElement
}

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  clearLastGood()
  api.apiFetch.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Users list settles immediately. The metrics call stays on `gate` until the test lets it finish. */
function holdMetrics(): { resolve: (value: unknown) => void } {
  let resolve!: (value: unknown) => void
  const gate = new Promise((r) => {
    resolve = r
  })
  api.apiFetch.mockImplementation((path: string) => {
    if (path.startsWith('/v1/super-admin/metrics')) return gate
    if (path.startsWith('/v1/super-admin/users')) {
      return Promise.resolve({ ok: true, data: { users: [], next_cursor: null, limit: 100 } })
    }
    return Promise.resolve({ ok: false, error: { message: `unexpected ${path}`, code: 'TEST' } })
  })
  return { resolve }
}

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(UsersPage)))
  })
}

describe('UsersPage metrics snapshot', () => {
  it('shows placeholders while the metrics request is pending, then the returned numbers', async () => {
    const metrics = holdMetrics()
    await renderPage()

    for (const key of METRIC_KEYS) {
      const item = metric(key)
      expect(item.textContent, key).toContain('—')
      expect(item.textContent, key).toContain('Loading…')
      expect(item.textContent, key).not.toMatch(/\b0\b/)
    }
    expect(host.querySelector('[data-testid="users-snapshot"]')!.textContent).not.toContain('No paid users')

    await act(async () => {
      metrics.resolve({ ok: true, data: METRICS })
    })

    expect(metric('total-signups').textContent).toContain('42')
    expect(metric('paid-users').textContent).toContain('7')
    expect(metric('paid-users').textContent).not.toContain('No paid users')
    expect(metric('mrr').textContent).toContain('$19')
    expect(metric('signups-7d').textContent).toContain('3')
    expect(metric('signups-30d').textContent).toContain('11')
    expect(metric('churn-30d').textContent).toContain('1')
    for (const key of METRIC_KEYS) expect(metric(key).textContent, key).not.toContain('Loading')
  })

  it('says unavailable when the first metrics request fails, and never "Loading…"', async () => {
    const metrics = holdMetrics()
    await renderPage()
    expect(metric('total-signups').textContent).toContain('Loading…')

    await act(async () => {
      metrics.resolve({ ok: false, error: { message: 'Request failed', code: 'HTTP_ERROR' } })
    })

    for (const key of METRIC_KEYS) {
      const item = metric(key)
      expect(item.textContent, key).toContain('Unavailable')
      expect(item.textContent, key).not.toContain('Loading')
      expect(item.textContent, key).not.toMatch(/\b0\b/)
    }
    expect(host.querySelector('[data-testid="users-snapshot"]')!.textContent).not.toContain('No paid users')
  })
})
