/**
 * webhooks-linear-agent finds the project a delivery is for by its signature.
 * It looks at every project that can match, however many there are, and only at
 * the projects of the Linear organization the delivery names (plus older rows
 * that have no organization recorded).
 */
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'
import liveColumns from './fixtures/public-columns.json'

const mocks = vi.hoisted(() => ({ warn: vi.fn(), actorToken: vi.fn(async (_db: unknown, _projectId: string) => null), secret: vi.fn(async (_db: unknown, ref: string): Promise<{ secret: string | null; failed: boolean }> => ({ secret: ref, failed: false })), db: null as unknown }))
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => mocks.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: mocks.warn, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/linear-agent.ts', () => ({ getLinearActorToken: mocks.actorToken, getAgentSessionContext: vi.fn(), postAgentActivity: vi.fn() }))
vi.mock('../../supabase/functions/_shared/settings-secrets.ts', () => ({ readMaybeVault: mocks.secret }))
const audit = vi.hoisted(() => ({ resolve: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => ({
  createWebhookMiddleware: () => ({ audit: async () => ({ id: 'a', resolve: audit.resolve, setProject: async () => {} }), checkReplay: async () => {}, hasAcceptedDuplicate: async () => false, checkRateLimit: () => {} }),
  ReplayAttackError: class extends Error {},
  RateLimitError: class extends Error {},
}))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ dispatchFixForReport: vi.fn() }))

const { handler } = await import('../../supabase/functions/webhooks-linear-agent/index.ts')

const project = (n: number, org: string | null): Row => ({ project_id: `project-${n}`, linear_webhook_secret_ref: `secret-${n}`, linear_actor_token_ref: 'ref', linear_access_token_ref: null, linear_organization_id: org })

/** The columns one step of a query names. */
function namedColumns(method: string, first: unknown): string[] {
  if (typeof first !== 'string') return []
  if (method === 'select') return first.split(',').map((c) => c.trim())
  if (method === 'or') return [...first.matchAll(/(?:^|,)(\w+)\./g)].map((m) => m[1]!)
  return ['order', 'eq', 'neq', 'is', 'in', 'not'].includes(method) ? [first] : []
}

/**
 * Fails a query that names a column the live table does not have, as PostgREST
 * does. The migrations are not enough to check against: the first one gives
 * project_settings an `id`, and the live table has none.
 */
function withLiveColumns<Q extends object>(query: Q, table: keyof typeof liveColumns): Q {
  let missing: string | undefined
  const strict: Q = new Proxy(query, {
    get(target, method) {
      const step = Reflect.get(target, method) as unknown
      if (typeof step !== 'function') return step
      if (method === 'then' && missing) {
        const failed = Promise.resolve({ data: null, error: { code: '42703', message: `column ${table}.${missing} does not exist` }, count: null })
        return failed.then.bind(failed)
      }
      return (...args: unknown[]) => {
        missing ??= namedColumns(String(method), args[0]).find((c) => !liveColumns[table].includes(c))
        const result = step.apply(target, args) as unknown
        return result === target ? strict : result
      }
    },
  })
  return strict
}

function setRows(rows: Row[], opts: { maxRows?: number; failRead?: (table: string) => string | null } = {}) {
  const db = makeFakeDb({ project_settings: rows }, opts)
  const strict = { from: (table: keyof typeof liveColumns) => withLiveColumns(db.from(table), table) }
  mocks.db = strict
  return strict
}

function deliver(secret: string, organizationId?: string) {
  const body = JSON.stringify({ action: 'created', type: 'AgentSessionEvent', organizationId, data: { agentSession: { id: 'ags_1' } } })
  return handler(new Request('https://api.test/webhooks-linear-agent', { method: 'POST', body, headers: { 'linear-signature': createHmac('sha256', secret).update(body).digest('hex'), 'linear-delivery': 'd-1' } }))
}

beforeEach(() => {
  vi.stubGlobal('Deno', { env: { get: () => '' }, serve: () => {} })
  mocks.actorToken.mockClear()
  mocks.secret.mockClear()
  mocks.warn.mockClear()
  audit.resolve.mockClear()
})

describe('webhooks-linear-agent project match', () => {
  it.each([
    ['sorts by', (db: ReturnType<typeof setRows>) => db.from('project_settings').select('project_id').order('id')],
    ['selects', (db: ReturnType<typeof setRows>) => db.from('project_settings').select('project_id, id')],
    ['filters on', (db: ReturnType<typeof setRows>) => db.from('project_settings').select('project_id').or('project_id.not.is.null,id.not.is.null')],
  ])('these tests refuse a query that %s a column the live table does not have', async (_how, query) => {
    expect((await query(setRows([project(1, 'org-1')]))).error).toMatchObject({ code: '42703' })
  })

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

  it('a delivery that names no organization reads at most 200 secrets, and the log says so', async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({ ...project(i, 'org-1'), project_id: `project-${String(i).padStart(3, '0')}` }))
    setRows(rows)
    await deliver('secret-199')
    expect(mocks.actorToken).toHaveBeenCalledTimes(1)
    expect(mocks.warn).not.toHaveBeenCalledWith(expect.stringContaining('200'), expect.anything())

    mocks.actorToken.mockClear()
    mocks.secret.mockClear()
    await deliver('secret-200')
    expect(mocks.secret).toHaveBeenCalledTimes(200)
    expect(mocks.actorToken).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('200'), expect.anything())

    await deliver('secret-200', 'org-1')
    expect(mocks.actorToken).toHaveBeenCalledTimes(1)
  })

  it('a secret that could not be read answers 503, so Linear sends it again', async () => {
    setRows([project(1, 'org-1')])
    mocks.secret.mockResolvedValueOnce({ secret: null, failed: true })
    expect((await deliver('secret-1', 'org-1')).status).toBe(503)
    expect(audit.resolve).toHaveBeenCalledWith('error', 503, expect.any(Number), expect.any(String))
  })

  it('a secret that could not be read answers 503 also when a later app matched, and nothing starts', async () => {
    setRows([project(1, 'org-1'), project(2, 'org-1')])
    mocks.secret.mockResolvedValueOnce({ secret: null, failed: true })
    expect((await deliver('secret-2', 'org-1')).status).toBe(503)
    expect(mocks.actorToken).not.toHaveBeenCalled()
  })

  it('a failed read answers 503, so Linear sends it again', async () => {
    setRows([project(1, 'org-1')], { failRead: () => 'down' })
    expect((await deliver('secret-1', 'org-1')).status).toBe(503)
    expect(audit.resolve).toHaveBeenCalledWith('error', 503, expect.any(Number), expect.any(String))
  })
})
