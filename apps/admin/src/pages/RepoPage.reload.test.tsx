/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/RepoPage.reload.test.tsx
 * PURPOSE: A realtime reload refreshes the Pull requests page in place.
 *          It used to set `loading` again, the page swapped to a skeleton and
 *          Clean up unmounted: the person's unticked boxes came back ticked
 *          and an open "Run now" confirm closed by itself (live walk 2026-12-01).
 *          It also reads (comprehension guard, ADR 0118) and shows one
 *          failing-CI number (ADR 0131 N4).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const s = vi.hoisted(() => ({ realtime: null as null | (() => void), mounts: 0, fetches: 0, gate: null as null | Promise<void>, stats: null as unknown, branches: [] as unknown[] }))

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
          branches: s.branches,
        },
      }
    }
    return { ok: true, data: { events: [] } }
  }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: s.stats, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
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
import { comprehensionProblems } from '../lib/comprehension'
import { EMPTY_REPO_STATS } from '../components/repo/RepoStatsTypes'
import { ciFailingCount } from '../lib/ciFailingCount'
import { failingCiTitle } from '../lib/countDefinitions'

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
  s.stats = null
  s.branches = []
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

  it('reads, and shows the one failing-CI number, on Pull requests with fix PRs failing CI', async () => {
    const stats = {
      ...EMPTY_REPO_STATS,
      hasAnyProject: true,
      hasRepo: true,
      hasGithubApp: true,
      prOpen: 4,
      ciPassing: 1,
      ciFailed: 2,
      merged: 3,
      topPriority: 'ci_failing' as const,
      topPriorityLabel: '2 open PRs have failing CI — review before merging.',
      topPriorityTo: '/repo?tab=branches&status=ci_failed',
    }
    s.stats = stats
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/repo?tab=branches'] }, createElement(RepoPage)))
    })
    await flush()
    expect(host.textContent).toContain(failingCiTitle(ciFailingCount(stats)))
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('a failing-CI link opens the fix attempt branches on that filter', async () => {
    s.branches = [{
      id: 'a1', report_id: 'r1', branch: 'mushi/fix-r1', pr_url: 'https://github.com/o/web/pull/7', pr_number: 7, pr_state: 'open', bucket: 'ci_failed',
      status: 'completed', check_run_status: 'completed', check_run_conclusion: 'failure', files_changed: null, lines_changed: null,
      started_at: null, completed_at: null, created_at: '2026-12-08T00:00:00Z', report_summary: 'Checkout button does nothing', report_category: 'bug', summary: null,
    }]
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/repo?tab=branches&status=ci_failed'] }, createElement(RepoPage)))
    })
    await flush()
    const toggle = [...host.querySelectorAll('button[aria-expanded]')].find((b) => b.textContent?.includes('Fix attempt branches'))
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
  })
})
