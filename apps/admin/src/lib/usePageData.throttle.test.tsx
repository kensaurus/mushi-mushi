/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/usePageData.throttle.test.tsx
 * PURPOSE: A page's reads are bounded however often its triggers fire.
 *
 * 2026-12-06 05:39Z: one console tab on /security read its two routes about 5 times a second for
 * four minutes while the database was near its memory limit. Every team signal flip (another tab
 * of the same browser switching the shared team in localStorage) refetched every hook on the page.
 * usePageData now starts at most one read per (scope, path) per second from such triggers, with
 * one trailing read so the newest context still lands. A read the page asks for (reload(), deps)
 * goes out straight away, up to four a second.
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

import { resetPageDataThrottle, usePageData } from './usePageData'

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

describe('usePageData read throttle', () => {
  it('the first read is never held back', async () => {
    await render('/v1/a')
    expect(calls('/v1/a')).toBe(1)
  })

  it('a team signal flipping every 100 ms for 10 s reads about once a second, not 100 times', async () => {
    await render('/v1/security-check')
    for (let i = 0; i < 100; i++) {
      await act(async () => h.setOrg(i % 2 ? 'o1' : 'o2'))
      await advance(100)
    }
    // 1 first read + one per second over 10 s, + the trailing one.
    expect(calls('/v1/security-check')).toBeLessThanOrEqual(12)
    expect(calls('/v1/security-check')).toBeGreaterThanOrEqual(10)
  })

  it('the newest team still lands once the flips stop', async () => {
    await render('/v1/b')
    await act(async () => h.setOrg('o2'))
    await act(async () => h.setOrg('o3'))
    await advance(1_100)
    expect(latest?.data).toEqual({ org: 'o3' })
  })

  it('a hot loop of reload() calls stays bounded, and a single reload still goes out', async () => {
    await render('/v1/c')
    for (let i = 0; i < 40; i++) {
      await act(async () => latest?.reload())
      await advance(50)
    }
    // 2 s of reloads every 50 ms (40 of them): about four reads a second, not 40.
    expect(calls('/v1/c')).toBeLessThanOrEqual(12)
    const before = calls('/v1/c')
    await advance(1_000)
    await act(async () => latest?.reload())
    await advance(0)
    expect(calls('/v1/c')).toBe(before + 1)
  })

  it('a new path is read straight away, whatever the old path read last', async () => {
    await render('/v1/d')
    await render('/v1/e')
    expect(calls('/v1/e')).toBe(1)
  })
})
