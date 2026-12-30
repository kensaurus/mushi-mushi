/**
 * FILE: apps/admin/src/lib/navRegistry.test.ts
 * PURPOSE: B16–B18 — the sidebar speaks plain words, the default sidebars are
 *          small and task-shaped, no page name appears twice, and the command
 *          palette finds a page by its current OR former name.
 */

import { describe, expect, it } from 'vitest'
import { NAV_GROUPS, NAV_REGISTRY, buildStaticRoutes, navParentOf, routeSection } from './navRegistry'
import { buildOperatorNav } from './buildNav'
import { APPS_HUB } from './pageHubs'
import { STATIC_ROUTES, rankSearch, visibleTo } from './searchIndex'
import { sidebarOperatorGroups } from './sidebarTree'

const sidebar = NAV_REGISTRY.filter((e) => e.inSidebar !== false)

describe('navigation names', () => {
  it('uses no internal jargon as a sidebar label', () => {
    const jargon = ['Judge', 'Drift', 'Recipe', 'Anti-Gaming', 'Iterate', 'Intelligence', 'Anomalies', 'Prompt Lab']
    for (const e of sidebar) expect(jargon).not.toContain(e.label)
  })

  it('never shows the same name for two pages (sidebar or palette)', () => {
    const labels = NAV_REGISTRY.map((e) => e.label)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('keeps every former name findable as a search alias', () => {
    const formerNames: Record<string, string> = {
      '/judge': 'judge',
      // Plan 021: these pages are hub views now; their palette entries keep the former names.
      '/health?view=schema': 'drift',
      '/recipe': 'recipe',
      '/anti-gaming': 'anti-gaming',
      '/iterate': 'iterate',
      '/portfolio?view=insights': 'intelligence',
      '/health?view=spikes': 'anomalies',
      '/prompt-lab': 'prompt lab',
      // ADR 0075 batch 2: To-do retired into the Fixes queue; Pipeline, Pull requests and Timeline are Fixes views.
      '/fixes': 'action inbox',
      '/fixes?view=pipeline': 'pipeline',
      '/fixes?view=prs': 'pull requests',
      '/fixes?view=timeline': 'timeline',
      '/queue': 'failed events',
      '/reports': 'reports',
      '/portfolio': 'portfolio',
      '/portfolio?view=apps': 'overview',
    }
    for (const [path, alias] of Object.entries(formerNames)) {
      const entry = NAV_REGISTRY.find((e) => e.path === path)
      expect(entry?.paletteKeywords, path).toContain(alias)
    }
  })
})

describe('palette ranking', () => {
  const top = (q: string) => rankSearch(q, STATIC_ROUTES)[0]?.item.path

  it('finds the first-time user test by the words people use for it (it was a tab called "Fresh eyes")', () => {
    for (const q of ['fresh eyes', 'first-time user', 'first time user', 'onboarding test', 'new user test', 'first-time user test']) {
      expect(top(q), q).toBe('/first-user-test')
    }
  })

  it('finds Settings for "api key" (it used to return Voice/Repo/Portfolio/Recipe)', () => {
    expect(top('api key')).toBe('/settings')
    expect(top('anthropic')).toBe('/settings')
  })

  it('finds a page by its former name', () => {
    expect(top('judge')).toBe('/judge')
    expect(top('drift')).toBe('/health?view=schema')
    expect(top('iterate')).toBe('/iterate')
    expect(top('action inbox')).toBe('/fixes')
    expect(top('to-do')).toBe('/fixes')
    expect(top('prompt lab')).toBe('/prompt-lab')
    for (const was of ['bug clusters', 'clusters', 'knowledge graph']) expect(top(was), was).toBe('/graph')
  })

  it('finds a page by the everyday word for the job (walk of 2026-12-27: "pause" found nothing, "price" found bugs)', () => {
    for (const q of ['pause', 'stop fixes', 'autofix', 'dark mode']) expect(top(q), q).toBe('/settings')
    for (const q of ['price', 'cancel plan', 'spend limit', 'receipt']) expect(top(q), q).toBe('/team?view=billing')
    expect(top('ai cost')).toBe('/team?view=spend')
  })

  it('ranks an exact label above partial matches', () => {
    expect(top('bugs')).toBe('/reports')
    expect(top('billing')).toBe('/team?view=billing')
  })

  it('returns nothing for text that is not a page (reports search takes over)', () => {
    expect(rankSearch('checkout crash', STATIC_ROUTES)).toEqual([])
  })
})

describe('every page has a group (QA #63, ADR 0148)', () => {
  // The sidebar renders pages by group only, so an entry without one (Activity and Users & funnels
  // once, under the old Check sub-groups) silently vanished.
  it('names a known group on every registry entry', () => {
    const known = new Set(NAV_GROUPS.map((g) => g.id))
    for (const e of [...sidebar, ...NAV_REGISTRY]) expect(known.has(e.navGroup), e.path).toBe(true)
  })
})

describe('palette role gating (QA #72)', () => {
  const paths = (viewer: Parameters<typeof visibleTo>[0]) =>
    visibleTo(viewer, STATIC_ROUTES).map((r) => r.path)

  it('leaves operator and super-admin pages out for a normal user', () => {
    const visible = paths({ isSuperAdmin: false, isOperator: false })
    expect(visible).not.toContain('/portfolio?view=growth')
    expect(visible).not.toContain('/users')
    expect(visible).toContain('/settings')
  })

  it('keeps each page for the role that can open it', () => {
    expect(paths({ isSuperAdmin: false, isOperator: true })).toContain('/portfolio?view=growth')
    expect(paths({ isSuperAdmin: true, isOperator: false })).toContain('/users')
  })

  it("leaves the pages of Mushi Mushi Cloud's own services out of a self-hosted console", () => {
    const operator = { isSuperAdmin: true, isOperator: true }
    const inSidebar = (isSelfHosted: boolean) => sidebarOperatorGroups({ ...operator, isSelfHosted }, {}).flatMap((g) => g.entries.map((e) => e.path))
    for (const path of ['/providers', '/revenue']) {
      expect(paths(operator)).toContain(path)
      expect(inSidebar(false)).toContain(path)
      expect(paths({ ...operator, isSelfHosted: true })).not.toContain(path)
      expect(inSidebar(true)).not.toContain(path)
    }
    expect(paths({ ...operator, isSelfHosted: true })).toContain('/health')
    expect(inSidebar(true)).toContain('/health')
  })
})

describe('the vibe-coding cycle (ADR 0027)', () => {
  const sections = buildOperatorNav()

  it('orders the Advanced sections along the cycle', () => {
    expect(sections.map((s) => s.title)).toEqual([
      'Set up & connect',
      'Find & sort bugs',
      'Fix',
      'Verify',
      'Ship & watch',
      'Account',
    ])
    expect(sections.map((s) => s.step ?? null)).toEqual([1, 2, 3, 4, 5, null])
  })

  it('puts each step’s first page where the cycle starts it', () => {
    const first = (title: string) => sections.find((s) => s.title === title)?.items[0]?.path
    expect(first('Set up & connect')).toBe('/onboarding')
    expect(first('Find & sort bugs')).toBe('/dashboard')
    expect(first('Fix')).toBe('/fixes')
    expect(first('Verify')).toBe('/qa-coverage')
    expect(first('Ship & watch')).toBe('/portfolio')
  })


  // ADR 0148: ⌘K groups follow the sidebar's parents, not the cycle sections.
  it('gives each page the ⌘K heading of the sidebar parent it sits under', () => {
    for (const r of buildStaticRoutes()) {
      const entry = NAV_REGISTRY.find((e) => e.id === r.id)!
      expect(r.group, r.path).toBe(navParentOf(entry))
    }
  })

  it('uses "All apps" for one page only (its every-app view is Overview)', () => {
    expect(NAV_REGISTRY.filter((e) => e.label === 'All apps' || e.label === 'Apps').map((e) => e.path)).toEqual(['/portfolio'])
    expect(NAV_REGISTRY.find((e) => e.path === '/portfolio')?.label).toBe('All apps')
    // The hub's first view is the /portfolio page itself; no other view takes the name.
    expect(APPS_HUB.views.slice(1).map((v) => v.label)).not.toContain('All apps')
  })
})

describe('routeSection (breadcrumb)', () => {
  it('names the step or the place a page sits in (ADR 0166)', () => {
    expect(routeSection('/graph')).toEqual({ title: 'Catch', path: '/reports' })
    expect(routeSection('/reports/abc')).toEqual({ title: 'Catch', path: '/reports' })
    expect(routeSection('/integrations/config')).toEqual({ title: 'Settings', path: '/settings' })
    expect(routeSection('/portfolio')).toEqual({ title: 'Home', path: '/dashboard' })
    // Operator is not a page: an operator page names no parent.
    expect(routeSection('/judge')).toBeNull()
  })
  it('returns null outside the sidebar', () => {
    expect(routeSection('/login')).toBeNull()
  })
})
