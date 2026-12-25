/**
 * FILE: packages/server/src/__tests__/billing-over-quota-gate.test.ts
 * PURPOSE: Billing said a team on a given (complimentary) plan is never refused, while the gate stops
 *          its diagnoses at the allowance or the spend cap like any other team's (2026-12-24). Both
 *          billing answers now come from the gate's rule. Each case asks the real gate
 *          (checkDiagnosisQuota, and byokLiftsFreeCap as classify-report calls it) and both routes
 *          over the same rows, so the screen and the server cannot drift apart again.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-0000000000e1'
const OWNER = 'c0000000-0000-4000-8000-0000000000e2'
const APP = 'b0000000-0000-4000-8000-0000000000e3'

let db: FakeDb
let ownKey = false

// Small figures, so a case needs few rows: 10 included, then $1 each up to a $5 cap.
const PAID = {
  id: 'pro', display_name: 'Studio', position: 12, active: true, is_self_serve: true, monthly_price_usd: 79,
  base_price_lookup_key: 'base', overage_price_lookup_key: 'overage', included_reports_per_month: null,
  overage_unit_amount_decimal: null, included_diagnoses_per_month: 10, overage_unit_amount_decimal_diagnoses: 1,
  monthly_spend_cap_usd: 5, max_projects: null, seat_limit: null, retention_days: 90, feature_flags: {},
}
const FREE = {
  ...PAID, id: 'free_cloud', display_name: 'Free', monthly_price_usd: 0, base_price_lookup_key: null,
  overage_price_lookup_key: null, overage_unit_amount_decimal_diagnoses: null, monthly_spend_cap_usd: null,
}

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
  return { ...actual, listPlans: async () => [FREE, PAID], getPlan: async (id: string | null | undefined) => (id === 'pro' ? PAID : FREE) }
})
vi.mock('../../supabase/functions/_shared/byok.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  projectHasOwnLlmKey: async () => ownKey,
}))
vi.mock('../../supabase/functions/_shared/plan-annual-prices.ts', () => ({ annualPricesByPlan: async () => ({}), annualDiscountPct: () => null }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono
let quota: typeof import('../../supabase/functions/_shared/quota.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerBillingRoutes } = await import('../../supabase/functions/api/routes/billing.ts')
  quota = await import('../../supabase/functions/_shared/quota.ts')
  app = new Hono()
  registerBillingRoutes(app as never)
})

interface Team {
  mode: 'complimentary' | 'stripe'
  planId: 'pro' | 'free_cloud'
  used: number
  /** How many of `used` happened before this calendar month. */
  earlier?: number
  sub?: Record<string, unknown>
}

const DAY = 86_400_000
const monthStart = () => {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
}

function seed({ mode, planId, used, earlier = 0, sub }: Team) {
  const team = { id: ORG, slug: 'acme', name: 'Acme', plan_id: planId, billing_mode: mode, is_personal: false, created_at: '2026-01-01' }
  db = makeFakeDb(
    {
      organizations: [team],
      organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01', organizations: team }],
      projects: [{ id: APP, name: 'acme-shop', owner_id: OWNER, organization_id: ORG, created_at: '2026-02-01', organizations: team }],
      project_members: [],
      billing_subscriptions: sub ? [{ project_id: APP, organization_id: ORG, plan_id: 'pro', created_at: '2026-11-03', monthly_spend_cap_usd_override: null, ...sub }] : [],
      billing_customers: [],
      project_settings: [],
      usage_events: Array.from({ length: used }, (_, i) => ({
        project_id: APP, event_name: 'diagnoses', quantity: 1, metadata: {},
        occurred_at: new Date(i < earlier ? monthStart() - DAY : Date.now() - 1000).toISOString(),
      })),
      byok_keys: [],
    },
    { autoId: true, rpc: () => [] },
  )
  quota.invalidateDiagnosisCache()
}

async function get(path: string): Promise<Record<string, unknown>> {
  const res = await app.request(path, { headers: { 'X-Mushi-Project-Id': APP, 'X-Mushi-Org-Id': ORG } })
  const json = (await res.json()) as { ok: boolean; data: Record<string, unknown> }
  expect(res.status, JSON.stringify(json)).toBe(200)
  return json.data
}

/** What the gate does with the team's next diagnosis, and what both billing answers say about it. */
async function ask() {
  const gate = quota.byokLiftsFreeCap(await quota.checkDiagnosisQuota(db as never, APP), ownKey)
  const list = (await get('/v1/admin/billing')).projects as Array<Record<string, unknown>>
  const stats = await get('/v1/admin/billing/stats')
  return { refused: !gate.allowed, used: gate.used, cap: gate.spendCapUsd, list: list[0]!, stats }
}

const PERIOD = { current_period_start: new Date(Date.now() - 40 * DAY).toISOString(), current_period_end: new Date(Date.now() + 5 * DAY).toISOString() }
const MONTHLY = { status: 'active', stripe_price_id: 'price_m', overage_subscription_item_id: 'si_x', ...PERIOD }

const CASES: Array<[string, Team & { key?: boolean }, boolean]> = [
  ['given plan, below the allowance', { mode: 'complimentary', planId: 'pro', used: 9 }, false],
  ['given plan, above the allowance and below the cap', { mode: 'complimentary', planId: 'pro', used: 12 }, false],
  ['given plan, at the cap', { mode: 'complimentary', planId: 'pro', used: 15 }, true],
  ['given Free plan, at the allowance', { mode: 'complimentary', planId: 'free_cloud', used: 10 }, true],
  ['given Free plan with its own AI key', { mode: 'complimentary', planId: 'free_cloud', used: 10, key: true }, false],
  ['given plan at the cap, its own AI key does not lift it', { mode: 'complimentary', planId: 'pro', used: 15, key: true }, true],
  ['given plan with a leftover subscription: only this month counts', { mode: 'complimentary', planId: 'pro', used: 15, earlier: 6, sub: MONTHLY }, false],
  ['given plan with a leftover subscription: its old, higher cap does not count', { mode: 'complimentary', planId: 'pro', used: 15, sub: { ...MONTHLY, monthly_spend_cap_usd_override: 20 } }, true],
  ['paid monthly, above the allowance', { mode: 'stripe', planId: 'pro', used: 12, sub: MONTHLY }, false],
  ['paid monthly, at the cap', { mode: 'stripe', planId: 'pro', used: 15, sub: MONTHLY }, true],
  ['paid monthly, at the plan cap with a higher cap of its own', { mode: 'stripe', planId: 'pro', used: 15, sub: { ...MONTHLY, monthly_spend_cap_usd_override: 20 } }, false],
  ['paid yearly, at the allowance', { mode: 'stripe', planId: 'pro', used: 10, sub: { ...MONTHLY, overage_subscription_item_id: null } }, true],
  ['Free, below the allowance', { mode: 'stripe', planId: 'free_cloud', used: 9 }, false],
  ['Free, at the allowance', { mode: 'stripe', planId: 'free_cloud', used: 10 }, true],
  ['Free with its own AI key', { mode: 'stripe', planId: 'free_cloud', used: 10, key: true }, false],
]

describe('both billing answers say "over quota" exactly when the gate refuses the next diagnosis', () => {
  beforeEach(() => {
    ownKey = false
  })

  it.each(CASES)('%s', async (_name, { key, ...team }, refused) => {
    ownKey = key ?? false
    seed(team)
    const a = await ask()
    expect(a.refused).toBe(refused)
    expect(a.list).toMatchObject({ over_diagnosis_quota: refused, diagnoses_used: a.used, spend_cap_usd: a.cap })
    expect(a.stats).toMatchObject({ overDiagnosisQuota: refused, diagnosesUsed: a.used, monthlySpendCapUsd: a.cap })
  })
})
