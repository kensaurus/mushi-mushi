/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/usePageData.recovers.test.tsx
 * PURPOSE: A page that met a server failure asks again by itself.
 *
 * Owner 2026-12-30: "Changes to read", opened during a five-minute database upgrade, still showed
 * its error long after the database was back, until somebody pressed Retry.
 */

import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageDataState } from './usePageData'

const h = vi.hoisted(() => {
  let org = 'o1'
  const listeners = new Set<() => void>()
  return {
    apiFetch: vi.fn(),
    getOrg: () => org,
    setOrg: (next: string) => {
      org = next
      for (const l of listeners) l()
    },
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
})
vi.mock('./supabase', () => ({ apiFetch: h.apiFetch }))
vi.mock('./activeProject', () => ({ useActiveProjectSignal: () => 'p1', useProjectDataEpoch: () => 0 }))
vi.mock('./activeOrg', () => ({ useActiveOrgSignal: () => useSyncExternalStore(h.subscribe, h.getOrg) }))

import { resetPageDataThrottle, SERVER_RETRY_DELAYS_MS, usePageData } from './usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let latest: PageDataState<unknown> | null = null

function Harness({ path }: { path: string }) {
  latest = usePageData<unknown>(path)
  return null
}

const calls = (path: string) => h.apiFetch.mock.calls.filter((c) => c[0] === path).length

async function render(path: string): Promise<void> {
  await act(async () => {
    root.render(createElement(Harness, { path }))
  })
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  resetPageDataThrottle()
  h.setOrg('o1')
  h.apiFetch.mockReset()
  h.apiFetch.mockImplementation(async () => ({ ok: true, data: { org: h.getOrg() } }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const down = { ok: false, serverFailed: true, error: { code: 'MFA_CHECK_UNAVAILABLE', message: 'No database' } }
let visibility: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })

describe('usePageData after a server failure', () => {
  beforeEach(() => {
    visibility = 'visible'
  })

  it('shows the page without a press once the server answers again', async () => {
    h.apiFetch.mockResolvedValueOnce(down).mockResolvedValueOnce(down)
    await render('/v1/held')
    expect(latest?.errorCode).toBe('MFA_CHECK_UNAVAILABLE')
    await advance(SERVER_RETRY_DELAYS_MS[0])
    expect(calls('/v1/held')).toBe(2)
    expect(latest?.errorCode).toBe('MFA_CHECK_UNAVAILABLE')
    await advance(SERVER_RETRY_DELAYS_MS[1])
    expect(latest?.data).toEqual({ org: 'o1' })
    expect(latest?.error).toBeNull()
    await advance(600_000)
    expect(calls('/v1/held')).toBe(3)
  })

  it('keeps the message still while it asks, no jump back to a loading page', async () => {
    h.apiFetch.mockResolvedValueOnce(down).mockImplementationOnce(() => new Promise(() => {}))
    await render('/v1/still')
    await advance(SERVER_RETRY_DELAYS_MS[0])
    expect(calls('/v1/still')).toBe(2)
    expect(latest?.loading).toBe(false)
    expect(latest?.isValidating).toBe(true)
    expect(latest?.errorCode).toBe('MFA_CHECK_UNAVAILABLE')
  })

  it('a hidden tab asks nothing until somebody looks at it', async () => {
    h.apiFetch.mockResolvedValueOnce(down)
    await render('/v1/hidden')
    visibility = 'hidden'
    await advance(600_000)
    expect(calls('/v1/hidden')).toBe(1)
    visibility = 'visible'
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(latest?.data).toEqual({ org: 'o1' })
  })

  it('stops after its last try', async () => {
    h.apiFetch.mockResolvedValue(down)
    await render('/v1/down')
    for (const delay of SERVER_RETRY_DELAYS_MS) await advance(delay)
    await advance(600_000)
    expect(calls('/v1/down')).toBe(1 + SERVER_RETRY_DELAYS_MS.length)
  })

  it('an answer that says no is not asked again', async () => {
    h.apiFetch.mockResolvedValue({ ok: false, error: { code: 'FORBIDDEN', message: 'Not yours' } })
    await render('/v1/no')
    await advance(600_000)
    expect(calls('/v1/no')).toBe(1)
  })

  it('leaving the page stops it', async () => {
    h.apiFetch.mockResolvedValueOnce(down)
    await render('/v1/left')
    await render('/v1/other')
    await advance(600_000)
    expect(calls('/v1/left')).toBe(1)
  })
})
