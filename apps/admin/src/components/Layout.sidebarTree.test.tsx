/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.sidebarTree.test.tsx
 * PURPOSE: The rendered sidebar shows where you are (owner, 2026-10-27:
 *          "some of the pages and subpages are not showing on the sidebar"):
 *          the strip names Home and the five steps of the work, the menu
 *          beside the page lists the pages of the step you are in (ADR 0166),
 *          the phone's menu lists every place, the Operator section is for
 *          operators only, and the display settings are in the account menu.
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

/** The steps as the strip lists them. */
const strip = () => container!.querySelector('[data-testid="journey-strip"]') as HTMLElement
const stripNow = () => [...strip().querySelectorAll('a[aria-current="step"]')].map((a) => a.getAttribute('href'))
const place = () => nav().querySelector('[data-testid="place-pages"]')?.getAttribute('data-place') ?? null
const rows = (root: Element = nav()) => [...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))

describe('the strip and the menu beside the page show where you are', () => {
  it('names Home and the five steps in order, on every page', () => {
    renderAt('/credits')
    expect(rows(strip())).toEqual(['/dashboard', '/reports', '/fixes', '/sign-offs', '/releases', '/screens'])
    for (const [i, name] of ['Catch', 'Fix', 'Check', 'Ship', 'Improve'].entries()) {
      expect(strip().querySelectorAll('a')[i + 1]!.textContent).toContain(`${i + 1}${name}`)
    }
    // Settings is no step.
    expect(stripNow()).toEqual([])
    expect(place()).toBe('settings')
  })

  it('is drawn in full on Home only', () => {
    renderAt('/dashboard')
    expect(strip().hasAttribute('data-full')).toBe(true)
    act(() => root!.unmount())
    root = createRoot(container!)
    renderAt('/reports')
    expect(strip().hasAttribute('data-full')).toBe(false)
  })

  it('marks Check on one of its pages, and lists only that step\'s pages, each with its sentence', () => {
    renderAt('/checks')
    expect(stripNow()).toEqual(['/sign-offs'])
    expect(place()).toBe('check')
    expect(current()).toEqual(['/checks'])
    expect(rows()).toContain('/qa-coverage')
    expect(rows()).toContain('/security')
    expect(rows()).not.toContain('/reports')
    expect(nav().querySelector('a[href="/security"]')!.textContent).toContain('Open security holes')
  })

  it('opens the app\'s own views of /health under Improve, and never lights the operators\' row for them', () => {
    renderAt('/health?view=code')
    expect(stripNow()).toEqual(['/screens'])
    expect(current()).toEqual(['/health?view=code'])
    act(() => (nav().querySelector('[data-testid="nav-operator-toggle"]') as HTMLButtonElement).click())
    expect(nav().querySelector('a[href="/health"]')!.getAttribute('aria-current')).toBeNull()
  })

  // ADR 0075 batch 2: Pipeline, Pull requests, To-do and Timeline are views of Fixes.
  it('lists no Pipeline, Pull requests, To-do or Timeline page; Fixes holds them', () => {
    renderAt('/lessons')
    for (const p of ['/pipeline', '/repo', '/inbox', '/timeline']) expect(rows(), p).not.toContain(p)
    expect(rows()).toContain('/fixes')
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
    // Team's own tabs are not repeated as rows.
    expect(rows()).not.toContain('/team?view=billing')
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

  it('lists Home and every app on Home', () => {
    renderAt('/dashboard')
    expect(stripNow()).toEqual(['/dashboard'])
    expect(current()).toEqual(['/dashboard'])
    expect(rows()).toEqual(['/dashboard', '/portfolio'])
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

  it('has one icon for each place, named after the place, and marks the one you are in', () => {
    state.collapsed = true
    renderAt('/qa-coverage')
    expect(rows(rail())).toEqual(['/dashboard', '/reports', '/fixes', '/sign-offs', '/releases', '/screens', '/settings'])
    const here = rail().querySelector('a[aria-current="page"]')!
    expect(here.getAttribute('href')).toBe('/sign-offs')
    expect(here.getAttribute('aria-label')).toBe('Check')
    // One thin rule above the steps and one above Settings (ADR 0147: a rule, never a box).
    const rules = [...rail().querySelectorAll('[data-testid="nav-band-rule"]')]
    expect(rules).toHaveLength(2)
    for (const rule of rules) expect(rule.className).not.toMatch(/\b(rounded|bg-|shadow|ring-|border-[lrb]\b|border )/)
  })

  it('marks Settings on one of its pages', () => {
    state.collapsed = true
    renderAt('/credits')
    expect(rail().querySelector('a[aria-current="page"]')!.getAttribute('href')).toBe('/settings')
  })
})

/**
 * Owner, 2026-11-14: "clicking on the icon brings user back to the landing
 * page". The brand (Kenji's face + wordmark) is one link to the landing; the
 * Beta chip stays its own link to /feedback, never nested inside it.
 */
describe('the brand mark links home', () => {
  function brandLinks(): HTMLAnchorElement[] {
    return [...container!.querySelectorAll<HTMLAnchorElement>('[data-testid="brand-home-link"]')]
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
    const beta = container!.querySelector('a[href="/feedback"][aria-label="Beta: send feedback"]')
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

/** The phone's menu has no strip over it, so it lists every place. */
describe("the phone's menu", () => {
  function openMenu(entry: string): HTMLElement {
    state.phone = true
    renderAt(entry)
    act(() => container!.querySelector<HTMLButtonElement>('[data-phone-bar] [aria-label="Open navigation menu"]')!.click())
    return nav()
  }
  const toggle = (id: string) => nav().querySelector(`[data-testid="nav-place-toggle-${id}"]`) as HTMLButtonElement

  it('lists every place with the one you are in open', () => {
    const menu = openMenu('/qa-coverage')
    expect(container!.querySelector('[data-testid="journey-strip"]')).toBeNull()
    expect([...menu.querySelectorAll('button[aria-expanded]')].filter((b) => b.getAttribute('data-testid')?.startsWith('nav-place')).map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false', 'true', 'false', 'false', 'false'])
    expect(menu.querySelector('#nav-place-check a[href="/qa-coverage"][aria-current="page"]')).not.toBeNull()
    act(() => toggle('catch').click())
    expect(menu.querySelector('#nav-place-catch a[href="/signals"]')).not.toBeNull()
    expect(menu.querySelector('#nav-place-check')).toBeNull()
  })

  // Console audit 2026-11-11, finding 8: a builder saw SQL query, Processing jobs and Agent skills.
  it('gives a builder every page they may open, no operator page, and never the word Operator', () => {
    state.isOperator = false
    const menu = openMenu('/dashboard')
    const seen: Array<string | null> = []
    for (const id of ['home', 'catch', 'fix', 'check', 'ship', 'improve', 'settings']) {
      if (toggle(id).getAttribute('aria-expanded') === 'false') act(() => toggle(id).click())
      seen.push(...rows(menu.querySelector(`#nav-place-${id}`)!))
    }
    for (const p of ['/portfolio', '/rewards', '/lessons', '/security', '/releases', '/ops', '/journeys', '/health?view=upkeep', '/health?view=checks', '/team', '/connect']) expect(seen, p).toContain(p)
    for (const op of ['/queue', '/query', '/skills', '/judge', '/prompt-lab', '/health', '/ci', '/ux-runs', '/research']) expect(seen, op).not.toContain(op)
    expect(menu.querySelector('#nav-section-operator')).toBeNull()
    expect(menu.textContent).not.toContain('Operator')
  })
})

describe('an optional page', () => {
  it('is listed once while shown, and nowhere once hidden', () => {
    renderAt('/ops')
    expect(rows().filter((h) => h === '/ops')).toHaveLength(1)
    expect(current()).toEqual(['/ops'])
    act(() => root!.unmount())
    root = createRoot(container!)
    state.choices = { ops: false }
    renderAt('/ops')
    expect(rows()).not.toContain('/ops')
    // The strip still marks the step.
    expect(stripNow()).toEqual(['/releases'])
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

  it('opens on one of its pages and marks it, with no step marked', () => {
    renderAt('/ci')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(nav().querySelector('#nav-section-operator a[href="/ci"][aria-current="page"]')).not.toBeNull()
    expect(current()).toEqual(['/ci'])
    expect(stripNow()).toEqual([])
    expect(place()).toBeNull()
  })
})

describe('the menu beside the page', () => {
  it('heads the three parts of Improve', () => {
    renderAt('/personas')
    expect([...nav().querySelectorAll('[data-testid^="nav-child-group-"] > p')].map((p) => p.textContent)).toEqual(['Your screens', 'Your people', 'Your code'])
    expect(nav().querySelector('[data-testid="nav-child-group-improve-people"] a[href="/personas"][aria-current="page"]')).not.toBeNull()
  })

  it('lists Manage apps under Settings', () => {
    renderAt('/projects')
    expect(current()).toEqual(['/projects'])
    expect(place()).toBe('settings')
  })
})

const ZERO_COUNTS = { untriagedBacklog: 0, untriagedAutomated: 0, fixesInFlight: 0, fixesFailed: 0, fixesRetryable: 0, prsOpen: 0, urgentOpenReports: 0, regressedActions: 0, fixesNeedsYou: 0, notificationsUnread: 0, queueFailed: 0, healthIssues: 0, flaggedDevices: 0, feedbackWithReply: 0, judgeDisagreements: 0, projectCount: 0, projectsNeedingAttention: 0, neverIngestedCount: 0, staleKeyCount: 0, memberCount: null, pendingInvites: 0, membersInactiveCount: 0, membersAtSeatCap: false, membersExpiringInvites: 0, superAdminSignups7d: null, superAdminChurn30d: null, slices: {}, ready: true }

describe('the strip says what waits in a step', () => {
  it('says nothing while the counts load', () => {
    renderAt('/dashboard')
    expect(strip().querySelector('[data-testid="nav-folded-attention"]')).toBeNull()
    expect(strip().textContent).not.toMatch(/Nothing|bugs? /)
  })

  it('puts the one page\'s count on its step, and says it in words on Home', () => {
    state.counts = { ...ZERO_COUNTS, fixesNeedsYou: 9 }
    renderAt('/dashboard')
    const fix = strip().querySelector('[data-testid="journey-step-fix"]')!
    expect(fix.textContent).toContain('9 bugs need you')
    expect(strip().querySelector('[data-testid="journey-step-catch"]')!.textContent).toContain('Every bug is sorted')
    // Never a claim about a count nobody read.
    expect(strip().querySelector('[data-testid="journey-step-check"]')!.textContent).not.toContain('Everything is read')
  })

  it('shows one dot naming the pages when several need you', () => {
    state.counts = { ...ZERO_COUNTS, untriagedBacklog: 200, flaggedDevices: 3, notificationsUnread: 400 }
    renderAt('/credits')
    const dot = strip().querySelector('[data-testid="journey-step-catch"] [data-testid="nav-folded-attention"]')!
    expect(dot.getAttribute('aria-label')).toBe('Something to look at under Catch: Bugs, Spam')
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
