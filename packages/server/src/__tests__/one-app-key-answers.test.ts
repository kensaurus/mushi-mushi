/**
 * FILE: packages/server/src/__tests__/one-app-key-answers.test.ts
 * PURPOSE: A key made for one app answers for that app, not for its team (2026-12-24). Two apps in
 *          one team, through the real handlers on an in-memory database: the points list, points and
 *          tiers given by hand, the doctor, the AI key list with balances, and billing. A signed-in person and an account
 *          key still read the team, and `mushi usage` still gets its numbers.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-0000000000d1'
const OWNER = 'c0000000-0000-4000-8000-0000000000d2'
const APP = 'b0000000-0000-4000-8000-0000000000d3'
const OTHER_APP = 'b0000000-0000-4000-8000-0000000000d4'
const PERSON = 'd0000000-0000-4000-8000-0000000000d5'
const TIER = 'e0000000-0000-4000-8000-0000000000d6'
const APP_KEY = '20000000-0000-4000-8000-000000000001'
const TEAM_KEY = '20000000-0000-4000-8000-000000000002'
const OWNER_KEY = '20000000-0000-4000-8000-000000000003'

let db: FakeDb
const caller = vi.hoisted(() => ({ kind: 'app-key' as 'app-key' | 'account-key' | 'person' }))
const asked = vi.hoisted(() => ({ balances: 0, mode: 'hosted' as 'hosted' | 'self-hosted' }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', OWNER)
    c.set('authMethod', caller.kind === 'person' ? 'jwt' : 'apiKey')
    if (caller.kind === 'app-key') c.set('projectId', APP)
    if (caller.kind === 'account-key') c.set('isOrgScopedKey', true)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, timingSafeEqual: (a: string, b: string) => a === b, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/super-admin.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getUserRole: async () => 'super_admin',
}))
vi.mock('../../supabase/functions/_shared/instance-mode.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  instanceMode: () => asked.mode,
}))
vi.mock('../../supabase/functions/_shared/scheduled-jobs.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadScheduledJobs: async () => [],
}))
const FREE = {
  id: 'free_cloud', display_name: 'Free', position: 1, active: true, is_self_serve: true, monthly_price_usd: 0, base_price_lookup_key: null,
  overage_price_lookup_key: null, included_reports_per_month: null, overage_unit_amount_decimal: null, included_diagnoses_per_month: 300,
  overage_unit_amount_decimal_diagnoses: null, monthly_spend_cap_usd: null, max_projects: 3, seat_limit: 1, retention_days: 30, feature_flags: {},
}
vi.mock('../../supabase/functions/_shared/plans.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listPlans: async () => [FREE],
  getPlan: async () => FREE,
}))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  organizationHasPlanFeature: async () => true,
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  app = new Hono()
  const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')
  const { registerDoctorRoutes } = await import('../../supabase/functions/api/routes/doctor.ts')
  const { registerByokKeysRoutes } = await import('../../supabase/functions/api/routes/byok-keys.ts')
  const { registerBillingRoutes } = await import('../../supabase/functions/api/routes/billing.ts')
  registerRewardsRoutes(app as never)
  registerDoctorRoutes(app as never)
  registerByokKeysRoutes(app as never)
  registerBillingRoutes(app as never)
})

const aiKey = (id: string, owner: Record<string, unknown>, label: string) => ({
  id, provider_slug: 'firecrawl', project_id: null, organization_id: null, owner_user_id: null, ...owner,
  vault_secret_id: `vault-${id}`, key_hint: '…SECR', label, priority: 100, status: 'active', test_status: 'ok',
  cooldown_until: null, exhausted_until: null, last_tested_at: '2026-12-01T00:00:00Z', last_used_at: '2026-12-02T00:00:00Z',
  base_url: null, created_by: OWNER, created_at: '2026-11-01T00:00:00Z', rotated_at: null, expires_at: null,
})

function seed(apps: string[]) {
  const team = { id: ORG, slug: 'acme', name: 'Acme', plan_id: 'free_cloud', billing_mode: 'stripe', is_personal: false, created_at: '2026-01-01' }
  const when = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  db = makeFakeDb(
    {
      organizations: [team],
      organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01', organizations: team }],
      projects: apps.map((id, i) => ({ id, name: `app-${i + 1}`, owner_id: OWNER, organization_id: ORG, created_at: `2026-02-0${i + 1}` })),
      project_members: [],
      project_settings: apps.map((id) => ({ project_id: id, codebase_index_enabled: true, alert_email: 'alerts@acme.example', rewards_enabled: true })),
      project_repos: [],
      billing_subscriptions: [{ project_id: OTHER_APP, organization_id: ORG, plan_id: 'free_cloud', status: 'active', stripe_price_id: 'price_x', stripe_subscription_id: 'sub_private', overage_subscription_item_id: 'si_private', current_period_start: when, current_period_end: '2027-01-20T00:00:00Z', created_at: when }],
      billing_customers: [{ project_id: OTHER_APP, organization_id: ORG, stripe_customer_id: 'cus_private', email: 'payer@acme.example', default_payment_ok: true, updated_at: when }],
      usage_events: [],
      llm_invocations: [],
      byok_keys: [aiKey(APP_KEY, { project_id: APP }, 'this app'), aiKey(TEAM_KEY, { organization_id: ORG }, 'team label'), aiKey(OWNER_KEY, { owner_user_id: OWNER }, 'owner label')],
      end_user_activity: [{ id: 'a1', organization_id: ORG, end_user_id: PERSON, points_awarded: 5, created_at: when }],
      end_user_points: [{
        end_user_id: PERSON, organization_id: ORG, total_points: 5, points_30d: 5, points_lifetime: 5, current_tier_id: null,
        end_users: { id: PERSON, external_user_id: 'someone@acme.example', display_name: 'Someone', anti_fraud_flags: [], last_seen_at: when, first_seen_at: when },
        reward_tiers: null,
      }],
      end_users: [{ id: PERSON, organization_id: ORG, external_user_id: 'someone@acme.example', display_name: 'Someone' }],
      reward_tiers: [{ id: TIER, organization_id: ORG, slug: 'gold', display_name: 'Gold' }],
      reports: [], processing_queue: [], cron_runs: [], mushi_runtime_config: [], pricing_plans: [],
    },
    {
      autoId: true,
      rpc: (fn: string) => {
        if (fn === 'vault_get_secret') asked.balances++
        return fn === 'billing_reports_ingested_daily_rollup' ? [] : null
      },
    },
  )
}

async function get(path: string, headers: Record<string, string> = {}) {
  const res = await app.request(path, { headers })
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as { ok: boolean; data: any; error?: { code: string } } }
}

beforeEach(() => {
  caller.kind = 'app-key'
  asked.balances = 0
  asked.mode = 'hosted'
  seed([APP, OTHER_APP])
})

describe('the points list', () => {
  for (const query of ['', '?range=all', '?search=some']) {
    it(`names nobody to a key of one app (${query || 'default'})`, async () => {
      const r = await get(`/v1/admin/rewards/leaderboard${query}`)
      expect(r.status).toBe(403)
      expect(r.body.error?.code).toBe('KEY_IS_FOR_ONE_APP')
      expect(r.text).not.toContain('acme.example')
    })
  }

  it('answers the key when its app is the only one of the team', async () => {
    seed([APP])
    const r = await get('/v1/admin/rewards/leaderboard')
    expect(r.status).toBe(200)
    expect(r.body.data.data).toHaveLength(1)
  })

  it('answers a signed-in person', async () => {
    caller.kind = 'person'
    const r = await get('/v1/admin/rewards/leaderboard', { 'X-Mushi-Org-Id': ORG })
    expect(r.status).toBe(200)
    expect(r.body.data.data).toHaveLength(1)
  })

  it('answers an account key', async () => {
    caller.kind = 'account-key'
    const r = await get('/v1/admin/rewards/leaderboard', { 'X-Mushi-Org-Id': ORG })
    expect(r.status).toBe(200)
  })
})

describe('points and tiers given by hand', () => {
  const send = async (path: string, body: Record<string, unknown>) => {
    const res = await app.request(`/v1/admin/rewards/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mushi-Org-Id': ORG },
      body: JSON.stringify({ end_user_id: PERSON, reason: 'thanks', ...body }),
    })
    return { status: res.status, body: (await res.json()) as { error?: { code: string } } }
  }
  const calls = [
    ['bonus-points', { points: 100 }, () => db.table('end_user_activity').filter((a) => a.action === 'bonus_manual').length === 1],
    ['set-tier', { tier_slug: 'gold' }, () => db.table('end_user_points')[0]!.current_tier_id === TIER],
  ] as const

  for (const [path, body, changed] of calls) {
    it(`${path}: a key of one app changes nobody of the team`, async () => {
      const before = JSON.stringify(db.tables)
      const r = await send(path, body)
      expect(r.status).toBe(403)
      expect(r.body.error?.code).toBe('KEY_IS_FOR_ONE_APP')
      expect(JSON.stringify(db.tables)).toBe(before)
    })

    it(`${path}: works with that key when its app is the only one of the team`, async () => {
      seed([APP])
      expect((await send(path, body)).status).toBe(200)
      expect(changed()).toBe(true)
    })

    for (const kind of ['account-key', 'person'] as const) {
      it(`${path}: works for ${kind}`, async () => {
        caller.kind = kind
        expect((await send(path, body)).status).toBe(200)
        expect(changed()).toBe(true)
      })
    }
  }
})

describe('the doctor', () => {
  const names = (r: { body: { data: { checks: Array<{ name: string }> } } }) => r.body.data.checks.map((ch) => ch.name)

  it('checks only the app of the key, and never the platform', async () => {
    const r = await get('/v1/admin/doctor')
    expect(r.status).toBe(200)
    expect(r.text).toContain('app-1')
    expect(r.text).not.toContain('app-2')
    expect(r.text).not.toContain(OTHER_APP)
    expect(names(r).filter((n) => n.startsWith('platform_'))).toEqual([])
    expect(names(r)).not.toContain('runtime_url')
  })

  it('still runs the checks of a self-hosted server for `mushi selfhost doctor`', async () => {
    asked.mode = 'self-hosted'
    const r = await get('/v1/admin/doctor')
    expect(names(r)).toContain('runtime_url')
    expect(names(r).filter((n) => n.startsWith('platform_'))).toEqual([])
  })

  it('checks every app for the person themselves', async () => {
    caller.kind = 'person'
    const r = await get('/v1/admin/doctor')
    expect(r.text).toContain('app-1')
    expect(r.text).toContain('app-2')
  })
})

describe('the AI keys', () => {
  it('a shared key is listed by provider and state only', async () => {
    const r = await get(`/v1/admin/byok/keys?project_id=${APP}`)
    expect(r.status).toBe(200)
    const byId = new Map(r.body.data.keys.map((k: { id: string }) => [k.id, k]))
    expect(byId.get(APP_KEY)).toMatchObject({ label: 'this app', key_hint: '…SECR', scope: 'project' })
    for (const id of [TEAM_KEY, OWNER_KEY]) {
      expect(byId.get(id)).toMatchObject({ provider_slug: 'firecrawl', status: 'active', test_status: 'ok', label: null, key_hint: null, last_used_at: null })
    }
    expect(r.text).not.toMatch(/team label|owner label|Acme/)
    expect(r.body.data.sharing).toBeNull()
  })

  it('no balance of a shared key is read', async () => {
    const r = await get('/v1/admin/byok/credits')
    expect(r.status).toBe(200)
    expect(asked.balances).toBe(1)
    expect(r.text).not.toMatch(/team label|owner label/)
  })

  it('a signed-in person sees names', async () => {
    caller.kind = 'person'
    const r = await get('/v1/admin/byok/keys', { 'X-Mushi-Project-Id': APP })
    expect(r.text).toContain('team label')
    expect(r.body.data.sharing).toMatchObject({ organizationName: 'Acme' })
  })
})

describe('billing', () => {
  it('a key of one app reads plan and usage, not who pays', async () => {
    const r = await get('/v1/admin/billing')
    expect(r.status).toBe(200)
    expect(r.body.data.projects).toHaveLength(1)
    expect(r.body.data.projects[0]).toMatchObject({ project_id: APP, customer: null, alert_email: null })
    expect(r.body.data.projects[0].tier.id).toBe('free_cloud')
    expect(r.text).not.toContain(OTHER_APP)
    expect(r.text).not.toMatch(/cus_private|sub_private|si_private|acme\.example/)
  })

  it('`mushi usage` still gets its numbers', async () => {
    const r = await get('/v1/admin/billing/stats')
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ projectId: APP, projectCount: 1 })
    expect(r.body.data.diagnosesUsed).toBe(0)
    expect(r.text).not.toMatch(/cus_private|sub_private|acme\.example/)
  })

  it('a signed-in person still sees who pays', async () => {
    caller.kind = 'person'
    const r = await get('/v1/admin/billing')
    expect(r.text).toContain('cus_private')
    expect(r.text).toContain('alerts@acme.example')
  })
})
