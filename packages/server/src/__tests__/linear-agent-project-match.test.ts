/**
 * webhooks-linear-agent finds the project a delivery is for by its signature.
 * It looks at every project that can match, however many there are, and only at
 * the projects of the Linear organization the delivery names (plus older rows
 * that have no organization recorded).
 */
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const mocks = vi.hoisted(() => ({ actorToken: vi.fn(async (_db: unknown, _projectId: string) => null), secret: vi.fn(async (_db: unknown, ref: string) => ref), db: null as unknown }))
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => mocks.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/linear-agent.ts', () => ({ getLinearActorToken: mocks.actorToken, getAgentSessionContext: vi.fn(), postAgentActivity: vi.fn() }))
vi.mock('../../supabase/functions/_shared/integration-probes.ts', () => ({ dereferenceMaybeVault: mocks.secret }))
const audit = vi.hoisted(() => ({ resolve: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => ({
  createWebhookMiddleware: () => ({ audit: async () => ({ id: 'a', resolve: audit.resolve, setProject: async () => {} }), checkReplay: async () => {}, checkRateLimit: () => {} }),
  ReplayAttackError: class extends Error {},
  RateLimitError: class extends Error {},
}))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ dispatchFixForReport: vi.fn() }))

const { handler } = await import('../../supabase/functions/webhooks-linear-agent/index.ts')

const project = (n: number, org: string | null): Row => ({ id: String(n).padStart(4, '0'), project_id: `project-${n}`, linear_webhook_secret_ref: `secret-${n}`, linear_actor_token_ref: 'ref', linear_access_token_ref: null, linear_organization_id: org })

function setRows(rows: Row[], opts: { maxRows?: number; failRead?: (table: string) => string | null } = {}) {
  const db: FakeDb = makeFakeDb({ project_settings: rows }, opts)
  mocks.db = db
}

function deliver(secret: string, organizationId?: string) {
  const body = JSON.stringify({ action: 'created', type: 'AgentSessionEvent', organizationId, data: { agentSession: { id: 'ags_1' } } })
  return handler(new Request('https://api.test/webhooks-linear-agent', { method: 'POST', body, headers: { 'linear-signature': createHmac('sha256', secret).update(body).digest('hex'), 'linear-delivery': 'd-1' } }))
}

beforeEach(() => {
  vi.stubGlobal('Deno', { env: { get: () => '' }, serve: () => {} })
  mocks.actorToken.mockClear()
  mocks.secret.mockClear()
  audit.resolve.mockClear()
})

describe('webhooks-linear-agent project match', () => {
  it.each([['with no organization recorded', null], ['of the same organization', 'org-1']])('finds a project after many others %s', async (_l, org) => {
    setRows(Array.from({ length: 45 }, (_, i) => project(i, org)), { maxRows: 10 })
    expect((await deliver('secret-44', 'org-1')).status).toBe(200)
    expect(mocks.actorToken.mock.calls.map((c) => c[1])).toEqual(['project-44'])
  })

  it('reads only the secrets of the named organization and of rows without one', async () => {
    setRows([project(1, 'org-1'), project(2, 'org-2'), project(3, null)])
    await deliver('secret-9', 'org-1')
    expect(mocks.secret.mock.calls.map((c) => c[1])).toEqual(['secret-1', 'secret-3'])
    expect(audit.resolve).toHaveBeenCalledWith('rejected_signature', 200, expect.any(Number), expect.any(String))
  })

  it('a delivery that names no organization is checked against every project', async () => {
    setRows([project(1, 'org-1'), project(2, 'org-2')])
    await deliver('secret-2')
    expect(mocks.actorToken.mock.calls.map((c) => c[1])).toEqual(['project-2'])
  })

  it('a failed read answers 503, so Linear sends it again', async () => {
    setRows([project(1, 'org-1')], { failRead: () => 'down' })
    expect((await deliver('secret-1', 'org-1')).status).toBe(503)
    expect(audit.resolve).toHaveBeenCalledWith('error', 503, expect.any(Number), expect.any(String))
  })
})
