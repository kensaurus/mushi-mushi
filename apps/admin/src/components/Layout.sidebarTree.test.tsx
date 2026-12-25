/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.sidebarTree.test.tsx
 * PURPOSE: The rendered sidebar shows where you are (owner, 2026-10-27:
 *          "some of the pages and subpages are not showing on the sidebar"):
 *          every account sees Home and the same eight top-level rows in the
 *          order of the job (ADR 0148), split into bands by a thin rule, every
 *          other page folded under its top-level row and open while you are in
 *          that family, the Operator section for operators only, and the
 *          display settings in the account menu, not in the sidebar footer.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as UseNavCountsModule from '../lib/useNavCounts'

const state = vi.hoisted(() => ({
  // The owner's account; a builder test sets false. Both see the same five pages (ADR 0069).
  isOperator: true,
  collapsed: false,
  phone: false,
  choices: {} as Record<string, boolean>,
  sliceCalls: [] as Array<readonly string[] | null | undefined>,
  // Loaded nav counts for a test that needs badges; null = still loading.
  counts: null as Record<string, unknown> | null,
}))

vi.mock('../lib/useNavCounts', async (importOriginal) => ({
  ...(await importOriginal<typeof UseNavCountsModule>()),
  useNavCounts: (opts: { live?: boolean; slices?: readonly string[] | null } = {}) => {
    if (opts.live) state.sliceCalls.push(opts.slices)
    return state.counts ?? { ready: false, slices: {} }
  },
}))

vi.mock('../lib/sidebarPages', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/sidebarPages')
  return {
    ...actual,
    useSidebarPages: () => ({
      choices: state.choices,
      isShown: (id: string) => state.choices[id] ?? true,
      setShown: () => {},
    }),
  }
})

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
// The real default is the icon rail; most tests read the full sidebar.
vi.mock('../lib/sidebarCollapsed', () => ({ useSidebarCollapsed: () => [state.collapsed, () => {}] }))
vi.mock('../lib/useDocumentTitle', () => ({ useDocumentTitle: () => {} }))
vi.mock('../lib/favicon', () => ({ useFaviconBadge: () => {} }))
vi.mock('../lib/useMediaQuery', () => ({ useMediaQuery: (q: string) => !q.includes('max-width') || state.phone }))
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
vi.mock('./SidebarUserCard', async () => {
  const { createElement: h } = await import('react')
  return {
    // The real card opens its menu on click; render the menu content directly.
    SidebarUserCard: ({ menuTop }: { menuTop?: unknown }) => h('div', { 'data-testid': 'account-menu' }, menuTop as never),
    SignOutAllDialog: () => null,
  }
})
vi.mock('./PrivacyPostureBadge', () => ({ PrivacyPostureBadge: () => null }))
vi.mock('./VersionBadge', () => ({ VersionBadge: () => null }))
vi.mock('./AskMushiLauncherButton', () => ({ AskMushiLauncherButton: () => null }))
vi.mock('./AskMushiSidebar', () => ({ AskMushiSidebar: () => null }))
vi.mock('./RouteProgress', () => ({ RouteProgress: () => null }))

import { Layout } from './Layout'
import { labelInNameProblems } from '../lib/labelInName'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  state.isOperator = true
  // jsdom has no matchMedia; the theme control in the account menu reads it.
  window.matchMedia ??= ((query: string) =>
    ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList)
  state.collapsed = false
  state.phone = false
  state.choices = {}
  state.sliceCalls = []
  state.counts = null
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

function renderAt(entry: string): void {
  act(() => {
    root!.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(Layout, null, createElement(Null))))
  })
}

function nav(): HTMLElement {
  // Desktop and mobile both render the sidebar; the first is enough.
  return container!.querySelector('nav[aria-label="Main navigation"]') as HTMLElement
}

function current(): string[] {
  return [...nav().querySelectorAll('a[aria-current="page"]')].map((a) => a.getAttribute('href') ?? '')
}

const TOP = ['/dashboard', '/reports', '/signals', '/fixes', '/sign-offs', '/screens', '/checks', '/promises', '/settings']
/** The top-level rows: links in the core section that are not inside a folded sub-page list. */
function topRows(): string[] {
  return [...nav().querySelectorAll('#nav-section-core a[href]')]
    .filter((a) => !a.closest('[data-testid="nav-children"]'))
    .map((a) => a.getAttribute('href') ?? '')
}

describe('the sidebar shows where you are', () => {
  it('marks Health on /checks and lists its pages under it', () => {
    renderAt('/checks')
    expect(current()).toEqual(['/checks'])
    const kids = nav().querySelector('[data-testid="nav-children"]')!
    expect(kids.querySelector('a[href="/qa-coverage"]')).not.toBeNull()
    expect(kids.querySelector('a[href="/security"]')).not.toBeNull()
  })

  // ADR 0075 batch 2: Pipeline, Pull requests, To-do and Timeline are views of Fixes.
  it('lists no Pipeline, Pull requests, To-do or Timeline page; Fixes holds them', () => {
    renderAt('/credits')
    for (const p of ['/pipeline', '/repo', '/inbox', '/timeline']) {
      expect(nav().querySelector(`a[href="${p}"]`), p).toBeNull()
    }
    expect(nav().querySelector('a[href="/fixes"]')).not.toBeNull()
  })

  it('marks Signals, not Bugs, on the Signals page (r4 P2-11b: its own route)', () => {
    renderAt('/signals')
    expect(current()).toEqual(['/signals'])
  })

  it('marks Bugs, not Signals, on Bugs', () => {
    renderAt('/reports')
    expect(current()).toEqual(['/reports'])
  })

  it('opens Settings on Team and marks Team on one of its tabs', () => {
    renderAt('/team?view=billing')
    expect(current()).toEqual(['/team'])
    const kids = nav().querySelector('[data-testid="nav-children"]')!
    expect(kids.querySelector('a[href="/team"][aria-current="page"]')).not.toBeNull()
    // Team's own tabs are not repeated as rows.
    expect(nav().querySelector('a[href="/team?view=billing"]')).toBeNull()
  })

  it('scrolls the page you are on into view, even low under Settings', async () => {
    const scrolled: string[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute('href') ?? '')
    }
    try {
      renderAt('/credits')
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50))
      })
      expect(scrolled).toContain('/credits')
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it("opens only Home's own list on Home (every app), and lists no More pages", () => {
    renderAt('/dashboard')
    const lists = nav().querySelectorAll('[data-testid="nav-children"]')
    expect(lists).toHaveLength(1)
    expect([...lists[0]!.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))).toEqual(['/portfolio', '/ops'])
    expect(current()).toEqual(['/dashboard'])
    expect(nav().textContent).not.toContain('More pages')
  })

  it('splits the top level into the bands of the job with thin rules, never boxes (ADR 0147)', () => {
    renderAt('/credits')
    const rules = [...nav().querySelectorAll('#nav-section-core [data-testid="nav-band-rule"]')]
    expect(rules).toHaveLength(4)
    // Each rule sits right above the first row of its band.
    const nextHref = (rule: Element) => rule.parentElement!.querySelector('a[href]')?.getAttribute('href')
    expect(rules.map(nextHref)).toEqual(['/reports', '/fixes', '/screens', '/settings'])
    for (const rule of rules) {
      expect(rule.getAttribute('aria-hidden')).toBe('true')
      expect(rule.className).toContain('border-t')
      expect(rule.className).not.toMatch(/\b(rounded|bg-|shadow|ring-|border-[lrb]\b|border )/)
    }
  })

  it('names the link to the sidebar choices in plain words, in full', () => {
    renderAt('/settings')
    const link = nav().querySelector('[data-testid="nav-choose-sidebar-pages"]')!
    expect(link.textContent).toBe('Choose sidebar pages')
    expect(link.getAttribute('href')).toBe('/settings?tab=display#sidebar-pages')
    expect(nav().textContent).not.toContain('Keep pages')
  })

  it('puts theme, density, table rows and focus mode in the account menu, not the footer', () => {
    renderAt('/reports')
    const menu = container!.querySelector('[data-testid="account-menu"]')
    expect(menu?.querySelector('[data-testid="display-preferences-menu"]')).not.toBeNull()
    for (const name of ['Theme', 'Density', 'Table rows', 'Focus mode']) expect(menu!.textContent).toContain(name)
    expect(container!.querySelector('[aria-label="UI density"]')).toBeNull()
    expect(container!.querySelector('[aria-label="Portal"]')).toBeNull()
  })
})

describe('the icon rail shows where you are too', () => {
  function rail(): HTMLElement {
    return container!.querySelector('aside nav[aria-label="Main navigation"]') as HTMLElement
  }

  it('shows the sub-page you are on under its page, and no other sub-page', () => {
    state.collapsed = true
    renderAt('/qa-coverage')
    expect(rail().querySelector('a[href="/qa-coverage"][aria-current="page"]')).not.toBeNull()
    expect(rail().querySelector('a[href="/judge"]')).toBeNull()
    expect(rail().querySelector('[data-testid="nav-rail-more"]')).toBeNull()
  })

  it('shows a Settings page you are on', () => {
    state.collapsed = true
    renderAt('/credits')
    expect(rail().querySelector('a[href="/credits"]')).not.toBeNull()
  })
})

/**
 * Owner, 2026-11-14: "clicking on the icon brings user back to the landing
 * page". The brand (Kenji's face + wordmark) is one link to the landing; the
 * Beta chip stays its own link to /feedback, never nested inside it.
 */
describe('the brand mark links home', () => {
  function brandLinks(): HTMLAnchorElement[] {
    return [...container!.querySelectorAll<HTMLAnchorElement>('aside [data-testid="brand-home-link"]')]
  }

  it('links the full sidebar brand to the landing page, with the Beta chip beside it', () => {
    renderAt('/reports')
    const [link] = brandLinks()
    expect(link).toBeDefined()
    expect(link.getAttribute('href')).toBe('https://kensaur.us/mushi-mushi')
    expect(link.getAttribute('aria-label')).toBe('Mushi Mushi home')
    expect(link.querySelector('img')?.getAttribute('alt')).toBe('')
    // One wordmark on screen, two words to axe and a screen reader: the name starts with them
    // (WCAG 2.5.3; Screens' axe check flagged "mushimushi" on every page, walk r9).
    expect(link.textContent).toBe('mushi mushi')
    expect(labelInNameProblems(link)).toEqual([])
    expect(link.querySelector('a')).toBeNull()
    const beta = container!.querySelector('aside a[href="/feedback"][aria-label="Beta: send feedback"]')
    expect(beta).not.toBeNull()
    expect(link.contains(beta)).toBe(false)
  })

  it('leaves the mark to the menu on a phone, whose one header line has the page title (ADR 0158)', () => {
    state.phone = true
    renderAt('/reports')
    expect(container!.querySelector('[data-phone-bar] [data-testid^="brand-home-link"]')).toBeNull()
    expect(container!.querySelector('[data-testid="phone-title"]')?.textContent).toBe('Bugs')
    act(() => container!.querySelector<HTMLButtonElement>('[data-phone-bar] [aria-label="Open navigation menu"]')!.click())
    const menu = container!.querySelector('[aria-label="Close navigation menu"]')!.closest('aside')!
    expect(menu.querySelector('[data-testid="brand-home-link"]')?.getAttribute('href')).toBe('https://kensaur.us/mushi-mushi')
  })

  it('puts the face link in the header between a phone and a wide window, where it covers the menu\'s first row', () => {
    renderAt('/reports')
    const link = container!.querySelector<HTMLAnchorElement>('header [data-testid="brand-home-link-mobile"]')
    expect(link?.getAttribute('href')).toBe('https://kensaur.us/mushi-mushi')
    expect(link?.getAttribute('aria-label')).toBe('Mushi Mushi home')
    expect(link?.querySelector('img')?.getAttribute('alt')).toBe('')
    // A 32 px hit area like the menu and search buttons beside it.
    expect(link?.className).toContain('size-8')
  })

  it('shows only the face in the icon rail, with the same link', () => {
    state.collapsed = true
    renderAt('/reports')
    const [link] = brandLinks()
    expect(link.getAttribute('href')).toBe('https://kensaur.us/mushi-mushi')
    expect(link.getAttribute('aria-label')).toBe('Mushi Mushi home')
    expect(link.querySelector('img')).not.toBeNull()
    expect(link.textContent).toBe('')
  })
})

/**
 * Console audit 2026-11-11, finding 8: a builder (not a Mushi Mushi operator) saw SQL query,
 * Processing jobs and Agent skills. The new top level keeps that gating (spec P3).
 */
describe('a builder gets the same top level, without the operator pages', () => {
  it('lists Home and the eight rows, every other page they may open under one, and no operator page', () => {
    state.isOperator = false
    renderAt('/credits')
    expect(topRows()).toEqual(TOP)
    const parentOf: Record<string, string> = {
      '/team': '/settings', '/connect': '/settings', '/integrations/config': '/settings',
      '/security': '/checks', '/journeys': '/checks', '/portfolio': '/dashboard', '/rewards': '/reports', '/releases': '/fixes',
    }
    for (const [p, parent] of Object.entries(parentOf)) {
      const toggle = [...nav().querySelectorAll('[data-testid="nav-children-toggle"]')].find((b) => b.getAttribute('aria-controls') === `nav-children${parent.replace(/\W+/g, '-')}`) as HTMLButtonElement
      if (toggle.getAttribute('aria-expanded') === 'false') act(() => toggle.click())
      expect(nav().querySelector(`#nav-children${parent.replace(/\W+/g, '-')} a[href="${p}"]`), p).not.toBeNull()
    }
    for (const op of ['/queue', '/query', '/skills', '/judge', '/prompt-lab', '/health', '/ci', '/ux-runs', '/research']) {
      expect(nav().querySelector(`a[href="${op}"]`), op).toBeNull()
    }
    // No Operator section, so the word never shows.
    expect(nav().querySelector('#nav-section-operator')).toBeNull()
    expect(nav().textContent).not.toContain('Operator')
  })
})

/** Owner's North Star UI spec (2026-12-14, P3; ADR 0069 amendment, Proposed). */
describe('the owner gets the same top level as a builder', () => {
  it('lists Home, Promises, Sign-offs, Bugs, Fixes, Signals, Screens, Health and Settings, and no More pages', () => {
    renderAt('/credits')
    expect(topRows()).toEqual(TOP)
    expect(nav().querySelector('#nav-section-labs')).toBeNull()
    expect(nav().querySelector('[data-testid="nav-more-pages"]')).toBeNull()
  })

  it('lists a shown optional page in its own group only, and a hidden one nowhere', () => {
    renderAt('/releases')
    expect(nav().querySelector('#nav-children-fixes a[href="/releases"][aria-current="page"]')).not.toBeNull()
    expect(nav().querySelectorAll('a[href="/releases"]')).toHaveLength(1)
    expect(current()).toEqual(['/releases'])

    state.choices = { releases: false }
    renderAt('/releases')
    expect(nav().querySelector('a[href="/releases"]')).toBeNull()
    // Its page has no row, so its parent marks where you are.
    expect(current()).toEqual(['/fixes'])
  })
})

describe('the Operator section (ADR 0148)', () => {
  function toggle(): HTMLButtonElement {
    return nav().querySelector('[data-testid="nav-operator-toggle"]') as HTMLButtonElement
  }

  it("is folded at the foot of an operator's sidebar until opened", () => {
    renderAt('/credits')
    expect(toggle().textContent).toBe('Operator')
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(nav().querySelector('#nav-section-operator a[href="/queue"]')).toBeNull()
    act(() => toggle().click())
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    const rows = [...nav().querySelectorAll('#nav-section-operator a[href]')].map((a) => a.getAttribute('href'))
    // All users needs a super-admin.
    expect(rows).toEqual(['/health', '/queue', '/ci', '/providers', '/revenue', '/judge', '/prompt-lab', '/skills', '/query'])
  })

  it('opens on one of its pages and marks it, with no top-level row marked', () => {
    renderAt('/ci')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(nav().querySelector('#nav-section-operator a[href="/ci"][aria-current="page"]')).not.toBeNull()
    expect(current()).toEqual(['/ci'])
    // CI runners left Health (it was "Builds & tests (CI)").
    expect(nav().textContent).not.toContain('Builds & tests (CI)')
  })
})

describe('a page under a top-level row', () => {
  for (const isOperator of [false, true]) {
    it(`opens its row's list and marks it (${isOperator ? 'operator' : 'builder'})`, () => {
      state.isOperator = isOperator
      renderAt('/qa-coverage')
      expect(current()).toEqual(['/qa-coverage'])
      const kids = nav().querySelector('[data-testid="nav-children"]')!
      expect(kids.querySelector('a[href="/qa-coverage"][aria-current="page"]')).not.toBeNull()
      expect(nav().querySelector('[data-testid="nav-children-toggle"][aria-expanded="true"]')!.getAttribute('aria-label')).toMatch(/under Health$/)
    })
  }

  it('heads Health\'s pages Tests and Scans', () => {
    renderAt('/security')
    const kids = nav().querySelector('#nav-children-checks')!
    expect([...kids.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Tests', 'Scans'])
    expect(kids.querySelector('[data-testid="nav-child-group-health-scans"] a[href="/security"][aria-current="page"]')).not.toBeNull()
  })

  it('keeps sub-pages folded on other pages until you open them', () => {
    renderAt('/credits')
    const toggle = [...nav().querySelectorAll('[data-testid="nav-children-toggle"]')].find((b) =>
      b.getAttribute('aria-label')?.endsWith('under Health'),
    ) as HTMLButtonElement
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(nav().querySelector('#nav-children-checks a[href="/qa-coverage"]')).not.toBeNull()
  })

  it('lists Manage apps under Settings', () => {
    renderAt('/projects')
    expect(nav().querySelector('#nav-children-settings a[href="/projects"][aria-current="page"]')).not.toBeNull()
  })

  it('shows no number beside a row, so it never reads as a count; the name says how many', () => {
    renderAt('/credits')
    const toggles = nav().querySelectorAll('[data-testid="nav-children-toggle"]')
    // Home, Bugs, Fixes, Health and Settings.
    expect(toggles.length).toBe(5)
    for (const toggle of toggles) {
      expect(toggle.textContent ?? '').not.toMatch(/\d/)
      expect(toggle.getAttribute('aria-label')).toMatch(/^(Show|Hide) (the \d+ pages|the page) under /)
    }
  })
})

const ZERO_COUNTS = { untriagedBacklog: 0, untriagedAutomated: 0, fixesInFlight: 0, fixesFailed: 0, fixesRetryable: 0, prsOpen: 0, urgentOpenReports: 0, regressedActions: 0, fixesNeedsYou: 0, notificationsUnread: 0, queueFailed: 0, healthIssues: 0, flaggedDevices: 0, feedbackWithReply: 0, judgeDisagreements: 0, projectCount: 0, projectsNeedingAttention: 0, neverIngestedCount: 0, staleKeyCount: 0, memberCount: null, pendingInvites: 0, membersInactiveCount: 0, membersAtSeatCap: false, membersExpiringInvites: 0, superAdminSignups7d: null, superAdminChurn30d: null, slices: {}, ready: true }

describe('a folded row still says when something under it needs you', () => {
  it('shows one dot naming the pages, and drops it once the list is open', () => {
    state.counts = { ...ZERO_COUNTS, flaggedDevices: 3, notificationsUnread: 400 }
    renderAt('/dashboard')
    const dot = nav().querySelector('[data-testid="nav-folded-attention"]')!
    expect(dot.getAttribute('aria-label')).toBe('Something to look at under Bugs: Spam & abuse')
    const toggle = dot.closest('button') as HTMLButtonElement
    act(() => toggle.click())
    expect(nav().querySelector('[data-testid="nav-folded-attention"]')).toBeNull()
  })

  it('shows nothing when nothing under it needs you', () => {
    state.counts = { ...ZERO_COUNTS, notificationsUnread: 400 }
    renderAt('/dashboard')
    expect(nav().querySelector('[data-testid="nav-folded-attention"]')).toBeNull()
  })
})

describe('a page that asks for an approval stands alone', () => {
  it('has no "Focus mode / Exit" box: there is nothing to leave there, and the box covered the page\'s own words', () => {
    for (const path of ['/cli-auth', '/mcp-auth']) {
      renderAt(path)
      expect(container!.querySelector('nav[aria-label="Main navigation"]'), path).toBeNull()
      expect(container!.querySelector('[aria-label="Exit focus mode"]'), path).toBeNull()
      act(() => root!.unmount())
      root = createRoot(container!)
    }
  })

  it('keeps the box where the person chose focus mode', () => {
    renderAt('/reports')
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true })))
    const exit = container!.querySelector<HTMLButtonElement>('[aria-label="Exit focus mode"]')!
    expect(exit).not.toBeNull()
    act(() => exit.click())
    expect(container!.querySelector('[aria-label="Exit focus mode"]')).toBeNull()
  })
})
