/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/RepoPage.reload.test.tsx
 * PURPOSE: A realtime reload refreshes the Pull requests page in place.
 *          It used to set `loading` again, the page swapped to a skeleton and
 *          Clean up unmounted: the person's unticked boxes came back ticked
 *          and an open "Run now" confirm closed by itself (live walk 2026-12-01).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const s = vi.hoisted(() => ({ realtime: null as null | (() => void), mounts: 0, fetches: 0, gate: null as null | Promise<void> }))

vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string) => {
    s.fetches += 1
    // The reload's answer waits until the test lets it through, so the page renders while it is in flight.
    if (s.gate) await s.gate
    if (path.startsWith('/v1/admin/repo/overview')) {
      return {
        ok: true,
        data: {
          repo: { repo_url: 'https://github.com/o/web', default_branch: 'main', github_app_installation_id: null, last_indexed_at: null, indexing_enabled: false },
          counts: { open: 0, ci_passing: 0, ci_failed: 0, merged: 0, failed_to_open: 0, total: 0 },
          branches: [],
        },
      }
    }
    return { ok: true, data: { events: [] } }
  }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
}))
vi.mock('../lib/realtime', () => ({
  useRealtimeReload: (_tables: string[], cb: () => void) => {
    s.realtime = cb
    return { channelState: 'idle' }
  },
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'web' } }) }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/repoModeUx', () => ({
  useRepoUx: () => ({ isQuickstart: false, isBeginner: false, isAdvanced: true, hideTabs: false, plainBanner: false, hideOverviewChrome: false, hideRepoSnapshot: true }),
}))
vi.mock('../components/repo/RepoCleanup', async () => {
  const { useEffect } = await import('react')
  return {
    RepoCleanup: () => {
      useEffect(() => {
        s.mounts += 1
      }, [])
      return createElement('div', { 'data-testid': 'cleanup' })
    },
  }
})
vi.mock('../components/repo/OpenPullRequests', () => ({ OpenPullRequests: () => null }))
vi.mock('../components/repo/ProjectReposCard', () => ({ ProjectReposCard: () => null }))

import { RepoPage } from './RepoPage'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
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
  Element.prototype.scrollIntoView ??= function scrollIntoView() {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  s.mounts = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve() })
}

describe('Pull requests page reload', () => {
  it('keeps Clean up mounted through a realtime reload', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/fixes?view=prs&tab=cleanup'] }, createElement(RepoPage)))
    })
    await flush()
    expect(host.querySelector('[data-testid="cleanup"]')).not.toBeNull()
    expect(s.mounts).toBe(1)
    const before = s.fetches
    let release = () => {}
    s.gate = new Promise<void>((r) => { release = r })
    // A fix_attempts change arrives: the page reads again.
    await act(async () => s.realtime?.())
    await flush()
    // While the read is in flight the page and Clean up stay on screen.
    expect(host.querySelector('[data-testid="cleanup"]')).not.toBeNull()
    s.gate = null
    await act(async () => release())
    await flush()
    expect(s.fetches).toBeGreaterThan(before)
    expect(host.querySelector('[data-testid="cleanup"]')).not.toBeNull()
    expect(s.mounts).toBe(1)
  })
})
