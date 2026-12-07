/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/useNavCounts.test.tsx
 * PURPOSE: The sidebar's counters cost ONE request per context. Layout and
 *          PipelineStatusRibbon used to mount two hook instances that each
 *          fired ~12 requests; the store now shares one nav-meta call, maps
 *          its `counts`, and only fans out per slice when the API build has
 *          no nav-meta route at all.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceNavMetaResponse } from './workspaceNavMetaResponse'
import type { NavCounts } from './useNavCounts'
import { EMPTY_NAV_STAT_SLICES } from './extendedNavMeta'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
const fallback = vi.hoisted(() => ({ fetchNavSlicesFallback: vi.fn() }))
const entitlements = vi.hoisted(() => ({ isSuperAdmin: false, inventory: false }))

vi.mock('./supabase', () => ({ apiFetch: api.apiFetch }))
const realtime = vi.hoisted(() => ({ onChange: null as null | (() => void) }))
vi.mock('./realtime', () => ({
  useRealtimeReload: (_tables: unknown, onChange: () => void) => {
    realtime.onChange = onChange
    return { channelState: 'idle' }
  },
}))
vi.mock('./useEntitlements', () => ({
  useEntitlements: () => ({
    isSuperAdmin: entitlements.isSuperAdmin,
    has: (flag: string) => flag === 'inventory_v2' && entitlements.inventory,
  }),
}))
vi.mock('./fetchNavSlicesFallback', () => ({ fetchNavSlicesFallback: fallback.fetchNavSlicesFallback }))

function navMeta(overrides: Partial<WorkspaceNavMetaResponse> = {}): WorkspaceNavMetaResponse {
  return {
    generatedAt: '2026-10-04T00:00:00Z',
    slices: {
      ...EMPTY_NAV_STAT_SLICES,
      dashboard: {
        openBacklog: 0,
        fixesFailed: 0,
        fixesInProgress: 0,
        integrationIssues: 2,
        topPriority: null,
      } as unknown as WorkspaceNavMetaResponse['slices']['dashboard'],
    },
    counts: {
      fixesInFlight: 1,
      fixesFailed: 2,
      fixesRetryable: 1,
      prsOpen: 3,
      urgentOpenReports: 2,
      untriagedBacklog: 4,
      notificationsUnread: 5,
      queueFailed: 6,
      flaggedDevices: 7,
      feedbackWithReply: 8,
      judgeDisagreements: null,
      fixesNeedsYou: 9,
      regressedActions: null,
      superAdminSignups7d: null,
      superAdminChurn30d: null,
    },
    projects: { projectCount: 3, neverIngestedCount: 1, staleKeyCount: 0 },
    members: null,
    ...overrides,
  }
}

let container: HTMLDivElement
let root: Root
const seen: Record<string, NavCounts> = {}

/** Fresh module per test: the store is module-level by design. */
async function renderReaders(ids: string[], slices: string[] | null = null) {
  vi.resetModules()
  const mod = await import('./useNavCounts')
  const { useNavCounts } = mod
  function Reader({ id }: { id: string }) {
    seen[id] = useNavCounts(id === 'layout' ? { live: true, slices } : {})
    return null
  }
  await act(async () => {
    root.render(createElement('div', null, ...ids.map((id) => createElement(Reader, { key: id, id }))))
  })
  return mod
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  api.apiFetch.mockReset()
  fallback.fetchNavSlicesFallback.mockReset()
  entitlements.isSuperAdmin = false
  entitlements.inventory = false
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('useNavCounts', () => {
  it('only the live owner loads; a second reader shares its ONE request', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    await renderReaders(['layout', 'ribbon'])
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
    expect(api.apiFetch.mock.calls[0][0]).toBe('/v1/admin/workspace/nav-meta?include=counts%2Csidebar')
    expect(seen.layout.fixesFailed).toBe(2)
    expect(seen.ribbon.fixesFailed).toBe(2)
  })

  it('asks for inventory and super-admin numbers only when the user has them', async () => {
    entitlements.isSuperAdmin = true
    entitlements.inventory = true
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    await renderReaders(['layout'])
    expect(api.apiFetch.mock.calls[0][0]).toBe(
      '/v1/admin/workspace/nav-meta?include=counts%2Csidebar%2Cinventory%2Csuperadmin',
    )
  })

  it('maps every counter, taking integration issues from the dashboard slice', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    await renderReaders(['layout'])
    expect(seen.layout).toMatchObject({
      fixesInFlight: 1,
      fixesFailed: 2,
      fixesRetryable: 1,
      prsOpen: 3,
      urgentOpenReports: 2,
      untriagedBacklog: 4,
      notificationsUnread: 5,
      queueFailed: 6,
      flaggedDevices: 7,
      feedbackWithReply: 8,
      fixesNeedsYou: 9,
      healthIssues: 2,
      projectCount: 3,
      projectsNeedingAttention: 1,
      // A failed counter renders no badge (0 with hideWhenZero).
      judgeDisagreements: 0,
      memberCount: null,
      ready: true,
    })
  })

  it('shows no counter badges from an older API without counts', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta({ counts: undefined }) })
    await renderReaders(['layout'])
    expect(seen.layout.fixesFailed).toBe(0)
    expect(seen.layout.untriagedBacklog).toBe(0)
    expect(seen.layout.healthIssues).toBe(2)
  })

  it('asks only for the slices the sidebar renders', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    await renderReaders(['layout'], ['settings', 'dashboard', 'fixes'])
    expect(api.apiFetch.mock.calls[0][0]).toBe(
      '/v1/admin/workspace/nav-meta?include=counts%2Csidebar&slices=dashboard%2Cfixes%2Csettings',
    )
  })

  it('on an outage before any load, stays "not checked" instead of showing zeros', async () => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'HTTP_ERROR', message: '503: unavailable' } })
    await renderReaders(['layout'])
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
    // No per-slice fan-out against a struggling API.
    expect(fallback.fetchNavSlicesFallback).not.toHaveBeenCalled()
    // ready=false: badges, section counts, hero and ribbon all hide.
    expect(seen.layout.ready).toBe(false)
  })

  it('falls back per slice only when the API has no nav-meta route (404)', async () => {
    api.apiFetch.mockImplementation(async (path: string) =>
      path.startsWith('/v1/admin/workspace/nav-meta')
        ? { ok: false, error: { code: 'HTTP_ERROR', message: '404: 404 Not Found' } }
        : { ok: true, data: { projectCount: 2, neverIngestedCount: 0, staleKeyCount: 0 } },
    )
    fallback.fetchNavSlicesFallback.mockResolvedValue(EMPTY_NAV_STAT_SLICES)
    await renderReaders(['layout'])
    expect(fallback.fetchNavSlicesFallback).toHaveBeenCalledTimes(1)
    expect(seen.layout.projectCount).toBe(2)
  })

  it('refreshNavCounts re-reads the live context fresh after a page mutation', async () => {
    // e.g. retiring a lesson: lessons is not in the realtime publication, so
    // the page asks for new numbers. fresh=1 skips the server's 15 s cache.
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    const { refreshNavCounts } = await renderReaders(['layout'], ['lessons'])
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta({ counts: { ...navMeta().counts!, flaggedDevices: 4 } }) })
    await act(async () => {
      refreshNavCounts()
    })
    expect(api.apiFetch).toHaveBeenCalledTimes(2)
    expect(api.apiFetch.mock.calls[1][0]).toBe(
      '/v1/admin/workspace/nav-meta?include=counts%2Csidebar&slices=lessons&fresh=1',
    )
    expect(seen.layout.flaggedDevices).toBe(4)
  })

  it('realtime changes re-read at most once per 45 s, the last change still picked up', async () => {
    // Background workers write fix_events every few seconds; each nav-meta
    // read costs the server seconds (2026-10-23: 14 reads in 2 minutes).
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await renderReaders(['layout'], ['fixes'])
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
    vi.useFakeTimers()
    try {
      // Someone is using the window (an unattended one is throttled like an unfocused one).
      window.dispatchEvent(new Event('pointerdown'))
      await act(async () => realtime.onChange!())
      const afterFirst = api.apiFetch.mock.calls.length
      await act(async () => {
        realtime.onChange!()
        realtime.onChange!()
        vi.advanceTimersByTime(5_000)
      })
      expect(api.apiFetch).toHaveBeenCalledTimes(afterFirst)
      await act(async () => {
        vi.advanceTimersByTime(15_000)
      })
      // 20 s in: still inside the window (it was 15 s before 2026-10-31).
      expect(api.apiFetch).toHaveBeenCalledTimes(afterFirst)
      await act(async () => {
        vi.advanceTimersByTime(30_000)
      })
      expect(api.apiFetch).toHaveBeenCalledTimes(afterFirst + 1)
      expect(String(api.apiFetch.mock.calls.at(-1)![0])).toContain('fresh=1')
    } finally {
      vi.useRealTimers()
      focus.mockRestore()
    }
  })

  it('an unfocused window re-reads at most once per 5 min and catches up on focus', async () => {
    // A console left open on a second screen re-read nav-meta all night
    // (2026-11-28: 207 reads in 6 h, each ~95 database calls).
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await renderReaders(['layout'], ['fixes'])
    vi.useFakeTimers()
    try {
      await act(async () => realtime.onChange!())
      const afterFirst = api.apiFetch.mock.calls.length
      focus.mockReturnValue(false)
      await act(async () => {
        realtime.onChange!()
        vi.advanceTimersByTime(60_000)
      })
      // 60 s: past the focused 45 s window, still inside the unfocused one.
      expect(api.apiFetch).toHaveBeenCalledTimes(afterFirst)
      focus.mockReturnValue(true)
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(api.apiFetch).toHaveBeenCalledTimes(afterFirst + 1)
      expect(String(api.apiFetch.mock.calls.at(-1)![0])).toContain('fresh=1')
    } finally {
      vi.useRealTimers()
      focus.mockRestore()
    }
  })

  it('a focused window nobody used for 5 min re-reads at most once per 5 min and catches up on the next click', async () => {
    // 2026-11-29 07:00 UTC: a console window left in front kept focus and
    // re-read nav-meta 58 times an hour (~30 database calls each).
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await renderReaders(['layout'], ['fixes'])
    vi.useFakeTimers()
    try {
      window.dispatchEvent(new Event('pointerdown'))
      await act(async () => realtime.onChange!())
      // Nobody touches the window for 6 minutes, while workers keep writing.
      await act(async () => {
        vi.advanceTimersByTime(6 * 60_000)
      })
      await act(async () => realtime.onChange!())
      const afterIdle = api.apiFetch.mock.calls.length
      await act(async () => {
        realtime.onChange!()
        vi.advanceTimersByTime(60_000)
      })
      // 60 s after the last read: the attended 45 s window has passed, the unattended one has not.
      expect(api.apiFetch).toHaveBeenCalledTimes(afterIdle)
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown'))
      })
      expect(api.apiFetch).toHaveBeenCalledTimes(afterIdle + 1)
      expect(String(api.apiFetch.mock.calls.at(-1)![0])).toContain('fresh=1')
    } finally {
      vi.useRealTimers()
      focus.mockRestore()
    }
  })

  // 2026-12-04: idle for 15 minutes, the sidebar stops re-reading nav-meta until someone is back.
  it('a window nobody used for 15 min does not re-read on worker writes, and reads on the next click', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: navMeta() })
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await renderReaders(['layout'], ['fixes'])
    vi.useFakeTimers()
    try {
      window.dispatchEvent(new Event('pointerdown'))
      await act(async () => {
        vi.advanceTimersByTime(16 * 60_000)
      })
      const before = api.apiFetch.mock.calls.length
      // Workers keep writing for an hour; nobody is at the window.
      for (let i = 0; i < 12; i++) {
        await act(async () => {
          realtime.onChange!()
          vi.advanceTimersByTime(5 * 60_000)
        })
      }
      expect(api.apiFetch).toHaveBeenCalledTimes(before)
      await act(async () => {
        window.dispatchEvent(new Event('pointerdown'))
      })
      expect(api.apiFetch).toHaveBeenCalledTimes(before + 1)
      expect(String(api.apiFetch.mock.calls.at(-1)![0])).toContain('fresh=1')
    } finally {
      vi.useRealTimers()
      focus.mockRestore()
    }
  })

  it('refreshNavCounts does nothing before the sidebar has loaded', async () => {
    vi.resetModules()
    const { refreshNavCounts } = await import('./useNavCounts')
    refreshNavCounts()
    expect(api.apiFetch).not.toHaveBeenCalled()
  })
})
