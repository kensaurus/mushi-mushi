/**
 * @vitest-environment jsdom
 *
 * Header controls on Docs and Code size were icons: a bell, "?", a chat
 * mark, and (below the xl breakpoint) a magnifying glass. Search's visible
 * word was "Search" while its accessible name was "Open command palette".
 * The page-help control was only a "?" below 640px.
 *
 * 2026-12-06 (owner): Activity and Ask Mushi are icon-only, borderless, 32px; their
 * names are the accessible name and the tooltip. Search keeps its word from xl.
 * jsdom cannot measure clipping; the class contract is what this file checks.
 */

import { act, createElement, type ReactElement } from 'react'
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
  useSetupStatus: () => ({ loading: false, resolved: true, activeProject: null, selectors: { done: true } }),
}))
vi.mock('../lib/useProjectSnapshots', () => ({
  useProjectSnapshots: () => ({ byId: new Map() }),
}))
vi.mock('./ProjectSwitcher', () => ({
  ProjectSwitcher: () => null,
  useActiveProjectId: () => 'p1',
}))
vi.mock('../lib/sidebarCollapsed', () => ({
  useSidebarCollapsed: () => [false, () => {}],
}))
vi.mock('../lib/useDocumentTitle', () => ({ useDocumentTitle: () => {} }))
vi.mock('../lib/favicon', () => ({ useFaviconBadge: () => {} }))
vi.mock('../lib/useMediaQuery', () => ({ useMediaQuery: () => true }))
vi.mock('./WhatsNew', () => ({
  useWhatsNew: () => ({ open: false, closePanel: () => {}, entries: [], hasUnread: false, openPanel: () => {} }),
  WhatsNewModal: () => null,
}))
vi.mock('./billing/UpgradeNudge', () => ({
  UpgradePill: () => null,
  UpgradeBanner: () => null,
  UpgradeLockOverlay: () => null,
}))
vi.mock('@mushi-mushi/brand', () => ({ MUSHI_CANONICAL_URLS: { home: 'https://example.com' } }))
vi.mock('../lib/track', () => ({ trackSelf: () => {}, trackAdHoc: () => {} }))
vi.mock('./OrgSwitcher', () => ({ OrgSwitcher: () => null }))
vi.mock('./ChromeBreadcrumb', () => ({ ChromeBreadcrumb: () => null }))
vi.mock('./FirstRunTour', () => ({ FirstRunTour: () => null }))
vi.mock('./setup-guide/SetupGuide', () => ({ SetupGuide: () => null }))
vi.mock('./CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('./HotkeysModal', () => ({ HotkeysModal: () => null }))
vi.mock('./ActivityDrawer', () => ({ ActivityDrawer: () => null }))
vi.mock('./VersionBadge', () => ({ VersionBadge: () => null }))
vi.mock('./AskMushiSidebar', () => ({ AskMushiSidebar: () => null }))
vi.mock('./RouteProgress', () => ({ RouteProgress: () => null }))

import { Layout } from './Layout'
import { PageHeaderBar } from './PageHeaderBar'
import { SearchButton } from './SearchButton'
import { PageHelpProvider } from '../lib/pageHelpContext'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem('mushi:focusMode:v1', '0')
  window.matchMedia ??= ((query: string) =>
    ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(node: ReactElement) {
  act(() => {
    root.render(node)
  })
}

/** `hidden` with no responsive display utility removes the element at every width. */
function hiddenAtEveryWidth(className: string): boolean {
  const classes = className.split(/\s+/).filter(Boolean)
  if (!classes.includes('hidden')) return false
  return !classes.some((c) => /:(?:inline|inline-flex|flex|block)$/.test(c))
}

/**
 * The word is on the button, included in its accessible name, and shown only
 * from 1400px. The button stays 32px below that, so the 768px toolbar does not
 * grow and a long breadcrumb at 1280px keeps the header on one row.
 */
function expectXlActionWord(button: HTMLElement, word: string, bp = 'min-[1400px]') {
  const span = [...button.querySelectorAll('span')].find(
    (el) => el.textContent?.trim() === word && el.getAttribute('aria-hidden') !== 'true',
  )
  expect(span, `visible "${word}"`).toBeTruthy()
  const classes = span!.className.split(/\s+/)
  expect(classes, `${word} is screen-reader-only`).not.toContain('sr-only')
  expect(classes, `${word} shows from ${bp}`).toEqual(expect.arrayContaining(['hidden', `${bp}:inline`]))
  expect(classes.some((c) => c !== `${bp}:inline` && /^(sm|md|lg|xl):inline$/.test(c)), `${word} would widen the 768px or 1280px toolbar`).toBe(false)
  let parent: HTMLElement | null = span!.parentElement
  while (parent) {
    expect(hiddenAtEveryWidth(typeof parent.className === 'string' ? parent.className : ''), word).toBe(false)
    parent = parent.parentElement
  }
  expect((button.getAttribute('aria-label') ?? '').toLowerCase()).toContain(word.toLowerCase())
  const buttonClasses = button.className.split(/\s+/)
  expect(buttonClasses, `${word} button stays 32px below ${bp}`).toContain('w-8')
  expect(buttonClasses, `${word} button grows to fit the word at ${bp}`).toContain(`${bp}:w-auto`)
}

describe('desktop header actions', () => {
  // Owner 2026-12-06 (supersedes the 1400px words of 2026-12-05): the header utilities are icon
  // buttons with no box and no visible words; the name is the accessible name and the tooltip.
  // Shortcuts left the header (it stays on "?", the palette and Help). Search keeps its word.
  it('names Activity and Ask Mushi for screen readers with no visible words, and Search with its word', () => {
    render(createElement(MemoryRouter, { initialEntries: ['/docs-bridge'] }, createElement(Layout, null, createElement('div'))))
    const header = container.querySelector('header.chrome-top-row')
    expect(header).not.toBeNull()
    expect(header!.querySelector('[aria-label="Toolbar"]')).toBeNull()

    const buttons = [...header!.querySelectorAll('button')]
    const activity = buttons.find((b) => (b.getAttribute('aria-label') ?? '').toLowerCase().includes('activity'))
    const shortcuts = buttons.find((b) => (b.getAttribute('aria-label') ?? '').toLowerCase().includes('shortcut'))
    const ask = header!.querySelector<HTMLButtonElement>('[data-tour-id="ask-mushi-launcher"]')

    expect(activity, 'activity control').toBeTruthy()
    expect(shortcuts, 'no shortcuts control in the header').toBeUndefined()
    expect(ask, 'ask control').toBeTruthy()
    for (const [button, name] of [[activity!, 'Activity'], [ask!, 'Ask Mushi']] as const) {
      expect(button.getAttribute('aria-label')).toBe(name)
      expect((button.textContent ?? '').trim(), `${name} shows no words`).toBe('')
      expect(button.className.split(/\s+/), `${name} stays 32px`).toContain('w-8')
    }

    const search = [...header!.querySelectorAll('button')].find((b) =>
      [...b.querySelectorAll('span')].some((s) => s.textContent?.trim() === 'Search'),
    )
    expect(search, 'search control').toBeTruthy()
    // The name holds every word the button shows from xl, keycaps too (axe label-content-name-mismatch, r8).
    expect(search!.getAttribute('aria-label')).toBe('Search (Ctrl K)')
    // Search keeps its word from xl, as before this change (it fit at 1280px).
    expectXlActionWord(search!, 'Search', 'xl')
  })
})

describe('Docs and Code size page headers', () => {
  it('shows the Docs help action in words at every width', () => {
    render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/docs-bridge'] },
        createElement(PageHelpProvider, null,
          createElement(PageHeaderBar, {
            title: 'Docs bridge',
            showCopyLink: false,
            helpTitle: 'About the docs bridge',
            helpWhatIsIt: 'Sign-in bridge opened by the docs Migration Hub.',
          }),
        ),
      ),
    )
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="help-popover-trigger"]')
    expect(trigger).not.toBeNull()
    const label = [...trigger!.querySelectorAll('span')].find(
      (el) => el.textContent?.trim() === 'How this page works' && el.getAttribute('aria-hidden') !== 'true',
    )
    expect(label, 'help label').toBeTruthy()
    expect(label!.className.split(/\s+/), 'help label hidden below 640px').not.toContain('hidden')
    expect(label!.className).not.toMatch(/(^|\s)sr-only(\s|$)/)
    expect(trigger!.getAttribute('aria-label')).toContain('How this page works')
  })

  it('shows the Code size help action in words and the filtered copy action by name', () => {
    window.history.replaceState(null, '', '/health?view=code')
    render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/health?view=code'] },
        createElement(PageHelpProvider, null,
          createElement(PageHeaderBar, {
            title: 'Code size',
            helpTitle: 'About code size',
            helpWhatIsIt: 'How big your files and your app bundle are.',
          }),
        ),
      ),
    )
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="help-popover-trigger"]')
    const help = [...trigger!.querySelectorAll('span')].find((el) => el.textContent?.trim() === 'How this page works')
    expect(help!.className.split(/\s+/)).not.toContain('hidden')
    expect(trigger!.getAttribute('aria-label')).toContain('How this page works')

    const copy = container.querySelector<HTMLButtonElement>('button[aria-label^="Copy link"]')
    expect(copy).not.toBeNull()
    // An icon button beside the title since 2026-12-06 (owner): its words are the name and tooltip.
    expect(copy!.textContent?.trim()).toBe('')
    expect(copy!.getAttribute('aria-label')).toBe('Copy link to this filtered view')
  })
})

describe('SearchButton', () => {
  it('uses the visible word Search, and the keycaps it shows, as its accessible name', () => {
    render(createElement(SearchButton))
    const button = container.querySelector('button')
    expect(button).not.toBeNull()
    // Starts with the word on screen; the keycaps shown from xl are part of it too (axe, r8).
    expect(button!.getAttribute('aria-label')).toBe('Search (Ctrl K)')
    expectXlActionWord(button!, 'Search', 'xl')
  })
})
