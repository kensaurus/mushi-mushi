/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.appNotOpen.test.tsx
 * PURPOSE: An app this person can't open: the frame says so in place of the page, and asks nothing about it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ isOperator: true, needs: null, needsAsked: [] as Array<string | null> }))

vi.mock('../lib/useMenuNeeds', () => ({ useMenuNeeds: (id: string | null, opts: { off?: boolean }) => { state.needsAsked.push(opts.off ? null : id); return { summary: state.needs, retry: () => {} } } }))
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
vi.mock('./AskMushiSidebar', () => ({ AskMushiSidebar: () => null }))
vi.mock('./RouteProgress', () => ({ RouteProgress: () => null }))
vi.mock('./SidebarFooterControls', () => ({ SidebarFooterControls: () => null }))

import { markOpenable, markUnopenable } from '../lib/unopenableApp'
import { Layout } from './Layout'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  state.needsAsked = []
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
    expect(container!.querySelector('[data-testid="menu-ask-mushi"]')).toBeNull()
    expect(container!.querySelector('[data-testid="menu-needs"]')).toBeNull()
    expect(state.needsAsked.at(-1)).toBeNull()
    act(() => markOpenable(id))
    expect(container!.querySelector('[data-testid="menu-ask-mushi"]')).not.toBeNull()
  })
})
