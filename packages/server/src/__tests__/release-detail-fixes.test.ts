/**
 * FILE: release-detail-fixes.test.ts
 * PURPOSE: GET /v1/admin/releases/:id names the release's fixes and, for a
 *          draft with no text, sends a plain list to start from. It never
 *          names a restricted report or another app's, and never offers the
 *          list once there is text.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000a-0000-4000-8000-000000000000'
const OTHER = '1000000b-0000-4000-8000-000000000000'
const REL = '2000000a-0000-4000-8000-000000000000'
const USER = '3000000a-0000-4000-8000-000000000000'
let db: FakeDb

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertTargetProjectAccess: async () => ({ ok: true, role: 'owner' }),
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  app = new Hono()
  ;(await import('../../supabase/functions/api/routes/releases.ts')).registerReleasesRoutes(app as never)
})

const report = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: P, title: null, summary: `Summary ${id}`, description: 'd', severity: 'high', restricted_at: null, ...over })

function seed(release: Record<string, unknown>) {
  db = makeFakeDb({
    releases: [{ id: REL, project_id: P, version: '1.4.0', title: 'v1.4.0', status: 'draft', body_md: '', fixed_report_ids: ['r1', 'r2', 'secret', 'foreign'], ...release }],
    release_credits: [],
    reports: [
      report('r1', { title: 'Login fails' }),
      report('r2'),
      report('secret', { title: 'Hidden hole', restricted_at: '2026-12-01T00:00:00Z' }),
      report('foreign', { title: 'Other app', project_id: OTHER }),
    ],
  })
}

async function get() {
  const res = await app.request(`/v1/admin/releases/${REL}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: { fixed_reports: unknown[]; plain_body?: string } }).data
}

describe('GET /v1/admin/releases/:id fixes', () => {
  beforeEach(() => seed({}))

  it('names the fixes, without a restricted report or another app', async () => {
    const d = await get()
    expect(d.fixed_reports).toEqual([
      { id: 'r1', title: 'Login fails', severity: 'high' },
      { id: 'r2', title: 'Summary r2', severity: 'high' },
    ])
    expect(JSON.stringify(d)).not.toMatch(/Hidden hole|Other app/)
  })

  it('offers a plain list for a draft with no text', async () => {
    expect((await get()).plain_body).toContain('Summary r2')
  })

  it('offers nothing once there is text, or on a published release', async () => {
    seed({ body_md: 'Written' })
    expect((await get()).plain_body).toBeUndefined()
    seed({ status: 'published' })
    expect((await get()).plain_body).toBeUndefined()
  })
})
