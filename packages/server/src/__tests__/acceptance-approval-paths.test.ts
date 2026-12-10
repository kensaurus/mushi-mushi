/**
 * FILE: packages/server/src/__tests__/acceptance-approval-paths.test.ts
 * PURPOSE: D20, the lead's decision 2026-12-09: an acceptance check counts for E4 only once a
 *          person approved it. Besides the bug page's Approve, a person approves one from the QA
 *          review queue (PATCH …/stories/:id/approval) or by turning it on (PATCH …/qa-stories/:sid).
 *   - a console session stamps who and when, once (the first approval stands);
 *   - an API key (CLI, MCP, an agent) never does: fail closed;
 *   - other stories, and a rejection, are not stamped.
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
const CHECK = '5000000e-0000-4000-8000-000000000001'
const OTHER = '5000000e-0000-4000-8000-000000000002'
const PERSON = '6000000e-0000-4000-8000-000000000000'

let HonoCtor: typeof import('hono').Hono
let inventory: typeof import('../../supabase/functions/api/routes/inventory.ts')
let qa: typeof import('../../supabase/functions/api/routes/qa-coverage.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  HonoCtor = (await import('hono')).Hono
  inventory = await import('../../supabase/functions/api/routes/inventory.ts')
  qa = await import('../../supabase/functions/api/routes/qa-coverage.ts')
}, 60_000)

const story = (id: string, over: Record<string, unknown> = {}) => ({
  id, project_id: P, name: 'x', approval_status: 'pending_review', enabled: false, acceptance_check: true,
  acceptance_approved_by: null, acceptance_approved_at: null, ...over,
})

beforeEach(() => {
  db = makeFakeDb({ qa_stories: [story(CHECK), story(OTHER, { acceptance_check: false })] } as never)
})

function app(authMethod: 'jwt' | 'apiKey') {
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, PERSON as never)
    c.set('authMethod' as never, authMethod as never)
    await next()
  })
  inventory.registerInventoryRoutes(a as never)
  qa.registerQaCoverageRoutes(a as never)
  return a
}
const patch = (body: unknown) => ({ method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
const row = (id: string) => db.table('qa_stories').find((r) => (r as { id: string }).id === id) as Record<string, unknown>
const approve = (a: ReturnType<typeof app>, id: string, status = 'approved') =>
  a.request(`/v1/admin/inventory/${P}/stories/${id}/approval`, patch({ status }))

describe('the QA review queue', () => {
  it('a person approving an acceptance check there is its approval', async () => {
    expect((await approve(app('jwt'), CHECK)).status).toBe(200)
    expect(row(CHECK)).toMatchObject({ approval_status: 'approved', enabled: true, acceptance_approved_by: PERSON })
    expect(Number.isFinite(Date.parse(row(CHECK).acceptance_approved_at as string))).toBe(true)
  })

  it('an API key approves it to run, but that is not a person\'s approval', async () => {
    expect((await approve(app('apiKey'), CHECK)).status).toBe(200)
    expect(row(CHECK)).toMatchObject({ approval_status: 'approved', acceptance_approved_by: null, acceptance_approved_at: null })
  })

  it('the first approval stands; a rejection and other stories are not stamped', async () => {
    Object.assign(row(CHECK), { acceptance_approved_by: 'first', acceptance_approved_at: '2026-12-01T00:00:00.000Z' })
    await approve(app('jwt'), CHECK)
    expect(row(CHECK)).toMatchObject({ acceptance_approved_by: 'first', acceptance_approved_at: '2026-12-01T00:00:00.000Z' })
    await approve(app('jwt'), OTHER)
    expect(row(OTHER).acceptance_approved_at).toBeNull()
    Object.assign(row(CHECK), { acceptance_approved_by: null, acceptance_approved_at: null })
    await approve(app('jwt'), CHECK, 'rejected')
    expect(row(CHECK)).toMatchObject({ approval_status: 'rejected', acceptance_approved_at: null })
  })
})

describe('turning a check on from QA Coverage', () => {
  it('a person turning an acceptance check on approves it, and the reply says so', async () => {
    const res = await app('jwt').request(`/v1/admin/projects/${P}/qa-stories/${CHECK}`, patch({ enabled: true }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: Record<string, unknown> }).data).toMatchObject({ acceptance_approved_by: PERSON })
    expect(row(CHECK)).toMatchObject({ approval_status: 'approved', enabled: true, acceptance_approved_by: PERSON })
  })

  it('turning it off, or another story on, stamps nothing', async () => {
    await app('jwt').request(`/v1/admin/projects/${P}/qa-stories/${CHECK}`, patch({ enabled: false }))
    expect(row(CHECK).acceptance_approved_at).toBeNull()
    await app('jwt').request(`/v1/admin/projects/${P}/qa-stories/${OTHER}`, patch({ enabled: true }))
    expect(row(OTHER).acceptance_approved_at).toBeNull()
  })
})
