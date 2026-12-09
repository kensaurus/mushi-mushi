/**
 * FILE: packages/server/src/__tests__/active-entitlement-team.test.ts
 * PURPOSE: The console's plan labels must name the team on screen.
 *
 * A person in a Free team and a Studio team saw "Plan: Studio" on Team
 * (that team's billing read) and "You're on Free" on the upgrade line
 * (entitlements, which took the first team). mushi-report:
 * 9db915d0-769f-4c33-9751-728515022d02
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

import { requireFeature, resolveActiveEntitlement } from '../../supabase/functions/_shared/entitlements.ts'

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

function ctx(orgHeader: string | null) {
  const store = new Map<string, unknown>([['userId', USER], ['authMethod', 'jwt']])
  let lastResponse: { status: number; body: unknown } | null = null
  return {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
    req: {
      path: '/v1/admin/entitlements',
      method: 'GET',
      header: (name: string) => (name.toLowerCase() === 'x-mushi-org-id' ? orgHeader ?? undefined : undefined),
    },
    json: (body: unknown, status?: number) => {
      lastResponse = { status: status ?? 200, body }
      return lastResponse
    },
    response: () => lastResponse,
  }
}

describe('entitlements follow the team on screen', () => {
  // mushi-report: 9db915d0-769f-4c33-9751-728515022d02
  it('names the Studio team the header is showing, not the Free team that was created first', async () => {
    state.db = fakeDb({
      organization_members: [
        { organization_id: ORG_FREE, user_id: USER },
        { organization_id: ORG_STUDIO, user_id: USER },
      ],
      projects: [
        { id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER },
        { id: '55555555-5555-4555-8555-555555555555', organization_id: ORG_STUDIO, owner_id: USER },
      ],
    })
    const entitled = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never, { scope: 'selected' })
    expect(entitled?.organizationId).toBe(ORG_STUDIO)
    expect(entitled?.plan.display_name).toBe('Studio')
    expect(entitled?.plan.id).toBe('pro')
    expect(entitled?.hasFeature('teams')).toBe(true)
  })

  it('an account key does not switch plans from the team header', async () => {
    state.db = fakeDb({
      organization_members: [
        { organization_id: ORG_FREE, user_id: USER },
        { organization_id: ORG_STUDIO, user_id: USER },
      ],
      projects: [
        { id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER },
        { id: '55555555-5555-4555-8555-555555555555', organization_id: ORG_STUDIO, owner_id: USER },
      ],
    })
    const base = ctx(ORG_STUDIO)
    base.set('authMethod', 'apiKey')
    base.set('projectId', null)
    const entitled = await resolveActiveEntitlement(base as never, { scope: 'selected' })
    expect(entitled?.plan.display_name).toBe('Free')
  })

  it('without a team header, still uses the first team', async () => {
    state.db = fakeDb({
      organization_members: [{ organization_id: ORG_FREE, user_id: USER }],
      projects: [{ id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER }],
    })
    const entitled = await resolveActiveEntitlement(ctx(null) as never, { scope: 'selected' })
    expect(entitled?.plan.display_name).toBe('Free')
  })

  it('resolves a member team that has no project, and leaves the project empty', async () => {
    state.db = fakeDb({
      organization_members: [
        { organization_id: ORG_FREE, user_id: USER },
        { organization_id: ORG_STUDIO, user_id: USER },
      ],
      projects: [{ id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER }],
    })
    const entitled = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never, { scope: 'selected' })
    expect(entitled?.organizationId).toBe(ORG_STUDIO)
    expect(entitled?.projectId).toBeNull()
    expect(entitled?.plan.display_name).toBe('Studio')
    expect(entitled?.hasFeature('teams')).toBe(true)
  })

  it('a feature check keeps the project that exists when the selected team has no app', async () => {
    const projectId = '44444444-4444-4444-8444-444444444444'
    state.db = fakeDb({
      organization_members: [
        { organization_id: ORG_FREE, user_id: USER },
        { organization_id: ORG_STUDIO, user_id: USER },
      ],
      projects: [{ id: projectId, organization_id: ORG_FREE, owner_id: USER }],
    })
    const selected = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never, { scope: 'selected' })
    expect(selected?.organizationId).toBe(ORG_STUDIO)
    expect(selected?.projectId).toBeNull()
    expect(selected?.plan.display_name).toBe('Studio')

    const project = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never)
    expect(project?.organizationId).toBe(ORG_FREE)
    expect(project?.projectId).toBe(projectId)
    expect(project?.plan.display_name).toBe('Free')

    const gate = ctx(ORG_STUDIO)
    let nextCalled = false
    await requireFeature('teams')(gate as never, async () => {
      nextCalled = true
    })
    expect(nextCalled).toBe(false)
    expect(gate.response()?.status).toBe(402)
    expect((gate.response()?.body as { error: { code: string; current_plan: string } }).error).toMatchObject({
      code: 'feature_not_in_plan',
      current_plan: 'free_cloud',
    })
  })

  it('selecting another member team does not change the project feature check', async () => {
    state.db = fakeDb({
      organization_members: [
        { organization_id: ORG_FREE, user_id: USER },
        { organization_id: ORG_STUDIO, user_id: USER },
      ],
      projects: [
        { id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER },
        { id: '55555555-5555-4555-8555-555555555555', organization_id: ORG_STUDIO, owner_id: USER },
      ],
    })
    const project = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never)
    expect(project?.organizationId).toBe(ORG_FREE)
    expect(project?.plan.display_name).toBe('Free')
    const selected = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never, { scope: 'selected' })
    expect(selected?.organizationId).toBe(ORG_STUDIO)
    expect(selected?.plan.display_name).toBe('Studio')
  })

  it('does not resolve a team the caller is not a member of', async () => {
    state.db = fakeDb({
      organization_members: [{ organization_id: ORG_FREE, user_id: USER }],
      projects: [{ id: '44444444-4444-4444-8444-444444444444', organization_id: ORG_FREE, owner_id: USER }],
    })
    const entitled = await resolveActiveEntitlement(ctx(ORG_STUDIO) as never, { scope: 'selected' })
    expect(entitled?.organizationId).toBe(ORG_FREE)
    expect(entitled?.plan.display_name).toBe('Free')
  })
})
