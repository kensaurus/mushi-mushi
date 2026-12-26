/**
 * FILE: storage-stats-counts.test.ts
 * PURPOSE: GET /v1/admin/storage/stats counts a failing or degraded bucket from a check over 7 days
 *          old as unchecked, the rule the console page uses (lib/storageView currentHealth). Health
 *          checks run only when a person asks, so glot.it kept "failing" from a check 206 days old
 *          and lit the sidebar badge while the page said "Not checked yet" (walk r9 #36). Drives the
 *          real handler in api/routes/admin-ops.ts on an in-memory db.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = vi.fn()
  logger.child = () => logger
  return logger
})
const state = vi.hoisted(() => ({ db: null as unknown, ids: [] as string[] }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/ee-gate.ts', () => ({
  requireEeLicense: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveActiveEntitlement: async () => null,
}))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  enumerateAccessibleProjectIds: async () => state.ids,
  resolveOwnedProject: async () => ({ project: { id: state.ids[0], name: 'glot.it' } }),
}))

let routes: typeof import('../../supabase/functions/api/routes/admin-ops.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/admin-ops.ts')
})

type Handler = (c: unknown) => Promise<unknown> | unknown

async function answer(path: string): Promise<{ status: number; body: { ok: boolean; data: Record<string, unknown> } }> {
  const handlers = new Map<string, Handler>()
  const app = new Proxy({}, {
    get: (_t, method: string) => (path: string, ...h: Handler[]) => {
      if (method === 'get') handlers.set(path, h[h.length - 1]!)
    },
  })
  routes.registerAdminOpsRoutes(app as never)
  const vars: Record<string, unknown> = { userId: 'u1', authMethod: 'jwt' }
  const c = {
    req: { param: () => undefined, query: () => undefined, header: () => undefined, json: async () => ({}) },
    get: (k: string) => vars[k],
    set: (k: string, v: unknown) => { vars[k] = v },
    header: () => {},
    json: (body: unknown, status = 200) => ({ body, status }),
  }
  return (await handlers.get(path)!(c)) as Awaited<ReturnType<typeof answer>>
}

async function stats(rows: Array<Record<string, unknown>>): Promise<Record<string, unknown>> {
  state.ids = rows.map((r) => r.project_id as string)
  state.db = makeFakeDb({ project_storage_settings: rows, reports: [] })
  return (await answer('/v1/admin/storage/stats')).body.data
}

const DAY = 24 * 60 * 60 * 1000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const row = (id: string, health_status: string, last_health_check_at: string | null) => ({ project_id: id, provider: 's3', health_status, last_health_check_at, last_health_error: null })

describe('GET /v1/admin/storage/stats health counts (walk r9 #36)', () => {
  it('counts a failure or trouble from a check over 7 days old as unchecked', async () => {
    const d = await stats([row('g', 'failing', ago(206)), row('y', 'degraded', ago(10))])
    expect(d).toMatchObject({ failingCount: 0, degradedCount: 0, unknownCount: 2, healthyCount: 0 })
  })

  it('keeps a recent failure, a working bucket and a failure with no check time as they are', async () => {
    const d = await stats([row('a', 'failing', ago(1)), row('b', 'healthy', ago(300)), row('c', 'failing', null), row('e', 'degraded', ago(2))])
    expect(d).toMatchObject({ failingCount: 2, degradedCount: 1, healthyCount: 1, unknownCount: 0, neverProbedCount: 1 })
  })
})

describe('a read that failed', () => {
  it('is an error: never "0 screenshots" and never "built-in storage"', async () => {
    state.ids = ['a']
    const failing = (bad: string) => makeFakeDb({ project_storage_settings: [], reports: [] }, { failRead: (table: string) => (table === bad ? 'canceling statement due to statement timeout' : null) })
    state.db = failing('reports')
    expect((await answer('/v1/admin/storage/usage')).status).toBeGreaterThanOrEqual(500)
    state.db = failing('project_storage_settings')
    expect((await answer('/v1/admin/storage/stats')).status).toBeGreaterThanOrEqual(500)
    state.db = failing('none')
    expect((await answer('/v1/admin/storage/usage')).body.data).toEqual({ usage: [{ project_id: 'a', object_count: 0, last_write_at: null }] })
  })
})
