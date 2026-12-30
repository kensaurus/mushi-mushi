/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.headerChrome.test.tsx
 * PURPOSE: Owner, 2026-12-06, on the header: "rounded container outline at the header bar ...
 *          looks so clunky and weird ... these kind of uiux make it look ai slop". The top row
 *          has no boxes: no bordered or rounded container, no bordered or solid button, no words
 *          and no Shortcuts item (it stays on "?", the palette and Help). Since ADR 0174 the bar holds the
 *          page alone; activity, Ask, the team, help and the version stand in the menu.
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
vi.mock('./OrgSwitcher', () => ({ OrgSwitcher: ({ menu }: { menu?: string }) => createElement('i', { 'data-testid': 'team-switch', 'data-menu': menu }) }))
vi.mock('./NextStep', () => ({ NextStep: () => null }))
vi.mock('./ChromeBreadcrumb', () => ({ ChromeBreadcrumb: () => null }))
vi.mock('./FirstRunTour', () => ({ FirstRunTour: () => null }))
vi.mock('./setup-guide/SetupGuide', () => ({ SetupGuide: () => null }))
vi.mock('./CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('./HotkeysModal', () => ({ HotkeysModal: () => null }))
vi.mock('./ActivityDrawer', () => ({ ActivityDrawer: () => null }))
vi.mock('./PlanBadge', () => ({ PlanBadge: () => null }))
vi.mock('./PrivacyPostureBadge', () => ({ PrivacyPostureBadge: () => null }))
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

  // ADR 0174: the bar belongs to the page. Of the frame's own controls only search stands in it.
  it('of the frame only search stands in the bar; activity, Ask, team and help are in the menu, once each', () => {
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    expect([...desktopHeader().querySelectorAll('button, a')].map((b) => b.getAttribute('aria-label'))).toEqual(['Search Ctrl K'])
    const menu = container!.querySelector('aside#desktop-sidebar')!
    const doors = menu.querySelector('[data-testid="menu-doors"]')!
    expect([...doors.children].map((d) => (d.textContent ?? '').trim()).slice(0, 3)).toEqual(['Activity', 'Ask Mushi', 'Help'])
    for (const id of ['menu-activity', 'menu-ask-mushi']) {
      const door = container!.querySelectorAll(`[data-testid="${id}"]`)
      expect(door).toHaveLength(1)
      expect(door[0]!.getAttribute('aria-expanded')).toBe('false')
    }
    expect(container!.querySelectorAll('[data-testid="team-switch"]')).toHaveLength(1)
    expect(menu.querySelector('[data-testid="team-switch"]')!.getAttribute('data-menu')).toBe('wide')
  })

  it('the icon rail keeps the team, Activity and Ask, and ends in the version', () => {
    state.initialCollapsed = true
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    const rail = container!.querySelector('aside#desktop-sidebar')!
    expect(rail.querySelector('[data-testid="team-switch"]')!.getAttribute('data-menu')).toBe('rail')
    expect(rail.querySelector('[data-testid="menu-activity"]')!.textContent).toBe('Activity')
    expect(rail.querySelector('[data-testid="menu-ask-mushi"]')!.textContent).toBe('Ask')
    expect(rail.querySelector('[data-testid="menu-ask-mushi"]')!.getAttribute('aria-label')).toBe('Ask Mushi')
    const last = rail.lastElementChild!.lastElementChild!.querySelector('[data-testid="sidebar-build-stamp"]')
    expect(last?.textContent).toMatch(/^v\S+$/)
  })

  it('the menu ends in the console version, wide and on a phone', () => {
    act(() => {
      root!.render(createElement(MemoryRouter, { initialEntries: ['/reports'] }, createElement(Layout, null, createElement(Null))))
    })
    const stamps = container!.querySelectorAll('aside#desktop-sidebar [data-testid="sidebar-build-stamp"]')
    expect(stamps).toHaveLength(1)
    expect(container!.querySelector('aside#desktop-sidebar')!.textContent!.trimEnd().endsWith(stamps[0]!.textContent!.trimEnd())).toBe(true)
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
    const dots = [...container!.querySelectorAll('[data-testid="menu-doors"] span.rounded-full')]
    expect(dots.length).toBeGreaterThan(0)
    for (const d of dots) {
      expect(d.closest('button')).not.toBeNull()
      expect(d.getAttribute('class')).not.toMatch(/(^|\s)-(top|right)-/)
    }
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
