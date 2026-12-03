/**
 * FILE: mcp-oauth-egress.test.ts
 * PURPOSE: MCP OAuth rate limits when many users share one egress range
 *          (Anthropic's 160.79.104.0/21, ADR 0097):
 *            - outside the range nothing changes: per-IP buckets, same caps;
 *            - inside it, /register counts against a range-wide ceiling, and
 *              /token against the user behind the grant under that ceiling,
 *              so one Claude user cannot use up everyone's budget;
 *            - the caller IP the mcp proxy forwards is trusted only with a
 *              valid signature (edge-proxy.ts, the one mechanism api uses on
 *              its own forwards), so nobody can move into the range by a
 *              header; the signing key is derived, never the raw secret.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  SHARED_EGRESS_CEILING_MULTIPLIER,
  oauthRateClaims,
  oauthSubjectClaimFor,
} from '../../supabase/functions/_shared/mcp-oauth-egress.ts'
import {
  CLIENT_IP_HEADER as FORWARDED_IP_HEADER,
  CLIENT_IP_SIG_HEADER as FORWARDED_IP_SIG_HEADER,
  clientIpKey,
  signClientIp,
  verifiedClientIp,
} from '../../supabase/functions/_shared/edge-proxy.ts'
import { REFRESH_TOKEN_PREFIX } from '../../supabase/functions/_shared/mcp-oauth-tokens.ts'
import { createHash, createHmac } from 'node:crypto'

const createHmacHex = (key: string, message: string) => createHmac('sha256', key).update(message).digest('hex')

const state = vi.hoisted(() => ({
  db: null as unknown,
  peerIp: '203.0.113.9',
  buckets: new Map<string, number>(),
  claims: [] as Array<{ key: string; scope: string; max: number }>,
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/audit-required.ts', () => ({ requireAudit: async () => null }))
// The real limiter is a counter per (scope, key) in one window; so is this.
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({
  extractClientIp: () => state.peerIp,
  claimIpRateLimit: async (_db: unknown, key: string, scope: string, max: number) => {
    state.claims.push({ key, scope, max })
    const id = `${scope}|${key}`
    const n = (state.buckets.get(id) ?? 0) + 1
    state.buckets.set(id, n)
    return n > max ? { retryAfterSeconds: 60 } : null
  },
}))

const SERVICE_KEY = 'test-service-role-key'
type Routes = typeof import('../../supabase/functions/api/routes/mcp-oauth.ts')
let routes: Routes

beforeAll(async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/mcp-oauth.ts')
})

const CLAUDE_IP = '160.79.104.20'
const CLIENT = '3000000a-0000-4000-8000-000000000000'
const USER_A = 'a0000000-0000-4000-8000-00000000000a'
const USER_B = 'b0000000-0000-4000-8000-00000000000b'
const sha = (v: string) => createHash('sha256').update(v).digest('hex')

type Handler = (c: unknown) => unknown
function app() {
  const handlers: Record<string, Handler[]> = {}
  routes.registerMcpOauthRoutes({
    get: (p: string, ...h: Handler[]) => { handlers[`GET ${p}`] = h },
    post: (p: string, ...h: Handler[]) => { handlers[`POST ${p}`] = h },
  } as never)
  return async (path: string, opts: { json?: unknown; form?: Record<string, string>; headers?: Record<string, string> } = {}) => {
    const h = handlers[`POST ${path}`]
    const url = `https://example.supabase.co/functions/v1/api${path}`
    const raw = new Request(url, {
      method: 'POST',
      ...(opts.form ? { body: new URLSearchParams(opts.form).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } } : {}),
    })
    const lower = Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
    const c = {
      req: { url, raw, json: async () => opts.json, query: () => undefined, header: (k: string) => lower[k.toLowerCase()] },
      get: () => undefined,
      set: () => {},
      header: () => {},
      json: (body: unknown, status = 200) => ({ status, body }),
    }
    return (await h[h.length - 1](c)) as { status: number; body: { error?: string; refresh_token?: string } }
  }
}

const claudeRegistration = { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }

beforeEach(() => {
  state.buckets.clear()
  state.claims = []
  state.peerIp = '203.0.113.9'
  state.db = makeFakeDb({ mcp_oauth_clients: [], project_api_keys: [], mcp_oauth_refresh_tokens: [] })
})

describe('claim selection', () => {
  it('outside the range: exactly the per-IP bucket, as before', () => {
    expect(oauthRateClaims('203.0.113.9', 'mcp_oauth_register', 20)).toEqual([{ key: '203.0.113.9', scope: 'mcp_oauth_register', maxPerWindow: 20 }])
    expect(oauthSubjectClaimFor('203.0.113.9', 'mcp_oauth_token', 40, USER_A)).toBeNull()
  })

  it('inside the range: one shared ceiling, and a per-user bucket at the per-IP cap', () => {
    const [ceiling] = oauthRateClaims(CLAUDE_IP, 'mcp_oauth_token', 40)
    expect(ceiling).toEqual({ key: 'shared-egress', scope: 'mcp_oauth_token:egress_ceiling', maxPerWindow: 40 * SHARED_EGRESS_CEILING_MULTIPLIER })
    // Every address in the range shares the ceiling.
    expect(oauthRateClaims('160.79.111.1', 'mcp_oauth_token', 40)[0]).toEqual(ceiling)
    const a = oauthSubjectClaimFor(CLAUDE_IP, 'mcp_oauth_token', 40, USER_A)!
    const b = oauthSubjectClaimFor(CLAUDE_IP, 'mcp_oauth_token', 40, USER_B)!
    expect(a.maxPerWindow).toBe(40)
    expect(a.key).not.toBe(b.key)
  })
})

describe('POST /v1/mcp-oauth/register', () => {
  it('outside the range the per-IP cap of 20 per window still holds', async () => {
    const call = app()
    for (let i = 0; i < 20; i++) expect((await call('/v1/mcp-oauth/register', { json: claudeRegistration })).status).toBe(201)
    expect((await call('/v1/mcp-oauth/register', { json: claudeRegistration })).status).toBe(429)
  })

  it('inside the range many identical Claude registrations pass, up to the range ceiling', async () => {
    const call = app()
    state.peerIp = CLAUDE_IP
    const ceiling = 20 * SHARED_EGRESS_CEILING_MULTIPLIER
    for (let i = 0; i < ceiling; i++) {
      const res = await call('/v1/mcp-oauth/register', { json: claudeRegistration })
      if (res.status !== 201) throw new Error(`registration ${i + 1} got ${res.status}`)
    }
    expect((await call('/v1/mcp-oauth/register', { json: claudeRegistration })).status).toBe(429)
  })
})

describe('POST /v1/mcp-oauth/token inside the range', () => {
  /** An account connection for `userId` with one live refresh token. */
  function seedConnection(userId: string, n: number): string {
    const db = state.db as FakeDb
    const keyId = `c000000${n}-0000-4000-8000-000000000000`
    db.table('project_api_keys').push({ id: keyId, is_active: true, scopes: ['mcp:read'], project_id: null, is_org_scoped: true, owner_user_id: userId })
    const raw = `${REFRESH_TOKEN_PREFIX}${String(n).repeat(64)}`
    db.table('mcp_oauth_refresh_tokens').push({
      token_hash: sha(raw), api_key_id: keyId, client_id: CLIENT, user_id: userId, resource: null,
      expires_at: new Date(Date.now() + 86_400_000).toISOString(), used_at: null,
    })
    return raw
  }

  it('one user hitting the cap does not lock out another Claude user', async () => {
    const call = app()
    state.peerIp = CLAUDE_IP
    let a = seedConnection(USER_A, 1)
    const b = seedConnection(USER_B, 2)
    for (let i = 0; i < 40; i++) {
      const res = await call('/v1/mcp-oauth/token', { form: { grant_type: 'refresh_token', refresh_token: a, client_id: CLIENT } })
      expect(res.status).toBe(200)
      a = res.body.refresh_token!
    }
    const limited = await call('/v1/mcp-oauth/token', { form: { grant_type: 'refresh_token', refresh_token: a, client_id: CLIENT } })
    expect(limited.status).toBe(429)
    const other = await call('/v1/mcp-oauth/token', { form: { grant_type: 'refresh_token', refresh_token: b, client_id: CLIENT } })
    expect(other.status).toBe(200)
    // The rate-limited token was not spent: A can retry after the window.
    state.buckets.clear()
    expect((await call('/v1/mcp-oauth/token', { form: { grant_type: 'refresh_token', refresh_token: a, client_id: CLIENT } })).status).toBe(200)
  })
})

describe('caller IP forwarded by the mcp proxy', () => {
  const verify = (ip: string, sig: string, secret: string | undefined) =>
    verifiedClientIp((n) => ({ [FORWARDED_IP_HEADER]: ip, [FORWARDED_IP_SIG_HEADER]: sig } as Record<string, string>)[n], secret)

  it('is trusted only with a valid signature', async () => {
    const sig = await signClientIp(SERVICE_KEY, CLAUDE_IP)
    expect(await verify(CLAUDE_IP, sig, SERVICE_KEY)).toBe(CLAUDE_IP)
    expect(await verify(CLAUDE_IP, sig, 'another-key')).toBeNull()
    expect(await verify('160.79.104.21', sig, SERVICE_KEY)).toBeNull()
    expect(await verify(CLAUDE_IP, 'f'.repeat(64), SERVICE_KEY)).toBeNull()
    expect(await verify(CLAUDE_IP, sig, undefined)).toBeNull()
  })

  it('signs with a key derived from the service-role key, never the raw key', async () => {
    const raw = createHmacHex(SERVICE_KEY, `client-ip:${CLAUDE_IP}`)
    const derivedKey = createHmacHex(SERVICE_KEY, 'mushi-client-ip-v1')
    expect(await clientIpKey(SERVICE_KEY)).toBe(derivedKey)
    expect(await signClientIp(SERVICE_KEY, CLAUDE_IP)).toBe(createHmacHex(derivedKey, `client-ip:${CLAUDE_IP}`))
    expect(await verify(CLAUDE_IP, raw, SERVICE_KEY)).toBeNull()
  })

  it('the mcp proxy and the api use the edge-proxy mechanism, and the old scheme is gone', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const fns = resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/functions')
    const mcp = readFileSync(`${fns}/mcp/index.ts`, 'utf8')
    const route = readFileSync(`${fns}/api/routes/mcp-oauth.ts`, 'utf8')
    const egress = readFileSync(`${fns}/_shared/mcp-oauth-egress.ts`, 'utf8')
    expect(mcp).toContain("from '../_shared/edge-proxy.ts'")
    expect(route).toContain('verifiedClientIp(')
    expect(egress).not.toMatch(/crypto\.subtle|signForwardedIp|X-Mushi-Client-Ip/)
  })

  it('a forged header cannot move a caller into the range; a signed one is used', async () => {
    const call = app()
    state.peerIp = '198.51.100.7'
    await call('/v1/mcp-oauth/register', { json: claudeRegistration, headers: { [FORWARDED_IP_HEADER]: CLAUDE_IP, [FORWARDED_IP_SIG_HEADER]: 'f'.repeat(64) } })
    expect(state.claims.at(-1)).toEqual({ key: '198.51.100.7', scope: 'mcp_oauth_register', max: 20 })

    const sig = await signClientIp(SERVICE_KEY, '192.0.2.44')
    await call('/v1/mcp-oauth/register', { json: claudeRegistration, headers: { [FORWARDED_IP_HEADER]: '192.0.2.44', [FORWARDED_IP_SIG_HEADER]: sig } })
    expect(state.claims.at(-1)).toEqual({ key: '192.0.2.44', scope: 'mcp_oauth_register', max: 20 })
  })

  it('the /authorize limit stays per browser IP', async () => {
    // Read from the route source: authorize never takes the forwarded IP.
    const { readFileSync } = await import('node:fs')
    const { resolve, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/functions/api/routes/mcp-oauth.ts'), 'utf8')
    const authorize = src.split("app.get('/v1/mcp-oauth/authorize'")[1]!.split('app.get(')[0]!
    expect(authorize).toContain("claimIpRateLimit(db, ip, 'mcp_oauth_authorize', 30, '10 minutes')")
    expect(authorize).toContain('extractClientIp(c)')
  })
})
