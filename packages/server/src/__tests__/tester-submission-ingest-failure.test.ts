/**
 * FILE: packages/server/src/__tests__/tester-submission-ingest-failure.test.ts
 * PURPOSE: POST /v1/tester/submissions must not keep a submission, or tell the
 *          tester it succeeded, when ingestReport could not store the report.
 */
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'user-1')
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

const P = '10000000-0000-4000-8000-000000000001'
const APP = '20000000-0000-4000-8000-000000000001'
const TESTER = '30000000-0000-4000-8000-000000000001'
const DESCRIPTION = 'The save button on the settings page does nothing.'

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
  app = new Hono()
  registerTesterMarketplaceRoutes(app as never)
})

function seed(failReports = false) {
  db = makeFakeDb({
    mushi_testers: [{ id: TESTER, auth_user_id: 'user-1', country_code: 'US', public_handle: 'h', created_at: '2026-06-01T00:00:00Z' }],
    published_apps: [{ id: APP, project_id: P, slug: 'shop', name: 'Shop', visibility: 'public', sentry_dsn: null }],
    tester_app_subscriptions: [{ tester_id: TESTER, app_id: APP, status: 'active' }],
    tester_submissions: [],
    published_app_bounties: [],
    mushi_runtime_config: [],
    reports: [],
    processing_queue: [],
    projects: [{ id: P, owner_id: 'owner-1' }],
    project_settings: [],
  }, {
    autoId: true,
    failWrite: failReports ? (table, op) => (table === 'reports' && op === 'insert' ? 'reports insert failed' : null) : undefined,
  })
}

beforeEach(() => seed())

const post = (body: Record<string, unknown>) =>
  app.request('/v1/tester/submissions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('POST /v1/tester/submissions when the report cannot be filed', () => {
  it('keeps the submission and files a report when ingest succeeds', async () => {
    const res = await post({ appId: APP, title: 'Save fails', description: DESCRIPTION })
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ ok: true, data: { title: 'Save fails', description: DESCRIPTION, status: 'pending' } })
    expect(db.table('tester_submissions')).toHaveLength(1)
    expect(db.table('reports')).toHaveLength(1)
    expect(db.table('tester_submissions')[0]?.report_id).toBe(db.table('reports')[0]?.id)
  })

  it('drops the submission and answers 503 DB_ERROR when the report cannot be stored', async () => {
    seed(true)
    const res = await post({ appId: APP, title: 'Save fails', description: DESCRIPTION })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'DB_ERROR' } })
    expect(db.table('tester_submissions')).toEqual([])
    expect(db.table('reports')).toEqual([])
  })

  it('drops the submission and answers 400 when ingestReport refuses the report', async () => {
    const res = await post({ appId: APP, title: 'Too long', description: 'x'.repeat(5001) })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: expect.any(String) } })
    expect(db.table('tester_submissions')).toEqual([])
    expect(db.table('reports')).toEqual([])
  })
})
