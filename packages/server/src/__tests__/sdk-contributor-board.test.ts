/**
 * FILE: packages/server/src/__tests__/sdk-contributor-board.test.ts
 * PURPOSE: GET /v1/sdk/hall-of-fame and GET /v1/sdk/me/credits run on the public
 *          SDK key and read org-wide people. They answer only for people this
 *          project has seen; the board also needs the person's yes to rewards.
 */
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

describe('GET /v1/sdk/me/credits', () => {
  it('answers for a user id this project has seen', async () => {
    const { body } = await get('/v1/sdk/me/credits', { 'x-mushi-user-id': 'ext-yes' })
    expect(body.data.map((r: Row) => r.id)).toEqual(['credit-yes'])
  })

  it('treats a user id only another app has seen as unknown', async () => {
    expect((await get('/v1/sdk/me/credits', { 'x-mushi-user-id': 'ext-other' })).body.data).toEqual([])
  })
})
