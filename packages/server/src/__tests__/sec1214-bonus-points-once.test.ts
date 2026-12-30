/**
 * FILE: packages/server/src/__tests__/sec1214-bonus-points-once.test.ts
 * PURPOSE: POST /v1/admin/rewards/bonus-points counts a bonus once. The
 *          end_user_activity insert's trigger (private.apply_activity_points,
 *          migration 20260517000000) adds the points to end_user_points
 *          atomically; the route must not add them again.
 *
 * Security pass 2026-12-14: the route read the (already updated) total and
 * upserted it plus the points again, so every bonus counted twice, and two
 * calls at once could overwrite each other's totals.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const writes: Array<{ table: string; op: string; value: unknown }> = []
let writerAllowed = true

function fakeDb() {
  let table = ''
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'limit', 'in', 'order']) chain[m] = () => chain
  chain.single = async () => ({ data: table === 'end_users' ? { id: 'eu-1' } : null, error: null })
  chain.maybeSingle = async () => ({ data: table === 'end_user_points' ? { total_points: 700 } : null, error: null })
  chain.insert = async (value: unknown) => {
    writes.push({ table, op: 'insert', value })
    return { data: null, error: null }
  }
  chain.upsert = async (value: unknown) => {
    writes.push({ table, op: 'upsert', value })
    return { data: null, error: null }
  }
  return {
    from: (t: string) => {
      table = t
      return chain
    },
    rpc: async () => ({ data: null, error: null }),
  }
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  adminOrApiKey: () => async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'admin-1')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) =>
    c.json({ ok: false, error: { code, message } }, status),
  resolveAccessibleOrg: async () => ({ ok: true, organizationId: 'org-1', role: writerAllowed ? 'owner' : 'member' }),
  requestedProjectId: (c: { req: { header: (n: string) => string | undefined } }) => c.req.header('x-mushi-project-id') ?? null,
}))
vi.mock('../../supabase/functions/_shared/entitlements.ts', () => ({
  organizationHasPlanFeature: async () => true,
}))

vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { registerRewardsRoutes, BONUS_POINTS_MAX_PER_CALL } = await import('../../supabase/functions/api/routes/rewards.ts')

function award(points: number) {
  const a = new Hono()
  registerRewardsRoutes(a as never)
  return a.request('/v1/admin/rewards/bonus-points', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ end_user_id: '00000000-0000-4000-8000-000000000001', points, reason: 'helpful report' }),
  })
}

beforeEach(() => {
  writes.length = 0
  writerAllowed = true
})

describe('POST /v1/admin/rewards/bonus-points', () => {
  it('writes the activity row only; the trigger owns the totals', async () => {
    const res = await award(200)
    expect(res.status).toBe(200)
    expect(writes.map((w) => `${w.table}:${w.op}`)).toEqual(['end_user_activity:insert'])
    expect(await res.json()).toMatchObject({ ok: true, data: { points_awarded: 200, new_total: 700 } })
  })

  it('refuses more than the per-call limit', async () => {
    expect((await award(BONUS_POINTS_MAX_PER_CALL + 1)).status).toBe(422)
    expect(writes).toEqual([])
  })

  it('refuses a caller who may not change the rewards program, before any write', async () => {
    writerAllowed = false
    const res = await award(10)
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(writes).toEqual([])
  })
})
