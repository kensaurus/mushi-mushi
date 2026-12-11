/**
 * FILE: packages/server/src/__tests__/acceptance-approval-paths.test.ts
 * PURPOSE: D20: an acceptance check counts for E4 only once a person approved it
 *          (`acceptance_approved_by/_at`). Since 2026-12-11 (the lead, on the owner's delegation)
 *          that approval follows the rule of every person decision (acceptance-approval.ts):
 *          refused for an AI agent's own account, for a console that reports automation, and for
 *          anyone without a fresh passkey or authenticator check (an API key never has one).
 *          Three routes write it, each tested the same way, with the real proof claim:
 *            - the bug page's Approve (POST …/acceptance-check/approve, api-more);
 *            - the QA review queue (PATCH …/inventory/:pid/stories/:id/approval, api-ext; the CLI's
 *              `mushi tdd approve` and MCP's approve_qa_story reach it with an API key);
 *            - turning a check on from QA Coverage (PATCH …/qa-stories/:sid, api-ext).
 *          A refusal writes nothing. Other stories, a rejection, turning a check off, and a check a
 *          person approved already need no proof (the first approval stands).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  requireApiKeyScope: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/inventory-guards.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  assertProjectScope: async (c: { get: (k: string) => unknown }) => ({ ok: true, userId: c.get('userId'), authMethod: c.get('authMethod') }),
}))
vi.mock('../../supabase/functions/api/shared.ts', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ownedProjectIds: async () => [P],
  userCanAccessProject: async () => ({ allowed: true, role: 'member' }),
}))

const P = '3000000e-0000-4000-8000-000000000000'
const R = '4000000e-0000-4000-8000-000000000000'
const CHECK = '5000000e-0000-4000-8000-000000000001'
const OTHER = '5000000e-0000-4000-8000-000000000002'
const PERSON = '6000000e-0000-4000-8000-000000000000'
const AGENT = '6000000e-0000-4000-8000-0000000000a9'
const SESSION = '7000000e-0000-4000-8000-000000000000'

let HonoCtor: typeof import('hono').Hono
let inventory: typeof import('../../supabase/functions/api/routes/inventory.ts')
let qa: typeof import('../../supabase/functions/api/routes/qa-coverage.ts')
let acceptance: typeof import('../../supabase/functions/api/routes/acceptance-checks.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_AGENT_USER_IDS' ? AGENT : undefined) } }
  HonoCtor = (await import('hono')).Hono
  inventory = await import('../../supabase/functions/api/routes/inventory.ts')
  qa = await import('../../supabase/functions/api/routes/qa-coverage.ts')
  acceptance = await import('../../supabase/functions/api/routes/acceptance-checks.ts')
}, 60_000)

const story = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: P, name: 'x', approval_status: 'pending_review', enabled: false, acceptance_check: true, origin_report_id: R,
  browser_provider: 'firecrawl_actions', acceptance_baseline_status: null, acceptance_approved_by: null, acceptance_approved_at: null, ...over,
})

/** What claim_person_proof answers (migration 20261216180000); the real claimPersonProof calls it. */
let claimAnswer: Record<string, unknown>
beforeEach(() => {
  claimAnswer = { ok: true, proof_id: 'proof-1' }
  db = makeFakeDb(
    { qa_stories: [story(CHECK), story(OTHER, { acceptance_check: false, origin_report_id: null })], qa_story_runs: [] } as never,
    {
      autoId: true,
      rpc: (fn: string) => (fn === 'claim_person_proof' ? claimAnswer : fn === 'person_factors' ? [{ id: 'f1', type: 'totp', created_at: '2026-12-01T00:00:00Z', counts: true }] : null),
    },
  )
})

type Caller = { authMethod?: 'jwt' | 'apiKey'; userId?: string; fresh?: boolean }
/** A console session; `fresh`: an authenticator check 10 s ago in its token (the "Verify it's you" dialog). */
function app({ authMethod = 'jwt', userId = PERSON, fresh = true }: Caller = {}) {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, userId as never)
    c.set('authMethod' as never, authMethod as never)
    c.set('authSessionId' as never, SESSION as never)
    c.set('authAmr' as never, (fresh ? [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) - 10 }, { method: 'password', timestamp: 1 }] : [{ method: 'password', timestamp: 1 }]) as never)
    await next()
  })
  inventory.registerInventoryRoutes(a as never)
  qa.registerQaCoverageRoutes(a as never)
  acceptance.registerAcceptanceCheckRoutes(a as never)
  return a
}
const send = (method: string, body: unknown) => ({ method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
const row = (id: string) => db.table('qa_stories').find((r) => (r as { id: string }).id === id) as Record<string, unknown>

/** The three approval paths, each approving CHECK (or `id`). */
const PATHS = {
  'the bug page\'s Approve': (a: ReturnType<typeof app>, extra: Record<string, unknown> = {}) =>
    a.request(`/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`, send('POST', { personProof: true, ...extra })),
  'the QA review queue': (a: ReturnType<typeof app>, extra: Record<string, unknown> = {}, id = CHECK) =>
    a.request(`/v1/admin/inventory/${P}/stories/${id}/approval`, send('PATCH', { status: 'approved', ...extra })),
  'turning it on in QA Coverage': (a: ReturnType<typeof app>, extra: Record<string, unknown> = {}, id = CHECK) =>
    a.request(`/v1/admin/projects/${P}/qa-stories/${id}`, send('PATCH', { enabled: true, ...extra })),
} as const

const untouched = () => expect(row(CHECK)).toMatchObject({ approval_status: 'pending_review', enabled: false, acceptance_approved_by: null, acceptance_approved_at: null })
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; reason?: string; message: string } }).error

for (const [name, approve] of Object.entries(PATHS)) {
  describe(name, () => {
    it('a person with a fresh check approves it: who and when, once', async () => {
      const res = await approve(app())
      expect(res.status).toBe(200)
      expect(row(CHECK)).toMatchObject({ approval_status: 'approved', enabled: true, acceptance_approved_by: PERSON })
      expect(Number.isFinite(Date.parse(row(CHECK).acceptance_approved_at as string))).toBe(true)
      // The proof was claimed for this check, once.
      const claims = db.rpcCalls.filter((r) => r.fn === 'claim_person_proof')
      expect(claims).toHaveLength(1)
      expect(claims[0]!.args).toMatchObject({ p_user: PERSON, p_session: SESSION, p_method: 'totp', p_purpose: 'acceptance_approve', p_items: [CHECK] })
    })

    it('without a fresh check it is refused, PERSON_PROOF_REQUIRED, and nothing changes', async () => {
      const res = await approve(app({ fresh: false }))
      expect(res.status).toBe(403)
      expect(await errorOf(res)).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
      untouched()
    })

    it('a check already used for another decision is refused', async () => {
      claimAnswer = { ok: false, code: 'proof_used' }
      const res = await approve(app())
      expect(await errorOf(res)).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'proof_used' })
      untouched()
    })

    it('an AI agent\'s own account is refused, AGENT_ACCOUNT, even with a fresh check', async () => {
      const res = await approve(app({ userId: AGENT }))
      expect(res.status).toBe(403)
      expect(await errorOf(res)).toEqual({ code: 'AGENT_ACCOUNT', reason: 'agent_account', message: "A person approves an acceptance check; this account is an agent's." })
      expect(db.rpcCalls.filter((r) => r.fn === 'claim_person_proof')).toHaveLength(0)
      untouched()
    })

    it('a console that reports automation is refused, PERSON_ONLY, even with a fresh check', async () => {
      const res = await approve(app(), { automated: true, automationSignals: { webdriver: true, headless: false } })
      expect(res.status).toBe(403)
      expect((await errorOf(res)).code).toBe('PERSON_ONLY')
      untouched()
    })

    it('a headless browser user agent is refused too', async () => {
      const a = app()
      const path = name === 'the bug page\'s Approve'
        ? `/v1/admin/projects/${P}/reports/${R}/acceptance-check/approve`
        : name === 'the QA review queue' ? `/v1/admin/inventory/${P}/stories/${CHECK}/approval` : `/v1/admin/projects/${P}/qa-stories/${CHECK}`
      const body = name === 'the bug page\'s Approve' ? {} : name === 'the QA review queue' ? { status: 'approved' } : { enabled: true }
      const res = await a.request(path, { method: name === 'the bug page\'s Approve' ? 'POST' : 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 HeadlessChrome/131.0' } })
      expect((await errorOf(res)).code).toBe('PERSON_ONLY')
      untouched()
    })

    it('a check a person approved already needs no new proof; the first approver stands', async () => {
      Object.assign(row(CHECK), { acceptance_approved_by: 'first', acceptance_approved_at: '2026-12-01T00:00:00.000Z' })
      expect((await approve(app({ fresh: false }))).status).toBe(200)
      expect(row(CHECK)).toMatchObject({ enabled: true, acceptance_approved_by: 'first', acceptance_approved_at: '2026-12-01T00:00:00.000Z' })
    })
  })
}

describe('the QA review queue and QA Coverage, beyond acceptance checks', () => {
  it('an API key (CLI tdd approve, MCP approve_qa_story) cannot approve an acceptance check: not_console', async () => {
    const res = await PATHS['the QA review queue'](app({ authMethod: 'apiKey' }))
    expect(res.status).toBe(403)
    expect(await errorOf(res)).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_console' })
    untouched()
  })

  it('other stories approve and turn on with no proof, from a key or a session, and are never stamped', async () => {
    expect((await PATHS['the QA review queue'](app({ authMethod: 'apiKey' }), {}, OTHER)).status).toBe(200)
    expect(row(OTHER)).toMatchObject({ approval_status: 'approved', enabled: true, acceptance_approved_at: null })
    Object.assign(row(OTHER), { approval_status: 'pending_review', enabled: false })
    expect((await PATHS['turning it on in QA Coverage'](app({ fresh: false }), {}, OTHER)).status).toBe(200)
    expect(row(OTHER)).toMatchObject({ enabled: true, acceptance_approved_at: null })
    expect(db.rpcCalls.filter((r) => r.fn === 'claim_person_proof')).toHaveLength(0)
  })

  it('rejecting an acceptance check, or turning it off, needs no proof and stamps nothing', async () => {
    const reject = await app({ fresh: false }).request(`/v1/admin/inventory/${P}/stories/${CHECK}/approval`, send('PATCH', { status: 'rejected' }))
    expect(reject.status).toBe(200)
    expect(row(CHECK)).toMatchObject({ approval_status: 'rejected', acceptance_approved_at: null })
    const off = await app({ fresh: false }).request(`/v1/admin/projects/${P}/qa-stories/${CHECK}`, send('PATCH', { enabled: false }))
    expect(off.status).toBe(200)
    expect(row(CHECK).acceptance_approved_at).toBeNull()
  })

  it('turning it on in QA Coverage with proof says who approved it in the reply', async () => {
    const res = await PATHS['turning it on in QA Coverage'](app())
    expect(((await res.json()) as { data: Record<string, unknown> }).data).toMatchObject({ acceptance_approved_by: PERSON })
  })
})
