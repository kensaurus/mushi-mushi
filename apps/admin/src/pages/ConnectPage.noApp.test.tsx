/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ConnectPage.noApp.test.tsx
 * PURPOSE: Connect in a team with no apps (Screens check r8, run b8b5a817, /connect, score 4):
 *          "The no-app state lacks a direct action, and GitHub remains in a checking state after
 *          the page settles", with "Pick or create an app first", "Select a project above." and
 *          "3. GitHub Checking…" on one screen. Every step connects to an app, so the page shows
 *          the shared no-app state and its one action, and nothing reads as still checking.
 *          The real preflight hook runs here: with no app it must not be loading.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({ fetches: [] as string[] }))
const pageData = (data: unknown) => ({ data, loading: false, error: null, errorMessage: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() })

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    if (path === '/v1/admin/projects') return pageData({ projects: [] })
    if (path === '/v1/admin/mcp/stats') return pageData({ hasAnyProject: false, topPriority: 'no_project' })
    return pageData(null)
  },
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string) => {
    s.fetches.push(path)
    return { ok: true, data: null }
  }),
  apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
  invalidateApiCache: () => {},
  supabase: {
    auth: { getSession: async () => ({ data: { session: null } }) },
    channel: () => ({ on() { return this }, subscribe() { return this } }),
    removeChannel: () => {},
  },
}))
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
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock('../components/PagePosture', () => ({
  POSTURE_PRIORITY: { status: 0, nudge: 5, recommended: 10, heroOrSnapshot: 20, guide: 30 },
  PagePosture: ({ slots }: { slots: Array<{ show?: boolean; children: ReactNode }> }) =>
    createElement('div', null, ...slots.filter((sl) => sl.show !== false).map((sl) => sl.children)),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  s.fetches = []
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  globalThis.IntersectionObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  } as unknown as typeof IntersectionObserver
  window.matchMedia ??= ((query: string) => ({
    matches: true,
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
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Connect with no apps', () => {
  it('shows "No apps yet" with Add your first app, and nothing still checking', async () => {
    const { ConnectPage } = await import('./ConnectPage')
    await act(async () => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/connect'] }, createElement(ConnectPage)))
    })
    for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve() })

    const state = host.querySelector('[data-testid="no-app-state"]')
    expect(state?.getAttribute('data-presence')).toBe('none')
    expect(host.querySelector('[data-testid="no-app-add"]')?.textContent).toContain('Add your first app')
    // The quoted lines from the run are gone: one next step, said once.
    const text = host.textContent ?? ''
    expect(text).not.toContain('Checking…')
    expect(text).not.toContain('Pick or create an app first')
    expect(text).not.toContain('Select a project above')
    expect(text).not.toContain('Pick an app above')
    expect(host.querySelector('[data-testid="connect-steps"]')).toBeNull()
    expect(host.querySelector('[aria-busy="true"]')).toBeNull()
    // Nothing to check without an app: no preflight read.
    expect(s.fetches.some((p) => p.includes('/preflight'))).toBe(false)
  })
})
