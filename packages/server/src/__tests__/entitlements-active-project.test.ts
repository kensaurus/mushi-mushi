/**
 * Walk r8 #6: an owner of a Free team ("Personal workspace") and a Studio team read
 * "You're on Free." on SSO, Weekly insights and Rewards while the header and Billing
 * said Studio. resolveActiveEntitlement ignored the console's X-Mushi-Project-Id and
 * took any one project (`limit(1)`, no order), which on production was the Free
 * team's app. It now follows the app the console has open, when the caller can open it.
 */
import { describe, it, expect, vi } from 'vitest'

const FREE = { id: 'free_cloud', display_name: 'Free', feature_flags: { teams: false, intelligence_reports: false } }
const STUDIO = { id: 'pro', display_name: 'Studio', feature_flags: { teams: true, intelligence_reports: true } }

const STUDIO_ORG = '5de684b4-f64a-49e4-9973-4756ecbe5809'
const FREE_ORG = 'b93d837a-ce45-4b19-a3e2-21ea423fe44d'
const STUDIO_APP = '11111111-1111-4111-8111-111111111111'
const FREE_APP = '583290b5-712a-4fa1-9b7b-33c872a8735d'
const OTHER_APP = '99999999-9999-4999-8999-999999999999'

const OWN_APP = '77777777-7777-4777-8777-777777777777'
const OTHER_ORG = '88888888-8888-4888-8888-888888888888'

const PROJECTS = [
  // The Free team's app is what an unordered `limit(1)` returned on production.
  { id: FREE_APP, organization_id: FREE_ORG, owner_id: 'user-1', created_at: '2026-05-18' },
  { id: STUDIO_APP, organization_id: STUDIO_ORG, owner_id: 'user-1', created_at: '2026-04-28' },
  // Someone else's team: a header naming it must be ignored.
  { id: OTHER_APP, organization_id: OTHER_ORG, owner_id: 'user-2', created_at: '2026-01-01' },
  // No team, owned by the caller (legacy ownership).
  { id: OWN_APP, organization_id: null as unknown as string, owner_id: 'user-1', created_at: '2026-06-01' },
]

function projectsQuery() {
  let rows = [...PROJECTS]
  const q = {
    select: () => q,
    in: (_col: string, ids: string[]) => {
      rows = rows.filter((r) => ids.includes(r.organization_id))
      return q
    },
    eq: (col: string, v: string) => {
      rows = rows.filter((r) => (r as Record<string, unknown>)[col] === v)
      return q
    },
    order: (_col: string, opts: { ascending: boolean }) => {
      rows.sort((a, b) => (opts.ascending ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)))
      return q
    },
    limit: (n: number) => {
      rows = rows.slice(0, n)
      return q
    },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    single: async () => ({ data: rows[0] ?? null, error: rows[0] ? null : { message: 'none' } }),
  }
  return q
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === 'organization_members') {
        return {
          select: () => ({
            eq: async () => ({ data: [{ organization_id: FREE_ORG }, { organization_id: STUDIO_ORG }], error: null }),
          }),
        }
      }
      return projectsQuery()
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({
  listPlans: async () => [FREE, STUDIO],
  getPlan: async () => FREE,
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', () => ({
  resolveOrgPlan: async (_db: unknown, orgId: string) => (orgId === STUDIO_ORG ? STUDIO : FREE),
  resolveProjectBilling: async () => ({ plan: FREE }),
}))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({
  projectOrgRow: async (_db: unknown, id: string) => ({
    data: { organization_id: PROJECTS.find((p) => p.id === id)?.organization_id ?? null },
  }),
}))

const { resolveActiveEntitlement } = await import('../../supabase/functions/_shared/entitlements.ts')

function ctx(headers: Record<string, string> = {}) {
  const store = new Map<string, unknown>([['userId', 'user-1']])
  return {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
    req: { header: (name: string) => headers[name.toLowerCase()] },
  } as unknown as Parameters<typeof resolveActiveEntitlement>[0]
}

describe('resolveActiveEntitlement follows the app the console has open', () => {
  it('reads the Studio plan when the console has the Studio team app open', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': STUDIO_APP }))
    expect(e?.projectId).toBe(STUDIO_APP)
    expect(e?.plan.display_name).toBe('Studio')
    expect(e?.hasFeature('intelligence_reports' as never)).toBe(true)
  })

  it('reads the Free plan when the Free team app is open', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': FREE_APP }))
    expect(e?.plan.display_name).toBe('Free')
  })

  it('ignores a header naming an app the caller cannot open', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': OTHER_APP, 'x-mushi-org-id': STUDIO_ORG }))
    expect(e?.projectId).toBe(STUDIO_APP)
  })

  it('trusts a header for an app the caller owns outside any team', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': OWN_APP }))
    expect(e?.projectId).toBe(OWN_APP)
  })

  it('ignores a team header the caller is not on, and picks the oldest app in a fixed order', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-org-id': '00000000-0000-4000-8000-000000000000' }))
    expect(e?.projectId).toBe(STUDIO_APP)
  })

  it('ignores a malformed header', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': 'not-a-uuid' }))
    expect(e?.projectId).toBe(STUDIO_APP)
  })
})
