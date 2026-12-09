/**
 * FILE: pq-supabase.test.ts
 * PURPOSE: Post-quantum readiness, Supabase layers and the run end to end (ADR 0136):
 *          - the public JWKS: empty keys = the legacy shared secret, keys = their algorithms;
 *          - the saved token's Management API reads: 403 = Not checked with the permission named,
 *            no token = never called, the token never appears in what is stored;
 *          - runPqCheck stores one run on portfolio_radar_pq (never portfolio_radar) and
 *            readPqReadiness reads one row per layer;
 *          - the routes: flag off = { available: false }, a member cannot run it, 6/h.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { parseJwks, parseSigningKeys, parseSslEnforcement, readSupabasePq } from '../../supabase/functions/_shared/pq-check/supabase.ts'
import { PQ_RULE_IDS } from '../../supabase/functions/_shared/radar/types.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let run: typeof import('../../supabase/functions/_shared/pq-check/run.ts')
let routes: typeof import('../../supabase/functions/api/routes/pq-readiness.ts')
let HonoCtor: typeof import('hono').Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  run = await import('../../supabase/functions/_shared/pq-check/run.ts')
  routes = await import('../../supabase/functions/api/routes/pq-readiness.ts')
  HonoCtor = (await import('hono')).Hono
})

const REF = 'dxptnwrhwsqckaftyymj'
const TOKEN = 'sbp_' + 'f'.repeat(40)
const P = '1000000c-0000-4000-8000-0000000000aa'

describe('the public key list (JWKS)', () => {
  it('empty keys: only the legacy shared secret signs sign-ins', () => {
    expect(parseJwks(200, '{"keys":[]}')).toEqual({ kind: 'legacy_only' })
  })
  it('populated: the algorithms in use', () => {
    expect(parseJwks(200, JSON.stringify({ keys: [{ kty: 'EC', alg: 'ES256', kid: 'a' }, { kty: 'RSA', alg: 'RS256', kid: 'b' }] }))).toEqual({ kind: 'signing_keys', algs: ['ES256', 'RS256'] })
  })
  it('anything else cannot be read', () => {
    expect(parseJwks(404, '').kind).toBe('unreadable')
    expect(parseJwks(200, '<html>').kind).toBe('unreadable')
  })
})

describe('the Management API reads', () => {
  it('a 403 names the permission the saved token needs', () => {
    expect(parseSslEnforcement(403, '')).toEqual({ kind: 'forbidden', permission: 'Database: Read only' })
    expect(parseSigningKeys(401, '')).toEqual({ kind: 'forbidden', permission: 'Auth: Read only' })
  })
  it('reads SSL enforcement and the key in use', () => {
    expect(parseSslEnforcement(200, '{"currentConfig":{"database":false},"appliedSuccessfully":true}')).toEqual({ kind: 'not_enforced' })
    expect(parseSigningKeys(200, JSON.stringify({ keys: [{ algorithm: 'HS256', status: 'previously_used' }, { algorithm: 'ES256', status: 'in_use' }] }))).toEqual({ kind: 'read', inUse: { algorithm: 'ES256' } })
  })
  it('without a saved token it never calls the Management API', async () => {
    const mgmtGet = vi.fn()
    const facts = await readSupabasePq(REF, { publicGet: async () => ({ status: 200, text: '{"keys":[]}' }), token: async () => null, mgmtGet })
    expect(mgmtGet).not.toHaveBeenCalled()
    expect(facts).toEqual({ ref: REF, jwks: { kind: 'legacy_only' }, ssl: { kind: 'no_token' }, signingKeys: { kind: 'no_token' } })
  })
  it('with a token, GETs only, and only the two read endpoints', async () => {
    const urls: string[] = []
    const facts = await readSupabasePq(REF, {
      publicGet: async () => ({ status: 200, text: '{"keys":[]}' }),
      token: async () => TOKEN,
      mgmtGet: async (url) => { urls.push(url); return { status: 403, text: '' } },
    })
    expect(urls.sort()).toEqual([`https://api.supabase.com/v1/projects/${REF}/config/auth/signing-keys`, `https://api.supabase.com/v1/projects/${REF}/ssl-enforcement`])
    expect(facts.ssl).toEqual({ kind: 'forbidden', permission: 'Database: Read only' })
  })
  it('a ref that is not a Supabase ref is never fetched', async () => {
    const publicGet = vi.fn()
    expect((await readSupabasePq('../evil', { publicGet, token: async () => TOKEN, mgmtGet: vi.fn() })).ref).toBeNull()
    expect(publicGet).not.toHaveBeenCalled()
  })
})

function deps(over: Partial<import('../../supabase/functions/_shared/pq-check/run.ts').PqRunDeps> = {}) {
  return {
    tls: { connect: async () => { throw new Error('no network in tests') }, resolve: async () => ['93.184.216.34'], timeoutMs: 10 },
    supabase: () => ({ publicGet: async () => ({ status: 200, text: '{"keys":[]}' }), token: async () => TOKEN, mgmtGet: async () => ({ status: 403, text: '' }) }),
    resolveRepo: async () => ({ ok: false as const, repoConnected: false, tokenAvailable: false, reason: 'no repo' }),
    getDefaultHead: async () => ({ branch: 'main', sha: 'a'.repeat(40) }),
    listTree: async () => ({ entries: [], truncated: false }),
    readBlobs: async () => new Map<string, string | null>(),
    now: () => new Date('2026-12-09T00:00:00Z'),
    ...over,
  }
}

function seed() {
  return makeFakeDb({
    app_recipe_snapshots: [{ project_id: P, is_current: true, manifest: { deploy: { targets: [{ url: 'https://app.example.com/' }] } } }],
    project_settings: [{ project_id: P, supabase_project_ref: REF }],
    gate_runs: [],
    gate_findings: [],
  })
}

describe('runPqCheck and readPqReadiness', () => {
  it('stores one run on its own gate and reads one row per layer; the token is never stored', async () => {
    const db = seed()
    const summary = await run.runPqCheck(db as never, P, deps() as never, 'manual')
    const runs = db.table('gate_runs') as Array<{ gate: string; status: string }>
    expect(runs.map((r) => r.gate)).toEqual(['portfolio_radar_pq'])
    expect(summary.results.map((r) => r.ruleId)).toEqual([...PQ_RULE_IDS])
    expect(JSON.stringify([db.table('gate_runs'), db.table('gate_findings')])).not.toContain(TOKEN)
    const view = await run.readPqReadiness(db as never, P)
    expect(view.layers.map((l) => l.ruleId)).toEqual([...PQ_RULE_IDS])
    const byId = Object.fromEntries(view.layers.map((l) => [l.ruleId, l]))
    expect(byId.pq_jwt_legacy_secret.reason).toBe('Sign-ins are signed with the legacy shared secret. Move to signing keys (Supabase guide).')
    expect(byId.pq_jwt_legacy_secret.findings[0].fix).toContain('Signing keys')
    expect(byId.pq_db_ssl_enforcement.reason).toBe('Not checked: the saved token needs Database: Read only.')
    expect(byId.pq_db_tls.reason).toBe('Not checked: connect GitHub to check the repo.')
    // No network here: the TLS layers could not look, so they are not OK.
    expect(byId.pq_https_kex.state).toBe('unknown')
  })

  it('reads only the declared https site hosts, at most 3', () => {
    expect(run.declaredSiteHosts({ deploy: { targets: [{ url: 'https://a.example.com' }, { url: 'http://b.example.com' }, { url: 'https://c.example.com:8443' }, { url: 'https://d.example.com' }, { url: 'https://e.example.com' }, { url: 'https://f.example.com' }] } })).toEqual(['a.example.com', 'd.example.com', 'e.example.com'])
  })
})

describe('the routes', () => {
  function app(o: { role?: string; flag?: boolean; allowed?: boolean } = {}) {
    const db = seed()
    const started: string[] = []
    const a = new HonoCtor()
    a.use('*', async (c, next) => {
      c.set('userId' as never, 'user-a' as never)
      await next()
    })
    routes.registerPqReadinessRoutes(a as never, {
      ...routes.defaultPqRouteDeps,
      getServiceClient: () => db as never,
      jwtAuth: async (_c, next) => next(),
      userCanAccessProject: (async () => ({ allowed: true, role: o.role ?? 'owner' })) as never,
      flagOn: async () => o.flag ?? true,
      claimRateLimit: (async () => ({ allowed: o.allowed ?? true, retryAfterSec: 1200 })) as never,
      runInBackground: (p: Promise<unknown>) => { started.push('run'); void p },
      run: (async () => ({}) as never) as never,
      pq: deps() as never,
    })
    return { a, started }
  }

  it('flag off: available false, and a run is refused', async () => {
    const { a, started } = app({ flag: false })
    const res = await a.request(`/v1/admin/projects/${P}/pq-readiness`)
    expect(await res.json()).toEqual({ ok: true, data: { available: false } })
    expect((await a.request(`/v1/admin/projects/${P}/pq-readiness/run`, { method: 'POST' })).status).toBe(404)
    expect(started).toEqual([])
  })

  it('flag on: one row per layer, Not checked yet before the first run', async () => {
    const { a } = app()
    const body = (await (await a.request(`/v1/admin/projects/${P}/pq-readiness`)).json()) as { data: { available: boolean; layers: Array<{ reason: string }> } }
    expect(body.data.available).toBe(true)
    expect(body.data.layers).toHaveLength(PQ_RULE_IDS.length)
    expect(body.data.layers.every((l) => l.reason === 'Not checked yet.')).toBe(true)
  })

  it('a member or viewer cannot run it; an owner or admin can, 6 times an hour', async () => {
    expect((await app({ role: 'member' }).a.request(`/v1/admin/projects/${P}/pq-readiness/run`, { method: 'POST' })).status).toBe(403)
    expect((await app({ role: 'viewer' }).a.request(`/v1/admin/projects/${P}/pq-readiness/run`, { method: 'POST' })).status).toBe(403)
    const admin = app({ role: 'admin' })
    expect((await admin.a.request(`/v1/admin/projects/${P}/pq-readiness/run`, { method: 'POST' })).status).toBe(202)
    expect(admin.started).toEqual(['run'])
    const limited = await app({ allowed: false }).a.request(`/v1/admin/projects/${P}/pq-readiness/run`, { method: 'POST' })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('1200')
  })
})
