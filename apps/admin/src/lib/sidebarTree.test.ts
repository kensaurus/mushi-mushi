import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LAB_FEATURES } from './labs'
import { BUILDER_CORE_NAV_PATHS, CORE_NAV_PATHS, NAV_REGISTRY, OPERATOR_ROUTES } from './navRegistry'
import { NAV_CHILDREN, activeParent, isNavPathActive, morePagePaths, morePages } from './sidebarTree'

const EVERYONE = { isOperator: true, isSuperAdmin: true }
const USER = { isOperator: false, isSuperAdmin: false }
const NONE: ReadonlySet<string> = new Set()
// Help & support is a sidebar footer link (Layout), so More pages leaves it out.
const FOOTER_NAV_PATHS = ['/feedback']

const registryPaths = new Set(NAV_REGISTRY.map((e) => e.path))
// Pages whose Lab hides them while it is off (housekeeping 2026-12-06): their place is Settings › Labs.
const HIDDEN_LAB_PATHS = new Set(LAB_FEATURES.filter((f) => f.hiddenWhenOff).flatMap((f) => f.paths))
// More pages may only shrink. Lower it when a page merges away; never raise it without an ADR.
const MORE_PAGES_CEILING = 36
const morePaths = (viewer = EVERYONE, pinned = NONE) =>
  new Set(morePagePaths(morePages(viewer, pinned)))

describe('every page has a place in the sidebar', () => {
  it('gives each sidebar page a row: core, under More pages (sub-pages included) or in the footer', () => {
    // Having a parent is not a place: with Checks and Apps unpinned (ADR 0069)
    // their 14 sub-pages had no row anywhere (owner, 2026-11-28).
    const more = morePaths()
    const missing = NAV_REGISTRY.filter((e) => e.inSidebar !== false)
      .map((e) => e.path)
      .filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p) && !more.has(p) && !FOOTER_NAV_PATHS.includes(p) && !HIDDEN_LAB_PATHS.has(p))
    expect(missing).toEqual([])
  })

  it('lists the checks and Manage apps under their page while that page is under More pages', () => {
    const groups = morePages(EVERYONE, NONE)
    const verify = groups.find((g) => g.sectionId === 'check')!
    const checkKids = verify.children['/checks']!.flatMap((g) => g.entries.map((e) => e.path))
    for (const p of ['/ci', '/qa-coverage', '/first-user-test', '/health', '/lessons']) expect(checkKids, p).toContain(p)
    expect(verify.children['/checks']!.map((g) => g.title)).toEqual(['Your app', 'Builds & tests (CI)', 'Mushi Mushi itself'])
    // A sub-page is listed once, under its page, not again as a top row.
    expect(verify.entries.map((e) => e.path)).not.toContain('/ci')
    const ship = groups.find((g) => g.sectionId === 'act')!
    expect(ship.children['/portfolio']!.flatMap((g) => g.entries.map((e) => e.path))).toEqual(['/projects'])
  })

  it('moves the sub-pages back under their page once it is kept in the sidebar', () => {
    const checksLab = LAB_FEATURES.find((f) => f.paths[0] === '/checks')!
    const more = morePaths(EVERYONE, new Set([checksLab.id]))
    expect(more.has('/qa-coverage')).toBe(false)
    expect(more.has('/checks')).toBe(false)
  })

  it('lists a pinned sub-page in Labs only, not again under its page', () => {
    const ciLab = LAB_FEATURES.find((f) => f.paths[0] === '/ci')!
    expect(morePaths(EVERYONE, new Set([ciLab.id])).has('/ci')).toBe(false)
  })

  it('leaves operator sub-pages out for a builder', () => {
    const more = morePaths(USER)
    expect(more.has('/qa-coverage')).toBe(true)
    for (const p of ['/ci', '/health', '/judge']) expect(more.has(p), p).toBe(false)
  })

  it('makes the sidebar the fix loop for every account (ADR 0069)', () => {
    // Screens joined 2026-11-30 (ADR 0069 amended); Sign-offs and Promises after Home (owner's North
    // Star UI spec, 2026-12-14, §3.2, §3.4).
    expect(BUILDER_CORE_NAV_PATHS).toEqual(['/dashboard', '/sign-offs', '/promises', '/reports', '/screens', '/fixes', '/security', '/connect', '/settings'])
  })

  it('keeps every top-level page that left the sidebar as a Lab, so it can be pinned again', () => {
    const leftSidebar = CORE_NAV_PATHS.filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p))
    // Pipeline left this list for good: it is a view of Fixes (ADR 0075 batch 2).
    expect([...leftSidebar].sort()).toEqual([...['/portfolio', '/integrations/config', '/checks', '/team', '/journeys']].sort())
    for (const p of leftSidebar) expect(LAB_FEATURES.some((f) => f.paths[0] === p), p).toBe(true)
  })

  it('names only registry pages as sub-pages, under top-level pages', () => {
    for (const [parent, children] of Object.entries(NAV_CHILDREN)) {
      expect(CORE_NAV_PATHS).toContain(parent)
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

describe('More pages', () => {
  it('holds the pages that used to be reachable only by search', () => {
    const more = morePaths()
    for (const p of ['/credits', '/onboarding', '/users']) expect(more.has(p), p).toBe(true)
  })

  it('leaves operator and super-admin pages out for a normal user', () => {
    expect(morePaths(USER).has('/users')).toBe(false)
    // The operator cockpit (audit 2026-11-11, ADR 0052).
    for (const p of ['/queue', '/query', '/skills', '/judge', '/prompt-lab', '/ci', '/health']) expect(morePaths(USER).has(p), p).toBe(false)
    expect(morePaths(EVERYONE).has('/queue')).toBe(true)
  })

  it('gives a builder every page they may open: short core, the rest under More pages', () => {
    const more = morePaths(USER)
    const missing = NAV_REGISTRY.filter((e) => e.inSidebar !== false && !e.operatorOnly && !e.superAdmin)
      .map((e) => e.path)
      .filter((p) => !BUILDER_CORE_NAV_PATHS.includes(p) && !more.has(p) && !FOOTER_NAV_PATHS.includes(p) && !HIDDEN_LAB_PATHS.has(p))
    expect(missing).toEqual([])
    // The top-level pages that left the sidebar are under More pages until their Lab is on (ADR 0069).
    for (const p of ['/team', '/checks', '/portfolio', '/integrations/config', '/journeys']) expect(more.has(p), p).toBe(true)
    // ADR 0075 batch 2: Pipeline, Pull requests, To-do and Timeline are views of Fixes, not pages.
    for (const p of ['/pipeline', '/repo', '/inbox', '/timeline']) expect(more.has(p), p).toBe(false)
    expect(BUILDER_CORE_NAV_PATHS).not.toContain('/journeys')
  })

  it('guards only pages that are operator-only in the registry', () => {
    for (const p of OPERATOR_ROUTES) expect(NAV_REGISTRY.find((e) => e.path === p)?.operatorOnly, p).toBe(true)
  })

  it('gives an operator the same More pages for those five until a Lab pins them (ADR 0069)', () => {
    const six = ['/portfolio', '/integrations/config', '/checks', '/team', '/journeys']
    for (const p of six) expect(morePaths(EVERYONE).has(p), p).toBe(true)
    const pinned = new Set(LAB_FEATURES.filter((f) => six.includes(f.paths[0]!)).map((f) => f.id))
    for (const p of six) expect(morePaths(EVERYONE, pinned).has(p), p).toBe(false)
  })

  it('drops a Lab once it is kept in the sidebar', () => {
    const lab = LAB_FEATURES.find((f) => f.id === 'releases')!
    expect(morePaths().has(lab.paths[0]!)).toBe(true)
    expect(morePaths(EVERYONE, new Set([lab.id])).has(lab.paths[0]!)).toBe(false)
  })
})

describe('Labs that stay hidden while off (housekeeping 2026-12-06)', () => {
  const hidden = LAB_FEATURES.filter((f) => f.hiddenWhenOff)

  it('hides the pages with no use in 60+ days while their Lab is off, for every viewer', () => {
    // Only pages with no use and no count that asks for a person: a hidden page can't show a sidebar badge.
    expect(hidden.map((f) => f.id).sort()).toEqual(['improvement-runs', 'voice-reports'])
    for (const viewer of [EVERYONE, USER]) {
      const more = morePaths(viewer)
      for (const f of hidden) for (const p of f.paths) expect(more.has(p), p).toBe(false)
    }
  })

  it('gives each hidden page a registry entry, so URL and ⌘K still open it', () => {
    for (const f of hidden) for (const p of f.paths) expect(registryPaths.has(p), p).toBe(true)
  })

  it('a pinned hidden Lab shows in the Labs group, not under More pages', () => {
    const voice = LAB_FEATURES.find((f) => f.id === 'voice-reports')!
    expect(morePaths(EVERYONE, new Set([voice.id])).has('/voice')).toBe(false)
    expect(morePaths(EVERYONE).has('/voice')).toBe(false)
  })

  it('keeps the retired pages out of the registry and the Labs', () => {
    for (const p of ['/experiments', '/marketplace', '/feature-board']) {
      expect(registryPaths.has(p), p).toBe(false)
      expect(LAB_FEATURES.some((f) => f.paths.includes(p)), p).toBe(false)
    }
  })

  it('More pages only shrinks', () => {
    const n = morePagePaths(morePages(EVERYONE, NONE)).length
    expect(n, `More pages has ${n} rows`).toBeLessThanOrEqual(MORE_PAGES_CEILING)
  })
})

describe('which page is open', () => {
  it('matches a view only on that view', () => {
    expect(isNavPathActive('/dashboard', '?view=apps', '/dashboard?view=apps')).toBe(true)
    expect(isNavPathActive('/dashboard', '', '/dashboard?view=apps')).toBe(false)
    expect(isNavPathActive('/reports/abc', '', '/reports')).toBe(true)
    expect(isNavPathActive('/reportsx', '', '/reports')).toBe(false)
  })

  it('finds the core page a sub-page belongs to', () => {
    expect(activeParent('/qa-coverage', '')).toBe('/checks')
    // Home and Team switch views with their own tabs, so the sidebar adds no list.
    expect(activeParent('/team', '?view=billing')).toBeNull()
    expect(NAV_CHILDREN['/dashboard']).toBeUndefined()
    expect(activeParent('/projects', '')).toBe('/portfolio')
    expect(activeParent('/pipeline', '')).toBeNull()
  })
})
