/**
 * FILE: packages/server/src/__tests__/merge-queue-proof.test.ts
 * PURPOSE: R4-2 (the lead, on the owner's delegation, 2026-12-10): queueing fixes with "Verify it's
 *          you" stores the person's proof on each queue row (the merge is then their verified
 *          decision) and records a verified read of each fix's head, which is what the merge queue
 *          and trains need for a high-risk fix. Without the check the queue still runs, unverified;
 *          an automated console never proves anything; a refused check queues nothing.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000cc'
const USER = '2000000f-0000-4000-8000-0000000000cc'
const FA = '3000000f-0000-4000-8000-0000000000c1'
const FB = '3000000f-0000-4000-8000-0000000000c2'

const mocks = vi.hoisted(() => ({
  proof: { ok: true, proofId: 'proof-q', method: 'mfa/webauthn' } as Record<string, unknown>,
  claims: [] as Array<Record<string, unknown>>,
}))
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: vi.fn(), keepAlive: <T,>(p: T) => p }))
vi.mock('../../supabase/functions/_shared/person-proof-db.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  claimPersonProof: async (_c: unknown, _db: unknown, opts: Record<string, unknown>) => (mocks.claims.push(opts), mocks.proof),
}))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, userCanAccessProject: async () => ({ allowed: true, role: 'owner' }) }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerMergeQueueRoutes } = await import('../../supabase/functions/api/routes/merge-queue.ts')
  app = new Hono()
  registerMergeQueueRoutes(app as never)
})

const attempt = (id: string, pr: number) => ({ id, project_id: P, pr_url: `https://github.com/acme/app/pull/${pr}`, pr_number: pr, merged_at: null, pr_state: 'open', commit_sha: `head-${pr}` })

beforeEach(() => {
  mocks.proof = { ok: true, proofId: 'proof-q', method: 'mfa/webauthn' }
  mocks.claims = []
  db = makeFakeDb({ fix_attempts: [attempt(FA, 11), attempt(FB, 12)], fix_merge_queue: [], fix_verified_reads: [] }, { autoId: true })
})

async function queue(body: Record<string, unknown>, ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0.0.0') {
  const res = await app.request('/v1/admin/merge-queue', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': ua }, body: JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('POST /v1/admin/merge-queue with "Verify it\'s you"', () => {
  it('claims one proof for the listed fixes, keeps it on each row and records a verified read of each head', async () => {
    const res = await queue({ fixIds: [FA, FB], personProof: true })
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ queued: 2, verified: true })
    expect(mocks.claims).toEqual([{ purpose: 'queue_merge', items: [FA, FB] }])
    expect(db.table('fix_merge_queue').map((r) => r.queued_proof_id)).toEqual(['proof-q', 'proof-q'])
    expect(db.table('fix_verified_reads').map((r) => [r.fix_attempt_id, r.head_sha, r.via])).toEqual([[FA, 'head-11', 'queue'], [FB, 'head-12', 'queue']])
  })

  it('without the check the queue still runs, unverified: no proof, no verified read', async () => {
    const res = await queue({ fixIds: [FA] })
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ queued: 1, verified: false })
    expect(mocks.claims).toEqual([])
    expect(db.table('fix_merge_queue')[0]!.queued_proof_id).toBeNull()
    expect(db.table('fix_verified_reads')).toEqual([])
  })

  it('each time a fix is queued, its row holds the check of that time', async () => {
    db = makeFakeDb({ fix_attempts: [attempt(FA, 11), attempt(FB, 12)], fix_merge_queue: [], fix_verified_reads: [] }, { autoId: true, uniques: { fix_merge_queue: ['fix_attempt_id'] } })
    await queue({ fixIds: [FA], personProof: true })
    expect(db.table('fix_merge_queue')).toMatchObject([{ queued_proof_id: 'proof-q' }])
    // Another person queues it again, without the check: the merge is then recorded as not verified.
    const res = await queue({ fixIds: [FA] })
    expect(res.json.data).toMatchObject({ queued: 1, verified: false })
    expect(db.table('fix_merge_queue')).toMatchObject([{ fix_attempt_id: FA, queued_proof_id: null }])
  })

  it('for upkeep, the verified read is for the commit the page showed', async () => {
    db.tables.fix_attempts = [{ ...attempt(FA, 11), agent: 'upkeep', commit_sha: 'a-newer-one' }]
    db.tables.skill_runs = [{ id: FA, kind: 'upkeep', head_sha: 'the-one-they-saw' }]
    expect((await queue({ fixIds: [FA], commits: { [FA]: 'the-one-they-saw' }, personProof: true })).json.data).toMatchObject({ queued: 1, verified: true })
    expect(db.table('fix_verified_reads').map((r) => r.head_sha)).toEqual(['the-one-they-saw'])
  })

  it('on a database without the column, a fix is queued without the check, and never with it', async () => {
    const older = (over: object) => makeFakeDb({ fix_attempts: [attempt(FA, 11)], fix_merge_queue: [], fix_verified_reads: [] }, { autoId: true, ...over })
    let writes = 0
    db = older({ failWrite: (t: string) => (t === 'fix_merge_queue' && writes++ === 0 ? { code: 'PGRST204', message: "Could not find the 'queued_proof_id' column" } : null) })
    expect((await queue({ fixIds: [FA] })).json.data).toMatchObject({ queued: 1, verified: false })
    expect('queued_proof_id' in db.table('fix_merge_queue')[0]!).toBe(false)
    writes = 0
    db = older({ failWrite: (t: string) => (t === 'fix_merge_queue' && writes++ === 0 ? { code: 'PGRST204', message: "Could not find the 'queued_proof_id' column" } : null) })
    expect((await queue({ fixIds: [FA], personProof: true })).status).toBeGreaterThanOrEqual(400)
    expect(db.table('fix_merge_queue')).toEqual([])
  })

  it('a refused check queues nothing and says why', async () => {
    mocks.proof = { ok: false, code: 'not_fresh' }
    const res = await queue({ fixIds: [FA], personProof: true })
    expect(res.status).toBe(403)
    expect(res.json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
    expect(db.table('fix_merge_queue')).toEqual([])
  })

  it('an automated console never proves anything: queued, unverified', async () => {
    const res = await queue({ fixIds: [FA], personProof: true, automationSignals: { webdriver: true, headless: false } })
    expect(res.status).toBe(200)
    expect(mocks.claims).toEqual([])
    expect(db.table('fix_verified_reads')).toEqual([])
  })
})
