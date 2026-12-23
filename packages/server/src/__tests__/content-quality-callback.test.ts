/**
 * The regeneration callback (POST /v1/content-quality/callback) checks the
 * signature first: until it matches, it reads only the issue's project and that
 * project's secret, and every refusal is the same answer. What could not be
 * read or saved answers 503, so the app can send the callback again.
 */
import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const h = vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  return { db: null as unknown }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.db }))
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => h.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), ensureSentry: vi.fn(), withSentry: (fn: unknown) => fn }))

const app = new Hono()
const routes = (await import('../../supabase/functions/api/routes/content-quality.ts')) as Record<string, unknown>
for (const [name, fn] of Object.entries(routes)) if (/^register\w*Routes?$/.test(name)) (fn as (a: Hono) => void)(app)

const ISSUE = '3000000c-0000-4000-8000-000000000000'
const PROJECT = '1000000a-0000-4000-8000-000000000000'
const SECRET = 'fake-signing-secret'
let db: FakeDb
let reads: string[]

function call(body: unknown, signature: string | null = `sha256=${createHmac('sha256', SECRET).update(JSON.stringify(body)).digest('hex')}`) {
  return app.fetch(new Request('https://api.test/v1/content-quality/callback', {
    method: 'POST', headers: signature === null ? {} : { 'X-Mushi-Signature': signature }, body: JSON.stringify(body),
  }))
}
const DONE = { issue_id: ISSUE, status: 'completed', result: { ok: true } }
const issue = () => db.tables.content_quality_issues![0]!

beforeEach(() => {
  reads = []
  h.db = db = makeFakeDb({
    content_quality_issues: [{ id: ISSUE, project_id: PROJECT, status: 'open', regen_result: null }],
    project_settings: [{ project_id: PROJECT, regen_webhook_secret: SECRET }],
  }, { failRead: (t) => { reads.push(t); return null } })
})

describe('POST /v1/content-quality/callback', () => {
  it('a signed callback is saved', async () => {
    expect((await call(DONE)).status).toBe(200)
    expect(issue().regen_result).toEqual({ ok: true })
  })

  it('without a signature nothing is read', async () => {
    expect((await call(DONE, null)).status).toBe(401)
    expect(reads).toEqual([])
  })

  it('an unknown issue, a project without a secret and a wrong signature get the same answer', async () => {
    const answers = [await call({ ...DONE, issue_id: '4000000d-0000-4000-8000-000000000000' }), await call(DONE, 'sha256=00')]
    db.tables.project_settings![0]!.regen_webhook_secret = null
    answers.push(await call(DONE))
    expect(await Promise.all(answers.map(async (r) => [r.status, await r.json()]))).toEqual(Array(3).fill([401, { error: 'Invalid signature' }]))
    expect(issue().regen_result).toBeNull()
  })

  it.each(['content_quality_issues', 'project_settings'])('%s cannot be read: 503, not a refusal', async (table) => {
    db.options.failRead = (t) => (t === table ? 'read refused' : null)
    expect((await call(DONE)).status).toBe(503)
  })

  it('a result that could not be saved is not called done', async () => {
    db.options.failWrite = () => 'write refused'
    expect((await call(DONE)).status).toBe(503)
  })
})
