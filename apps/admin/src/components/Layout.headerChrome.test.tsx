/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.headerChrome.test.tsx
 * PURPOSE: Owner, 2026-12-06, on the header: "rounded container outline at the header bar ...
 *          looks so clunky and weird ... these kind of uiux make it look ai slop". The top row
 *          has no boxes: no bordered or rounded container, no bordered or solid button, no words
 *          on the utility icons, and no Shortcuts item (it stays on "?", the palette and Help).
 *          Each utility keeps its name for screen readers and shows its open state.
 */

import { act, createElement, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ initialCollapsed: false, phone: false }))
vi.mock('../lib/phone', async (original) => ({ ...(await original<object>()), usePhone: () => state.phone }))

vi.mock('../lib/useNavCounts', () => ({
  useNavCounts: () => ({ ready: false, slices: {} }),
  toneForBacklog: () => 'warn',
}))
vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'owner@example.com', user_metadata: {}, app_metadata: {} },
    signOut: async () => {},
    signInWithGoogle: async () => ({}),
    signInWithGitHub: async () => ({}),
  }),
}))
vi.mock('../lib/accountSessions', () => ({
  useAccounts: () => ({ accounts: [], activeUserId: 'u1' }),
  addAccount: vi.fn(),
  switchToAccount: vi.fn(),
  removeAccount: vi.fn(),
  clearAllAccounts: vi.fn(),
}))
vi.mock('../lib/useEntitlements', () => ({
  useEntitlements: () => ({ isSuperAdmin: false, isOperator: true, has: () => true, loading: false }),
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
// A real state hook (not localStorage) so a click re-renders the sidebar.
vi.mock('../lib/sidebarCollapsed', () => ({
  useSidebarCollapsed: () => useState(state.initialCollapsed),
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
vi.mock('./HotkeysModal', () => ({ HotkeysModal: () => null }))
vi.mock('./ActivityDrawer', () => ({ ActivityDrawer: () => null }))
vi.mock('./PlanBadge', () => ({ PlanBadge: () => null }))
vi.mock('./PrivacyPostureBadge', () => ({ PrivacyPostureBadge: () => null }))
vi.mock('./VersionBadge', () => ({ VersionBadge: () => null }))
vi.mock('./AskMushiSidebar', () => ({ AskMushiSidebar: () => null }))
vi.mock('./RouteProgress', () => ({ RouteProgress: () => null }))

import { MUSHI_GEOMETRY } from '@mushi-mushi/core'
import { Layout } from './Layout'
import { HeaderContextChip } from './ui/chrome'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  state.initialCollapsed = false
  state.phone = false
  window.matchMedia ??= ((query: string) =>
    ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList)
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

/**
 * Class tokens that draw a box at rest: any border, a raised surface fill, a solid brand fill. A
 * rounded corner alone only shapes a hover fill, so it is not a box.
 */
const BOX = /^(?:border(?:-[a-z]+)?(?:-[\w/.-]+)?|bg-surface-raised(?:\/\d+)?|bg-\(image:--gradient-brand\))$/

/** Elements in the top row whose classes draw a box. Keycaps (<kbd>) and the unread dot are not containers. */
export function boxedElements(row: Element): string[] {
  return [...row.querySelectorAll('*')]
    .filter((el) => el.tagName !== 'KBD' && !el.closest('kbd') && !el.closest('[role="dialog"],[role="listbox"],[role="menu"]'))
    .filter((el) => {
      const tokens = (el.getAttribute('class') ?? '').split(/\s+/)
      // The unread dot is a 6 px rounded-full mark, not a container.
      if (tokens.includes('h-1.5') && tokens.includes('w-1.5')) return false
      return tokens.some((t) => BOX.test(t))
    })
    .map((el) => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''}: ${(el.getAttribute('class') ?? '').split(/\s+/).filter((t) => BOX.test(t)).join(' ')}`)
}

function desktopHeader(): HTMLElement {
  return container!.querySelector('header.chrome-top-row') as HTMLElement
}

describe('the header top row has no boxes (owner, 2026-12-06)', () => {
  it('no bordered, rounded or filled container and no boxed button in the top row', () => {
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    const row = desktopHeader()
    expect(row).not.toBeNull()
    expect(row.querySelector('[aria-label="Toolbar"]')).toBeNull()
    expect(boxedElements(row)).toEqual([])
  })

  it('utilities are icons with names and no visible words; Shortcuts is not a header item', () => {
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    const row = desktopHeader()
    const activity = row.querySelector('[data-testid="header-activity"]')!
    const ask = row.querySelector('[data-testid="header-ask-mushi"]')!
    expect(activity.getAttribute('aria-label')).toBe('Activity')
    expect(ask.getAttribute('aria-label')).toBe('Ask Mushi')
    expect((activity.textContent ?? '').trim()).toBe('')
    expect((ask.textContent ?? '').trim()).toBe('')
    expect(row.querySelector('[aria-label="Shortcuts"]')).toBeNull()
    // Open state: the panel's own state, not a box.
    expect(activity.getAttribute('aria-expanded')).toBe('false')
    expect(ask.getAttribute('aria-expanded')).toBe('false')
  })

  // Lead 2026-12-06: grey skeleton pills sat after Home, Fixes, Connect, Settings... while counts
  // loaded (and for good if the read failed). Before a count exists, no badge element at all.
  // Lead 2026-12-06: Ask Mushi's dot floated at the header's top edge (-top-0.5), detached from the
  // icon. Every unread dot in the top row sits inside its 32 px button, at its top-right.
  it('unread dots sit inside their buttons', () => {
    window.localStorage.clear()
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    const dots = [...desktopHeader().querySelectorAll('span.rounded-full')].filter((el) => (el.getAttribute('class') ?? '').split(/\s+/).includes('h-1.5'))
    expect(dots.length).toBeGreaterThan(0)
    for (const d of dots) expect(d.getAttribute('class')).not.toMatch(/(^|\s)-(top|right)-/)
  })

  // A phone's one header line has no bell, chat or release notes: the menu has them, and closes when one opens.
  it('on a phone the menu holds the three doors of the desktop header', () => {
    state.phone = true
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    expect(desktopHeader()).toBeNull()
    act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Open navigation menu"], [aria-label="Open menu"]')!.click())
    const doors = document.querySelector('[data-testid="menu-utilities"]')!
    expect([...doors.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Activity', 'Ask Mushi', 'New: release notes'])
    act(() => doors.querySelector('button')!.click())
    expect(document.querySelector('[data-testid="menu-utilities"]')).toBeNull()
  })

  // mushi-report a65d3d3a: the report launcher (52px on a 24px gutter) sat over the last row's button.
  it('the page ends far enough above the bottom edge to scroll clear of the report launcher', () => {
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/lessons'] }, createElement(Layout, null, createElement(Null))))
    })
    const page = container!.querySelector('#main-content > [data-page-width]')!
    const inset = (cls: RegExp) => Number(cls.exec(page.getAttribute('class') ?? '')?.[1] ?? 0) * 4
    const launcher = MUSHI_GEOMETRY.fabSize + MUSHI_GEOMETRY.gutter
    expect(inset(/(?:^|\s)pb-(\d+)(?:\s|$)/)).toBeGreaterThan(launcher)
    expect(inset(/(?:^|\s)sm:pb-(\d+)(?:\s|$)/)).toBeGreaterThanOrEqual(launcher + 16)
  })

  it('the sidebar shows no badge before its count exists', () => {
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    const sidebar = container!.querySelector('aside#desktop-sidebar')!
    expect(sidebar.querySelector('[data-testid="nav-badge-skeleton"]')).toBeNull()
    const emptyMarks = [...sidebar.querySelectorAll('nav a span, nav button span')].filter((el) => {
      const cls = el.getAttribute('class') ?? ''
      return /rounded-full/.test(cls) && !(el.textContent ?? '').trim() && !el.getAttribute('aria-label') && !el.closest('[aria-label]:not(a):not(button)')
    })
    expect(emptyMarks.map((el) => el.getAttribute('class'))).toEqual([])
  })

  it('the team and app switchers are borderless text triggers', () => {
    const html = renderToStaticMarkup(createElement(HeaderContextChip, { label: 'glot.it', 'aria-label': 'App: glot.it' }))
    const host = document.createElement('div')
    host.innerHTML = html
    expect(boxedElements(host)).toEqual([])
  })

  // RED on the old markup: the bordered toolbar wrapper and the old switcher pill.
  it('catches the shapes it bans', () => {
    const host = document.createElement('div')
    host.innerHTML = '<div class="flex shrink-0 items-center gap-0.5 rounded-md border border-edge/50 bg-surface-raised/35 p-0.5"></div>' +
      '<button class="inline-flex rounded-sm border border-edge-subtle bg-surface-raised/60 px-1.5"></button>' +
      '<span class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-brand"></span><kbd class="rounded-sm border">K</kbd>'
    expect(boxedElements(host)).toHaveLength(2)
  })
})
