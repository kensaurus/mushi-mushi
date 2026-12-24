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
/** Why an action is refused, by action; the rest is accepted. */
let refusals: Record<string, string> = {}
const questSteps: string[] = []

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
vi.mock('../../supabase/functions/_shared/reputation.ts', async (original) => ({
  countsAsQuestStep: (await original<typeof import('../../supabase/functions/_shared/reputation.ts')>()).countsAsQuestStep,
  awardPointsForEndUser: async (_db: unknown, opts: { action: string; identityVerified?: boolean }) => {
    awards.push({ action: opts.action, identityVerified: opts.identityVerified })
    return { pointsAwarded: 1, totalPoints: 1, rejectedReason: refusals[opts.action] ?? null, tierChanged: false }
  },
  basePointsFor: async () => null,
  invalidateRuleCache: () => {},
}))
vi.mock('../../supabase/functions/_shared/quest-tracker.ts', () => ({ evaluateQuestProgress: async (o: { action: string }) => void questSteps.push(o.action) }))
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

/** A yes as the server stores one: a flag without a time and a text is nobody's answer. */
const YES = { opted_in_to_rewards: true, rewards_consent_at: '2026-12-01T00:00:00.000Z', rewards_consent_text: 't1' }
const NO = { opted_in_to_rewards: false, rewards_consent_at: '2026-12-01T00:00:00.000Z', rewards_consent_text: 't1' }
const PROOF = { text_version: 't2', how: 'question' }

function seed(opts: { hostProvider?: boolean; existing?: { external: string; opted: boolean }; row?: Record<string, unknown> } = {}) {
  db = makeFakeDb(
    {
      projects: [{ id: PROJECT, organization_id: ORG }],
      project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
      host_auth_providers: opts.hostProvider ? [{ project_id: PROJECT, enabled: true }] : [],
      end_users: opts.existing
        ? [{ id: 'eu-1', organization_id: ORG, external_user_id: opts.existing.external, ...(opts.existing.opted ? YES : { opted_in_to_rewards: false }), ...opts.row }]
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
  questSteps.length = 0
  refusals = {}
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

  it('moves quests only by events that were accepted; an action whose rule is off still counts', async () => {
    seed({ existing: { external: 'u1', opted: true } })
    refusals = { daily: 'daily_cap:3', lifetime: 'lifetime_cap:1', proof: 'identity_unverified', no: 'not_opted_in', unread: 'consent_unread', lost: 'insert_error', off: 'rule_off' }
    const res = await post('/v1/sdk/activity', { user_id: 'u1', events: [...Object.keys(refusals), 'free'].map((action) => ({ action })) })
    expect(await res.json()).toMatchObject({ data: { accepted: 8, total: 8 } })
    await vi.waitFor(() => expect(questSteps).toEqual(['off', 'free']))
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
    const res = await post('/v1/sdk/activity', { user_id: 'victim', opted_in: true, consent: PROOF, events: [{ action: 'session_minute' }] })
    expect(res.status).toBe(200)
    expect((await res.json()).data.reason).toBe('consent_needs_identity')
    expect(optedOf('victim')).toBe(false)
    expect(awards).toEqual([])
  })

  it('does not opt an existing person out without proof', async () => {
    seed({ existing: { external: 'victim', opted: true } })
    await post('/v1/sdk/activity', { user_id: 'victim', opted_in: false, events: [{ action: 'session_minute' }] })
    expect(optedOf('victim')).toBe(true)
    expect(awards).toEqual([])
  })

  it('lets a person who proves who they are change their consent', async () => {
    seed({ existing: { external: 'me', opted: false } })
    userTokenFor = 'me'
    const res = await post(
      '/v1/sdk/activity',
      { user_id: 'me', opted_in: true, consent: PROOF, events: [{ action: 'session_minute' }] },
      { 'X-Mushi-User-Token': 'signed' },
    )
    expect(res.status).toBe(201)
    expect(optedOf('me')).toBe(true)
    expect(awards).toEqual([{ action: 'session_minute', identityVerified: true }])
  })

  it('records consent for a person this request creates', async () => {
    const res = await post('/v1/sdk/activity', { user_id: 'new-person', opted_in: true, consent: PROOF, events: [{ action: 'session_minute' }] })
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
        end_users: [{ id: 'eu-1', organization_id: ORG, external_user_id: 'u1', ...YES }],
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

const signed = { 'X-Mushi-User-Token': 'signed', 'X-Mushi-SDK-Package': '@mushi-mushi/web', 'X-Mushi-SDK-Version': '9.9.9' }
const batch = (over: Record<string, unknown> = {}) =>
  post('/v1/sdk/activity', { user_id: 'me', events: [{ action: 'session_minute' }], ...over }, signed)
const me = () => db.table('end_users').find((r) => r.external_user_id === 'me')!

describe('an answer counts only with its proof', () => {
  beforeEach(() => { userTokenFor = 'me' })

  it('a yes keeps the time, the text, the SDK and how it was asked, and a later batch leaves them', async () => {
    seed({ existing: { external: 'me', opted: false } })
    expect((await batch({ opted_in: true, consent: PROOF })).status).toBe(201)
    expect(me()).toMatchObject({ opted_in_to_rewards: true, rewards_consent_text: 't2', rewards_consent_how: 'question', rewards_consent_sdk: '@mushi-mushi/web@9.9.9' })
    me().rewards_consent_at = '2026-12-02T00:00:00.000Z'
    expect((await batch({ opted_in: true, consent: { ...PROOF, text_version: 't3' } })).status).toBe(201)
    expect(me()).toMatchObject({ rewards_consent_at: '2026-12-02T00:00:00.000Z', rewards_consent_text: 't2' })
  })

  it('a yes without the text version is not stored, and nothing is recorded', async () => {
    seed({ existing: { external: 'me', opted: false } })
    const res = await batch({ opted_in: true })
    expect((await res.json()).data).toMatchObject({ accepted: 0, reason: 'consent_text_missing' })
    expect(me().opted_in_to_rewards).toBe(false)
    expect(awards).toEqual([])
  })

  it('a yes from before the proof does not count until they answer', async () => {
    seed({ existing: { external: 'me', opted: true }, row: { rewards_consent_at: null, rewards_consent_text: null } })
    expect((await (await batch()).json()).data).toMatchObject({ accepted: 0, reason: 'not_opted_in' })
    expect((await batch({ opted_in: true, consent: PROOF })).status).toBe(201)
    expect(awards).toHaveLength(1)
  })

  it("a no stays a no when another device still sends its yes", async () => {
    seed({ existing: { external: 'me', opted: false }, row: NO })
    const res = await batch({ opted_in: true, consent: PROOF })
    expect((await res.json()).data).toMatchObject({ accepted: 0, reason: 'declined' })
    expect(me()).toMatchObject(NO)
    expect(awards).toEqual([])
  })

  it('a batch may take a yes back', async () => {
    seed({ existing: { external: 'me', opted: true } })
    expect((await (await batch({ opted_in: false })).json()).data).toMatchObject({ accepted: 0, reason: 'declined' })
    expect(me().opted_in_to_rewards).toBe(false)
  })

  it('the consent route changes a no into a yes, and wants the text version for it', async () => {
    seed({ existing: { external: 'me', opted: false }, row: NO })
    const bare = await post('/v1/sdk/me/consent', { user_id: 'me', opted_in: true }, signed)
    expect(bare.status).toBe(422)
    expect((await bare.json()).error.code).toBe('CONSENT_TEXT_REQUIRED')
    expect(me()).toMatchObject(NO)
    expect((await post('/v1/sdk/me/consent', { user_id: 'me', opted_in: true, consent: { ...PROOF, how: 'app' } }, signed)).status).toBe(200)
    expect(me()).toMatchObject({ opted_in_to_rewards: true, rewards_consent_text: 't2', rewards_consent_how: 'app' })
  })
})

describe('GET /v1/sdk/me/consent', () => {
  const read = (headers: Record<string, string> = {}, userId = 'me') =>
    app.request(`/v1/sdk/me/consent?userId=${userId}`, { headers })

  it('tells a proven person what they answered', async () => {
    seed({ existing: { external: 'me', opted: false }, row: NO })
    userTokenFor = 'me'
    expect((await (await read(signed)).json()).data).toEqual({ answer: 'no', text_version: 't1' })
  })

  it('says the same without proof for a known and an unknown person', async () => {
    seed({ existing: { external: 'me', opted: true } })
    for (const headers of [{}, signed] as Array<Record<string, string>>) {
      const known = await read(headers)
      const unknown = await read(headers, 'nobody')
      expect(known.status).toBe(401)
      expect(await known.json()).toEqual(await unknown.json())
    }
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
