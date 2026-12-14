import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LAB_FEATURES } from './labs'
import { BUILDER_CORE_NAV_PATHS, CORE_NAV_PATHS, NAV_REGISTRY, OPERATOR_ROUTES, SIGNALS_NAV_PATH, TOP_LEVEL_NAV_PATHS } from './navRegistry'
import { NAV_CHILDREN, activeParent, activeTopLevel, isNavPathActive, isSidebarRowCurrent, sidebarChildPaths, sidebarChildren } from './sidebarTree'

const EVERYONE = { isOperator: true, isSuperAdmin: true }
const USER = { isOperator: false, isSuperAdmin: false }
const NONE: ReadonlySet<string> = new Set()
// Help & support is a sidebar footer link (Layout), so no parent lists it.
const FOOTER_NAV_PATHS = ['/feedback']

const registryPaths = new Set(NAV_REGISTRY.map((e) => e.path))
const labelOf = (path: string) => NAV_REGISTRY.find((e) => e.path === path)?.label
// Pages whose Lab hides them while it is off (housekeeping 2026-12-06): their place is Settings › Labs.
const HIDDEN_LAB_PATHS = new Set(LAB_FEATURES.filter((f) => f.hiddenWhenOff).flatMap((f) => f.paths))
const childPaths = (viewer = EVERYONE, pinned = NONE) => new Set(sidebarChildPaths(sidebarChildren(viewer, pinned)))
const groupsOf = (parent: string, viewer = EVERYONE) => sidebarChildren(viewer, NONE)[parent] ?? []

// Owner's North Star UI spec (2026-12-14, P3; ADR 0069 amendment, Proposed): eight rows under Home,
// every other page under one of them. "Reports" is /reports (named Bugs), "Health" is /checks.
describe('the top level (spec P3)', () => {
  it('is Home, then Promises · Sign-offs · Reports · Fixes · Signals · Screens · Health · Settings', () => {
    expect(TOP_LEVEL_NAV_PATHS).toEqual(['/promises', '/sign-offs', '/reports', '/fixes', SIGNALS_NAV_PATH, '/screens', '/checks', '/settings'])
    expect(TOP_LEVEL_NAV_PATHS.map(labelOf)).toEqual(['Promises', 'Sign-offs', 'Bugs', 'Fixes', 'Signals', 'Screens', 'Health', 'Settings'])
    expect(BUILDER_CORE_NAV_PATHS).toEqual(['/dashboard', ...TOP_LEVEL_NAV_PATHS])
    expect(SIGNALS_NAV_PATH).toBe('/reports?view=signals')
  })

  it('moves Security under Health and Connect under Settings, and lists no "More pages"', () => {
    expect(BUILDER_CORE_NAV_PATHS).not.toContain('/security')
    expect(BUILDER_CORE_NAV_PATHS).not.toContain('/connect')
    expect(groupsOf('/checks').find((g) => g.id === 'system-health')!.entries.map((e) => e.path)).toContain('/security')
    expect(groupsOf('/settings').find((g) => g.id === 'start')!.entries.map((e) => e.path)).toContain('/connect')
  })

  it('groups Health by check group then Ship & watch, and Settings by set-up then account', () => {
    expect(groupsOf('/checks').map((g) => g.title)).toEqual(['Your app', 'Builds & tests (CI)', 'Mushi Mushi itself', 'Ship & watch'])
    expect(groupsOf('/settings').map((g) => g.title)).toEqual(['Set up & connect', 'Account'])
    // Bugs and Fixes list theirs with no heading.
    expect(groupsOf('/reports').map((g) => g.title)).toEqual([null])
    expect(groupsOf('/fixes').map((g) => g.title)).toEqual([null])
    expect(groupsOf('/fixes').flatMap((g) => g.entries.map((e) => e.path))).toEqual(expect.arrayContaining(['/explore', '/ux-runs']))
  })
})

describe('every page has a place in the sidebar', () => {
  it('puts each sidebar page in exactly one place: top level, under one parent, or the footer', () => {
    const placed = new Map<string, number>()
    for (const kids of Object.values(NAV_CHILDREN)) for (const p of kids) placed.set(p, (placed.get(p) ?? 0) + 1)
    for (const e of NAV_REGISTRY.filter((x) => x.inSidebar !== false)) {
      const n = (BUILDER_CORE_NAV_PATHS.includes(e.path) ? 1 : 0) + (FOOTER_NAV_PATHS.includes(e.path) ? 1 : 0) + (placed.get(e.path) ?? 0)
      expect(n, e.path).toBe(1)
    }
    // Only the four parents the spec names hold pages.
    expect(Object.keys(NAV_CHILDREN).sort()).toEqual(['/checks', '/fixes', '/reports', '/settings'])
  })

  it('gives the operator a row for every page, the hidden Labs aside', () => {
    const kids = childPaths()
    const missing = NAV_REGISTRY.filter((e) => e.inSidebar !== false)
      .map((e) => e.path)
      .filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p) && !kids.has(p) && !FOOTER_NAV_PATHS.includes(p) && !HIDDEN_LAB_PATHS.has(p))
    expect(missing).toEqual([])
  })

  it('gives a builder every page they may open, and none they may not (gating as before)', () => {
    const kids = childPaths(USER)
    const missing = NAV_REGISTRY.filter((e) => e.inSidebar !== false && !e.operatorOnly && !e.superAdmin)
      .map((e) => e.path)
      .filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p) && !kids.has(p) && !FOOTER_NAV_PATHS.includes(p) && !HIDDEN_LAB_PATHS.has(p))
    expect(missing).toEqual([])
    // The operator cockpit (audit 2026-11-11, ADR 0052) and the super-admin directory stay out.
    for (const p of ['/queue', '/query', '/skills', '/judge', '/prompt-lab', '/ci', '/health', '/users']) expect(kids.has(p), p).toBe(false)
    expect(childPaths(EVERYONE).has('/queue')).toBe(true)
    expect(childPaths(EVERYONE).has('/users')).toBe(true)
  })

  it('guards only pages that are operator-only in the registry', () => {
    for (const p of OPERATOR_ROUTES) expect(NAV_REGISTRY.find((e) => e.path === p)?.operatorOnly, p).toBe(true)
  })

  it('lists a Lab kept in the sidebar in the Labs group only, not again under its parent', () => {
    const lab = LAB_FEATURES.find((f) => f.id === 'releases')!
    expect(childPaths().has(lab.paths[0]!)).toBe(true)
    expect(childPaths(EVERYONE, new Set([lab.id])).has(lab.paths[0]!)).toBe(false)
  })

  it('keeps no Lab for a top-level page (its row is already there)', () => {
    for (const f of LAB_FEATURES) expect(BUILDER_CORE_NAV_PATHS, f.id).not.toContain(f.paths[0])
  })

  it('names only registry pages as sub-pages, under top-level pages', () => {
    for (const [parent, children] of Object.entries(NAV_CHILDREN)) {
      expect(CORE_NAV_PATHS).toContain(parent)
      expect(TOP_LEVEL_NAV_PATHS).toContain(parent)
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

describe('Labs that stay hidden while off (housekeeping 2026-12-06)', () => {
  const hidden = LAB_FEATURES.filter((f) => f.hiddenWhenOff)

  it('hides the pages with no use in 60+ days while their Lab is off, for every viewer', () => {
    // Only pages with no use and no count that asks for a person: a hidden page can't show a sidebar badge.
    expect(hidden.map((f) => f.id).sort()).toEqual(['improvement-runs', 'voice-reports'])
    for (const viewer of [EVERYONE, USER]) {
      const kids = childPaths(viewer)
      for (const f of hidden) for (const p of f.paths) expect(kids.has(p), p).toBe(false)
    }
  })

  it('gives each hidden page a registry entry, so URL and ⌘K still open it', () => {
    for (const f of hidden) for (const p of f.paths) expect(registryPaths.has(p), p).toBe(true)
  })

  it('keeps the retired pages out of the registry and the Labs', () => {
    for (const p of ['/experiments', '/marketplace', '/feature-board']) {
      expect(registryPaths.has(p), p).toBe(false)
      expect(LAB_FEATURES.some((f) => f.paths.includes(p)), p).toBe(false)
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

  it('marks Signals, not Bugs, on the Signals view, and Bugs elsewhere on /reports', () => {
    expect(activeTopLevel('/reports', '?view=signals')).toBe(SIGNALS_NAV_PATH)
    expect(isSidebarRowCurrent('/reports', '?view=signals', SIGNALS_NAV_PATH)).toBe(true)
    expect(isSidebarRowCurrent('/reports', '?view=signals', '/reports')).toBe(false)
    expect(isSidebarRowCurrent('/reports', '?status=open', '/reports')).toBe(true)
    expect(isSidebarRowCurrent('/reports', '?status=open', SIGNALS_NAV_PATH)).toBe(false)
    expect(isSidebarRowCurrent('/reports/abc', '', '/reports')).toBe(true)
  })

  it('finds the top-level page a sub-page belongs to', () => {
    expect(activeParent('/qa-coverage', '')).toBe('/checks')
    expect(activeParent('/security', '')).toBe('/checks')
    expect(activeParent('/connect', '')).toBe('/settings')
    expect(activeParent('/team', '?view=billing')).toBe('/settings')
    expect(activeParent('/graph', '')).toBe('/reports')
    expect(activeParent('/explore', '')).toBe('/fixes')
    expect(activeParent('/checks', '')).toBe('/checks')
    expect(activeParent('/reports', '?view=signals')).toBeNull()
    expect(activeParent('/dashboard', '')).toBeNull()
    // A super-admin page looks like a 404 to everyone else, so it names no family.
    expect(activeParent('/users', '')).toBeNull()
    expect(NAV_CHILDREN['/dashboard']).toBeUndefined()
  })
})
