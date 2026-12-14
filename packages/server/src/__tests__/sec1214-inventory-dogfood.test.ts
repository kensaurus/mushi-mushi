/**
 * inventory_v2 (a paid feature) opens for the operator by the super_admin role in
 * app_metadata, never by the session's email (security pass 2026-12-14). Before,
 * an email claim of 'kensaurus@gmail.com' was enough on a Free plan.
 */
import { describe, expect, it, vi } from 'vitest'

const OPERATOR = '00000000-0000-4000-8000-00000000000a'
const OTHER = '00000000-0000-4000-8000-00000000000b'
const FREE = { id: 'free_cloud', display_name: 'Free Cloud', feature_flags: { inventory_v2: false } }

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: { user: { id, app_metadata: id === OPERATOR ? { role: 'super_admin' } : {} } },
          error: null,
        }),
      },
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
  noop.child = () => noop
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({
  loadPlans: async () => new Map([[FREE.id, FREE]]),
  listPlans: async () => [FREE],
  getPlan: async () => FREE,
  resolvePlanFromSubscription: async () => FREE,
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', () => ({
  resolveOrgPlan: async () => FREE,
  resolveProjectBilling: async () => ({ plan: FREE }),
}))

const { requireFeature } = await import('../../supabase/functions/_shared/entitlements.ts')

async function call(userId: string, userEmail: string) {
  const store = new Map<string, unknown>([
    ['userId', userId],
    ['userEmail', userEmail],
    ['projectId', 'proj-1'],
    ['organizationId', 'org-1'],
  ])
  let status = 200
  let nextCalled = false
  const c = {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
    req: { path: '/v1/admin/inventory/proj-1/gates/run', method: 'POST', param: () => undefined, query: () => undefined, header: () => undefined },
    json: (_b: unknown, s = 200) => ((status = s), { status: s }),
  }
  await requireFeature('inventory_v2')(c as never, async () => { nextCalled = true })
  return { status, nextCalled }
}

describe('inventory_v2 operator dogfood', () => {
  it('the owner email on a Free plan without the role is refused', async () => {
    expect(await call(OTHER, 'kensaurus@gmail.com')).toEqual({ status: 402, nextCalled: false })
  })

  it('the super_admin role opens it, whatever the email', async () => {
    expect(await call(OPERATOR, 'someone@example.com')).toEqual({ status: 200, nextCalled: true })
  })
})
