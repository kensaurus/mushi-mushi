/**
 * FILE: packages/server/src/__tests__/sec1216-sdk-rewards-identity.test.ts
 * PURPOSE: POST /v1/sdk/activity and POST /v1/sdk/me/consent run on the public
 *          SDK key, which every visitor of a host app can read. What that key
 *          may do on its own (api/routes/rewards.ts):
 *            - send the app's own activity, never a server-awarded action;
 *            - within per-person, per-IP and per-app budgets that fail closed;
 *            - not change an existing person's consent without proof of who
 *              they are (host JWT or X-Mushi-User-Token);
 *            - proof that is sent and fails is refused, not ignored.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'

let db: FakeDb
let rateLimitError: { code: string; message: string } | null
let hostJwtValid: boolean
let userTokenFor: string | null
const awards: Array<{ action: string; identityVerified?: boolean }> = []

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return {
    apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set('projectId', PROJECT)
      c.set('apiKeyScopes', ['report:write'])
      await next()
    },
    jwtAuth: pass,
    adminOrApiKey: () => pass,
  }
})
vi.mock('../../supabase/functions/_shared/reputation.ts', () => ({
  awardPointsForEndUser: async (_db: unknown, opts: { action: string; identityVerified?: boolean }) => {
    awards.push({ action: opts.action, identityVerified: opts.identityVerified })
    return { pointsAwarded: 1, totalPoints: 1, rejectedReason: null, tierChanged: false }
  },
  basePointsFor: async () => null,
  invalidateRuleCache: () => {},
}))
vi.mock('../../supabase/functions/_shared/quest-tracker.ts', () => ({ evaluateQuestProgress: async () => {} }))
vi.mock('../../supabase/functions/_shared/verify-host-jwt.ts', () => ({
  verifyHostJwt: async (o: { expectedSub: string }) => {
    if (!hostJwtValid) throw new Error('bad signature')
    return { sub: o.expectedSub }
  },
  markJwtVerified: async () => {},
}))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  MUSHI_USER_TOKEN_HEADER: 'X-Mushi-User-Token',
  verifyEndUserToken: async (_db: unknown, _p: string, token: string | undefined) =>
    token && userTokenFor ? { externalUserId: userTokenFor, endUserId: 'eu-x' } : null,
  checkEndUserToken: async (_db: unknown, _p: string, token: string | undefined) => (token && userTokenFor ? { externalUserId: userTokenFor } : null),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')
  app = new Hono()
  registerRewardsRoutes(app as never)
}, 60_000)

function seed(opts: { hostProvider?: boolean; existing?: { external: string; opted: boolean } } = {}) {
  db = makeFakeDb(
    {
      projects: [{ id: PROJECT, organization_id: ORG }],
      project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
      host_auth_providers: opts.hostProvider ? [{ project_id: PROJECT, enabled: true }] : [],
      end_users: opts.existing
        ? [{ id: 'eu-1', organization_id: ORG, external_user_id: opts.existing.external, opted_in_to_rewards: opts.existing.opted }]
        : [],
    },
    {
      autoId: true,
      rpcError: (fn) => (fn === 'scoped_rate_limit_claim' ? rateLimitError : null),
    },
  )
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers },
    body: JSON.stringify(body),
  })
}

const optedOf = (external: string) =>
  db.table('end_users').find((r) => r.external_user_id === external)?.opted_in_to_rewards

beforeEach(() => {
  rateLimitError = null
  hostJwtValid = true
  userTokenFor = null
  awards.length = 0
  seed()
})

describe('POST /v1/sdk/activity — what the public key may send', () => {
  it('refuses a batch carrying a server-awarded action and awards nothing', async () => {
    seed({ existing: { external: 'victim', opted: true } })
    for (const action of ['report.triaged', 'confirmed', 'fixed', 'report_submit', 'quest_completed:abc']) {
      const res = await post('/v1/sdk/activity', { user_id: 'victim', events: [{ action: 'session_minute' }, { action }] })
      expect(res.status).toBe(403)
      expect((await res.json()).error.code).toBe('SERVER_ONLY_ACTION')
    }
    expect(awards).toEqual([])
  })

  it("still accepts the app's own and host-defined actions", async () => {
    seed({ existing: { external: 'u1', opted: true } })
    const res = await post('/v1/sdk/activity', {
      user_id: 'u1',
      events: [{ action: 'session_minute' }, { action: 'lesson_complete' }],
    })
    expect(res.status).toBe(201)
    expect(awards.map((a) => a.action)).toEqual(['session_minute', 'lesson_complete'])
    expect(awards.every((a) => a.identityVerified === false)).toBe(true)
  })

  it('claims per-person, per-IP and per-app budgets', async () => {
    seed({ existing: { external: 'u1', opted: true } })
    await post('/v1/sdk/activity', { user_id: 'u1', events: [{ action: 'session_minute' }] })
    const scopes = db.rpcCalls.filter((c) => c.fn === 'scoped_rate_limit_claim').map((c) => c.args.p_scope)
    expect(scopes).toEqual(expect.arrayContaining(['sdk_activity_user', 'sdk_activity_ip', 'sdk_activity_project']))
  })

  it('answers 429 over budget and 503 when the budget cannot be read, awarding nothing', async () => {
    seed({ existing: { external: 'u1', opted: true } })
    rateLimitError = { code: 'P0001', message: 'rate_limit_exceeded retry_after=60' }
    expect((await post('/v1/sdk/activity', { user_id: 'u1', events: [{ action: 'session_minute' }] })).status).toBe(429)
    rateLimitError = { code: 'XX000', message: 'connection reset' }
    expect((await post('/v1/sdk/activity', { user_id: 'u1', events: [{ action: 'session_minute' }] })).status).toBe(503)
    expect(awards).toEqual([])
  })
})

describe('POST /v1/sdk/activity — consent and identity', () => {
  it("does not change an existing person's consent without proof", async () => {
    seed({ existing: { external: 'victim', opted: false } })
    const res = await post('/v1/sdk/activity', { user_id: 'victim', opted_in: true, events: [{ action: 'session_minute' }] })
    expect(res.status).toBe(200)
    expect((await res.json()).data.reason).toBe('consent_needs_identity')
    expect(optedOf('victim')).toBe(false)
    expect(awards).toEqual([])
  })

  it('does not opt an existing person out without proof', async () => {
    seed({ existing: { external: 'victim', opted: true } })
    await post('/v1/sdk/activity', { user_id: 'victim', opted_in: false, events: [{ action: 'session_minute' }] })
    expect(optedOf('victim')).toBe(true)
  })

  it('lets a person who proves who they are change their consent', async () => {
    seed({ existing: { external: 'me', opted: false } })
    userTokenFor = 'me'
    const res = await post(
      '/v1/sdk/activity',
      { user_id: 'me', opted_in: true, events: [{ action: 'session_minute' }] },
      { 'X-Mushi-User-Token': 'signed' },
    )
    expect(res.status).toBe(201)
    expect(optedOf('me')).toBe(true)
    expect(awards).toEqual([{ action: 'session_minute', identityVerified: true }])
  })

  it('records consent for a person this request creates', async () => {
    const res = await post('/v1/sdk/activity', { user_id: 'new-person', opted_in: true, events: [{ action: 'session_minute' }] })
    expect(res.status).toBe(201)
    expect(optedOf('new-person')).toBe(true)
  })

  it('refuses a host JWT that fails verification instead of ignoring it', async () => {
    seed({ hostProvider: true, existing: { external: 'u1', opted: true } })
    hostJwtValid = false
    const res = await post('/v1/sdk/activity', { user_id: 'u1', host_jwt: 'forged', events: [{ action: 'session_minute' }] })
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('HOST_JWT_INVALID')
    expect(awards).toEqual([])
  })

  it('counts a valid body host_jwt as proof', async () => {
    seed({ hostProvider: true, existing: { external: 'u1', opted: true } })
    const res = await post('/v1/sdk/activity', { user_id: 'u1', host_jwt: 'good', events: [{ action: 'session_minute' }] })
    expect(res.status).toBe(201)
    expect(awards).toEqual([{ action: 'session_minute', identityVerified: true }])
  })

  it('credits nothing without proof in a project that can prove its users', async () => {
    seed({ hostProvider: true, existing: { external: 'victim', opted: true } })
    const res = await post('/v1/sdk/activity', { user_id: 'victim', events: [{ action: 'lesson_complete' }, { action: 'session_minute' }] })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ accepted: 0, reason: 'identity_required' })
    expect(awards).toEqual([])

    seed({ existing: { external: 'victim', opted: true } })
    db.table('project_settings')[0].assistant_identity_secret_ref = 'vault-ref'
    await post('/v1/sdk/activity', { user_id: 'victim', events: [{ action: 'lesson_complete' }] })
    expect(awards).toEqual([])
  })

  it('credits nothing when it cannot read whether the project proves its users', async () => {
    db = makeFakeDb(
      {
        projects: [{ id: PROJECT, organization_id: ORG }],
        project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
        end_users: [{ id: 'eu-1', organization_id: ORG, external_user_id: 'u1', opted_in_to_rewards: true }],
      },
      { autoId: true, failRead: (t) => (t === 'host_auth_providers' ? 'pooler reset' : null) },
    )
    await post('/v1/sdk/activity', { user_id: 'u1', events: [{ action: 'session_minute' }] })
    expect(awards).toEqual([])
  })

  it('refuses a user token signed for someone else', async () => {
    seed({ existing: { external: 'victim', opted: true } })
    userTokenFor = 'attacker'
    const res = await post(
      '/v1/sdk/activity',
      { user_id: 'victim', events: [{ action: 'session_minute' }] },
      { 'X-Mushi-User-Token': 'signed' },
    )
    expect(res.status).toBe(403)
    expect(awards).toEqual([])
  })
})

describe('POST /v1/sdk/me/consent', () => {
  it('refuses the public key alone and leaves consent as it was', async () => {
    seed({ existing: { external: 'victim', opted: true } })
    const res = await post('/v1/sdk/me/consent', { user_id: 'victim', opted_in: false })
    expect(res.status).toBe(401)
    expect((await res.json()).error.code).toBe('IDENTITY_PROOF_REQUIRED')
    expect(optedOf('victim')).toBe(true)
  })

  it('refuses a token signed for someone else', async () => {
    seed({ existing: { external: 'victim', opted: true } })
    userTokenFor = 'attacker'
    const res = await post('/v1/sdk/me/consent', { user_id: 'victim', opted_in: false }, { 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(403)
    expect(optedOf('victim')).toBe(true)
  })

  it('changes consent for the proven person', async () => {
    seed({ existing: { external: 'me', opted: true } })
    userTokenFor = 'me'
    const res = await post('/v1/sdk/me/consent', { user_id: 'me', opted_in: false }, { 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(200)
    expect(optedOf('me')).toBe(false)
  })

  it('is rate limited and fails closed', async () => {
    seed({ existing: { external: 'me', opted: true } })
    userTokenFor = 'me'
    rateLimitError = { code: 'XX000', message: 'connection reset' }
    const res = await post('/v1/sdk/me/consent', { user_id: 'me', opted_in: false }, { 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(429)
    expect(optedOf('me')).toBe(true)
  })
})
