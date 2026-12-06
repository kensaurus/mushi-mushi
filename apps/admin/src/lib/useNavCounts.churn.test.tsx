/**
 * @vitest-environment jsdom
 */

/**
 * The sidebar counters (one nav-meta fan-out) under team churn: another tab of the same browser
 * that keeps switching the shared team flips this tab's team signal back and forth. Each flip is
 * a context that is neither loaded nor in flight, so before 2026-12-06 every flip started a full
 * nav-meta load. Now a context change starts at most one load a second, and the newest context
 * still loads once the flips stop.
 */

import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  let org = 'o1'
  const listeners = new Set<() => void>()
  return {
    calls: [] as Array<{ path: string; org: string }>,
    getOrg: () => org,
    setOrg: (next: string) => {
      org = next
      for (const l of listeners) l()
    },
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    reset: () => {
      org = 'o1'
      listeners.clear()
    },
  }
})

vi.mock('./supabase', () => ({
  apiFetch: vi.fn(async (path: string) => {
    h.calls.push({ path, org: h.getOrg() })
    return {
      ok: true,
      data: {
        generatedAt: '2026-12-06T00:00:00Z',
        slices: {},
        counts: {},
        projects: { projectCount: 1, neverIngestedCount: 0, staleKeyCount: 0 },
        members: null,
      },
    }
  }),
}))
vi.mock('./realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('./useEntitlements', () => ({ useEntitlements: () => ({ isSuperAdmin: false, has: () => false, loading: false }) }))
vi.mock('./fetchNavSlicesFallback', () => ({ fetchNavSlicesFallback: vi.fn() }))
vi.mock('./activeOrg', () => ({
  useActiveOrgSignal: () => useSyncExternalStore(h.subscribe, h.getOrg),
  getActiveOrgIdSnapshot: () => h.getOrg(),
}))
vi.mock('./activeProject', () => ({
  useActiveProjectSignal: () => 'p1',
  getActiveProjectIdSnapshot: () => 'p1',
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

const navMetaCalls = () => h.calls.filter((c) => c.path.includes('nav-meta'))

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function renderLive(): Promise<void> {
  vi.resetModules()
  const { useNavCounts } = await import('./useNavCounts')
  function Layout() {
    useNavCounts({ live: true })
    return null
  }
  await act(async () => {
    root.render(createElement(Layout))
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  h.calls.length = 0
  h.reset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('sidebar counters under team churn', () => {
  it('a team flipping every 100 ms for 10 s starts at most one nav-meta load a second', async () => {
    await renderLive()
    await advance(10)
    expect(navMetaCalls()).toHaveLength(1)
    for (let i = 0; i < 100; i++) {
      await act(async () => h.setOrg(i % 2 === 0 ? 'o2' : 'o1'))
      await advance(100)
    }
    // 10 s of churn: about one load a second, never one per flip (100).
    expect(navMetaCalls().length).toBeLessThanOrEqual(12)
  })

  it('the newest team still loads once the flips stop', async () => {
    await renderLive()
    await advance(10)
    for (let i = 0; i < 9; i++) {
      await act(async () => h.setOrg(i % 2 === 0 ? 'o2' : 'o1'))
      await advance(50)
    }
    await act(async () => h.setOrg('o3'))
    await advance(1_500)
    expect(navMetaCalls().at(-1)?.org).toBe('o3')
  })

  it('a single team switch after a quiet second loads at once', async () => {
    await renderLive()
    await advance(2_000)
    const before = navMetaCalls().length
    await act(async () => h.setOrg('o2'))
    await advance(10)
    expect(navMetaCalls().length).toBe(before + 1)
  })
})
