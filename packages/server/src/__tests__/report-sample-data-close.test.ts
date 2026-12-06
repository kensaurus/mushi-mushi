/**
 * FILE: report-sample-data-close.test.ts
 * PURPOSE: "Sample data" (`sample_data`) closes a sample report silently: the new project's sample bug,
 *          "Send a test report" and the demo seed all say "dismiss it when you're done", and no reason
 *          fitted (user-walk 2026-12-06). A real report cannot be closed as sample data.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { closedReasonAllowed, silentClosedReason } from '../../supabase/functions/_shared/report-close-reasons.ts'

const P = '1000000d-0000-4000-8000-000000000001'
const SAMPLE = '2000000d-0000-4000-8000-000000000001'
const WIDGET = '2000000d-0000-4000-8000-000000000002'
const USER = '3000000d-0000-4000-8000-000000000001'

let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'apiKey')
    c.set('projectId', P)
    c.set('isOrgScopedKey', false)
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass, apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = {
    env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : k === 'SUPABASE_SERVICE_ROLE_KEY' ? 'srk' : undefined) },
  }
  const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
  app = new Hono()
  registerReportsRoutes(app as never)
})

beforeEach(() => {
  db = makeFakeDb({
    projects: [{ id: P, name: 'App', owner_id: USER }],
    reports: [
      {
        id: SAMPLE,
        project_id: P,
        source: 'widget',
        lane: 'bug',
        status: 'classified',
        reporter_token_hash: 'rk1_console',
        custom_metadata: { source: 'admin_test_report' },
        description: 'test report from the console',
        screenshot_url: 'https://example.test/s.png',
        created_at: '2026-10-23T00:00:00Z',
      },
      {
        id: WIDGET,
        project_id: P,
        source: 'widget',
        lane: 'bug',
        status: 'classified',
        reporter_token_hash: 'rk1_person',
        description: 'button dead',
        screenshot_url: 'https://example.test/s.png',
        created_at: '2026-10-23T00:00:00Z',
      },
    ],
  })
  // project_access_role answers as the database function does: the app's owner_id is its owner.
  db.rpc = (fn: string, args?: Record<string, unknown>) => {
    const owner = fn === 'project_access_role' && db.table('projects').some((p) => p.id === args?.p_project_id && p.owner_id === args?.p_user_id)
    const rpcResult = { data: owner ? 'owner' : null, error: null }
    const pending = Promise.resolve(rpcResult) as Promise<typeof rpcResult> & { maybeSingle: () => Promise<typeof rpcResult> }
    pending.maybeSingle = () => Promise.resolve(rpcResult)
    return pending as never
  }
})

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } }
  return { status: res.status, json }
}

describe('sample data close', () => {
  it('allows sample_data only on a report marked as a sample, and tells nobody', () => {
    for (const meta of ['mushi_sample', 'admin_test_report', 'mushi-marketing-seed']) {
      expect(closedReasonAllowed('sample_data', 'widget', meta)).toBe(true)
    }
    expect(closedReasonAllowed('sample_data', 'widget', null)).toBe(false)
    expect(closedReasonAllowed('sample_data', 'widget', 'sdk')).toBe(false)
    expect(closedReasonAllowed('sample_data', 'widget')).toBe(false)
    expect(silentClosedReason('sample_data')).toBe(true)
  })

  it('closes a "Send a test report" report as sample data, with no reporter message', async () => {
    const ok = await call('PATCH', `/v1/admin/reports/${SAMPLE}`, { status: 'dismissed', closed_reason: 'sample_data' })
    expect(ok.status).toBe(200)
    expect(db.table('reports').find((r) => r.id === SAMPLE)).toMatchObject({ status: 'dismissed', closed_reason: 'sample_data' })
    await new Promise((r) => setTimeout(r, 0))
    expect(db.table('reporter_notifications')).toEqual([])
  })

  it('refuses sample_data on a real report', async () => {
    const denied = await call('PATCH', `/v1/admin/reports/${WIDGET}`, { status: 'dismissed', closed_reason: 'sample_data' })
    expect(denied.status).toBe(400)
    expect(denied.json.error?.code).toBe('VALIDATION_ERROR')
    expect(db.table('reports').find((r) => r.id === WIDGET)?.status).toBe('classified')
  })
})
