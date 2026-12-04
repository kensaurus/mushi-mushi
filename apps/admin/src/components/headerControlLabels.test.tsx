/**
 * @vitest-environment jsdom
 *
 * Header controls on Docs and Code size (the shared shell and the page
 * header) were icon-only, or their visible words did not match the control's
 * name. jsdom has no layout engine, so this checks the rendered tree: the
 * action words are in the button, no `hidden` / `sr-only` class on the label
 * or a parent inside the button clips them, and the accessible name contains
 * those words.
 */

import { act, createElement, useState, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('../lib/sidebarCollapsed', () => ({
  useSidebarCollapsed: () => useState(false),
}))
vi.mock('../lib/useDocumentTitle', () => ({ useDocumentTitle: () => {} }))
vi.mock('../lib/favicon', () => ({ useFaviconBadge: () => {} }))
vi.mock('../lib/useMediaQuery', () => ({ useMediaQuery: () => true }))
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
vi.mock('./HotkeysModal', () => ({ HotkeysModal: () => null }))
vi.mock('./ActivityDrawer', () => ({ ActivityDrawer: () => null }))
vi.mock('./PlanBadge', () => ({ PlanBadge: () => null }))
vi.mock('./PrivacyPostureBadge', () => ({ PrivacyPostureBadge: () => null }))
vi.mock('./VersionBadge', () => ({ VersionBadge: () => null }))
vi.mock('./AskMushiSidebar', () => ({ AskMushiSidebar: () => null }))
vi.mock('./RoutePageHelp', () => ({ RoutePageHelp: () => null }))
vi.mock('./RouteProgress', () => ({ RouteProgress: () => null }))
vi.mock('./billing/UpgradeNudge', () => ({ UpgradePill: () => null }))
vi.mock('../lib/track', () => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn() }))

import { AskMushiLauncherButton } from './AskMushiLauncherButton'
import { Layout } from './Layout'
import { PageHeaderBar } from './PageHeaderBar'
import { SearchButton } from './SearchButton'
import { PageHelpProvider } from '../lib/pageHelpContext'

let container: HTMLDivElement
let root: Root
let startUrl: string

beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  startUrl = window.location.href
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.history.replaceState(null, '', startUrl)
})

function render(node: ReactNode) {
  act(() => {
    root.render(createElement(MemoryRouter, null, node))
  })
}

function renderAt(path: string, node: ReactElement) {
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: [path] }, node))
  })
}

/** Text a sighted user can read: skips aria-hidden, sr-only, and `hidden`. */
function visibleText(rootEl: HTMLElement): string {
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node instanceof HTMLElement) {
      if (node.getAttribute('aria-hidden') === 'true') return
      const cls = node.className
      if (typeof cls === 'string' && /(^|\s)(hidden|sr-only)(\s|$)/.test(cls)) return
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.replace(/\s+/g, ' ').trim()
      if (text) parts.push(text)
    }
    node.childNodes.forEach(walk)
  }
  walk(rootEl)
  return parts.join(' ')
}

function labelSpan(button: HTMLElement, text: string): HTMLElement {
  const found = [...button.querySelectorAll('span')].find((el) => el.textContent?.trim() === text)
  expect(found, `visible label "${text}"`).toBeTruthy()
  return found as HTMLElement
}

/** The label is on screen inside the button, and the button's name contains it. */
function expectVisibleAction(button: HTMLElement, text: string) {
  const label = labelSpan(button, text)
  expect(label.className).not.toMatch(/(^|\s)hidden(\s|$)/)
  expect(label.className).not.toMatch(/(^|\s)sr-only(\s|$)/)
  let node = label.parentElement
  while (node && node !== button) {
    const cls = typeof node.className === 'string' ? node.className : ''
    expect(cls, `parent of "${text}"`).not.toMatch(/(^|\s)hidden(\s|$)/)
    expect(cls, `parent of "${text}"`).not.toMatch(/(^|\s)sr-only(\s|$)/)
    expect(cls, `parent of "${text}"`).not.toMatch(/(^|\s)overflow-hidden(\s|$)/)
    node = node.parentElement
  }
  // A fixed icon width clips the words. min-width floors are fine.
  expect(button.className).not.toMatch(/(^|\s)w-(?:6|7|8|10)(\s|$)/)
  expect(button.className).not.toMatch(/(^|\s)max-sm:w-10(\s|$)/)
  const name = button.getAttribute('aria-label') ?? visibleText(button)
  expect(name).toContain(text)
}

describe('header controls on Docs and Code size', () => {
  it('the Code size copy control shows "Copy link to this filtered view"', () => {
    window.history.replaceState(null, '', '/health?view=code&project=p1')
    renderAt(
      '/health?view=code&project=p1',
      createElement(PageHelpProvider, null, createElement(PageHeaderBar, {
        title: 'Code size',
        helpTitle: 'About code size',
        helpWhatIsIt: 'How big your files and your app bundle are.',
      })),
    )
    const copy = container.querySelector('button[aria-label^="Copy link"]') as HTMLButtonElement
    expect(copy).toBeTruthy()
    expectVisibleAction(copy, 'Copy link to this filtered view')
    // Help and the copy control each sit in their own wrapper. The group
    // around those wrappers has to wrap: the two sentences together are
    // wider than a phone, and shrink-0 would force the page to scroll sideways.
    const help = container.querySelector('[data-testid="help-popover-trigger"]') as HTMLElement
    const group = help.parentElement?.parentElement as HTMLElement
    expect(group.contains(copy)).toBe(true)
    expect(group.className).toMatch(/(^|\s)flex-wrap(\s|$)/)
    expect(group.className).toMatch(/(^|\s)max-w-full(\s|$)/)
    expect(group.className).not.toMatch(/(^|\s)shrink-0(\s|$)/)
  })

  it('the Docs header help control shows "How this page works"', () => {
    renderAt(
      '/docs-bridge',
      createElement(PageHelpProvider, null, createElement(PageHeaderBar, {
        title: 'Docs bridge',
        helpTitle: 'About the docs bridge',
        helpWhatIsIt: 'Sign-in bridge opened by the docs Migration Hub.',
        showCopyLink: false,
      })),
    )
    const help = container.querySelector('[data-testid="help-popover-trigger"]') as HTMLButtonElement
    expectVisibleAction(help, 'How this page works')
  })

  it('Search shows the word Search, and its name contains that word', () => {
    render(createElement(SearchButton))
    const button = container.querySelector('button') as HTMLButtonElement
    expectVisibleAction(button, 'Search')
  })

  it('Ask Mushi shows the words Ask Mushi, and its name contains them', () => {
    render(createElement(AskMushiLauncherButton, { onClick: () => {} }))
    const button = container.querySelector('button') as HTMLButtonElement
    expectVisibleAction(button, 'Ask Mushi')
  })

  it('the shell toolbar shows Activity and Shortcuts on the same buttons a reader can name', () => {
    render(createElement(Layout, null, createElement('div')))
    const desktop = container.querySelector('header.chrome-top-row') as HTMLElement
    expect(desktop).toBeTruthy()
    const buttons = [...desktop.querySelectorAll('button')]
    const activity = buttons.find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Activity') || visibleText(b) === 'Activity')
    const shortcuts = buttons.find((b) => (b.getAttribute('aria-label') ?? '').includes('Shortcuts') || visibleText(b).includes('Shortcuts'))
    expect(activity, 'activity button').toBeTruthy()
    expect(shortcuts, 'shortcuts button').toBeTruthy()
    expectVisibleAction(activity as HTMLElement, 'Activity')
    expectVisibleAction(shortcuts as HTMLElement, 'Shortcuts')

    // Both headers (phone and desktop) carry a Search whose word is visible.
    for (const header of container.querySelectorAll('header')) {
      const search = [...header.querySelectorAll('button')].find((b) => b.textContent?.includes('Search'))
      expect(search, header.className).toBeTruthy()
      expectVisibleAction(search as HTMLElement, 'Search')
    }
  })
})
