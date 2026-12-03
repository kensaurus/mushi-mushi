/**
 * FILE: mcp-oauth-refresh.test.ts
 * PURPOSE: MCP OAuth access tokens expire after an hour and come with a
 *          rotating, single-use refresh token (ADR 0097):
 *            - the code exchange returns expires_in + refresh_token, and the
 *              key carries expires_at;
 *            - grant_type=refresh_token (form-urlencoded) rotates the same key
 *              row to a new value and issues a new refresh token;
 *            - presenting a spent refresh token again ends the connection;
 *            - a revoked connection, a dead or foreign token, a user who lost
 *              access, or a foreign resource all get the right OAuth error.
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
vi.mock('../../supabase/functions/_shared/audit-required.ts', () => ({ requireAudit: async () => null }))
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({
  claimIpRateLimit: async () => null,
  extractClientIp: () => '203.0.113.9',
}))

type Routes = typeof import('../../supabase/functions/api/routes/mcp-oauth.ts')
let routes: Routes

const SUPABASE_URL = 'https://example.supabase.co'
const PUBLIC_BASE = 'https://kensaur.us/mushi-mushi/hosted-mcp'

beforeAll(async () => {
  process.env.SUPABASE_URL = SUPABASE_URL
  process.env.MCP_PUBLIC_BASE_URL = PUBLIC_BASE
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/mcp-oauth.ts')
})

const USER = 'a0000000-0000-4000-8000-00000000000a'
const P_OWNED = '1000000a-0000-4000-8000-000000000000'
const TXN = '2000000a-0000-4000-8000-000000000000'
const CLIENT = '3000000a-0000-4000-8000-000000000000'
const OTHER_CLIENT = '3000000b-0000-4000-8000-000000000000'
const VERIFIER = 'test-verifier-0123456789-abcdefghijklmnopqrstuvwxyz'
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const sha = (v: string) => createHash('sha256').update(v).digest('hex')

function seed(): FakeDb {
  return makeFakeDb({
    projects: [{ id: P_OWNED, name: 'Owned', owner_id: USER, organization_id: null }],
    organization_members: [],
    project_members: [],
    project_api_keys: [],
    mcp_oauth_refresh_tokens: [],
    mcp_oauth_clients: [
      { client_id: CLIENT, client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] },
      { client_id: OTHER_CLIENT, client_name: 'Other', redirect_uris: ['https://other.example/cb'] },
    ],
    mcp_oauth_requests: [
      {
        id: TXN,
        client_id: CLIENT,
        status: 'pending',
        scope: 'mcp:read',
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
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
type TokenBody = {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  token_type?: string
  scope?: string
  error?: string
  error_description?: string
  data?: { redirect_to: string }
}

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handlers: h }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handlers: h }) }
  async call(method: string, path: string, opts: { json?: unknown; form?: Record<string, string> } = {}) {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: USER, authMethod: 'jwt' }
    const raw = new Request(`${SUPABASE_URL}/functions/v1/api${path}`, {
      method,
      ...(opts.form
        ? { body: new URLSearchParams(opts.form).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }
        : {}),
    })
    const c = {
      req: { url: raw.url, raw, json: async () => opts.json, query: () => undefined, header: () => undefined },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      header: () => {},
      json: (body: unknown, status = 200) => ({ body, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as { status: number; body: TokenBody }
  }
}

function app(): FakeApp {
  const a = new FakeApp()
  routes.registerMcpOauthRoutes(a as never)
  return a
}

const db = () => state.db as FakeDb
const keys = () => db().table('project_api_keys')
const refreshRows = () => db().table('mcp_oauth_refresh_tokens')

/** Approve one project and exchange the code: the first token pair. */
async function connect(a: FakeApp): Promise<TokenBody> {
  const approved = await a.call('POST', '/v1/mcp-oauth/approve', { json: { txn: TXN, project_id: P_OWNED } })
  expect(approved.status).toBe(200)
  const code = new URL(approved.body.data!.redirect_to).searchParams.get('code')!
  const res = await a.call('POST', '/v1/mcp-oauth/token', {
    form: { grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: CLIENT, resource: PUBLIC_BASE },
  })
  expect(res.status).toBe(200)
  return res.body
}

const refresh = (a: FakeApp, refreshToken: string, clientId = CLIENT, extra: Record<string, string> = {}) =>
  a.call('POST', '/v1/mcp-oauth/token', { form: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, ...extra } })

beforeEach(() => {
  state.db = seed()
})

describe('authorization code exchange', () => {
  it('returns a one-hour access token and a refresh token; the key carries expires_at', async () => {
    const before = Date.now()
    const first = await connect(app())
    expect(first.access_token).toMatch(/^mushi_/)
    expect(first.refresh_token).toMatch(/^mushi_rt_[0-9a-f]{64}$/)
    expect(first.expires_in).toBeGreaterThan(3500)
    expect(first.expires_in).toBeLessThanOrEqual(3600)
    const key = keys()[0]
    const expiresAt = Date.parse(String(key.expires_at))
    expect(expiresAt).toBeGreaterThan(before + 3500_000)
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 3600_000)
    // Only the hash of the refresh token is stored.
    expect(refreshRows()).toHaveLength(1)
    expect(refreshRows()[0].token_hash).toBe(sha(first.refresh_token!))
    expect(JSON.stringify(refreshRows())).not.toContain(first.refresh_token!)
  })

  it('refuses a resource that is not this server (RFC 8707 invalid_target)', async () => {
    const a = app()
    const approved = await a.call('POST', '/v1/mcp-oauth/approve', { json: { txn: TXN, project_id: P_OWNED } })
    const code = new URL(approved.body.data!.redirect_to).searchParams.get('code')!
    const res = await a.call('POST', '/v1/mcp-oauth/token', {
      form: { grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: CLIENT, resource: 'https://evil.example/mcp' },
    })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('invalid_target')
  })
})

describe('refresh_token grant', () => {
  it('rotates the same key row to a new value and issues a new single-use refresh token', async () => {
    const a = app()
    const first = await connect(a)
    const keyId = keys()[0].id
    const res = await refresh(a, first.refresh_token!)
    expect(res.status).toBe(200)
    expect(res.body.token_type).toBe('Bearer')
    expect(res.body.expires_in).toBe(3600)
    expect(res.body.scope).toBe('mcp:read')
    expect(res.body.access_token).toMatch(/^mushi_/)
    expect(res.body.access_token).not.toBe(first.access_token)
    expect(res.body.refresh_token).toMatch(/^mushi_rt_/)
    expect(res.body.refresh_token).not.toBe(first.refresh_token)
    // One connection, one row: the old access token no longer matches it.
    expect(keys()).toHaveLength(1)
    expect(keys()[0].id).toBe(keyId)
    expect(keys()[0].key_hash).toBe(sha(res.body.access_token!))
    expect(keys()[0].key_hash).not.toBe(sha(first.access_token!))
    expect(keys()[0].key_prefix).toBe(res.body.access_token!.slice(0, 12))
    // The old refresh token is spent.
    const old = refreshRows().find((r) => r.token_hash === sha(first.refresh_token!))!
    expect(old.used_at).toBeTruthy()

    // And the new one works in turn.
    const again = await refresh(a, res.body.refresh_token!)
    expect(again.status).toBe(200)
  })

  it('reusing a spent refresh token ends the connection, so the newest token dies too', async () => {
    const a = app()
    const first = await connect(a)
    const second = await refresh(a, first.refresh_token!)
    expect(second.status).toBe(200)

    // Past the 10 s grace.
    refreshRows().find((r) => r.token_hash === sha(first.refresh_token!))!.used_at = new Date(Date.now() - 11_000).toISOString()
    const replay = await refresh(a, first.refresh_token!)
    expect(replay.status).toBe(400)
    expect(replay.body.error).toBe('invalid_grant')
    expect(keys()[0].is_active).toBe(false)
    expect(keys()[0].revoked_at).toBeTruthy()

    const legit = await refresh(a, second.body.refresh_token!)
    expect(legit.status).toBe(400)
    expect(legit.body.error).toBe('invalid_grant')
  })

  it('a connection revoked in the console cannot refresh', async () => {
    const a = app()
    const first = await connect(a)
    keys()[0].is_active = false
    const before = keys()[0].key_hash
    const res = await refresh(a, first.refresh_token!)
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('invalid_grant')
    expect(keys()[0].key_hash).toBe(before)
  })

  it('an unknown, malformed or expired refresh token gets invalid_grant', async () => {
    const a = app()
    const first = await connect(a)
    expect((await refresh(a, `mushi_rt_${'0'.repeat(64)}`)).body.error).toBe('invalid_grant')
    expect((await refresh(a, 'not-a-token')).body.error).toBe('invalid_grant')
    refreshRows()[0].expires_at = new Date(Date.now() - 1000).toISOString()
    const expired = await refresh(a, first.refresh_token!)
    expect(expired.status).toBe(400)
    expect(expired.body.error).toBe('invalid_grant')
  })

  it('another client cannot use the token, and the attempt does not end the connection', async () => {
    const a = app()
    const first = await connect(a)
    const wrong = await refresh(a, first.refresh_token!, OTHER_CLIENT)
    expect(wrong.status).toBe(400)
    expect(wrong.body.error).toBe('invalid_grant')
    expect(keys()[0].is_active).toBe(true)
    expect((await refresh(a, first.refresh_token!)).status).toBe(200)
  })

  it('ends a project connection whose approver is no longer owner or admin', async () => {
    const a = app()
    const first = await connect(a)
    // A different user's grant, so no cached access answer applies.
    const DEMOTED = 'b0000000-0000-4000-8000-00000000000b'
    refreshRows()[0].user_id = DEMOTED
    const res = await refresh(a, first.refresh_token!)
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('invalid_grant')
    expect(keys()[0].is_active).toBe(false)
  })

  it('refuses a foreign resource on refresh too', async () => {
    const a = app()
    const first = await connect(a)
    const res = await refresh(a, first.refresh_token!, CLIENT, { resource: 'https://evil.example/mcp' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('invalid_target')
    // The token was not spent.
    expect((await refresh(a, first.refresh_token!)).status).toBe(200)
  })

  it('names both grant types when another is asked for', async () => {
    const res = await app().call('POST', '/v1/mcp-oauth/token', { form: { grant_type: 'password' } })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('unsupported_grant_type')
    expect(res.body.error_description).toContain('refresh_token')
  })
})

describe('refresh grace (ADR 0097): a repeat within 10 s gets the same pair', () => {
  const spentRow = (token: string) => refreshRows().find((r) => r.token_hash === sha(token))!
  const consoleText = (spies: Array<ReturnType<typeof vi.spyOn>>) => spies.flatMap((sp) => sp.mock.calls.map((c) => c.join(' '))).join('\n')

  it('two parallel refreshes both succeed with exactly the same pair, nothing extra is issued, and the hit is logged', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    try {
      const a = app()
      const first = await connect(a)
      const [x, y] = await Promise.all([refresh(a, first.refresh_token!), refresh(a, first.refresh_token!)])
      expect(x.status).toBe(200)
      expect(y.status).toBe(200)
      expect(y.body.access_token).toBe(x.body.access_token)
      expect(y.body.refresh_token).toBe(x.body.refresh_token)
      expect(keys()[0].is_active).toBe(true)
      expect(keys()[0].key_hash).toBe(sha(x.body.access_token!))
      // The spent token and its one replacement: no second pair was stored.
      expect(refreshRows()).toHaveLength(2)
      expect(consoleText(spies)).toContain('mcp_oauth.refresh_grace_hit')
      expect(consoleText(spies)).not.toContain(first.refresh_token!)
      expect(consoleText(spies)).not.toContain(x.body.refresh_token!)
    } finally {
      for (const sp of spies) sp.mockRestore()
    }
  })

  it('a repeat after the first answer, within 10 s, gets the same pair, and the pair works', async () => {
    const a = app()
    const first = await connect(a)
    const x = await refresh(a, first.refresh_token!)
    const y = await refresh(a, first.refresh_token!)
    expect(y.status).toBe(200)
    expect(y.body.access_token).toBe(x.body.access_token)
    expect(y.body.refresh_token).toBe(x.body.refresh_token)
    expect(y.body.expires_in).toBeGreaterThan(3590)
    expect(refreshRows()).toHaveLength(2)
    const next = await refresh(a, y.body.refresh_token!)
    expect(next.status).toBe(200)
  })

  it('reuse after 10 s ends the connection', async () => {
    const a = app()
    const first = await connect(a)
    const x = await refresh(a, first.refresh_token!)
    spentRow(first.refresh_token!).used_at = new Date(Date.now() - 10_001).toISOString()
    const late = await refresh(a, first.refresh_token!)
    expect(late.status).toBe(400)
    expect(late.body.error).toBe('invalid_grant')
    expect(keys()[0].is_active).toBe(false)
    expect((await refresh(a, x.body.refresh_token!)).body.error).toBe('invalid_grant')
  })

  it('reuse after the replacement was used ends the connection, even within 10 s', async () => {
    const a = app()
    const first = await connect(a)
    const x = await refresh(a, first.refresh_token!)
    const z = await refresh(a, x.body.refresh_token!)
    expect(z.status).toBe(200)
    const replay = await refresh(a, first.refresh_token!)
    expect(replay.status).toBe(400)
    expect(replay.body.error).toBe('invalid_grant')
    expect(keys()[0].is_active).toBe(false)
    expect((await refresh(a, z.body.refresh_token!)).body.error).toBe('invalid_grant')
  })

  it('another client within 10 s gets neither the pair nor a revocation', async () => {
    const a = app()
    const first = await connect(a)
    const x = await refresh(a, first.refresh_token!)
    const other = await refresh(a, first.refresh_token!, OTHER_CLIENT)
    expect(other.status).toBe(400)
    expect(other.body.access_token).toBeUndefined()
    expect(keys()[0].is_active).toBe(true)
    expect((await refresh(a, x.body.refresh_token!)).status).toBe(200)
  })

  it('the stored pair is sealed: the row holds neither replacement token, and a wrong token cannot open it', async () => {
    const a = app()
    const first = await connect(a)
    const x = await refresh(a, first.refresh_token!)
    const row = spentRow(first.refresh_token!)
    expect(JSON.stringify(refreshRows())).not.toContain(x.body.refresh_token!)
    expect(JSON.stringify(refreshRows())).not.toContain(x.body.access_token!)
    const tokens = await import('../../supabase/functions/_shared/mcp-oauth-tokens.ts')
    expect(await tokens.openReplacement(first.refresh_token!, String(row.replacement_sealed))).toMatchObject({ refreshToken: x.body.refresh_token })
    expect(await tokens.openReplacement(x.body.refresh_token!, String(row.replacement_sealed))).toBeNull()
  })

  it('the sweep clears sealed pairs and the migration adds the grace columns', async () => {
    const { readFileSync } = await import('node:fs')
    const sql = readFileSync(new URL('../../supabase/migrations/20261202280000_mcp_oauth_refresh_and_cimd.sql', import.meta.url), 'utf8')
    expect(sql).toMatch(/replaced_by_hash\s+text/)
    expect(sql).toMatch(/replacement_sealed\s+text/)
    expect(sql).toContain('SET replacement_sealed = NULL')
  })
})

describe('client registration', () => {
  it('still registers clients dynamically (RFC 7591) and offers the refresh grant', async () => {
    const a = app()
    const res = (await a.call('POST', '/v1/mcp-oauth/register', {
      json: { client_name: 'Some IDE', redirect_uris: ['http://127.0.0.1:4567/callback'] },
    })) as unknown as { status: number; body: { client_id: string; grant_types: string[] } }
    expect(res.status).toBe(201)
    expect(res.body.grant_types).toEqual(['authorization_code', 'refresh_token'])
  })
})
