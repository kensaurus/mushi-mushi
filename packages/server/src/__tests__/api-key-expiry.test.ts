/**
 * A key past its expires_at is refused like a revoked one (ADR 0097: MCP
 * OAuth access tokens last one hour), whether the row is read fresh or comes
 * from the per-worker key cache, by the api and by the hosted mcp function.
 * Before migration 20261202280000 the column is missing (42703): the lookup
 * then reads without it instead of failing every key.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const state = vi.hoisted(() => ({
  replies: [] as Array<{ data: unknown; error: unknown }>,
  selects: [] as string[],
}))

function chain() {
  const q: Record<string, unknown> = {}
  for (const m of ['eq', 'is', 'in', 'or', 'order', 'limit', 'update', 'not', 'gt', 'lt']) q[m] = () => q
  q.select = (cols: string) => {
    state.selects.push(cols)
    return q
  }
  const next = () => Promise.resolve(state.replies.length > 1 ? state.replies.shift()! : state.replies[0])
  q.single = next
  q.maybeSingle = next
  q.then = (r: (v: unknown) => void) => r({ data: null, error: null })
  return q
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({ from: () => chain(), rpc: () => Promise.resolve({ data: null, error: null }) }),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let auth: typeof import('../../supabase/functions/_shared/auth.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  auth = await import('../../supabase/functions/_shared/auth.ts')
})
afterEach(() => {
  vi.useRealTimers()
  state.replies = []
  state.selects = []
})

function ctx(apiKey: string) {
  const vars: Record<string, unknown> = {}
  return {
    get: (k: string) => vars[k],
    set: (k: string, v: unknown) => { vars[k] = v },
    req: { header: (k: string) => (k.toLowerCase() === 'x-mushi-api-key' ? apiKey : undefined), query: () => undefined, path: '/v1/x', method: 'POST', url: 'https://x/v1/x' },
    json: (body: unknown, status = 200) => ({ body, status }),
    header: () => {},
  }
}

type Res = { status: number; body: { error: { code: string } } } | undefined

function row(expiresAt: string | null) {
  return { id: 'k1', key_prefix: 'mushi_abc', project_id: 'p1', is_active: true, scopes: ['report:write'], owner_user_id: 'u1', projects: { name: 'P' }, expires_at: expiresAt }
}

async function ingest(apiKey: string): Promise<Res> {
  try {
    return (await auth.apiKeyAuth(ctx(apiKey) as never, async () => {})) as unknown as Res
  } catch {
    return undefined
  }
}

describe('API key expiry', () => {
  it('refuses a fresh row whose expires_at has passed', async () => {
    state.replies = [{ data: row(new Date(Date.now() - 1000).toISOString()), error: null }]
    const res = await ingest('mushi_expired_fresh')
    expect(res?.status).toBe(401)
    expect(res?.body.error.code).toBe('INVALID_API_KEY')
  })

  it('refuses a cached row once its expires_at passes, without reading again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = new Date('2026-12-02T08:00:00Z')
    vi.setSystemTime(t0)
    state.replies = [{ data: row(new Date(t0.getTime() + 10_000).toISOString()), error: null }]
    const first = await ingest('mushi_expires_while_cached')
    expect(first?.body?.error?.code).not.toBe('INVALID_API_KEY')
    // A read now would fail as an outage (503); a 401 proves the cached row was used and refused.
    state.replies = [{ data: null, error: { code: '', message: '502 Bad gateway' } }]
    vi.setSystemTime(new Date(t0.getTime() + 11_000))
    const later = await ingest('mushi_expires_while_cached')
    expect(later?.status).toBe(401)
    expect(later?.body.error.code).toBe('INVALID_API_KEY')
  })

  it('a key with no expiry is unaffected', async () => {
    state.replies = [{ data: row(null), error: null }]
    const res = await ingest('mushi_no_expiry')
    expect(res?.body?.error?.code).not.toBe('INVALID_API_KEY')
  })

  it('before the migration, a missing expires_at column falls back to the old columns', async () => {
    state.replies = [
      { data: null, error: { code: '42703', message: 'column project_api_keys.expires_at does not exist' } },
      { data: row(null), error: null },
    ]
    const res = await ingest('mushi_pre_migration')
    expect(res?.body?.error?.code).not.toBe('AUTH_UNAVAILABLE')
    expect(state.selects[0]).toContain('expires_at')
    expect(state.selects[1]).not.toContain('expires_at')
  })

  it('a worker key (worker:run) past its expires_at is refused with 401 on the worker routes, as a header or a bearer', async () => {
    const worker = (expiresAt: string | null) => ({
      ...row(expiresAt),
      project_id: null,
      is_org_scoped: true,
      allowed_project_ids: ['p1'],
      scopes: ['worker:run'],
      projects: null,
    })
    const gate = auth.adminOrApiKey({ scope: 'worker:run' })
    const call = async (key: string, as: 'header' | 'bearer') => {
      const c = ctx(as === 'header' ? key : '')
      if (as === 'bearer') c.req.header = (k: string) => (k.toLowerCase() === 'authorization' ? `Bearer ${key}` : undefined)
      let reached = false
      const res = (await gate(c as never, async () => { reached = true })) as unknown as Res
      return { res, reached }
    }
    for (const as of ['header', 'bearer'] as const) {
      state.replies = [{ data: worker(new Date(Date.now() - 1000).toISOString()), error: null }]
      const expired = await call(`mushi_worker_expired_${as}`, as)
      expect(expired.reached).toBe(false)
      expect(expired.res?.status).toBe(401)
      expect(expired.res?.body.error.code).toBe('INVALID_API_KEY')
      state.replies = [{ data: worker(new Date(Date.now() + 86_400_000).toISOString()), error: null }]
      const live = await call(`mushi_worker_live_${as}`, as)
      expect(live.res?.status).not.toBe(401)
    }
  })
})

describe('hosted mcp function', () => {
  const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/functions/mcp/index.ts'), 'utf8')
  const resolveAuth = src.split('async function resolveAuth(')[1]!.split('\nasync function ')[0]!

  it('reads expires_at with the key and refuses an expired one with error="invalid_token"', () => {
    expect(resolveAuth).toContain('allowed_project_ids,expires_at')
    expect(resolveAuth).toMatch(/row\.expires_at && Date\.parse\(row\.expires_at\) <= Date\.now\(\)\)\s*\{\s*throw new InvalidTokenError\(/)
    expect(resolveAuth).toContain("throw new InvalidTokenError('Invalid or revoked API key')")
    expect(src).toContain('unauthorizedJsonRpc(req, e.message, e.code, err instanceof InvalidTokenError)')
    expect(src).toContain("bearerWwwAuthenticateResourceMetadata(metadataUrl, { invalidToken, ...(readOnlyUrl ? { scope: 'mcp:read' } : {}) })")
  })

  it('falls back to the old columns before the migration', () => {
    expect(resolveAuth).toMatch(/includes\('42703'\)/)
  })

  it('signs the caller IP it forwards to the OAuth endpoints', () => {
    const proxy = src.split('async function proxyMcpOauthPost(')[1]!.split('\nfunction ')[0]!
    expect(proxy).toContain('headers[CLIENT_IP_SIG_HEADER] = await signClientIp(signingKey, callerIp)')
  })
})

describe('migration 20261202280000', () => {
  const sql = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261202280000_mcp_oauth_refresh_and_cimd.sql'),
    'utf8',
  )

  it('gives OAuth keys made before refresh tokens one expiry, 30 days out, and touches no other key', () => {
    expect(sql).toMatch(/UPDATE public\.project_api_keys\s+SET expires_at = now\(\) \+ interval '30 days'\s+WHERE label LIKE 'mcp-oauth%'[\s\S]*?expires_at IS NULL/)
    expect(sql.match(/UPDATE public\.project_api_keys/g)).toHaveLength(1)
  })

  it('keeps refresh tokens away from every client role', () => {
    expect(sql).toContain('ALTER TABLE public.mcp_oauth_refresh_tokens ENABLE ROW LEVEL SECURITY;')
    expect(sql).toContain('AS RESTRICTIVE FOR ALL TO public USING (false)')
    expect(sql).toContain('REVOKE ALL ON TABLE public.mcp_oauth_refresh_tokens FROM anon, authenticated;')
  })
})
