/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/RepoPage.noApp.test.tsx
 * PURPOSE: Fixes › Pull requests with no app shows the shared no-app state and its one action.
 *          Its read returned before the first fetch when no app was picked, so `loading` never
 *          cleared and the tab sat on placeholder rows (Screens check r8, run b8b5a817,
 *          /fixes?panel=pull-requests: "After 15.2 seconds, the page still shows placeholders").
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({ fetches: 0 }))

vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => {
    s.fetches += 1
    return { ok: true, data: { events: [] } }
  }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: null, loading: false, error: null, reload: vi.fn(), isValidating: false, lastFetchedAt: null }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))
vi.mock('../lib/useSetupStatus', () => ({
  useSetupStatus: () => ({
    data: { projects: [] },
    resolved: true,
    hasAnyProject: false,
    error: null,
    loading: false,
    activeProject: null,
    reload: () => {},
  }),
}))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../components/repo/RepoCleanup', () => ({ RepoCleanup: () => null }))
vi.mock('../components/repo/OpenPullRequests', () => ({ OpenPullRequests: () => null }))
vi.mock('../components/repo/ProjectReposCard', () => ({ ProjectReposCard: () => null }))

import { RepoPage } from './RepoPage'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  s.fetches = 0
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Pull requests with no app', () => {
  it('says "No apps yet" with Add your first app, never a loading skeleton', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/fixes?view=prs'] }, createElement(RepoPage)))
    })
    const state = host.querySelector('[data-testid="no-app-state"]')
    expect(state).not.toBeNull()
    expect(state?.getAttribute('data-presence')).toBe('none')
    expect(host.textContent).toContain('No apps yet')
    expect(host.querySelector('[data-testid="no-app-add"]')?.textContent).toContain('Add your first app')
    expect(host.textContent).not.toContain('Loading repo view')
    expect(host.querySelector('[aria-busy="true"]')).toBeNull()
    expect(s.fetches).toBe(0)
  })
})
