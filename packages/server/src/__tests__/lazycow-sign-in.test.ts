/**
 * "Connect Mushi" in Lazycow Studio (ADR 0074, third note): the device sign-in started with { client: 'lazycow' },
 * through the real routes. One approval lists the person's projects and makes a videos:write key for those they own or
 * manage, and nothing more: its token opens no other CLI route and its key has no other scope.
 */
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PERSON = 'c0000000-0000-4000-8000-000000000001'
const ORG = 'a0000000-0000-4000-8000-000000000001'
const OTHER_ORG = 'a0000000-0000-4000-8000-000000000002'
const MINE = '1000000a-0000-4000-8000-000000000001'
const THEIRS = '1000000b-0000-4000-8000-000000000002'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db, getUserClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f }))
vi.mock('../../supabase/functions/_shared/setup-funnel.ts', () => ({ emitFunnelEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', PERSON)
    c.set('authMethod', 'jwt')
    await next()
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  const { registerCliAuthRoutes } = await import('../../supabase/functions/api/routes/cli-auth.ts')
  app = new Hono()
  registerCliAuthRoutes(app as never)
})
beforeEach(() => {
  const at = '2026-12-23T00:00:00Z'
  db = makeFakeDb(
    {
      cli_auth_requests: [],
      organizations: [ORG, OTHER_ORG].map((id) => ({ id, name: id, owner_id: null, is_personal: false, created_at: at })),
      organization_members: [{ organization_id: ORG, user_id: PERSON, role: 'owner', created_at: at }, { organization_id: OTHER_ORG, user_id: PERSON, role: 'viewer', created_at: at }],
      projects: [{ id: MINE, name: 'Cheezu', slug: 'cheezu', owner_id: PERSON, organization_id: ORG, created_at: at }, { id: THEIRS, name: 'Not mine', slug: 'x', owner_id: null, organization_id: OTHER_ORG, created_at: at }],
      project_members: [],
      project_api_keys: [],
      audit_logs: [],
    },
    { autoId: true },
  )
})

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, body: (await res.json()) as { data?: Record<string, unknown>; error?: unknown } }
}

/** Start, approve as the person, and pick the token up; the columns the database would fill are filled here. */
async function signIn(start: Record<string, unknown>) {
  const { body } = await call('POST', '/v1/cli/auth/device/start', start)
  const data = body.data as { device_code?: string; user_code: string; client?: string }
  const row = db.table('cli_auth_requests')[0]
  row.status ??= 'pending'
  row.device_code ??= 'd0000000-0000-4000-8000-000000000001'
  row.expires_at ??= new Date(Date.now() + 600_000).toISOString()
  const status = await call('GET', `/v1/cli/auth/device/status?user_code=${data.user_code}`)
  expect((await call('POST', '/v1/cli/auth/device/approve', { user_code: data.user_code })).status).toBe(200)
  const got = await call('POST', '/v1/cli/auth/device/token', { device_code: row.device_code })
  return { started: data, status: status.body.data, token: got.body.data?.cli_token as string }
}

describe('a Lazycow sign-in', () => {
  it('says who asks, from the start to the approval page', async () => {
    const { started, status } = await signIn({ client: 'lazycow' })
    expect(started.client).toBe('lazycow')
    expect(status).toMatchObject({ client: 'lazycow', claimed: false })
  })

  it('lists the projects the person owns or manages and makes a videos:write key, whatever the body asks for', async () => {
    const { token } = await signIn({ client: 'lazycow' })
    const list = await call('GET', '/v1/cli/projects', undefined, token)
    expect((list.body.data?.projects as { id: string }[]).map((p) => p.id)).toEqual([MINE])

    const made = await call('POST', `/v1/cli/projects/${MINE}/keys`, { scopes: ['mcp:write'], label: 'something-else' }, token)
    expect(made.status).toBe(201)
    expect(made.body.data).toMatchObject({ scopes: ['videos:write'] })
    expect(made.body.data?.view).toBe(`https://mushi.kensaur.us/releases?view=videos&project=${MINE}`)
    const [key] = db.table('project_api_keys')
    expect(key).toMatchObject({ project_id: MINE, scopes: ['videos:write'], label: 'Lazycow videos', created_by: PERSON, is_active: true })
    expect(key.key_hash).toBe(createHash('sha256').update(made.body.data?.key as string).digest('hex'))
    expect(db.table('audit_logs')[0]).toMatchObject({ project_id: MINE, action: 'api_key.created', resource_id: key.id })
    expect(JSON.stringify(db.table('audit_logs'))).not.toContain(made.body.data?.key)
  })

  it('makes no key for a project the person only looks at', async () => {
    const { token } = await signIn({ client: 'lazycow' })
    expect((await call('POST', `/v1/cli/projects/${THEIRS}/keys`, {}, token)).status).toBeGreaterThanOrEqual(403)
    expect(db.table('project_api_keys')).toHaveLength(0)
  })

  it('opens no other CLI route', async () => {
    const { token } = await signIn({ client: 'lazycow' })
    expect((await call('POST', '/v1/cli/projects', { name: 'New' }, token)).status).toBe(403)
    expect((await call('DELETE', `/v1/cli/projects/${MINE}/keys/mushi_abc123/revoke`, {}, token)).status).toBe(403)
    expect(db.table('projects')).toHaveLength(2)
  })
})

describe('the command line keeps its own sign-in', () => {
  it.each([[{}], [{ client: 'something' }], [{ client_id: 'laptop-0001' }]])('%j is the CLI, with its own key', async (start) => {
    const { started, status, token } = await signIn(start)
    expect(started.client).toBe('cli')
    expect(status).toMatchObject({ client: 'cli' })
    const made = await call('POST', `/v1/cli/projects/${MINE}/keys`, {}, token)
    expect(made.status).toBe(201)
    expect(made.body.data?.scopes).toEqual(expect.arrayContaining(['report:write', 'mcp:read', 'mcp:write']))
  })
})
