/**
 * FILE: packages/server/src/__tests__/billing-catalog-active.test.ts
 * PURPOSE: The console's plan picker offered the retired Starter ($19) and Hobby plans
 *          (2026-12-18): GET /v1/admin/billing sent every pricing_plans row. The catalog now
 *          holds only plans on sale, on both of its shapes (full and ?view=plan), while a
 *          team's own plan still resolves through getPlan.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-0000000000c1'
const OWNER = 'c0000000-0000-4000-8000-0000000000c2'
const APP = 'b0000000-0000-4000-8000-0000000000c3'

let db: FakeDb

const plan = (id: string, position: number, active: boolean, price: number) => ({
  id,
  display_name: id,
  position,
  active,
  is_self_serve: id !== 'enterprise',
  monthly_price_usd: price,
  base_price_lookup_key: null,
  overage_price_lookup_key: null,
  included_reports_per_month: null,
  overage_unit_amount_decimal: null,
  included_diagnoses_per_month: 300,
  overage_unit_amount_decimal_diagnoses: null,
  monthly_spend_cap_usd: null,
  max_projects: 3,
  seat_limit: 1,
  retention_days: 30,
  feature_flags: {},
})
const CATALOG = [
  plan('hobby', 1, false, 0),
  plan('starter', 2, false, 19),
  plan('free_cloud', 10, true, 0),
  plan('indie', 11, true, 29),
  plan('pro', 12, true, 79),
  plan('enterprise', 13, true, 499),
]

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async () => {
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
    c.set('userId', OWNER)
    c.set('authMethod', 'jwt')
    await runForRequestMethod(c.req.method, next)
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, timingSafeEqual: (a: string, b: string) => a === b, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/plans.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    listPlans: async () => CATALOG,
    getPlan: async (id: string | null | undefined) => CATALOG.find((p) => p.id === id) ?? CATALOG[2],
  }
})
vi.mock('../../supabase/functions/_shared/plan-annual-prices.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, annualPricesByPlan: async () => ({ indie: 290, pro: 790 }) }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerBillingRoutes } = await import('../../supabase/functions/api/routes/billing.ts')
  app = new Hono()
  registerBillingRoutes(app as never)
})

function seed(withApp: boolean) {
  const team = { id: ORG, slug: 'acme', name: 'Acme', plan_id: 'free_cloud', billing_mode: 'stripe', is_personal: false, created_at: '2026-01-01' }
  db = makeFakeDb(
    {
      organizations: [team],
      organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01', organizations: team }],
      projects: withApp ? [{ id: APP, name: 'acme-shop', owner_id: OWNER, organization_id: ORG, created_at: '2026-02-01' }] : [],
      project_members: [],
      billing_subscriptions: [],
      billing_customers: [],
      project_settings: [],
      usage_events: [],
      byok_keys: [],
    },
    { autoId: true },
  )
}

async function catalog(path: string): Promise<string[]> {
  const res = await app.request(path, { headers: { 'X-Mushi-Project-Id': APP, 'X-Mushi-Org-Id': ORG } })
  const json = (await res.json()) as { ok: boolean; data?: { plans?: Array<{ id: string }> } }
  expect(res.status, JSON.stringify(json)).toBe(200)
  return (json.data?.plans ?? []).map((p) => p.id)
}

describe('the billing plan catalog', () => {
  beforeEach(() => seed(true))

  it('lists only plans on sale', async () => {
    expect(await catalog('/v1/admin/billing')).toEqual(['free_cloud', 'indie', 'pro', 'enterprise'])
  })

  it('the light shape the console shell reads is the same list', async () => {
    expect(await catalog('/v1/admin/billing?view=plan')).toEqual(['free_cloud', 'indie', 'pro', 'enterprise'])
  })

  it('a caller with no app gets the same list', async () => {
    seed(false)
    expect(await catalog('/v1/admin/billing')).toEqual(['free_cloud', 'indie', 'pro', 'enterprise'])
  })
})
