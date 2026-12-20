import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OPTIONAL_PAGES } from './sidebarPages'
import {
  BUILDER_CORE_NAV_PATHS,
  CORE_NAV_PATHS,
  NAV_BAND_STARTS,
  NAV_GROUPS,
  NAV_PARENTS,
  NAV_REGISTRY,
  OPERATOR_ROUTES,
  SIGNALS_NAV_PATH,
  TOP_LEVEL_NAV_PATHS,
  buildStaticRoutes,
  navGroupEntries,
  navParentOf,
  routeSection,
} from './navRegistry'
import {
  NAV_CHILDREN,
  OPERATOR_NAV_PATHS,
  activeParent,
  activeTopLevel,
  isNavPathActive,
  isSidebarRowCurrent,
  sidebarChildPaths,
  sidebarChildren,
  sidebarOperatorGroups,
} from './sidebarTree'

const EVERYONE = { isOperator: true, isSuperAdmin: true }
const OPERATOR = { isOperator: true, isSuperAdmin: false }
const USER = { isOperator: false, isSuperAdmin: false }
const NONE = {}
// Help & support is a sidebar footer link (Layout), so no parent lists it.
const FOOTER_NAV_PATHS = ['/feedback']

const registryPaths = new Set(NAV_REGISTRY.map((e) => e.path))
const labelOf = (path: string) => NAV_REGISTRY.find((e) => e.path === path)?.label
// Pages hidden from the sidebar until shown (housekeeping 2026-12-06): Voice reports, Improvement runs.
const HIDDEN_BY_DEFAULT = new Set(OPTIONAL_PAGES.filter((p) => p.defaultHidden).map((p) => p.path))
const childPaths = (viewer = EVERYONE, choices = NONE) => new Set(sidebarChildPaths(sidebarChildren(viewer, choices)))
const operatorPaths = (viewer = EVERYONE, choices = NONE) => new Set(sidebarOperatorGroups(viewer, choices).flatMap((g) => g.entries.map((e) => e.path)))
const groupsOf = (parent: string, viewer = EVERYONE) => sidebarChildren(viewer, NONE)[parent] ?? []
const pathsOf = (parent: string, viewer = EVERYONE) => groupsOf(parent, viewer).flatMap((g) => g.entries.map((e) => e.path))

// ADR 0148 (owner, 2026-12-18: "the grouping the ordering is weird"): the top level follows the job.
describe('the top level follows the job (ADR 0148)', () => {
  it('is Home | Bugs, Signals | Fixes, Sign-offs | Screens, Health, Promises | Settings', () => {
    expect(TOP_LEVEL_NAV_PATHS).toEqual(['/reports', SIGNALS_NAV_PATH, '/fixes', '/sign-offs', '/screens', '/checks', '/promises', '/settings'])
    expect(TOP_LEVEL_NAV_PATHS.map(labelOf)).toEqual(['Bugs', 'Signals', 'Fixes', 'Sign-offs', 'Screens', 'Health', 'Promises', 'Settings'])
    expect(BUILDER_CORE_NAV_PATHS).toEqual(['/dashboard', ...TOP_LEVEL_NAV_PATHS])
    expect(SIGNALS_NAV_PATH).toBe('/signals')
  })

  it('starts a band at Bugs, Fixes, Screens and Settings', () => {
    expect(NAV_BAND_STARTS).toEqual(['/reports', '/fixes', '/screens', '/settings'])
    for (const p of NAV_BAND_STARTS) expect(BUILDER_CORE_NAV_PATHS).toContain(p)
  })

  it('keeps Security under Health and Connect under Settings, and lists no "More pages"', () => {
    expect(BUILDER_CORE_NAV_PATHS).not.toContain('/security')
    expect(BUILDER_CORE_NAV_PATHS).not.toContain('/connect')
    expect(groupsOf('/checks').find((g) => g.id === 'health-scans')!.entries.map((e) => e.path)).toContain('/security')
    expect(groupsOf('/settings').find((g) => g.id === 'settings-setup')!.entries.map((e) => e.path)).toContain('/connect')
  })
})

describe('the groups under each top-level page', () => {
  it('gives a builder these rows, in this order, under these headings', () => {
    const tree = Object.fromEntries(
      Object.entries(sidebarChildren(USER, NONE)).map(([parent, groups]) => [
        parent,
        groups.map((g) => [g.title, g.entries.map((e) => e.label)]),
      ]),
    )
    expect(tree).toEqual({
      '/dashboard': [[null, ['All apps', 'Ops']]],
      '/reports': [
        ['Sort & file', ['Bug clusters']],
        ['Reporters', ['Reporter updates', 'Tester rewards', 'Spam & abuse']],
      ],
      '/fixes': [[null, ['Code map', 'Lessons', 'Releases']]],
      '/checks': [
        ['Tests', ['Scheduled tests', 'User stories', 'First-time user test', 'Personas']],
        ['Scans', ['Security', 'Journey optimizer', 'Content checks', 'App blueprint']],
      ],
      '/settings': [
        ['Set up & connect', ['Set up', 'Connect', 'Integrations', 'Editor agents']],
        ['Account', ['Team', 'Manage apps', 'Spend credits']],
      ],
    })
  })

  it("gives an operator the builder's rows plus the operator tools that act on the builder's own app", () => {
    expect(pathsOf('/fixes', OPERATOR)).toEqual(['/explore', '/lessons', '/releases', '/research', '/ux-runs'])
    expect(groupsOf('/checks', OPERATOR).find((g) => g.id === 'health-scans')!.entries.map((e) => e.path)).toEqual([
      '/security', '/journeys', '/content', '/recipe', '/fullstack-audit', '/design',
    ])
  })

  it('never names a heading after a page (it read "Connect › Connect")', () => {
    const labels = new Set(NAV_REGISTRY.map((e) => e.label))
    for (const g of NAV_GROUPS) if (g.title) expect(labels.has(g.title), g.title).toBe(false)
  })

  it("lists each group's order only with pages of that group", () => {
    for (const g of NAV_GROUPS) {
      for (const p of g.order ?? []) expect(NAV_REGISTRY.find((e) => e.path === p)?.navGroup, `${g.id} ${p}`).toBe(g.id)
    }
  })
})

describe('the Operator section (ADR 0148)', () => {
  it("holds only Mushi Mushi's own machinery, in this order", () => {
    expect(OPERATOR_NAV_PATHS).toEqual(['/health', '/queue', '/ci', '/providers', '/revenue', '/judge', '/prompt-lab', '/skills', '/query', '/users'])
  })

  it('places only operator-only or super-admin pages there, palette views included', () => {
    for (const e of NAV_REGISTRY.filter((x) => navParentOf(x) === 'operator')) {
      expect(e.operatorOnly || e.superAdmin, e.path).toBe(true)
    }
    for (const p of OPERATOR_ROUTES) expect(OPERATOR_NAV_PATHS, p).toContain(p)
  })

  it('is empty for a builder, so the word Operator never shows in their sidebar or ⌘K', () => {
    expect(sidebarOperatorGroups(USER, NONE)).toEqual([])
    const builderRoutes = buildStaticRoutes().filter((r) => !r.operatorOnly && !r.superAdmin)
    expect(builderRoutes.filter((r) => r.group === 'operator').map((r) => r.path)).toEqual([])
  })

  it('shows All users to a super-admin only', () => {
    expect(operatorPaths(OPERATOR).has('/users')).toBe(false)
    expect(operatorPaths(EVERYONE).has('/users')).toBe(true)
  })

  it('has no page, so no parent and no breadcrumb name, even for a builder who opens /health by link', () => {
    expect(NAV_PARENTS.operator.path).toBeNull()
    for (const p of ['/health', '/ci', '/skills', '/queue']) {
      expect(activeParent(p, ''), p).toBeNull()
      expect(routeSection(p), p).toBeNull()
    }
  })
})

describe('every page has a place in the sidebar', () => {
  it('puts each sidebar page in exactly one place: top level, under one parent, Operator, or the footer', () => {
    const placed = new Map<string, number>()
    for (const kids of Object.values(NAV_CHILDREN)) for (const p of kids) placed.set(p, (placed.get(p) ?? 0) + 1)
    for (const p of OPERATOR_NAV_PATHS) placed.set(p, (placed.get(p) ?? 0) + 1)
    for (const e of NAV_REGISTRY.filter((x) => x.inSidebar !== false)) {
      const n = (BUILDER_CORE_NAV_PATHS.includes(e.path) ? 1 : 0) + (FOOTER_NAV_PATHS.includes(e.path) ? 1 : 0) + (placed.get(e.path) ?? 0)
      expect(n, e.path).toBe(1)
    }
    expect(Object.keys(NAV_CHILDREN).sort()).toEqual(['/checks', '/dashboard', '/fixes', '/reports', '/settings'])
  })

  it('puts each sub-page under the parent its navGroup names', () => {
    for (const [parent, kids] of Object.entries(NAV_CHILDREN)) {
      for (const p of kids) expect(NAV_PARENTS[navParentOf(NAV_REGISTRY.find((e) => e.path === p)!)].path, p).toBe(parent)
    }
    for (const g of NAV_GROUPS) for (const e of navGroupEntries(g.id)) expect(e.navGroup).toBe(g.id)
  })

  it('gives the operator a row for every page, the hidden-by-default pages aside', () => {
    const kids = new Set([...childPaths(), ...operatorPaths()])
    const missing = NAV_REGISTRY.filter((e) => e.inSidebar !== false)
      .map((e) => e.path)
      .filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p) && !kids.has(p) && !FOOTER_NAV_PATHS.includes(p) && !HIDDEN_BY_DEFAULT.has(p))
    expect(missing).toEqual([])
  })

  it('gives a builder every page they may open, and none they may not (gating as before)', () => {
    const kids = childPaths(USER)
    const missing = NAV_REGISTRY.filter((e) => e.inSidebar !== false && !e.operatorOnly && !e.superAdmin)
      .map((e) => e.path)
      .filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p) && !kids.has(p) && !FOOTER_NAV_PATHS.includes(p) && !HIDDEN_BY_DEFAULT.has(p))
    expect(missing).toEqual([])
    // The operator cockpit (audit 2026-11-11, ADR 0052) and the super-admin directory stay out.
    for (const p of ['/queue', '/query', '/skills', '/judge', '/prompt-lab', '/ci', '/health', '/users', '/ux-runs', '/research']) expect(kids.has(p), p).toBe(false)
    expect(operatorPaths(EVERYONE).has('/queue')).toBe(true)
  })

  it('guards only pages that are operator-only in the registry', () => {
    for (const p of OPERATOR_ROUTES) expect(NAV_REGISTRY.find((e) => e.path === p)?.operatorOnly, p).toBe(true)
  })

  it('hides a page the person switched off, and only that page; it stays in its own group', () => {
    expect(childPaths(EVERYONE, { releases: false }).has('/releases')).toBe(false)
    expect(childPaths(EVERYONE, { releases: false }).has('/explore')).toBe(true)
    // Shown again: back in its group, never in another one.
    expect(pathsOf('/fixes')).toContain('/releases')
    expect(childPaths(EVERYONE, { 'voice-reports': true }).has('/voice')).toBe(true)
    expect(groupsOf('/reports').find((g) => g.id === 'bugs-sort')!.entries.map((e) => e.path)).not.toContain('/voice')
  })

  it('makes only sub-pages optional, never a top-level page or an Operator page', () => {
    for (const p of OPTIONAL_PAGES) {
      expect(BUILDER_CORE_NAV_PATHS, p.id).not.toContain(p.path)
      expect(OPERATOR_NAV_PATHS, p.id).not.toContain(p.path)
      expect(Object.values(NAV_CHILDREN).some((kids) => kids.includes(p.path)), p.id).toBe(true)
    }
  })

  it('names only registry pages as sub-pages, under top-level pages', () => {
    for (const [parent, children] of Object.entries(NAV_CHILDREN)) {
      expect(CORE_NAV_PATHS).toContain(parent)
      expect(BUILDER_CORE_NAV_PATHS).toContain(parent)
      for (const child of children) expect(registryPaths.has(child), child).toBe(true)
    }
  })

  it('gives every console route a registry page, or says why it has none', () => {
    const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
    const routes = [...app.matchAll(/path="(\/[^"*]*)"/g)].map((m) => m[1] as string)
    // Sign-in, public and redirect routes, and detail pages reached from a list.
    const notPages = new Set([
      '/', '/login', '/signup', '/reset-password', '/auth/confirm', '/email/reporter', '/invite/accept', '/integrations',
      '/tester', '/console', '/fine-tuning', '/mcp/manual', '/mcp-auth',
      '/projects/:pid/qa-coverage/:storyId', '/rewards/tester-review', '/org/:slug/settings/',
      // Stripe Checkout's return URLs, redirected to Billing (lib/billingFunnel.ts).
      '/billing/success', '/billing/cancel',
      // To-do, retired into the Fixes queue (ADR 0075 batch 2): redirects to /fixes.
      '/inbox',
      // A one-time Slack account-link landing, reached only from a link Slack sends (ADR 0093).
      '/slack/link',
      // Retired (MB-013): out of the nav since 2026-12-06, and their URLs redirect (lib/retiredPages.tsx).
      '/experiments', '/marketplace', '/feature-board',
    ])
    const bases = [...registryPaths].map((p) => p.split('?')[0] as string)
    const orphans = routes.filter(
      (r) => !notPages.has(r) && !bases.some((b) => r === b || r.startsWith(`${b}/`)),
    )
    expect(orphans).toEqual([])
  })
})

describe('pages hidden until shown (housekeeping 2026-12-06)', () => {
  it('hides Voice reports and Improvement runs by default, for every viewer', () => {
    expect([...HIDDEN_BY_DEFAULT].sort()).toEqual(['/iterate', '/voice'])
    for (const viewer of [EVERYONE, USER]) {
      const rows = new Set([...childPaths(viewer), ...operatorPaths(viewer)])
      for (const p of HIDDEN_BY_DEFAULT) expect(rows.has(p), p).toBe(false)
    }
  })

  it('gives each optional page a registry entry, so URL and ⌘K still open it', () => {
    for (const p of OPTIONAL_PAGES) expect(registryPaths.has(p.path), p.id).toBe(true)
  })

  it('keeps the retired pages out of the registry and the optional pages', () => {
    for (const p of ['/experiments', '/marketplace', '/feature-board']) {
      expect(registryPaths.has(p), p).toBe(false)
      expect(OPTIONAL_PAGES.some((o) => o.path === p), p).toBe(false)
    }
  })
})

describe('which page is open', () => {
  it('matches a view only on that view', () => {
    expect(isNavPathActive('/dashboard', '?view=apps', '/dashboard?view=apps')).toBe(true)
    expect(isNavPathActive('/dashboard', '', '/dashboard?view=apps')).toBe(false)
    expect(isNavPathActive('/reports/abc', '', '/reports')).toBe(true)
    expect(isNavPathActive('/reportsx', '', '/reports')).toBe(false)
  })

  it('marks Signals, not Bugs, on the Signals page (r4 P2-11b: /signals), and Bugs on /reports', () => {
    expect(activeTopLevel('/signals', '')).toBe(SIGNALS_NAV_PATH)
    expect(isSidebarRowCurrent('/signals', '', SIGNALS_NAV_PATH)).toBe(true)
    expect(isSidebarRowCurrent('/signals', '', '/reports')).toBe(false)
    expect(isSidebarRowCurrent('/reports', '?status=open', '/reports')).toBe(true)
    expect(isSidebarRowCurrent('/reports', '?status=open', SIGNALS_NAV_PATH)).toBe(false)
    expect(isSidebarRowCurrent('/reports/abc', '', '/reports')).toBe(true)
  })

  it('finds the top-level page a sub-page belongs to', () => {
    expect(activeParent('/qa-coverage', '')).toBe('/checks')
    expect(activeParent('/portfolio', '')).toBe('/dashboard')
    expect(activeParent('/rewards', '')).toBe('/reports')
    expect(activeParent('/releases', '')).toBe('/fixes')
    expect(activeParent('/journeys', '')).toBe('/checks')
    expect(activeParent('/security', '')).toBe('/checks')
    expect(activeParent('/connect', '')).toBe('/settings')
    expect(activeParent('/team', '?view=billing')).toBe('/settings')
    expect(activeParent('/graph', '')).toBe('/reports')
    expect(activeParent('/explore', '')).toBe('/fixes')
    expect(activeParent('/checks', '')).toBe('/checks')
    expect(activeParent('/signals', '')).toBeNull()
    expect(activeParent('/dashboard', '')).toBe('/dashboard')
    // A super-admin page looks like a 404 to everyone else, so it names no family.
    expect(activeParent('/users', '')).toBeNull()
    expect(NAV_CHILDREN['/signals']).toBeUndefined()
  })
})
