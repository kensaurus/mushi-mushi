/**
 * FILE: mcp-connections.test.ts
 * PURPOSE: Connected apps (api/routes/mcp-connections.ts). One Remove per MCP
 *          client the user approved:
 *            - revokes every key the connection minted, after its audit rows
 *              (ADR 0090, fail-closed), and spends its refresh tokens, so the
 *              next refresh answers invalid_grant (real token route);
 *            - deletes the client's dynamic registration only when no other
 *              user uses it, never a metadata-document (CIMD) client, and says
 *              when only this user's access ended;
 *            - an approval whose code was never exchanged can't hand out a key;
 *            - only the caller's own connections are listed or removed.
 *
 * audit-required.ts runs for real here, so the rows land in the fake db.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({
  claimIpRateLimit: async () => null,
  extractClientIp: () => '203.0.113.9',
}))

type OauthRoutes = typeof import('../../supabase/functions/api/routes/mcp-oauth.ts')
type ConnectionRoutes = typeof import('../../supabase/functions/api/routes/mcp-connections.ts')
let oauth: OauthRoutes
let connections: ConnectionRoutes

const SUPABASE_URL = 'https://example.supabase.co'
const PUBLIC_BASE = 'https://kensaur.us/mushi-mushi/hosted-mcp'

beforeAll(async () => {
  process.env.SUPABASE_URL = SUPABASE_URL
  process.env.MCP_PUBLIC_BASE_URL = PUBLIC_BASE
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  oauth = await import('../../supabase/functions/api/routes/mcp-oauth.ts')
  connections = await import('../../supabase/functions/api/routes/mcp-connections.ts')
})

const USER = 'a0000000-0000-4000-8000-00000000000a'
const OTHER_USER = 'a0000000-0000-4000-8000-00000000000b'
const P_OWNED = '1000000a-0000-4000-8000-000000000000'
const P_SECOND = '1000000b-0000-4000-8000-000000000000'
const TXN = '2000000a-0000-4000-8000-000000000000'
const CLIENT = '3000000a-0000-4000-8000-000000000000'
const CIMD_CLIENT = '3000000c-0000-4000-8000-000000000000'
const OTHERS_CLIENT = '3000000d-0000-4000-8000-000000000000'
const OTHER_KEY = '4000000b-0000-4000-8000-000000000000'
const VERIFIER = 'test-verifier-0123456789-abcdefghijklmnopqrstuvwxyz'
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const REDIRECT = 'http://localhost:4567/callback'

function seed(clientId = CLIENT): FakeDb {
  return makeFakeDb({
    projects: [
      { id: P_OWNED, name: 'Owned', owner_id: USER, organization_id: null },
      { id: P_SECOND, name: 'Second', owner_id: USER, organization_id: null },
    ],
    organization_members: [],
    project_members: [],
    project_api_keys: [
      // Another user's connection to a client that is theirs alone.
      { id: OTHER_KEY, project_id: null, is_org_scoped: true, owner_user_id: OTHER_USER, is_active: true, scopes: ['mcp:read'], label: 'mcp-oauth-account', key_prefix: 'mushi_other', created_at: '2026-12-01T00:00:00Z' },
    ],
    audit_logs: [],
    mcp_oauth_refresh_tokens: [
      { token_hash: 'other-user-token', api_key_id: OTHER_KEY, client_id: OTHERS_CLIENT, user_id: OTHER_USER, expires_at: '2099-01-01T00:00:00Z', used_at: null },
    ],
    mcp_oauth_clients: [
      { client_id: CLIENT, client_name: 'Cursor', redirect_uris: [REDIRECT], metadata_url: null },
      { client_id: CIMD_CLIENT, client_name: 'Claude', redirect_uris: [REDIRECT], metadata_url: 'https://claude.ai/oauth/mcp-oauth-client-metadata' },
      { client_id: OTHERS_CLIENT, client_name: 'Theirs', redirect_uris: [REDIRECT], metadata_url: null },
    ],
    mcp_oauth_requests: [
      {
        id: TXN,
        client_id: clientId,
        status: 'pending',
        scope: 'mcp:read',
        redirect_uri: REDIRECT,
        state: 'st',
        resource: PUBLIC_BASE,
        code_challenge: CHALLENGE,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        user_id: USER,
      },
    ],
  })
}

type Handler = (c: unknown, next?: () => Promise<void>) => unknown
type Body = {
  ok?: boolean
  data?: {
    redirect_to?: string
    connections?: Array<{ client_id: string; name: string; host: string | null; can_write: boolean; all_projects: boolean; projects: Array<{ id: string; name: string }>; keys: unknown[] }>
    removed_keys?: number
    registration_deleted?: boolean
    shared?: boolean
  }
  error?: { code: string } | string
  access_token?: string
  refresh_token?: string
}

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handlers: h }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handlers: h }) }
  delete(path: string, ...h: Handler[]) { this.routes.push({ method: 'DELETE', path, handlers: h }) }
  async call(method: string, url: string, opts: { json?: unknown; form?: Record<string, string> } = {}) {
    const parsed = new URL(url, 'https://x.invalid')
    const parts = parsed.pathname.split('/')
    let params: Record<string, string> = {}
    const route = this.routes.find((r) => {
      if (r.method !== method) return false
      const want = r.path.split('/')
      if (want.length !== parts.length) return false
      const p: Record<string, string> = {}
      const hit = want.every((seg, i) => (seg.startsWith(':') ? ((p[seg.slice(1)] = parts[i]), true) : seg === parts[i]))
      if (hit) params = p
      return hit
    })
    if (!route) throw new Error(`no route ${method} ${url}`)
    const vars: Record<string, unknown> = { userId: USER, authMethod: 'jwt' }
    const raw = new Request(`${SUPABASE_URL}/functions/v1/api${url}`, {
      method,
      ...(opts.form
        ? { body: new URLSearchParams(opts.form).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }
        : {}),
    })
    const c = {
      req: {
        url: raw.url,
        raw,
        json: async () => opts.json,
        query: (k: string) => parsed.searchParams.get(k) ?? undefined,
        param: (k: string) => params[k],
        header: () => undefined,
      },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      header: () => {},
      json: (body: unknown, status = 200) => ({ body, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as { status: number; body: Body }
  }
}

function app(): FakeApp {
  const a = new FakeApp()
  oauth.registerMcpOauthRoutes(a as never)
  connections.registerMcpConnectionRoutes(a as never)
  return a
}

const db = () => state.db as FakeDb
const keyById = (id: string) => db().table('project_api_keys').find((k) => k.id === id)!
const clientIds = () => db().table('mcp_oauth_clients').map((r) => r.client_id)

async function approve(a: FakeApp, json: Record<string, unknown> = { access: 'project', project_id: P_OWNED }): Promise<string> {
  const approved = await a.call('POST', '/v1/mcp-oauth/approve', { json: { txn: TXN, ...json } })
  expect(approved.status).toBe(200)
  return new URL(approved.body.data!.redirect_to!).searchParams.get('code')!
}

const exchange = (a: FakeApp, code: string, clientId = CLIENT) =>
  a.call('POST', '/v1/mcp-oauth/token', {
    form: { grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: clientId, resource: PUBLIC_BASE },
  })

/** Approve and exchange: the token pair the client holds. */
async function connect(a: FakeApp, clientId = CLIENT, json?: Record<string, unknown>): Promise<Body> {
  const res = await exchange(a, await approve(a, json), clientId)
  expect(res.status).toBe(200)
  return res.body
}

const refresh = (a: FakeApp, refreshToken: string, clientId = CLIENT) =>
  a.call('POST', '/v1/mcp-oauth/token', { form: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId } })

beforeEach(() => {
  state.db = seed()
})

describe('GET /v1/admin/mcp/connections', () => {
  it("lists the caller's connection with what it reaches, never another user's", async () => {
    const a = app()
    await connect(a)
    const res = await a.call('GET', '/v1/admin/mcp/connections')
    expect(res.status).toBe(200)
    const list = res.body.data!.connections!
    expect(list.map((c) => c.client_id)).toEqual([CLIENT])
    expect(list[0]).toMatchObject({ name: 'Cursor', host: null, can_write: false, all_projects: false, projects: [{ id: P_OWNED, name: 'Owned' }] })
    expect(list[0].keys).toHaveLength(1)
  })

  it("an app's Keys page sees only connections that reach that app; an all-projects key reaches each", async () => {
    const a = app()
    await connect(a)
    expect((await a.call('GET', `/v1/admin/mcp/connections?project_id=${P_OWNED}`)).body.data!.connections).toHaveLength(1)
    expect((await a.call('GET', `/v1/admin/mcp/connections?project_id=${P_SECOND}`)).body.data!.connections).toHaveLength(0)

    state.db = seed()
    const b = app()
    await connect(b, CLIENT, { access: 'account' })
    const onSecond = (await b.call('GET', `/v1/admin/mcp/connections?project_id=${P_SECOND}`)).body.data!.connections!
    expect(onSecond).toHaveLength(1)
    expect(onSecond[0].all_projects).toBe(true)
  })

  it('a client metadata document shows its host; a removed connection is not listed', async () => {
    state.db = seed(CIMD_CLIENT)
    const a = app()
    await connect(a, CIMD_CLIENT)
    expect((await a.call('GET', '/v1/admin/mcp/connections')).body.data!.connections![0].host).toBe('claude.ai')
    await a.call('DELETE', `/v1/admin/mcp/connections/${CIMD_CLIENT}`)
    expect((await a.call('GET', '/v1/admin/mcp/connections')).body.data!.connections).toEqual([])
  })
})

describe('DELETE /v1/admin/mcp/connections/:clientId', () => {
  it('revokes the key, spends the refresh token (refresh answers invalid_grant), audits, and deletes a registration only it used', async () => {
    const a = app()
    const pair = await connect(a)
    const keyId = String(db().table('project_api_keys').find((k) => k.project_id === P_OWNED)!.id)

    const res = await a.call('DELETE', `/v1/admin/mcp/connections/${CLIENT}`)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ removed_keys: 1, registration_deleted: true, shared: false })
    expect(keyById(keyId).is_active).toBe(false)
    expect(clientIds()).not.toContain(CLIENT)
    expect(db().table('mcp_oauth_refresh_tokens').filter((t) => t.client_id === CLIENT && !t.used_at)).toHaveLength(0)

    const audits = db().table('audit_logs').filter((r) => r.action === 'api_key.revoked')
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ project_id: P_OWNED, actor_id: USER, resource_id: keyId })
    expect(audits[0].metadata).toMatchObject({ source: 'mcp_connection_remove', client_id: CLIENT, registration_deleted: true })

    const after = await refresh(a, pair.refresh_token!)
    expect(after.status).toBe(400)
    expect(after.body.error).toBe('invalid_grant')
    // Removing twice says it is already gone.
    expect((await a.call('DELETE', `/v1/admin/mcp/connections/${CLIENT}`)).status).toBe(404)
  })

  it("keeps a registration another user's connection uses, and ends only the caller's access", async () => {
    const a = app()
    await connect(a)
    const theirs = db().table('project_api_keys').find((k) => k.id === OTHER_KEY)!
    db().table('mcp_oauth_refresh_tokens').push({ token_hash: 'theirs-on-shared', api_key_id: theirs.id, client_id: CLIENT, user_id: OTHER_USER, expires_at: '2099-01-01T00:00:00Z', used_at: null })

    const res = await a.call('DELETE', `/v1/admin/mcp/connections/${CLIENT}`)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ removed_keys: 1, registration_deleted: false, shared: true })
    expect(clientIds()).toContain(CLIENT)
    expect(keyById(OTHER_KEY).is_active).toBe(true)
    expect(db().table('mcp_oauth_refresh_tokens').find((t) => t.token_hash === 'theirs-on-shared')!.used_at).toBeNull()
  })

  it("keeps a registration while someone else's sign-in is in progress", async () => {
    const a = app()
    await connect(a)
    db().table('mcp_oauth_requests').push({ id: 'in-flight', client_id: CLIENT, status: 'pending', user_id: null, expires_at: new Date(Date.now() + 600_000).toISOString() })
    const res = await a.call('DELETE', `/v1/admin/mcp/connections/${CLIENT}`)
    expect(res.body.data).toMatchObject({ registration_deleted: false, shared: true })
    expect(clientIds()).toContain(CLIENT)
  })

  it('never deletes a client that signs in with a metadata document (shared by its URL)', async () => {
    state.db = seed(CIMD_CLIENT)
    const a = app()
    await connect(a, CIMD_CLIENT)
    const res = await a.call('DELETE', `/v1/admin/mcp/connections/${CIMD_CLIENT}`)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ removed_keys: 1, registration_deleted: false, shared: false })
    expect(clientIds()).toContain(CIMD_CLIENT)
  })

  it("can't remove another user's connection: 404 and nothing changes", async () => {
    const a = app()
    const res = await a.call('DELETE', `/v1/admin/mcp/connections/${OTHERS_CLIENT}`)
    expect(res.status).toBe(404)
    expect(keyById(OTHER_KEY).is_active).toBe(true)
    expect(clientIds()).toContain(OTHERS_CLIENT)
    expect(db().table('audit_logs')).toHaveLength(0)
  })

  it('an approval whose code was never exchanged cannot hand out the key afterwards', async () => {
    const a = app()
    const code = await approve(a)
    expect((await a.call('DELETE', `/v1/admin/mcp/connections/${CLIENT}`)).status).toBe(200)
    const late = await exchange(a, code)
    expect(late.status).toBe(400)
    expect(late.body.error).toBe('invalid_grant')
    expect(late.body.access_token).toBeUndefined()
  })

  it('no audit row, no removal: 503 and the connection keeps working', async () => {
    const a = app()
    const pair = await connect(a)
    const keyId = String(db().table('project_api_keys').find((k) => k.project_id === P_OWNED)!.id)
    db().options.failWrite = (table, op) => (table === 'audit_logs' && op === 'insert' ? 'audit down' : null)
    const res = await a.call('DELETE', `/v1/admin/mcp/connections/${CLIENT}`)
    db().options.failWrite = undefined
    expect(res.status).toBe(503)
    expect(keyById(keyId).is_active).toBe(true)
    expect(clientIds()).toContain(CLIENT)
    expect((await refresh(a, pair.refresh_token!)).status).toBe(200)
  })
})
