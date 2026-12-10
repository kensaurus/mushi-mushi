/**
 * FILE: packages/server/src/__tests__/promise-health-coverage.test.ts
 * PURPOSE: One number for breakdown coverage (ADR 0131 N4, owner's review 2026-12-09 P0-1/P1-8).
 *          Promise health's `breakdown_coverage` and Home's "Where flow breaks" coverage line read
 *          the same rows (Bugs lane, not dismissed, real reports, the same 7-day window start) and
 *          count them with the same function, so on one database they show the same share.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }) => c.json({ ok: false }, 500),
  parseUuidParam: (c: { req: { param: (k: string) => string } }) => ({ ok: true, value: c.req.param('id') }),
  userCanAccessProject: async () => ({ allowed: true, role: 'member' }),
}))

const P = '2000000b-0000-4000-8000-000000000000'
const OWNER = '9000000a-0000-4000-8000-000000000000'
const day = 86_400_000
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString()

let n = 0
const report = (over: Record<string, unknown>) => {
  const experience = (over.experience ?? {}) as { source?: string }
  return {
    id: `r${++n}`,
    project_id: P,
    lane: 'bug',
    status: 'new',
    created_at: at(1),
    area_tag: 'Checkout',
    eb_primary: null,
    reporter_kind: 'end_user',
    custom_metadata: {},
    // The fake returns whole rows and ignores select aliases: the alias promise health selects.
    eb_source: experience.source ?? null,
    intent: null,
    ...over,
  }
}

const SEED = [
  report({ eb_primary: 'mis', experience: { source: 'stage2' } }),
  report({ eb_primary: 'exp', experience: { source: 'stage1' } }),
  report({ eb_primary: 'none', experience: { source: 'check_rule' } }),
  report({}),
  report({}),
  // Neither counts these: a Signal, a dismissed report, the owner's sample, older than the window.
  report({ lane: 'signal', eb_primary: 'ack', experience: { source: 'signal_rule' } }),
  report({ status: 'dismissed' }),
  report({ custom_metadata: { source: 'mushi_sample' } }),
  report({ created_at: at(9) }),
]

let health: typeof import('../../supabase/functions/_shared/promise-health.ts')
let healthDb: typeof import('../../supabase/functions/_shared/promise-health-db.ts')
let heat: typeof import('../../supabase/functions/api/routes/experience-heat.ts')
let rollout: typeof import('../../supabase/functions/_shared/rollout.ts')
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OWNER : undefined) } })
  health = await import('../../supabase/functions/_shared/promise-health.ts')
  healthDb = await import('../../supabase/functions/_shared/promise-health-db.ts')
  heat = await import('../../supabase/functions/api/routes/experience-heat.ts')
  rollout = await import('../../supabase/functions/_shared/rollout.ts')
})

function db() {
  rollout.resetRolloutCache()
  return makeFakeDb({ reports: SEED, release_flags: [], project_settings: [{ project_id: P, release_ring: 0 }], projects: [{ id: P, owner_id: OWNER }] })
}

async function homeCoverage(): Promise<{ total: number; missing: number }> {
  state.db = db()
  let handler: ((c: unknown) => Promise<unknown>) | null = null
  heat.registerExperienceHeatRoutes({ get: (_p: string, ...h: Array<(c: unknown) => Promise<unknown>>) => { handler = h[h.length - 1]! } } as never)
  const res = (await handler!({
    req: { param: () => P, query: () => undefined },
    get: () => 'u1',
    json: (b: unknown) => b,
  })) as { data: { coverage: { total: number; missing: number } } }
  return res.data.coverage
}

describe('breakdown coverage: one number on Home and in promise health', () => {
  it('reads the Bugs-list rows only and shares Home\'s count', async () => {
    const inputs = await healthDb.loadPromiseHealthInputs(db() as never, P)
    expect(inputs.reports).toHaveLength(5)
    const h = health.buildPromiseHealth(inputs, new Date())
    const m = h.promises.flatMap((p) => p.metrics).find((x) => x.id === 'breakdown_coverage')!
    expect(m).toMatchObject({ value: 0.6, of: 5 })
    // Of the three with a breakdown, Stage 1's is a first read; stage 2's and the check rule's are checked (review r3 P0-1.3).
    expect(m.detail).toEqual({ first_read: 1, checked: 2 })

    const home = await homeCoverage()
    expect(home.total).toBe(5)
    expect((home.total - home.missing) / home.total).toBe(m.value)
  })
})
