/**
 * FILE: packages/server/src/__tests__/selected-team-entitlement.test.ts
 * PURPOSE: The entitlements read names the team on screen, not the team
 *          that was created first.
 */
import { describe, expect, it, vi } from 'vitest'

const ORG_FREE = '11111111-1111-4111-8111-111111111111'
const ORG_STUDIO = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'

const PLANS: Record<string, { id: string; display_name: string; feature_flags: Record<string, boolean> }> = {
  [ORG_FREE]: { id: 'free_cloud', display_name: 'Free', feature_flags: { teams: false, sso: false } },
  [ORG_STUDIO]: { id: 'pro', display_name: 'Studio', feature_flags: { teams: true, sso: false } },
}

const state = vi.hoisted(() => ({
  db: { from: (_table: string) => ({}) } as { from: (table: string) => unknown },
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({
  getPlan: async (id: string) => PLANS[id] ?? PLANS[ORG_FREE],
  listPlans: async () => Object.values(PLANS),
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', () => ({
  resolveOrgPlan: async (_db: unknown, orgId: string) => PLANS[orgId] ?? PLANS[ORG_FREE],
  resolveProjectBilling: async () => ({ plan: PLANS[ORG_FREE] }),
}))

import { resolveActiveEntitlement } from '../../supabase/functions/_shared/entitlements.ts'
import { entitlementForSelectedTeam } from '../../supabase/functions/_shared/selected-team-plan.ts'

function fakeDb(tables: Record<string, Array<Record<string, unknown>>>) {
  return {
    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = []
      let cap: number | null = null
      const rows = () => {
        let hit = (tables[table] ?? []).filter((row) => filters.every((fn) => fn(row)))
        if (cap != null) hit = hit.slice(0, cap)
        return hit
      }
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters.push((row) => row[col] === val)
          return chain
        },
        in: (col: string, val: unknown[]) => {
          filters.push((row) => val.includes(row[col]))
          return chain
        },
        order: () => chain,
        limit: (n: number) => {
          cap = n
          return chain
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        single: async () => {
          const hit = rows()
          return hit[0] ? { data: hit[0], error: null } : { data: null, error: { message: '0 rows' } }
        },
        then: (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null }),
      }
      return chain
    },
  }
}

function ctx(orgHeader: string | null, authMethod = 'jwt') {
  const store = new Map<string, unknown>([['userId', USER], ['authMethod', authMethod]])
  return {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
    req: {
      header: (name: string) => (name.toLowerCase() === 'x-mushi-org-id' ? orgHeader ?? undefined : undefined),
    },
  }
}

const TWO_TEAMS = {
  organization_members: [
    { organization_id: ORG_FREE, user_id: USER },
    { organization_id: ORG_STUDIO, user_id: USER },
  ],
  projects: [
    { id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER },
    { id: '55555555-5555-4555-8555-555555555555', organization_id: ORG_STUDIO, owner_id: USER },
  ],
}

describe('selected team entitlement', () => {
  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('names Studio when a Free team is listed before the selected Studio team', async () => {
    state.db = fakeDb(TWO_TEAMS)
    const entitled = await entitlementForSelectedTeam(ctx(ORG_STUDIO), state.db as never)
    expect(entitled?.organizationId).toBe(ORG_STUDIO)
    expect(entitled?.plan.display_name).toBe('Studio')
    expect(entitled?.plan.id).toBe('pro')
  })

  it('keeps a project feature check on the first team when the header names another', async () => {
    state.db = fakeDb(TWO_TEAMS)
    const project = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never)
    expect(project?.organizationId).toBe(ORG_FREE)
    expect(project?.plan.display_name).toBe('Free')
  })
})
