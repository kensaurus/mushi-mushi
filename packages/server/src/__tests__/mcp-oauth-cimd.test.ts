/**
 * FILE: mcp-oauth-cimd.test.ts
 * PURPOSE: OAuth Client ID Metadata Documents for the hosted MCP server
 *          (ADR 0097). An https client_id is fetched under SSRF limits, its
 *          document is validated, its redirect URIs become the registered
 *          ones, and the result is cached as an mcp_oauth_clients row.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  CIMD_CACHE_MS,
  CIMD_MAX_BYTES,
  checkHostResolvesPublic,
  cimdUrlProblem,
  fetchCimdDocument,
  isPublicIp,
  lookupClientUuid,
  parseCimdDocument,
  resolveCimdClient,
} from '../../supabase/functions/_shared/mcp-oauth-cimd.ts'

const CLAUDE_URL = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const publicDns = async () => ['160.79.104.10']

function doc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    client_id: CLAUDE_URL,
    client_name: 'Claude',
    redirect_uris: [CLAUDE_CALLBACK],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none',
    ...overrides,
  }
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

describe('client_id URL rules', () => {
  it('accepts the published Claude and Claude Code documents', () => {
    expect(cimdUrlProblem(CLAUDE_URL)).toBeNull()
    expect(cimdUrlProblem('https://claude.ai/oauth/claude-code-client-metadata')).toBeNull()
  })

  it.each([
    ['http://claude.ai/oauth/x', 'https'],
    ['https://user:pw@claude.ai/oauth/x', 'credentials'],
    ['https://claude.ai:8443/oauth/x', 'port'],
    ['https://claude.ai/oauth/x#frag', 'fragment'],
    ['https://claude.ai/', 'path'],
    ['https://127.0.0.1/meta', 'IP address'],
    ['https://[::1]/meta', 'IP address'],
    ['https://2130706433/meta', 'IP address'],
    ['https://0x7f000001/meta', 'IP address'],
    ['https://localhost/meta', 'public DNS'],
    ['https://metadata.google.internal/meta', 'public DNS'],
    ['https://printer.local/meta', 'public DNS'],
    ['https://intranet/meta', 'public DNS'],
    ['not a url', 'valid URL'],
  ])('refuses %s', (url, why) => {
    expect(cimdUrlProblem(url)).toContain(why)
  })
})

describe('address checks', () => {
  it('knows private, loopback, link-local, CGNAT and metadata addresses', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:7f00:1']) {
      expect(isPublicIp(ip), ip).toBe(false)
    }
    for (const ip of ['160.79.104.10', '8.8.8.8', '2606:4700::6810:84e5', '::ffff:8.8.8.8']) {
      expect(isPublicIp(ip), ip).toBe(true)
    }
  })

  it('needs every resolved address to be public, and refuses when names cannot be resolved', async () => {
    expect(await checkHostResolvesPublic('claude.ai', publicDns)).toBe('ok')
    const mixed = async (_h: string, t: 'A' | 'AAAA') => (t === 'A' ? ['160.79.104.10', '10.0.0.5'] : [])
    expect(await checkHostResolvesPublic('rebind.example', mixed)).toBe('private')
    const nothing = async () => { throw Object.assign(new Error('no record'), { name: 'NotFound' }) }
    expect(await checkHostResolvesPublic('gone.example', nothing)).toBe('unresolved')
    expect(await checkHostResolvesPublic('claude.ai', null)).toBe('unavailable')
    const res = await fetchCimdDocument(CLAUDE_URL, { resolver: null, fetch: vi.fn() as never })
    expect(res).toEqual({ ok: false, reason: 'client_id URL host could not be checked' })
  })
})

describe('document validation', () => {
  it('takes the client name and redirect URIs from a valid document', () => {
    expect(parseCimdDocument(CLAUDE_URL, doc())).toEqual({ ok: true, value: { clientName: 'Claude', redirectUris: [CLAUDE_CALLBACK] } })
  })

  it('refuses a document whose client_id is not its own URL', () => {
    expect(parseCimdDocument(CLAUDE_URL, doc({ client_id: 'https://claude.ai/other' })).ok).toBe(false)
  })

  it('refuses confidential clients, secrets, missing or unsafe redirect URIs', () => {
    expect(parseCimdDocument(CLAUDE_URL, doc({ token_endpoint_auth_method: 'client_secret_basic' })).ok).toBe(false)
    expect(parseCimdDocument(CLAUDE_URL, doc({ client_secret: 'x' })).ok).toBe(false)
    expect(parseCimdDocument(CLAUDE_URL, doc({ redirect_uris: [] })).ok).toBe(false)
    expect(parseCimdDocument(CLAUDE_URL, doc({ redirect_uris: ['javascript:alert(1)'] })).ok).toBe(false)
    expect(parseCimdDocument(CLAUDE_URL, doc({ redirect_uris: ['http://evil.example/cb'] })).ok).toBe(false)
    expect(parseCimdDocument(CLAUDE_URL, doc({ grant_types: ['client_credentials'] })).ok).toBe(false)
    expect(parseCimdDocument(CLAUDE_URL, []).ok).toBe(false)
  })
})

describe('fetching a document', () => {
  it('fetches with redirects off and a timeout, and accepts a valid document', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(doc()))
    const res = await fetchCimdDocument(CLAUDE_URL, { fetch: fetchFn as never, resolver: publicDns })
    expect(res.ok).toBe(true)
    const init = fetchFn.mock.calls[0][1] as RequestInit
    expect(init.redirect).toBe('manual')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('does not fetch a host that resolves to a private address', async () => {
    const fetchFn = vi.fn()
    const res = await fetchCimdDocument(CLAUDE_URL, { fetch: fetchFn as never, resolver: async () => ['169.254.169.254'] })
    expect(res).toEqual({ ok: false, reason: 'client_id URL resolves to a private address' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('refuses a redirect, an error status, a non-JSON body and a body over 64 KB', async () => {
    const run = (r: Response) => fetchCimdDocument(CLAUDE_URL, { fetch: (async () => r) as never, resolver: publicDns })
    expect((await run(new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }))).ok).toBe(false)
    expect((await run(jsonResponse(doc(), { status: 404 }))).ok).toBe(false)
    expect((await run(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))).ok).toBe(false)
    const big = JSON.stringify({ ...doc(), pad: 'x'.repeat(CIMD_MAX_BYTES) })
    const huge = await run(new Response(big, { status: 200, headers: { 'content-type': 'application/json' } }))
    expect(huge).toEqual({ ok: false, reason: 'client metadata document is larger than 64 KB' })
    expect((await run(jsonResponse('{not json'))).ok).toBe(false)
  })
})

describe('the client row', () => {
  let db: FakeDb
  beforeEach(() => {
    db = makeFakeDb({ mcp_oauth_clients: [] })
  })

  it('stores the document as one row keyed by its URL and reuses it inside the cache window', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(doc()))
    const t0 = Date.now()
    const first = await resolveCimdClient(db as never, CLAUDE_URL, t0, { fetch: fetchFn as never, resolver: publicDns })
    expect(first.ok).toBe(true)
    const again = await resolveCimdClient(db as never, CLAUDE_URL, t0 + 1000, { fetch: fetchFn as never, resolver: publicDns })
    expect(again.ok && first.ok && again.value.clientId === first.value.clientId).toBe(true)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(db.table('mcp_oauth_clients')).toHaveLength(1)
    expect(db.table('mcp_oauth_clients')[0]).toMatchObject({ metadata_url: CLAUDE_URL, redirect_uris: [CLAUDE_CALLBACK], client_name: 'Claude' })
    expect(await lookupClientUuid(db as never, CLAUDE_URL)).toBe(first.ok ? first.value.clientId : null)
  })

  it('fetches again after the cache window, and fails closed if the document is now bad', async () => {
    const t0 = Date.now()
    await resolveCimdClient(db as never, CLAUDE_URL, t0, { fetch: (async () => jsonResponse(doc())) as never, resolver: publicDns })
    const later = t0 + CIMD_CACHE_MS + 1
    const changed = await resolveCimdClient(db as never, CLAUDE_URL, later, {
      fetch: (async () => jsonResponse(doc({ redirect_uris: ['https://claude.ai/new_callback'] }))) as never,
      resolver: publicDns,
    })
    expect(changed.ok && changed.value.redirectUris).toEqual(['https://claude.ai/new_callback'])
    expect(db.table('mcp_oauth_clients')[0].redirect_uris).toEqual(['https://claude.ai/new_callback'])
    const broken = await resolveCimdClient(db as never, CLAUDE_URL, later + CIMD_CACHE_MS + 1, {
      fetch: (async () => new Response('gone', { status: 404 })) as never,
      resolver: publicDns,
    })
    expect(broken.ok).toBe(false)
  })

  it('maps only registered uuids and known URLs at the token endpoint', async () => {
    expect(await lookupClientUuid(db as never, '3000000A-0000-4000-8000-000000000000')).toBe('3000000a-0000-4000-8000-000000000000')
    expect(await lookupClientUuid(db as never, 'https://unknown.example/meta')).toBeNull()
    expect(await lookupClientUuid(db as never, 'http://127.0.0.1/meta')).toBeNull()
  })
})

// ─── The authorize endpoint with a URL client_id ──────────────────────────────

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/audit-required.ts', () => ({ requireAudit: async () => null }))
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({
  claimIpRateLimit: async () => null,
  extractClientIp: () => '203.0.113.9',
}))

type Routes = typeof import('../../supabase/functions/api/routes/mcp-oauth.ts')
let routes: Routes
const realFetch = globalThis.fetch

beforeAll(async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.MCP_PUBLIC_BASE_URL = 'https://kensaur.us/mushi-mushi/hosted-mcp'
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] }, resolveDns: publicDns }
  routes = await import('../../supabase/functions/api/routes/mcp-oauth.ts')
})

type Handler = (c: unknown) => unknown
function authorize(query: Record<string, string>): Promise<{ status: number; location?: string; body?: { error?: string } }> {
  const handlers: Record<string, Handler[]> = {}
  const app = {
    get: (path: string, ...h: Handler[]) => { handlers[`GET ${path}`] = h },
    post: (path: string, ...h: Handler[]) => { handlers[`POST ${path}`] = h },
  }
  routes.registerMcpOauthRoutes(app as never)
  const url = `https://example.supabase.co/functions/v1/api/v1/mcp-oauth/authorize?${new URLSearchParams(query)}`
  const c = {
    req: { url, raw: new Request(url), query: (k: string) => new URL(url).searchParams.get(k) ?? undefined, header: () => undefined },
    header: () => {},
    json: (body: unknown, status = 200) => ({ status, body }),
    redirect: (location: string, status = 302) => ({ status, location }),
  }
  const h = handlers['GET /v1/mcp-oauth/authorize']
  return Promise.resolve(h[h.length - 1](c)) as never
}

const pkce = {
  response_type: 'code',
  code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'),
  code_challenge_method: 'S256',
  state: 's',
}

describe('GET /v1/mcp-oauth/authorize with a client metadata document', () => {
  beforeEach(() => {
    state.db = makeFakeDb({ mcp_oauth_clients: [], mcp_oauth_requests: [] }, { autoId: true })
    globalThis.fetch = (async () => jsonResponse(doc())) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('accepts a redirect URI from the document and starts the consent flow', async () => {
    const res = await authorize({ ...pkce, client_id: CLAUDE_URL, redirect_uri: CLAUDE_CALLBACK, resource: 'https://kensaur.us/mushi-mushi/hosted-mcp' })
    expect(res.status).toBe(302)
    expect(res.location).toContain('mcp-auth?txn=')
    const txn = (state.db as FakeDb).table('mcp_oauth_requests')[0]
    const client = (state.db as FakeDb).table('mcp_oauth_clients')[0]
    expect(txn.client_id).toBe(client.client_id)
    expect(client.metadata_url).toBe(CLAUDE_URL)
  })

  it('refuses a redirect URI the document does not list, without redirecting', async () => {
    const res = await authorize({ ...pkce, client_id: CLAUDE_URL, redirect_uri: 'https://evil.example/cb' })
    expect(res.status).toBe(400)
    expect(res.location).toBeUndefined()
  })

  it('refuses a client_id URL that points inside the network', async () => {
    const res = await authorize({ ...pkce, client_id: 'https://127.0.0.1/meta', redirect_uri: CLAUDE_CALLBACK })
    expect(res.status).toBe(400)
    expect(res.body?.error).toBe('invalid_client')
  })

  it('refuses a resource that is not this server', async () => {
    const res = await authorize({ ...pkce, client_id: CLAUDE_URL, redirect_uri: CLAUDE_CALLBACK, resource: 'https://evil.example/mcp' })
    expect(res.status).toBe(302)
    expect(new URL(res.location!).searchParams.get('error')).toBe('invalid_target')
  })
})

