/**
 * FILE: packages/server/src/__tests__/one-app-key-pages.test.ts
 * PURPOSE: The CI, worker, spend-down, setup and person pages for a key made for one app: two apps
 *          in one team, through the real handlers on an in-memory database. An account key and a
 *          signed-in person read what they read before.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-0000000000e1'
const OWNER = 'c0000000-0000-4000-8000-0000000000e2'
const APP = 'b0000000-0000-4000-8000-0000000000e3'
const OTHER_APP = 'b0000000-0000-4000-8000-0000000000e4'
const PERSON = 'd0000000-0000-4000-8000-0000000000e5'
const HOST = '30000000-0000-4000-8000-000000000001'
const OTHER_HOST = '30000000-0000-4000-8000-000000000002'
const LANE = '40000000-0000-4000-8000-000000000001'
const OTHER_LANE = '40000000-0000-4000-8000-000000000002'
/** Names the other app and what belongs to the whole team, wherever they turn up. */
const TEAM_ONLY = /zeta|second-app/

let db: FakeDb
const caller = vi.hoisted(() => ({ kind: 'app-key' as 'app-key' | 'account-key' | 'person' }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const { runWithKeyProjectScope } = await import('../../supabase/functions/_shared/key-project-scope.ts')
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', OWNER)
    c.set('authMethod', caller.kind === 'person' ? 'jwt' : 'apiKey')
    if (caller.kind === 'account-key') c.set('isOrgScopedKey', true)
    if (caller.kind !== 'app-key') return next()
    c.set('projectId', APP)
    // As adminOrApiKey does (account-key-selected-projects.test.ts).
    return runWithKeyProjectScope(OWNER, [APP], next)
  }
  return { ...(await importOriginal<Record<string, unknown>>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/super-admin.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getUserRole: async () => 'user',
}))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/activation-steps-load.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadActivationSteps: async (_db: unknown, _team: string, onlyApp?: string) => ({ readFor: onlyApp ?? 'team' }),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  const dir = '../../supabase/functions/api/routes'
  app = new Hono()
  ;(await import(`${dir}/ci.ts`)).registerCiRoutes(app as never)
  ;(await import(`${dir}/ci-bill.ts`)).registerCiBillRoutes(app as never)
  ;(await import(`${dir}/ci-placement.ts`)).registerCiPlacementRoutes(app as never)
  ;(await import(`${dir}/work.ts`)).registerWorkRoutes(app as never)
  ;(await import(`${dir}/byok-spend-down.ts`)).registerByokSpendDownRoutes(app as never)
  ;(await import(`${dir}/security-check.ts`)).registerSecurityCheckRoutes(app as never)
  ;(await import(`${dir}/rewards.ts`)).registerRewardsRoutes(app as never)
  ;(await import(`${dir}/activation.ts`)).registerActivationRoutes(app as never)
  ;(await import(`${dir}/billing.ts`)).registerBillingRoutes(app as never)
})

const now = () => new Date()
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

function seed(apps = [APP, OTHER_APP]) {
  const today = now().toISOString()
  const team = { id: ORG, slug: 'acme', name: 'Acme', plan_id: 'free_cloud', billing_mode: 'stripe', is_personal: false, created_at: '2026-01-01' }
  const host = (id: string, hostname: string, api_key_id: string, last_heartbeat_at: string) => ({
    id, owner_user_id: OWNER, api_key_id, host_id: `m-${id}`, hostname, platform: 'linux', mushi_version: '1', last_heartbeat_at, status: {}, guards: null,
    revoked_at: null, cursor_account: null, cursor_login: null, account_routing: null, created_at: ago(9),
  })
  const lane = (id: string, host_id: string, project_id: string, name: string) => ({
    id, host_id, project_id, name, model: null, mode: 'fix', concurrency: 1, paused: false, stop_at: null, drain: false, prune_own: false, status: {}, created_at: ago(9),
  })
  const cursorKey = (id: string, owner: Record<string, unknown>, label: string, backInDays: number) => ({
    id, provider_slug: 'cursor', project_id: null, organization_id: null, owner_user_id: null, ...owner, label, key_hint: `…${label.slice(0, 7)}`,
    status: 'active', test_status: 'ok', priority: 100, created_by: OWNER, created_at: ago(20), exhausted_until: new Date(Date.now() + backInDays * 86_400_000).toISOString(),
    credits_expire_at: new Date(Date.now() + 5 * 86_400_000).toISOString(), spend_down_enabled: true, spend_down_model: null, spend_down_daily_limit: 5, spend_down_window_days: 14,
    spend_down_last_run_at: null, spend_down_last_summary: null, usage_reading: null,
  })
  const bill = (id: string, repo: string) => ({ id, organization_id: ORG, owner: 'acme', day: today.slice(0, 10), repo, sku: 'actions_linux', unit: 'minutes', quantity: 10, gross_usd: 1, discount_usd: 0, net_usd: 1, source: 'cli' })
  db = makeFakeDb(
    {
      organizations: [team],
      organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', created_at: '2026-01-01', organizations: team }],
      projects: [
        { id: APP, name: 'first-app', owner_id: OWNER, organization_id: ORG, created_at: '2026-02-01' },
        { id: OTHER_APP, name: 'second-app', owner_id: OWNER, organization_id: ORG, created_at: '2026-02-02' },
      ].filter((p) => apps.includes(p.id)),
      billing_subscriptions: [{ organization_id: ORG, project_id: APP, status: 'active', stripe_subscription_id: 'sub_1', monthly_spend_cap_usd_override: 20 }],
      project_members: [],
      project_repos: [
        { project_id: APP, repo_url: 'https://github.com/acme/first' },
        { project_id: OTHER_APP, repo_url: 'https://github.com/acme/zeta-second' },
      ],
      project_settings: [APP, OTHER_APP].map((project_id) => ({ project_id, supabase_project_ref: 'sharedref', rewards_enabled: true })),
      ci_billing_daily: [bill('1', 'acme/first'), bill('2', 'acme/zeta-second')],
      ci_billing_sync: [{ organization_id: ORG, owner: 'acme', owner_type: 'User', last_ok_at: today, last_attempt_at: today, last_error: null, last_source: 'cli', covered_from: ago(60).slice(0, 10) }],
      ci_cost_settings: [{
        organization_id: ORG, currency: 'USD', fx_per_usd: 1, watts_idle: 10, watts_load: 50, price_per_kwh: 0.2, wear_per_hour: 0, plan: 'free', included_minutes: 2000, self_hosted_fee_per_minute_usd: 0,
        machines: [{ name: 'desk', runners: ['first-runner', 'zeta-runner'] }, { name: 'zeta-machine', runners: ['zeta-other'] }], updated_at: today,
      }],
      ci_runner_policies: [{
        organization_id: ORG, no_paid_hosted_on_private: true, hosted_allowed_repos: ['acme/first', 'acme/zeta-second'], standby_runners: ['zeta-standby'], source_note: 'zeta note', updated_at: today,
        external_controllers: [{ name: 'dispatcher', owner: 'ops', repos: ['acme/first', 'acme/zeta-second'] }, { name: 'zeta-controller', owner: 'ops', repos: ['acme/zeta-second'] }],
      }],
      work_hosts: [host(HOST, 'first-machine', 'k1', today), host(OTHER_HOST, 'zeta-machine', 'k2', ago(3))],
      work_lanes: [lane(LANE, HOST, APP, 'first-lane'), lane(OTHER_LANE, OTHER_HOST, OTHER_APP, 'zeta-lane')],
      project_api_keys: [{ id: 'k3', key_prefix: 'mushi_priv', label: 'zeta worker key', owner_user_id: OWNER, is_org_scoped: true, is_active: true, scopes: ['worker:run'], created_at: ago(1), last_seen_at: null, expires_at: null }],
      byok_keys: [
        cursorKey('20000000-0000-4000-8000-0000000000a1', { project_id: APP }, 'own-key', 3),
        cursorKey('20000000-0000-4000-8000-0000000000a2', { organization_id: ORG }, 'zeta-team-key', 1),
        cursorKey('20000000-0000-4000-8000-0000000000a3', { owner_user_id: OWNER }, 'zeta-owner-key', 2),
      ],
      end_users: [{ id: PERSON, organization_id: ORG, external_user_id: 'someone', display_name: 'Someone' }],
      end_user_activity: [
        { id: 'a1', organization_id: ORG, project_id: APP, end_user_id: PERSON, action: 'first.step', points_awarded: 5, rejected_reason: null, metadata: {}, created_at: today },
        { id: 'a2', organization_id: ORG, project_id: OTHER_APP, end_user_id: PERSON, action: 'zeta.step', points_awarded: 5, rejected_reason: null, metadata: { note: 'zeta' }, created_at: today },
      ],
      security_check_runs: [], fix_attempts: [], reports: [], work_queue: [], work_claims: [], fix_dispatch_jobs: [], connector_actions: [], product_events: [],
    },
    {
      autoId: true,
      rpc: (fn: string) => {
        if (fn === 'ci_runner_comparison') {
          const group = { project_id: APP, repo: 'acme/first', runner_class: 'self_hosted', os: 'linux', runner_base: 'first-runner', labels: ['self-hosted'], jobs: 3, expired: 0, finished: 3 }
          return { groups: [group], pairs: [], workflows: [], intervals: [], oldest: ago(20), jobs: 3 }
        }
        return null
      },
    },
  )
}

async function get(path: string, headers: Record<string, string> = {}) {
  const res = await app.request(path, { headers })
  const text = await res.text()
  return { status: res.status, text, data: (JSON.parse(text) as { data?: any }).data }
}

beforeEach(() => {
  caller.kind = 'app-key'
  seed()
})

/** [page, path, what the key of this app gets, what a person or an account key gets on top] */
const pages: Array<[string, string, string, string]> = [
  ['the CI bill', `/v1/admin/ci/bill?project_id=${APP}`, 'acme/first', 'acme/zeta-second'],
  ['the CI cost comparison', `/v1/admin/ci/compare?project_id=${APP}`, 'first-runner', 'zeta-machine'],
  ['where CI runs', `/v1/admin/ci/placement?project_id=${APP}`, 'dispatcher', 'zeta-controller'],
  ['the worker lanes', '/v1/admin/work/lanes', 'first-machine', 'zeta-machine'],
  ['the worker flags', '/v1/admin/work/stats', '"hasWorker":true', 'zeta-team-key'],
  ['the credit spend-down', `/v1/admin/byok/spend-down?project_id=${APP}`, 'own-key', 'zeta-team-key'],
  ['the security check', `/v1/admin/projects/${APP}/security-check`, 'another app of this team', 'second-app'],
]

describe('a page of one app', () => {
  for (const [name, path, own, team] of pages) {
    it(`${name}: a key of that app reads nothing of the team's other apps`, async () => {
      const r = await get(path)
      expect(r.status).toBe(200)
      expect(r.text).toContain(own)
      expect(r.text).not.toMatch(TEAM_ONLY)
    })

    for (const kind of ['account-key', 'person'] as const) {
      it(`${name}: ${kind} reads the team's part too`, async () => {
        caller.kind = kind
        const r = await get(path, { 'X-Mushi-Project-Id': APP })
        expect(r.status).toBe(200)
        expect(r.text).toContain(team)
      })
    }
  }

  it('the worker flags say when a shared key is back, and name it only to a person', async () => {
    const credits = async () => (await get('/v1/admin/work/stats')).data.agentCredits
    expect(await credits()).toMatchObject({ out: true, backLabel: null })
    caller.kind = 'person'
    expect(await credits()).toMatchObject({ out: true, backLabel: 'zeta-team-key' })
  })

  it('the worker lanes offer no key of the owner to a key of one app', async () => {
    expect((await get('/v1/admin/work/lanes')).data.idleKeys).toEqual([])
    caller.kind = 'person'
    expect((await get('/v1/admin/work/lanes')).data.idleKeys).toHaveLength(1)
  })
})

describe('a setting of the whole team', () => {
  const month = now()
  const bill = {
    owner: 'acme', year: month.getUTCFullYear(), month: month.getUTCMonth() + 1,
    items: [{ date: month.toISOString().slice(0, 10), product: 'actions', sku: 'Actions Linux', quantity: 7, unitType: 'Minutes', grossAmount: 1, discountAmount: 0, netAmount: 1, repositoryName: 'first' }],
  }
  const writes: Array<[string, string, string, Record<string, unknown>]> = [
    ['the spend cap', 'PUT', '/v1/admin/billing/spend-cap', { project_id: APP, spend_cap_usd: 500 }],
    ['the address for quota alerts', 'PUT', '/v1/admin/billing/alert-email', { project_id: APP, alert_email: 'new@acme.example' }],
    ['the CI bill', 'POST', '/v1/admin/ci/bill', { projectId: APP, ...bill }],
  ]
  const send = (method: string, path: string, body: Record<string, unknown>) =>
    app.request(path, { method, headers: { 'Content-Type': 'application/json', 'X-Mushi-Project-Id': APP }, body: JSON.stringify(body) })

  for (const [name, method, path, body] of writes) {
    it(`${name}: a key of one app changes nothing`, async () => {
      const before = JSON.stringify(db.tables)
      const res = await send(method, path, body)
      expect(res.status).toBe(403)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('KEY_IS_FOR_ONE_APP')
      expect(JSON.stringify(db.tables)).toBe(before)
    })

    for (const kind of ['app-key', 'account-key', 'person'] as const) {
      it(`${name}: works for ${kind === 'app-key' ? "the key of a team's only app" : kind}`, async () => {
        caller.kind = kind
        if (kind === 'app-key') seed([APP])
        const before = JSON.stringify(db.tables)
        const res = await send(method, path, body)
        expect(res.status).toBe(200)
        expect(JSON.stringify(db.tables)).not.toBe(before)
      })
    }
  }
})

describe('the first steps', () => {
  it('count the app of the key, and the whole team for a person', async () => {
    const path = `/v1/admin/activation?project_id=${APP}`
    expect((await get(path)).data.activation_steps.readFor).toBe(APP)
    caller.kind = 'person'
    expect((await get(path, { 'X-Mushi-Project-Id': APP })).data.activation_steps.readFor).toBe('team')
  })
})

describe('a person’s points history on the SDK key', () => {
  it('lists what they did in this app', async () => {
    const r = await get('/v1/sdk/me/history?userId=someone')
    expect(r.status).toBe(200)
    expect(r.data.items.map((i: { action: string }) => i.action)).toEqual(['first.step'])
    expect(r.data.total).toBe(1)
  })
})
