/**
 * FILE: packages/server/src/__tests__/billing-stats-interval.test.ts
 * PURPOSE: An annual plan read as if its allowance reset once a year (2026-12-18: "resets in
 *          320 days"). GET /v1/admin/billing/stats now says when the included diagnoses reset (the
 *          gate's calendar month), when the plan renews, and whether it is billed monthly or yearly.
 *          `periodEnd` keeps its old meaning for the CLI and MCP.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-0000000000d1'
const OWNER = 'c0000000-0000-4000-8000-0000000000d2'
const APP = 'b0000000-0000-4000-8000-0000000000d3'
const ANNUAL_PRICE = 'price_indie_annual'
const RENEWS = '2027-11-03T00:00:00.000Z'

let db: FakeDb

const PLAN = {
  id: 'indie', display_name: 'Builder', position: 11, active: true, is_self_serve: true, monthly_price_usd: 29,
  base_price_lookup_key: 'mushi:indie:base:v2', overage_price_lookup_key: 'mushi:diagnoses:overage:indie:v3',
  included_reports_per_month: null, overage_unit_amount_decimal: null, included_diagnoses_per_month: 1000,
  overage_unit_amount_decimal_diagnoses: 0.03, monthly_spend_cap_usd: 50, max_projects: 3, seat_limit: 1, retention_days: 90, feature_flags: {},
}
const FREE = { ...PLAN, id: 'free_cloud', display_name: 'Free', monthly_price_usd: 0, base_price_lookup_key: null, overage_price_lookup_key: null, included_diagnoses_per_month: 300, overage_unit_amount_decimal_diagnoses: null, monthly_spend_cap_usd: null }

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
    listPlans: async () => [FREE, PLAN],
    getPlan: async (id: string | null | undefined) => (id === 'indie' ? PLAN : FREE),
  }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'STRIPE_PRICE_INDIE_ANNUAL' ? ANNUAL_PRICE : undefined) } }
  const { registerBillingRoutes } = await import('../../supabase/functions/api/routes/billing.ts')
  app = new Hono()
  registerBillingRoutes(app as never)
})

function seed(sub: Record<string, unknown> | null) {
  const team = { id: ORG, slug: 'acme', name: 'Acme', plan_id: sub ? 'indie' : 'free_cloud', billing_mode: 'stripe', is_personal: false, created_at: '2026-01-01' }
  db = makeFakeDb(
    {
      organizations: [team],
      organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01', organizations: team }],
      projects: [{ id: APP, name: 'acme-shop', owner_id: OWNER, organization_id: ORG, created_at: '2026-02-01' }],
      project_members: [],
      billing_subscriptions: sub ? [{ project_id: APP, organization_id: ORG, plan_id: 'indie', created_at: '2026-11-03', ...sub }] : [],
      billing_customers: sub ? [{ project_id: APP, organization_id: ORG, stripe_customer_id: 'cus_x', default_payment_ok: true }] : [],
      project_settings: [],
      usage_events: [],
      byok_keys: [],
    },
    { autoId: true },
  )
}

async function stats(): Promise<Record<string, unknown>> {
  const res = await app.request('/v1/admin/billing/stats', { headers: { 'X-Mushi-Project-Id': APP, 'X-Mushi-Org-Id': ORG } })
  const json = (await res.json()) as { ok: boolean; data: Record<string, unknown> }
  expect(res.status, JSON.stringify(json)).toBe(200)
  return json.data
}

const monthEnd = () => {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()
}

describe('billing stats say when the allowance resets and when the plan renews', () => {
  beforeEach(() => seed(null))

  it('annual: the allowance resets with the month, the plan renews in a year', async () => {
    seed({ status: 'active', stripe_price_id: ANNUAL_PRICE, current_period_end: RENEWS, overage_subscription_item_id: null })
    const s = await stats()
    expect(s).toMatchObject({ billingInterval: 'annual', renewsAt: RENEWS, quotaResetsAt: monthEnd(), periodEnd: RENEWS })
  })

  it('monthly: billed monthly, renewing at the end of its period', async () => {
    seed({ status: 'active', stripe_price_id: 'price_indie_monthly', current_period_end: '2027-01-03T00:00:00.000Z', overage_subscription_item_id: 'si_x' })
    expect(await stats()).toMatchObject({ billingInterval: 'monthly', renewsAt: '2027-01-03T00:00:00.000Z', quotaResetsAt: monthEnd() })
  })

  // PR C (lead, 2026-12-18): a team paying for metered overage resets with its own Stripe period.
  it('monthly with a stored period: the allowance resets when the Stripe period ends', async () => {
    const start = new Date(Date.now() - 5 * 86_400_000).toISOString()
    const end = new Date(Date.now() + 25 * 86_400_000).toISOString()
    seed({ status: 'active', stripe_price_id: 'price_indie_monthly', current_period_start: start, current_period_end: end, overage_subscription_item_id: 'si_x' })
    expect(await stats()).toMatchObject({ billingInterval: 'monthly', renewsAt: end, quotaResetsAt: end })
  })

  it('counts all the team\'s apps for the plan limit, though the request names one app', async () => {
    db.tables.projects!.push({ id: 'b0000000-0000-4000-8000-0000000000d4', name: 'acme-blog', owner_id: OWNER, organization_id: ORG, created_at: '2026-03-01' })
    db.tables.projects!.push({ id: 'b0000000-0000-4000-8000-0000000000d5', name: 'other-team', owner_id: null, organization_id: 'a0000000-0000-4000-8000-0000000000d9', created_at: '2026-03-01' })
    expect(await stats()).toMatchObject({ projectCount: 1, teamApps: 2 })
  })

  it('Free: nothing renews', async () => {
    expect(await stats()).toMatchObject({ billingInterval: null, renewsAt: null, quotaResetsAt: monthEnd() })
  })
})
