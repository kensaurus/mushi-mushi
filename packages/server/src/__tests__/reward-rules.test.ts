/**
 * FILE: packages/server/src/__tests__/reward-rules.test.ts
 * PURPOSE: Which point rule counts for an app, and what the rule routes save and show.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return { apiKeyAuth: pass, jwtAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status),
  resolveAccessibleOrg: async () => ({ ok: true, organizationId: TEAM, role: 'owner' }),
}))
vi.mock('../../supabase/functions/_shared/entitlements.ts', () => ({ organizationHasPlanFeature: async () => true }))
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')

const TEAM = 'team-1'
const APP = '00000000-0000-4000-8000-000000000001'
const FOREIGN_APP = '00000000-0000-4000-8000-000000000009'

const app = new Hono()
registerRewardsRoutes(app as never)
const send = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

beforeEach(() => {
  db = makeFakeDb({
    projects: [{ id: APP, organization_id: TEAM }, { id: FOREIGN_APP, organization_id: 'team-2' }],
    reward_rules: [],
  }, { autoId: true })
})

describe('PUT /v1/admin/rewards/rules', () => {
  const rule = { action: 'report.submitted', base_points: 10 }

  it('saves a rule for an app of the team and one for the whole team', async () => {
    expect((await send('PUT', '/v1/admin/rewards/rules', [{ ...rule, project_id: APP }, { ...rule, project_id: null }])).status).toBe(200)
    expect(db.table('reward_rules').map((r) => [r.organization_id, r.project_id])).toEqual([[TEAM, APP], [TEAM, null]])
  })

  it('saves nothing when one of the rules names an app of another team', async () => {
    const res = await send('PUT', '/v1/admin/rewards/rules', [{ ...rule, project_id: APP }, { ...rule, project_id: FOREIGN_APP }])
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } })
    expect(db.table('reward_rules')).toEqual([])
  })
})
