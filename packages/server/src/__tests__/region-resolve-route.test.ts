/**
 * FILE: region-resolve-route.test.ts
 * PURPOSE: GET /v1/region/resolve reads region_routing through the service
 *          client. The forward migration drops the client SELECT policy and
 *          revokes SELECT from every client role.
 *
 * DEPENDENCIES: vitest, hono, migration SQL, fake supabase client
 * USAGE: pnpm --filter @mushi-mushi/server exec vitest run src/__tests__/region-resolve-route.test.ts
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { finalPolicies } from './__fixtures__/migration-policies.ts'

const MIGRATION = '20261223120100_region_routing_reads.sql'
const migrationsDir = resolve(__dirname, '../../supabase/migrations')
const PROJECT_ID = '30000000-0000-4000-8000-000000000001'

const state = vi.hoisted(() => ({ db: null as FakeDb | null }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return { log: logger, createLogger: () => logger }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))

function sqlCode(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

describe('GET /v1/region/resolve', () => {
  let app: Hono
  let clearRegionCache: () => void

  beforeAll(async () => {
    ;(globalThis as { Deno?: { env: { get: (key: string) => string | undefined } } }).Deno = {
      env: { get: (key: string) => (key === 'MUSHI_CLUSTER_REGION' ? 'us' : undefined) },
    }
    const region = await import('../../supabase/functions/_shared/region.ts')
    clearRegionCache = region.clearRegionCache
    const discovery = await import('../../supabase/functions/api/routes/discovery.ts')
    app = new Hono()
    discovery.registerPreRegionDiscoveryRoutes(app as never)
  })

  beforeEach(() => {
    clearRegionCache()
    state.db = makeFakeDb({ region_routing: [{ project_id: PROJECT_ID, region: 'eu' }] })
  })

  it('returns the project region read by the service client', async () => {
    const from = vi.spyOn(state.db!, 'from')
    const res = await app.request(`/v1/region/resolve?project_id=${PROJECT_ID}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, region: 'eu', currentRegion: 'us' })
    expect(from).toHaveBeenCalledWith('region_routing')
  })

  it('answers 400 when project_id is missing and does not read the table', async () => {
    const from = vi.spyOn(state.db!, 'from')
    const res = await app.request('/v1/region/resolve')
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'MISSING_PROJECT_ID' } })
    expect(from).not.toHaveBeenCalled()
  })
})

describe('region_routing client select', () => {
  it('drops the client select policy and revokes select from every client role', () => {
    const policies = [...finalPolicies().values()].filter((p) => p.table === 'region_routing')
    expect(policies.filter((p) => p.name !== 'second_step_required')).toEqual([])
    const sql = readFileSync(resolve(migrationsDir, MIGRATION), 'utf8')
    const helm = readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations', MIGRATION), 'utf8')
    expect(helm).toBe(sql)
    const code = sqlCode(sql)
    expect(code).toContain('drop policy if exists region_routing_public_read on public.region_routing')
    expect(code).toContain('revoke select on public.region_routing from anon, authenticated, public')
  })
})
