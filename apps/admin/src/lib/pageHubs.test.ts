import { describe, expect, it } from 'vitest'
import { APPS_HUB, FIXES_HUB, HEALTH_HUB, TEAM_HUB, fixesLegacyView, homeViewRedirect, hubRedirectTarget, hubViewLabel, legacyHubRoutes, lockedHubView, resolveHubView, visibleViews } from './pageHubs'

const viewer = (over: Partial<{ isOperator: boolean; isSuperAdmin: boolean; flags: string[] }> = {}) => ({
  isOperator: over.isOperator ?? false,
  isSuperAdmin: over.isSuperAdmin ?? false,
  has: (flag: string) => (over.flags ?? []).includes(flag),
})

describe('page hubs', () => {
  it('falls back to the first view and hides operator-only views', () => {
    expect(resolveHubView(APPS_HUB, null, viewer())).toBe('all')
    expect(resolveHubView(APPS_HUB, 'nope', viewer())).toBe('all')
    expect(resolveHubView(APPS_HUB, 'users', viewer())).toBe('users')
    expect(resolveHubView(APPS_HUB, 'growth', viewer())).toBe('all')
    expect(resolveHubView(APPS_HUB, 'growth', viewer({ isOperator: true }))).toBe('growth')
  })

  // The Activity (audit) log is on every plan (ADR 0090); the server limits it to owners and admins.
  it('shows plan-gated Team views only to teams that have the feature', () => {
    // Members is on every plan: a Free team renames itself there (inviting stays locked).
    expect(visibleViews(TEAM_HUB, viewer()).map((v) => v.id)).toEqual(['members', 'billing', 'spend', 'audit', 'storage'])
    expect(visibleViews(TEAM_HUB, viewer({ flags: ['teams', 'sso'] })).map((v) => v.id)).toEqual(['members', 'billing', 'spend', 'audit', 'sso', 'storage'])
    expect(resolveHubView(TEAM_HUB, null, viewer())).toBe('members')
    expect(lockedHubView(TEAM_HUB, 'members', viewer())).toBeNull()
    expect(visibleViews(TEAM_HUB, viewer({ isSuperAdmin: true }))).toHaveLength(TEAM_HUB.views.length)
  })

  it('redirects every retired route to its view and keeps the query', () => {
    expect(hubRedirectTarget(APPS_HUB, 'users', '?project=p1')).toBe('/portfolio?project=p1&view=users')
    expect(hubRedirectTarget(HEALTH_HUB, 'code', '')).toBe('/health?view=code')
    expect(hubRedirectTarget(TEAM_HUB, 'members', '?tab=roles')).toBe('/team?tab=roles')
    // r8 #48: Home's "See what is stuck" lost #whats-stuck on the way through /pipeline.
    expect(hubRedirectTarget(FIXES_HUB, 'pipeline', '?project=p1', '#whats-stuck')).toBe('/fixes?project=p1&view=pipeline#whats-stuck')
    expect(hubRedirectTarget(HEALTH_HUB, 'code', '', '#')).toBe('/health?view=code')
    expect(legacyHubRoutes().map((r) => r.path).sort()).toEqual(
      ['/activity', '/analytics', '/anomalies', '/audit', '/billing', '/code-health', '/compliance', '/cost', '/drift', '/growth', '/inbox', '/intelligence', '/organization/members', '/overview', '/pipeline', '/prs', '/pull-requests', '/repo', '/sso', '/storage', '/timeline', '/to-do', '/todo'].sort(),
    )
  })

  // Live walk 2026-12-01: /todo and /prs were 404s while /inbox, /pipeline and /timeline redirected.
  it('sends every old Fixes address to the view its tab names, query kept', () => {
    const to = (path: string, search = '?project=p1') => {
      const r = legacyHubRoutes().find((x) => x.path === path)!
      return hubRedirectTarget(r.hub, r.viewId, search)
    }
    expect(to('/todo')).toBe('/fixes?project=p1')
    expect(to('/inbox')).toBe('/fixes?project=p1')
    expect(to('/prs')).toBe('/fixes?project=p1&view=prs')
    expect(to('/repo', '')).toBe('/fixes?view=prs')
    expect(to('/pipeline', '')).toBe('/fixes?view=pipeline')
    expect(to('/timeline', '')).toBe('/fixes?view=timeline')
    // Each redirect lands on a tab the page shows.
    for (const r of legacyHubRoutes().filter((x) => x.hub === FIXES_HUB)) expect(FIXES_HUB.views.map((v) => v.id)).toContain(r.viewId)
  })

  // ?view=sso and ?view=compliance silently rendered Members (console
  // journeys 2026-10-27): a view the plan lacks is "locked", not swapped.
  it('names a plan-gated view the viewer lacks as locked, never an operator view', () => {
    expect(lockedHubView(TEAM_HUB, 'sso', viewer())?.id).toBe('sso')
    expect(lockedHubView(TEAM_HUB, 'compliance', viewer({ flags: ['teams'] }))?.id).toBe('compliance')
    expect(lockedHubView(TEAM_HUB, 'sso', viewer({ flags: ['sso'] }))).toBeNull()
    expect(lockedHubView(TEAM_HUB, 'sso', viewer({ isSuperAdmin: true }))).toBeNull()
    expect(lockedHubView(TEAM_HUB, 'billing', viewer())).toBeNull()
    expect(lockedHubView(TEAM_HUB, null, viewer())).toBeNull()
    expect(lockedHubView(APPS_HUB, 'growth', viewer())).toBeNull()
  })
})

// Console audit 2026-11-21: every Team view titled the browser tab just "Team".
describe('hubViewLabel', () => {
  it('names a hub view other than the first, and nothing else', () => {
    expect(hubViewLabel('/team', '?view=billing')).toBe('Billing')
    expect(hubViewLabel('/team', '?view=members')).toBeNull()
    expect(hubViewLabel('/team', '')).toBeNull()
    expect(hubViewLabel('/team', '?view=nope')).toBeNull()
    expect(hubViewLabel('/portfolio', '?view=apps&project=p1')).toBe('Overview')
    expect(hubViewLabel('/dashboard', '?view=apps')).toBeNull()
    expect(hubViewLabel('/reports', '?view=apps')).toBeNull()
  })
})

// ADR 0069: Home has no view tabs; every link to one of its old views opens that view under Apps.
describe('homeViewRedirect', () => {
  it('sends each former Home view to Apps with the query kept, and leaves Home itself alone', () => {
    expect(homeViewRedirect('?view=users')).toBe('/portfolio?view=users')
    expect(homeViewRedirect('?project=p1&view=funnels')).toBe('/portfolio?project=p1&view=funnels')
    for (const id of ['apps', 'insights', 'growth']) expect(homeViewRedirect(`?view=${id}`)).toBe(`/portfolio?view=${id}`)
    expect(homeViewRedirect('')).toBeNull()
    expect(homeViewRedirect('?view=today')).toBeNull()
    expect(homeViewRedirect('?view=nope&project=p1')).toBeNull()
    // `all` is Apps' own first view, never a Home view.
    expect(homeViewRedirect('?view=all')).toBeNull()
  })
})

// ADR 0075 batch 2: Fixes is the one merge queue; Pipeline, Pull requests and Timeline are its views.
describe('the Fixes hub', () => {
  it('opens the Queue first and keeps every old deep link working', () => {
    expect(resolveHubView(FIXES_HUB, null, viewer())).toBe('queue')
    expect(hubRedirectTarget(FIXES_HUB, 'pipeline', '?tab=workers&project=p1')).toBe('/fixes?tab=workers&project=p1&view=pipeline')
    expect(hubRedirectTarget(FIXES_HUB, 'prs', '?tab=branches&status=open')).toBe('/fixes?tab=branches&status=open&view=prs')
    expect(hubRedirectTarget(FIXES_HUB, 'timeline', '')).toBe('/fixes?view=timeline')
    expect(hubViewLabel('/fixes', '?view=prs')).toBe('Pull requests')
  })

  it('sends an attempts-list link (filters, a fix id) to All attempts, and leaves the Queue alone', () => {
    expect(fixesLegacyView('?status=failed&cause=timeout')).toBe('attempts')
    expect(fixesLegacyView('?tab=attempts&fix=0b6f6a3e-1111-2222-3333-444455556666')).toBe('attempts')
    expect(fixesLegacyView('?report=r1')).toBe('attempts')
    expect(fixesLegacyView('', '#fix-0b6f6a3e')).toBe('attempts')
    expect(fixesLegacyView('', '#merge-queue')).toBe('attempts')
    expect(fixesLegacyView('?tab=pipeline')).toBe('attempts')
    expect(fixesLegacyView('')).toBeNull()
    expect(fixesLegacyView('?project=p1')).toBeNull()
    // An explicit view wins: `/pipeline?tab=workers` lands on `?view=pipeline&tab=workers`.
    expect(fixesLegacyView('?view=pipeline&tab=workers')).toBeNull()
    expect(fixesLegacyView('?view=prs&status=open')).toBeNull()
  })
})
