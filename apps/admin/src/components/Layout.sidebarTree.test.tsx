/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/Layout.sidebarTree.test.tsx
 * PURPOSE: The rendered sidebar shows where you are (owner, 2026-10-27:
 *          "some of the pages and subpages are not showing on the sidebar"):
 *          the menu names Home, All apps, the five steps of the work and Settings,
 *          and opens the step you are in (ADR 0168); the Operator section is for
 *          operators only, and the display settings are in the account menu.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { NeedsSummary } from '../lib/needsYouStore'

const state = vi.hoisted(() => ({
  // The owner's account; a builder test sets false. Both see the same five pages (ADR 0069).
  isOperator: true,
  collapsed: false,
  phone: false,
  choices: {} as Record<string, boolean>,
  needs: null as NeedsSummary | null,
  needsAsked: [] as Array<string | null>,
}))

vi.mock('../lib/useMenuNeeds', () => ({ useMenuNeeds: (id: string | null, opts: { off?: boolean }) => { state.needsAsked.push(opts.off ? null : id); return { summary: state.needs, retry: () => {} } } }))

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
  state.needs = null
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

/** The steps, and Settings, as the menu lists them. */
const heads = () => [...nav().querySelectorAll<HTMLAnchorElement>('[data-place-row] > a')]
const stepNow = () => heads().filter((a) => a.getAttribute('aria-current') === 'step').map((a) => a.getAttribute('href'))
const place = () => nav().querySelector('[data-testid="place-menu"]')?.getAttribute('data-place') ?? null
const rows = (root: Element = nav()) => [...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))
/** Opens the open step's "More" (ADR 0176). */
function openMore(): void {
  const more = nav().querySelector<HTMLButtonElement>('[data-testid="nav-more"][aria-expanded="false"]')
  if (more) act(() => more.click())
}
/** The pages of the step that is open. */
const openPages = () => rows(nav().querySelector('[id^="nav-place-"]')!)

describe('the menu shows where you are', () => {
  it('names the five steps in order and Settings, on every page', () => {
    renderAt('/credits')
    expect(heads().map((a) => a.getAttribute('href'))).toEqual(['/reports', '/fixes', '/sign-offs', '/releases', '/screens', '/settings'])
    for (const [i, name] of ['Catch', 'Fix', 'Check', 'Ship', 'Improve'].entries()) expect(heads()[i]!.textContent).toContain(`${i + 1}${name}`)
    expect(rows().slice(0, 2)).toEqual(['/dashboard', '/portfolio'])
    expect(stepNow()).toEqual(['/settings'])
    expect(place()).toBe('settings')
  })

  // ADR 0176: the pages of a closed step are in the search and one press away; only what waits is named, over the menu.
  it('says what a closed step is for, beside an open one and on Home, where no page names stand', () => {
    renderAt('/fixes')
    expect(nav().querySelector('[data-place-row="catch"]')!.textContent).toBe('1CatchKnow what is wrong')
    act(() => root!.unmount())
    root = createRoot(container!)
    renderAt('/dashboard')
    expect(nav().querySelector('[data-place-row="catch"]')!.textContent).toBe('1CatchKnow what is wrong')
    expect(stepNow()).toEqual([])
  })

  it('marks Check on one of its pages, and lists only that step\'s pages', () => {
    renderAt('/checks')
    expect(stepNow()).toEqual(['/sign-offs'])
    expect(place()).toBe('check')
    expect(current()).toEqual(['/checks'])
    expect(openPages()).toContain('/security')
    expect(openPages()).not.toContain('/qa-coverage')
    act(() => nav().querySelector<HTMLButtonElement>('[data-testid="nav-more"]')!.click())
    expect(openPages()).toContain('/qa-coverage')
    expect(openPages()).not.toContain('/reports')
  })

  it('opens the app\'s own views of /health under Improve, and never lights the operators\' row for them', () => {
    renderAt('/health?view=code')
    expect(stepNow()).toEqual(['/screens'])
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
    expect(place()).toBe('home')
    expect(current()).toEqual(['/dashboard'])
    expect(rows().slice(0, 2)).toEqual(['/dashboard', '/portfolio'])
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

  it('links the full sidebar brand to the landing page, with a plain Beta tag beside it', () => {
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
    // Help at the foot is the one way to /feedback (ADR 0174): Beta was a second link to it.
    const beta = [...container!.querySelectorAll('aside#desktop-sidebar span')].find((el) => el.textContent === 'Beta')!
    expect(beta.closest('a')).toBeNull()
    expect(container!.querySelectorAll('aside#desktop-sidebar a[href="/feedback"]')).toHaveLength(1)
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

/** A step folds open and shut there: a link would close the menu. */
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
    expect([...menu.querySelectorAll('button[aria-expanded]')].filter((b) => b.getAttribute('data-testid')?.startsWith('nav-place')).map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'true', 'false', 'false', 'false'])
    expect(menu.querySelector('#nav-place-check a[href="/qa-coverage"][aria-current="page"]')).not.toBeNull()
    act(() => toggle('catch').click())
    openMore()
    expect(menu.querySelector('#nav-place-catch a[href="/signals"]')).not.toBeNull()
    expect(menu.querySelector('#nav-place-check')).toBeNull()
  })

  // Console audit 2026-11-11, finding 8: a builder saw SQL query, Processing jobs and Agent skills.
  it('gives a builder every page they may open, no operator page, and never the word Operator', () => {
    state.isOperator = false
    const menu = openMenu('/dashboard')
    const seen: Array<string | null> = rows(menu)
    for (const id of ['catch', 'fix', 'check', 'ship', 'improve', 'settings']) {
      if (toggle(id).getAttribute('aria-expanded') === 'false') act(() => toggle(id).click())
      openMore()
      seen.push(...rows(menu.querySelector(`#nav-place-${id}`)!))
    }
    for (const p of ['/portfolio', '/rewards', '/lessons', '/security', '/releases', '/ops', '/journeys', '/health?view=upkeep', '/health?view=checks', '/team', '/connect']) expect(seen, p).toContain(p)
    for (const op of ['/queue', '/query', '/skills', '/judge', '/prompt-lab', '/health', '/ci', '/ux-runs', '/research']) expect(seen, op).not.toContain(op)
    expect(menu.querySelector('#nav-section-operator')).toBeNull()
    expect(menu.textContent).not.toContain('Operator')
  })
})

describe('an optional page', () => {
  it('is listed once while shown, and once hidden only while you are on it', () => {
    renderAt('/ops')
    expect(rows().filter((h) => h === '/ops')).toHaveLength(1)
    expect(current()).toEqual(['/ops'])
    act(() => root!.unmount())
    root = createRoot(container!)
    state.choices = { ops: false }
    renderAt('/releases')
    expect(rows()).not.toContain('/ops')
    act(() => root!.unmount())
    root = createRoot(container!)
    renderAt('/ops')
    expect(rows().filter((h) => h === '/ops')).toHaveLength(1)
    expect(current()).toEqual(['/ops'])
    expect(stepNow()).toEqual(['/releases'])
  })
})

// 2027-01-02: Report by voice, Matching colors and sizes and five more opened by a link, and no row in the menu was marked.
describe('a page the menu does not list for you, opened by a link', () => {
  it('has its marked row under its step for that visit, and "More" counts the same pages', () => {
    state.isOperator = false
    renderAt('/screens')
    const more = () => nav().querySelector('[data-testid="nav-more"]')!.textContent
    const before = more()
    expect(rows()).not.toContain('/design')
    act(() => root!.unmount())
    root = createRoot(container!)
    renderAt('/design')
    expect(current()).toEqual(['/design'])
    expect(stepNow()).toEqual(['/screens'])
    expect(more()).toBe(before)
  })

  it("gives no step to Operator's own pages", () => {
    state.isOperator = false
    renderAt('/health')
    expect(current()).toEqual([])
    expect(stepNow()).toEqual([])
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
    expect(stepNow()).toEqual([])
    expect(place()).toBe('operator')
  })
})

describe('the open step', () => {
  it('heads the three parts of Improve', () => {
    renderAt('/personas')
    act(() => nav().querySelector<HTMLButtonElement>('[data-testid="nav-more"]')!.click())
    expect([...nav().querySelectorAll('[data-testid^="nav-child-group-"] > p')].map((p) => p.textContent)).toEqual(['Your screens', 'Your people', 'Your code'])
    expect(nav().querySelector('[data-testid="nav-child-group-improve-people"] a[href="/personas"][aria-current="page"]')).not.toBeNull()
  })

  it('lists Manage apps under Settings', () => {
    renderAt('/projects')
    expect(current()).toEqual(['/projects'])
    expect(place()).toBe('settings')
  })
})

const NEEDS: NeedsSummary = {
  needs: [
    { id: 'ci_red', count: 3, words: 'code checks fail', to: '/ci' },
    { id: 'fixes_need_you', count: 9, words: 'bugs need you', to: '/fixes' },
  ],
  unread: false,
  partial: false,
  securityOpen: 0,
}

describe('what needs you stands over the menu, once', () => {
  it('on every page, before Home, and no page carries a number of its own', () => {
    state.needs = NEEDS
    for (const at of ['/credits', '/reports', '/dashboard']) {
      renderAt(at)
      const box = nav().querySelector('[data-testid="menu-needs"]')!
      expect([...box.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['First: 3 code checks fail', '9 bugs need you'])
      expect(box.compareDocumentPosition(nav().querySelector('[data-testid="place-menu"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // The step numbers, and how many more pages a step has, are the only digits of the menu itself.
      expect(nav().querySelector('[data-testid="place-menu"]')!.textContent!.replace(/and\s\d+\smore/, '').replace(/[1-5](?=Catch|Fix|Check|Ship|Improve)/g, '')).not.toMatch(/\d/)
      act(() => root!.unmount())
      root = createRoot(container!)
    }
    expect(new Set(state.needsAsked)).toEqual(new Set(['p1']))
  })

  it('leaves "More" shut for a page that needs you: the box opens that page', () => {
    state.needs = { ...NEEDS, needs: [{ id: 'replies', count: 1, words: 'answer to send', to: '/notifications?view=waiting#first' }] }
    renderAt('/reports')
    expect(openPages()).toEqual(['/reports'])
    expect(nav().querySelector('[data-testid="menu-needs"] a')!.getAttribute('href')).toBe('/notifications?view=waiting#first')
  })

  it('at the top of the phone\'s menu', () => {
    state.phone = true
    state.needs = NEEDS
    renderAt('/reports')
    act(() => container!.querySelector<HTMLButtonElement>('[data-phone-bar] [aria-label="Open navigation menu"]')!.click())
    expect(nav().querySelector('[data-testid="menu-needs"] li')!.textContent).toBe('First: 3 code checks fail')
  })

  it('as one number in the icon rail, on Home, said in words', () => {
    state.collapsed = true
    state.needs = NEEDS
    renderAt('/reports')
    expect(nav().querySelector('[data-testid="menu-needs"]')).toBeNull()
    expect([...nav().querySelectorAll('.nav-rail-badge')].map((b) => b.textContent)).toEqual(['2'])
    expect(nav().querySelector('a[href="/dashboard"]')!.textContent).toContain('2 things need you.')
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
