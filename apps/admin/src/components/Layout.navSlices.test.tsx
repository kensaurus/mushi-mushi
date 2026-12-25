/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.navSlices.test.tsx
 * PURPOSE: Pin which nav-meta slices Layout asks `useNavCounts` for.
 *          The one sidebar asks only for the top level's badges (the
 *          same for the owner, ADR 0069); sub-pages and the Operator
 *          section read the base counts (ADR 0148). The open page adds nothing when it is not
 *          in the sidebar — that union existed for `layoutHeroFromStats`,
 *          which has no caller.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { navSlicesForPaths } from '../lib/navBadges'
import { BUILDER_CORE_NAV_PATHS } from '../lib/navRegistry'

const state = vi.hoisted(() => ({
  // The owner's account; a builder test sets false. Both get the same sidebar (ADR 0069).
  isOperator: true,
  sliceCalls: [] as Array<readonly string[] | null | undefined>,
}))

vi.mock('../lib/useNavCounts', () => ({
  useNavCounts: (opts: { live?: boolean; slices?: readonly string[] | null } = {}) => {
    if (opts.live) state.sliceCalls.push(opts.slices)
    return { ready: false, slices: {} }
  },
  toneForBacklog: () => 'warn',
}))


vi.mock('../lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', email: 'owner@example.com' }, signOut: async () => {} }),
}))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isSuperAdmin: false, isOperator: state.isOperator, has: () => true, loading: false }),
}))
vi.mock('../lib/useSetupStatus', () => ({
  useSetupStatus: () => ({ loading: false, activeProject: null, selectors: { done: true } }),
}))
vi.mock('../lib/useProjectSnapshots', () => ({
  useProjectSnapshots: () => ({ byId: new Map() }),
}))
vi.mock('./ProjectSwitcher', () => ({
  ProjectSwitcher: () => null,
  useActiveProjectId: () => 'p1',
}))
vi.mock('../lib/useDocumentTitle', () => ({ useDocumentTitle: () => {} }))
vi.mock('../lib/favicon', () => ({ useFaviconBadge: () => {} }))
vi.mock('../lib/useMediaQuery', () => ({ useMediaQuery: (q: string) => !q.includes('max-width') }))
vi.mock('./WhatsNew', () => ({
  useWhatsNew: () => ({ open: false, closePanel: () => {}, entries: [] }),
  WhatsNewModal: () => null,
}))

const Null = () => null
vi.mock('./OrgSwitcher', () => ({ OrgSwitcher: () => null }))
vi.mock('./NextStep', () => ({ NextStep: () => null }))
vi.mock('./ChromeBreadcrumb', () => ({ ChromeBreadcrumb: () => null }))
vi.mock('./FirstRunTour', () => ({ FirstRunTour: () => null }))
vi.mock('./setup-guide/SetupGuide', () => ({ SetupGuide: () => null }))
vi.mock('./CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('./SearchButton', () => ({ SearchButton: () => null }))
vi.mock('./HotkeysModal', () => ({ HotkeysModal: () => null }))
vi.mock('./ActivityDrawer', () => ({ ActivityDrawer: () => null }))
vi.mock('./SidebarUserCard', () => ({ SidebarUserCard: () => null, SignOutAllDialog: () => null }))
vi.mock('./PrivacyPostureBadge', () => ({ PrivacyPostureBadge: () => null }))
vi.mock('./VersionBadge', () => ({ VersionBadge: () => null }))
vi.mock('./AskMushiLauncherButton', () => ({ AskMushiLauncherButton: () => createElement('span', { 'data-testid': 'ask-launcher' }) }))
vi.mock('./AskMushiSidebar', () => ({ AskMushiSidebar: () => null }))
vi.mock('./RouteProgress', () => ({ RouteProgress: () => null }))
vi.mock('./SidebarFooterControls', () => ({ SidebarFooterControls: () => null }))

import { markOpenable, markUnopenable } from '../lib/unopenableApp'
import { Layout } from './Layout'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  state.isOperator = true
  state.sliceCalls = []
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

function renderAt(pathname: string): void {
  act(() => {
    root!.render(
      createElement(MemoryRouter, { initialEntries: [pathname] }, createElement(Layout, null, createElement(Null))),
    )
  })
}

function expectSlices(expected: readonly string[]): void {
  expect(state.sliceCalls.length).toBeGreaterThan(0)
  for (const slices of state.sliceCalls) {
    expect(slices).toEqual(expected)
  }
}

describe('Layout nav-meta slices', () => {
  it('asks only for the sidebar badges, not the open page', () => {
    renderAt('/releases')
    const expected = navSlicesForPaths(BUILDER_CORE_NAV_PATHS)
    expectSlices(expected)
    expect(expected).not.toContain('releases')
    // Pipeline (worker flags) and Integrations are Labs now, off by default (ADR 0069).
    expect(expected).toEqual(['dashboard', 'fixes', 'settings'])
  })

  it('does not add /billing or /health when those pages are not in the sidebar', () => {
    renderAt('/billing')
    expectSlices(navSlicesForPaths(BUILDER_CORE_NAV_PATHS))
    expect(state.sliceCalls.at(-1)).not.toContain('billing')

    state.sliceCalls = []
    renderAt('/health')
    expectSlices(navSlicesForPaths(BUILDER_CORE_NAV_PATHS))
    expect(state.sliceCalls.at(-1)).not.toContain('health')
  })

  it('asks a builder only for the badges of the short sidebar (audit 2026-11-11)', () => {
    state.isOperator = false
    renderAt('/reports')
    expectSlices(navSlicesForPaths(BUILDER_CORE_NAV_PATHS))
    expect(state.sliceCalls.at(-1)).toEqual(['dashboard', 'fixes', 'settings'])
  })

  it('adds no slice for the Operator section (ADR 0148), so an operator reads what a builder reads', () => {
    renderAt('/queue')
    expect(container!.querySelector('#nav-section-operator a[href="/queue"]')).not.toBeNull()
    expectSlices(navSlicesForPaths(BUILDER_CORE_NAV_PATHS))
    expect(state.sliceCalls.at(-1)).toEqual(['dashboard', 'fixes', 'settings'])
  })
})

describe('Layout with an app that can\'t be opened', () => {
  it('shows that in place of the page', () => {
    const id = '99999999-9999-4999-8999-999999999999'
    const draw = () =>
      act(() => {
        root!.render(createElement(MemoryRouter, { initialEntries: [`/reports?project=${id}`] }, createElement(Layout, null, createElement('button', { type: 'button' }, 'Report an issue'))))
      })
    draw()
    expect(container!.textContent).toContain('Report an issue')
    act(() => markUnopenable(id))
    expect(container!.querySelector('main [data-testid="app-not-open"]')).not.toBeNull()
    expect(container!.textContent).not.toContain('Report an issue')
    expect(container!.querySelector('[data-testid="ask-launcher"]')).toBeNull()
    act(() => markOpenable(id))
    expect(container!.querySelector('[data-testid="ask-launcher"]')).not.toBeNull()
  })
})
