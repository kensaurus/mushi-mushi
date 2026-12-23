/**
 * FILE: packages/server/src/__tests__/sdk-contributor-board.test.ts
 * PURPOSE: GET /v1/sdk/hall-of-fame and GET /v1/sdk/me/credits run on the public
 *          SDK key and read org-wide people. They answer only for people this
 *          project has seen; the board also needs the person's yes to rewards.
 */
import { createHash, createHmac } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const OTHER_PROJECT = '1000000b-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'

let db: FakeDb
let overBudget = false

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
      await next()
    },
    jwtAuth: pass,
    adminOrApiKey: () => pass,
  }
})

// A token verifies as `ok:<external id>`; anything else is unusable or old.
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyEndUserToken: async (_db: unknown, _p: string, raw?: string) =>
    raw?.startsWith('ok:') ? { endUserId: raw.slice(7), externalUserId: raw.slice(3), organizationId: ORG } : null,
  checkEndUserToken: async (_db: unknown, _p: string, raw?: string) => (raw?.startsWith('ok:') ? { externalUserId: raw.slice(3) } : null),
  recentlySignedSubject: async () => null,
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')
  const { registerReleasesRoutes } = await import('../../supabase/functions/api/routes/releases.ts')
  app = new Hono()
  registerRewardsRoutes(app as never)
  registerReleasesRoutes(app as never)
}, 60_000)

const person = (id: string, points: number, over: Row = {}): Row => ({
  end_user_id: id,
  organization_id: ORG,
  total_points: points,
  points_30d: points,
  end_users: { display_name: `Name ${id}`, email_hash: `hash-${id}`, opted_in_to_rewards: true, anti_fraud_flags: [], ...over },
  reward_tiers: null,
})
const seenIn = (projectId: string, id: string): Row => ({ project_id: projectId, end_user_id: id })

beforeEach(() => {
  overBudget = false
  db = makeFakeDb(
    {
      projects: [{ id: PROJECT, organization_id: ORG, name: 'App' }],
      end_user_points: [
        person('no-answer', 90, { opted_in_to_rewards: false }),
        person('other-app', 80),
        person('flagged', 70, { anti_fraud_flags: ['velocity'] }),
        person('yes', 60),
        person('yes-too', 50),
      ],
      end_user_sessions: [
        ...['no-answer', 'flagged', 'yes', 'yes-too'].map((id) => seenIn(PROJECT, id)),
        seenIn(OTHER_PROJECT, 'other-app'),
      ],
      reports: [],
      project_settings: [],
      host_auth_providers: [],
      reward_payout_accounts: [],
      reward_payouts: [],
      end_users: [
        { id: 'yes', organization_id: ORG, external_user_id: 'ext-yes' },
        { id: 'other-app', organization_id: ORG, external_user_id: 'ext-other' },
      ],
      release_credits: ['yes', 'other-app'].map((id) => ({
        id: `credit-${id}`,
        end_user_id: id,
        display_name_at_time: `Name ${id}`,
        notified_at: null,
        releases: { project_id: PROJECT, version: '1.0.0' },
      })),
    },
    { rpcError: (fn) => (overBudget && fn === 'scoped_rate_limit_claim' ? { code: 'P0001', message: 'rate_limit_exceeded' } : null) },
  )
})

const get = async (path: string, headers: Record<string, string> = {}) => {
  const res = await app.request(path, { headers })
  return { status: res.status, body: await res.json() }
}

describe('GET /v1/sdk/hall-of-fame', () => {
  it('shows only people who said yes and whom this project has seen', async () => {
    const { body } = await get('/v1/sdk/hall-of-fame')
    expect(body.data.map((r: Row) => r.display_name)).toEqual(['Name yes', 'Name yes-too'])
  })

  it('never sends anything made from an email address', async () => {
    const { body } = await get('/v1/sdk/hall-of-fame')
    expect(body.data.map((r: Row) => r.email_hash)).toEqual([null, null])
    expect(JSON.stringify(body)).not.toContain('hash-')
  })

  it('keeps to the limit, also when it is not a number or below one', async () => {
    const count = async (limit: string) => (await get(`/v1/sdk/hall-of-fame?limit=${limit}`)).body.data.length
    expect([await count('1'), await count('-5'), await count('abc')]).toEqual([1, 1, 2])
  })

  it('answers 429 over the read budget', async () => {
    overBudget = true
    expect((await get('/v1/sdk/hall-of-fame')).status).toBe(429)
  })
})

describe('GET /v1/sdk/me/payout/status', () => {
  const status = (headers: Record<string, string> = {}, user = 'ext-yes') => get(`/v1/sdk/me/payout/status?userId=${user}`, headers)
  beforeEach(() => {
    for (const id of ['yes', 'other-app']) db.table('reward_payout_accounts').push({ end_user_id: id, kyc_status: 'verified' })
  })

  it('answers only with proof that the caller is that person', async () => {
    expect(await status()).toMatchObject({ status: 401, body: { error: { code: 'IDENTITY_PROOF_REQUIRED' } } })
    expect((await status({ 'X-Mushi-User-Token': 'ok:ext-other' })).status).toBe(403)
    expect(await status({ 'X-Mushi-User-Token': 'ok:ext-yes' })).toMatchObject({ status: 200, body: { data: { kyc_status: 'verified' } } })
  })

  it('knows nobody whom only another app has seen', async () => {
    expect((await status({ 'X-Mushi-User-Token': 'ok:ext-other' }, 'ext-other')).body.data).toEqual({ kyc_status: 'not_started', payouts: [] })
  })

  it('has a call budget', async () => {
    overBudget = true
    expect((await status()).status).toBe(429)
  })
})

describe('GET /v1/sdk/me/credits', () => {
  it('answers for a user id this project has seen', async () => {
    const { body } = await get('/v1/sdk/me/credits', { 'x-mushi-user-id': 'ext-yes' })
    expect(body.data.map((r: Row) => r.id)).toEqual(['credit-yes'])
  })

  it('treats a user id only another app has seen as unknown', async () => {
    expect((await get('/v1/sdk/me/credits', { 'x-mushi-user-id': 'ext-other' })).body.data).toEqual([])
  })

  const TOKEN = 'mushi_device-token'
  const KEY = 'mushi_public'
  const digest = createHash('sha256').update(TOKEN).digest('hex')
  const signed = (): Record<string, string> => {
    const ts = String(Date.now())
    return {
      'X-Mushi-Api-Key': KEY,
      'X-Reporter-Token-Hash': digest,
      'X-Reporter-Ts': ts,
      'X-Reporter-Hmac': createHmac('sha256', KEY).update(`${PROJECT}.${ts}.${digest}`).digest('hex'),
    }
  }
  const ofDevice = async (endUserId: string) => {
    const { reporterKey } = await import('../../supabase/functions/_shared/reporter-token.ts')
    db.table('reports').push({ id: `r-${endUserId}`, project_id: PROJECT, reporter_token_hash: await reporterKey(TOKEN), end_user_id: endUserId, created_at: '2026-12-01T00:00:00Z' })
  }

  it('finds the same person by the signed digest and by the raw token of older callers', async () => {
    await ofDevice('yes')
    const bySignature = await get('/v1/sdk/me/credits', signed())
    const byToken = await get('/v1/sdk/me/credits', { 'X-Mushi-Reporter-Token': TOKEN })
    expect(bySignature.body.data.map((r: Row) => r.id)).toEqual(['credit-yes'])
    expect(byToken).toEqual(bySignature)
  })

  it('refuses a forged signature, also with a raw token beside it', async () => {
    await ofDevice('yes')
    const res = await get('/v1/sdk/me/credits', { ...signed(), 'X-Reporter-Hmac': 'a'.repeat(64), 'X-Mushi-Reporter-Token': TOKEN })
    expect(res).toMatchObject({ status: 401, body: { error: { code: 'INVALID_HMAC' } } })
  })

  it('answers a user token of somebody else, or an unusable one, the way /me/points does', async () => {
    for (const token of ['ok:ext-other', 'old']) {
      const headers = { 'x-mushi-user-id': 'ext-yes', 'X-Mushi-User-Token': token }
      const credits = await get('/v1/sdk/me/credits', headers)
      expect(credits).toMatchObject({ status: 403, body: { error: { code: 'IDENTITY_SUBJECT_MISMATCH' } } })
      expect(await get('/v1/sdk/me/points', headers)).toEqual(credits)
    }
    expect((await get('/v1/sdk/me/credits', { 'x-mushi-user-id': 'ext-yes', 'X-Mushi-User-Token': 'ok:ext-yes' })).status).toBe(200)
  })

  it('after a sign-out, the token of a shared browser does not open the last person\'s credits', async () => {
    const person = '3000000a-0000-4000-8000-000000000000'
    await ofDevice(person)
    db.table('end_users').push({ id: person, organization_id: ORG, external_user_id: `ext-${person}`, jwt_verified_at: '2026-12-01T00:00:00Z' })
    db.table('project_settings').push({ project_id: PROJECT, assistant_identity_secret_ref: 'vault://s' })
    db.table('release_credits').push({ id: 'credit-person', end_user_id: person, notified_at: null, releases: { project_id: PROJECT } })
    for (const device of [signed(), { 'X-Mushi-Reporter-Token': TOKEN }]) {
      expect((await get('/v1/sdk/me/credits', device)).body.data).toEqual([])
      expect((await get('/v1/sdk/me/credits', { ...device, 'X-Mushi-User-Token': `ok:ext-${person}` })).body.data).toHaveLength(1)
    }
  })

  it('over the read budget: 429 with Retry-After on every /me read, before any lookup', async () => {
    overBudget = true
    const from = vi.spyOn(db, 'from')
    for (const headers of [{ 'x-mushi-user-id': 'ext-yes' }, signed(), { 'X-Mushi-Reporter-Token': TOKEN }]) {
      const res = await app.request('/v1/sdk/me/credits', { headers: headers as Record<string, string> })
      expect([res.status, res.headers.get('Retry-After')]).toEqual([429, '60'])
    }
    expect(from).not.toHaveBeenCalled()
    for (const path of ['/v1/sdk/me/points', '/v1/sdk/me/tier', '/v1/sdk/me/history', '/v1/sdk/hall-of-fame']) {
      const res = await app.request(`${path}?userId=ext-yes`)
      expect([path, res.status, res.headers.get('Retry-After')]).toEqual([path, 429, '60'])
    }
  })
})
