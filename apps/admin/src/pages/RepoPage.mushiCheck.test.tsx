/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/RepoPage.mushiCheck.test.tsx
 * PURPOSE: P-MC1 (live 2026-12-05): kensaur.us had no fixes yet, so Fixes showed no Automation
 *          section and its owner could not set Mushi check at all. Since release 7 the setting
 *          sits in the Pull requests view's Open pull requests card; this pins that it is there
 *          for an app with no fixes, no pull requests and no GitHub repo.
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
          repo: { repo_url: null, default_branch: null, github_app_installation_id: null, last_indexed_at: null, indexing_enabled: false },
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
vi.mock('../components/repo/OpenPullRequests', () => ({
  OpenPullRequests: ({ settings }: { settings?: unknown }) => createElement('section', { 'data-testid': 'open-prs' }, settings as never),
}))
vi.mock('../components/fixes/PrCheckSettings', () => ({
  PrCheckSettings: ({ projectId }: { projectId: string }) => createElement('div', { 'data-testid': 'pr-check-settings', 'data-project': projectId }),
  PrCheckLink: () => null,
}))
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

describe('Mushi check setting with no fixes (P-MC1)', () => {
  it('shows on the Pull requests view for an app with no fixes, no pull requests and no repo', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/fixes?view=prs'] }, createElement(RepoPage)))
    })
    await flush()
    const setting = host.querySelector('[data-testid="open-prs"] [data-testid="pr-check-settings"]')
    expect(setting).not.toBeNull()
    expect(setting!.getAttribute('data-project')).toBe(P)
  })
})
