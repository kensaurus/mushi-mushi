/**
 * @vitest-environment jsdom
 *
 * /security reads its routes a bounded number of times (2026-12-06 05:39Z incident): one console
 * tab read GET …/ai-scan and GET …/security-check about 5 times a second for four minutes while
 * Mushi's database was near its memory limit. The page's own polling is every 4 s while a check
 * runs; the storm came from the team signal flipping (another tab of the same browser switching
 * the shared team), which refetched every read on the page each time. Real usePageData here, with
 * apiFetch counted per path.
 */

import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  let org = 'o1'
  const listeners = new Set<() => void>()
  return {
    calls: [] as string[],
    running: false,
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

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string) => {
    h.calls.push(path)
    if (path.endsWith('/security-check')) {
      return {
        ok: true,
        data: {
          available: true,
          supabaseConnected: true,
          running: h.running,
          lastRun: null,
          findings: [],
          settings: { liveTests: true, publicKeySet: false, testLoginsSet: false, rulesOff: [], severityOverrides: [], accepted: [], updatedAt: null },
        },
      }
    }
    if (path.endsWith('/ai-scan')) return { ok: true, data: { available: false } }
    return { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }
  },
  apiFetchMutate: async () => ({ ok: true, data: {} }),
}))
vi.mock('../lib/activeOrg', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useActiveOrgSignal: () => useSyncExternalStore(h.subscribe, h.getOrg),
}))
vi.mock('../lib/activeProject', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useActiveProjectSignal: () => 'p1',
  useProjectDataEpoch: () => 0,
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: el } = await import('react')
  return { PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => el('header', null, el('h1', null, title), children as never) }
})

import { SecurityPage } from './SecurityPage'
import { resetPageDataThrottle } from '../lib/usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SEC = '/v1/admin/projects/p1/security-check'
const AI = '/v1/admin/projects/p1/ai-scan'
const count = (path: string) => h.calls.filter((c) => c === path).length

let root: Root
let host: HTMLDivElement

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(async () => {
  vi.useFakeTimers()
  resetPageDataThrottle()
  h.calls = []
  h.running = false
  h.setOrg('o1')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/security?project=p1'] }, createElement(SecurityPage)))
  })
  await advance(0)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('SecurityPage reads', () => {
  it('while a check runs, each route is read about every 4 s, not in a loop', async () => {
    h.running = true
    await advance(4_100) // the first poll sees the run
    const sec0 = count(SEC)
    const ai0 = count(AI)
    await advance(10_000)
    // 10 s at one poll per 4 s.
    expect(count(SEC) - sec0).toBeLessThanOrEqual(3)
    expect(count(AI) - ai0).toBeLessThanOrEqual(3)
  })

  it('another tab flipping the shared team every 200 ms for 10 s does not read 5 times a second', async () => {
    const sec0 = count(SEC)
    const ai0 = count(AI)
    for (let i = 0; i < 50; i++) {
      await act(async () => h.setOrg(i % 2 ? 'o1' : 'o2'))
      await advance(200)
    }
    await advance(1_000)
    // One read a second per route at most, + the trailing one (it was 50+ each before).
    expect(count(SEC) - sec0).toBeLessThanOrEqual(12)
    expect(count(AI) - ai0).toBeLessThanOrEqual(12)
  })
})
