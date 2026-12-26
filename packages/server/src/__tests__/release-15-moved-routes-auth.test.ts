/**
 * FILE: release-15-moved-routes-auth.test.ts
 * PURPOSE: Five route groups left `api` for a sibling function in release 15 (api's upload budget),
 *          and two left api-more for api-loop in release 16 (api-more's upload budget: who writes
 *          an app's fixes, and Who pays). Callers keep the same URL. Each request here goes through
 *          the real forward (proxyToFunction) into the group's real routes and real auth: signed
 *          out, wrong role, API key, right role. Also pinned: a release 15 `api` still reaches the
 *          two release 16 groups through api-more.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '5000000a-0000-4000-8000-0000000000f1'
const P = '1000000a-0000-4000-8000-0000000000f1'
const USERS = { owner: '3000000a-0000-4000-8000-0000000000f1', viewer: '3000000a-0000-4000-8000-0000000000f2', outsider: '3000000a-0000-4000-8000-0000000000f3' }
const KEYS = { read: 'mushi_moved_read_0123456789', sdk: 'mushi_moved_sdk_0123456789', account: 'mushi_moved_account_012345' }
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const FN = resolve(__dirname, '../../supabase/functions')
let proxy: typeof import('../../supabase/functions/_shared/edge-proxy.ts')
const siblings: Record<string, Hono> = {}

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  proxy = await import('../../supabase/functions/_shared/edge-proxy.ts')
  const ext = (siblings['api-ext'] = new Hono())
  ;(await import('../../supabase/functions/api/routes/events-admin.ts')).registerEventsAdminRoutes(ext as never)
  ;(await import('../../supabase/functions/api/routes/portfolio-funnel.ts')).registerPortfolioFunnelRoutes(ext as never)
  ;(await import('../../supabase/functions/api/routes/push.ts')).registerPushRoutes(ext as never)
  const loop = (siblings['api-loop'] = new Hono())
  ;(await import('../../supabase/functions/api/routes/ux-cloud.ts')).registerUxCloudRoutes(loop as never)
  // Release 16: who writes an app's fixes.
  ;(await import('../../supabase/functions/api/routes/fix-agent.ts')).registerFixAgentRoutes(loop as never)
  // The deploy timeline (2026-12-10): new in api-loop, reached through api's forward.
  ;(await import('../../supabase/functions/api/routes/release-deploys.ts')).registerReleaseDeploysRoutes(loop as never)
  // The codebase digest: api-more in release 15, api-repo since 2026-12-09 (api-more's upload budget).
  const repo = (siblings['api-repo'] = new Hono())
  ;(await import('../../supabase/functions/api/routes/repo-digest.ts')).registerRepoDigestRoutes(repo as never)
  // Who pays: api-loop from release 16, api-repo since 2026-12-24 (api-loop's upload budget).
  ;(await import('../../supabase/functions/api/routes/cursor-payers.ts')).registerCursorPayerRoutes(repo as never)
})

beforeEach(() => {
  const roles: Record<string, string | null> = { [USERS.owner]: 'owner', [USERS.viewer]: 'viewer' }
  const key = (raw: string, scopes: string[], account = false) => ({ id: sha(raw).slice(0, 8), key_hash: sha(raw), is_active: true, scopes, owner_user_id: USERS.owner, project_id: account ? null : P, is_org_scoped: account, projects: { name: 'App' } })
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'App', slug: 'app', organization_id: ORG, owner_id: USERS.owner, created_at: '2026-01-01' }],
      organizations: [{ id: ORG, name: 'Team' }],
      organization_members: [
        { organization_id: ORG, user_id: USERS.owner, role: 'owner', created_at: '2026-01-01' },
        { organization_id: ORG, user_id: USERS.viewer, role: 'viewer', created_at: '2026-01-01' },
      ],
      project_api_keys: [key(KEYS.read, ['mcp:read']), key(KEYS.sdk, ['report:write']), key(KEYS.account, ['mcp:write'], true)],
    },
    { autoId: true, rpc: (fn, args) => (fn === 'project_access_role' ? (roles[(args as { p_user_id: string }).p_user_id] ?? null) : null) },
  )
  ;(db as unknown as { auth: unknown }).auth = {
    getClaims: async (token: string) => {
      const sub = USERS[token as keyof typeof USERS]
      return sub ? { data: { claims: { sub, role: 'authenticated', email: 'a@example.test' } }, error: null } : { data: null, error: { message: 'bad token' } }
    },
  }
})

/** The call a client makes to `api`, forwarded as api/index.ts does it. */
async function call(fn: string, method: string, path: string, as: { user?: string; key?: string }, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (as.user) headers.authorization = `Bearer ${as.user}`
  if (as.key) headers['x-mushi-api-key'] = as.key
  const req = new Request(`https://ref.example.test/functions/v1/api${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })
  const fetchImpl = (async (url: string | URL, init: RequestInit) => {
    const u = new URL(String(url))
    expect(u.pathname.startsWith(`/functions/v1/${fn}/v1/`)).toBe(true)
    return siblings[fn].request(u.pathname.slice(`/functions/v1/${fn}`.length) + u.search, { ...init, duplex: 'half' } as RequestInit)
  }) as unknown as typeof fetch
  const res = await proxy.proxyToFunction(req, fn, path.split('?')[0], { supabaseUrl: 'https://ref.example.test', fetchImpl })
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string } }
  return `${res.status} ${json.error?.code ?? 'ok'}`
}

const digest = ['api-repo', 'GET', `/v1/admin/projects/${P}/codebase/digest?report_id=x`] as const
const cloud = ['api-loop', 'POST', `/v1/admin/projects/${P}/ux-runs/cloud`] as const
const summary = ['api-ext', 'GET', `/v1/admin/events/summary?project_id=${P}`] as const
const people = ['api-ext', 'GET', `/v1/admin/events/people?project_id=${P}`] as const
const funnel = ['api-ext', 'GET', `/v1/admin/orgs/${ORG}/funnel`] as const
const funnelPut = ['api-ext', 'PUT', `/v1/admin/orgs/${ORG}/funnel`] as const

describe('the groups moved in release 15 keep their auth behind the forward', () => {
  it('codebase digest: members and an mcp:read key', async () => {
    expect(await call(...digest, {})).toBe('401 MISSING_AUTH')
    expect(await call(...digest, { user: 'forged' })).toBe('401 INVALID_TOKEN')
    expect(await call(...digest, { user: 'outsider' })).toBe('403 FORBIDDEN')
    expect(await call(...digest, { key: KEYS.sdk })).toBe('403 INSUFFICIENT_SCOPE')
    // Past auth: the handler's own check of the deliberately bad report_id answers.
    expect(await call(...digest, { key: KEYS.read })).toBe('400 BAD_REQUEST')
    expect(await call(...digest, { user: 'owner' })).toBe('400 BAD_REQUEST')
  })

  it('UX run in the cloud: a console session that is not a viewer', async () => {
    const body = { mode: 'not-a-mode', personas: 'x', max_usd: -1 }
    expect(await call(...cloud, {}, body)).toBe('401 MISSING_AUTH')
    expect(await call(...cloud, { key: KEYS.account }, body)).toBe('401 MISSING_AUTH')
    expect(await call(...cloud, { user: 'outsider' }, body)).toBe('403 FORBIDDEN')
    expect(await call(...cloud, { user: 'viewer' }, body)).toBe('403 FORBIDDEN')
    expect(await call(...cloud, { user: 'owner' }, body)).not.toMatch(/^(401|403|404 NOT_FOUND)/)
  })

  it('Analytics: members; the summary takes an mcp:read key, people only a console session', async () => {
    expect(await call(...summary, {})).toBe('401 MISSING_AUTH')
    expect(await call(...summary, { user: 'outsider' })).toMatch(/^(403|404) /)
    expect(await call(...summary, { key: KEYS.sdk })).toBe('403 INSUFFICIENT_SCOPE')
    expect(await call(...summary, { key: KEYS.read })).toBe('200 ok')
    expect(await call(...summary, { user: 'owner' })).toBe('200 ok')
    expect(await call(...people, {})).toBe('401 MISSING_AUTH')
    expect(await call(...people, { key: KEYS.read })).toBe('401 MISSING_AUTH')
    expect(await call(...people, { user: 'owner' })).toBe('200 ok')
  })

  it('portfolio funnel: the team reads, an account key reads, only an owner or admin writes', async () => {
    const body = { steps: ['signed_up', 'paid'] }
    expect(await call(...funnel, {})).toBe('401 MISSING_AUTH')
    expect(await call(...funnel, { user: 'outsider' })).toMatch(/^(403|404) /)
    expect(await call(...funnel, { key: KEYS.read })).toMatch(/PORTFOLIO_NEEDS_ACCOUNT_KEY$/)
    expect(await call(...funnel, { key: KEYS.account })).toBe('200 ok')
    expect(await call(...funnel, { user: 'owner' })).toBe('200 ok')
    expect(await call(...funnelPut, {}, body)).toBe('401 MISSING_AUTH')
    expect(await call(...funnelPut, { user: 'viewer' }, body)).toMatch(/^403 /)
    expect(await call(...funnelPut, { key: KEYS.read }, body)).toBe('403 INSUFFICIENT_SCOPE')
    expect(await call(...funnelPut, { user: 'owner' }, body)).not.toMatch(/^(401|403|404)/)
  })

  it('browser notifications: each signed-in person their own; no API key', async () => {
    for (const [method, path] of [['GET', '/v1/push/subscriptions'], ['POST', '/v1/push/subscriptions'], ['DELETE', '/v1/push/subscriptions'], ['POST', '/v1/push/test']] as const) {
      const body = method === 'GET' ? undefined : {}
      expect(await call('api-ext', method, path, {}, body), path).toBe('401 MISSING_AUTH')
      expect(await call('api-ext', method, path, { key: KEYS.account }, body), path).toBe('401 MISSING_AUTH')
      expect(await call('api-ext', method, path, { user: 'viewer' }, body), path).not.toMatch(/^(401|403|404 NOT_FOUND)/)
    }
  })
})

const agentGet = ['api-loop', 'GET', `/v1/admin/projects/${P}/fix-agent`] as const
const agentPut = ['api-loop', 'PUT', `/v1/admin/projects/${P}/fix-agent`] as const
const payers = ['api-repo', 'GET', `/v1/admin/projects/${P}/cursor-payers`] as const

describe('the groups moved in release 16 keep their auth behind the forward', () => {
  it('who writes the fixes: members and an mcp:read key read; only an owner or admin, or an mcp:write key, chooses', async () => {
    const body = { agent: 'not-an-agent' }
    expect(await call(...agentGet, {})).toBe('401 MISSING_AUTH')
    expect(await call(...agentGet, { user: 'forged' })).toBe('401 INVALID_TOKEN')
    expect(await call(...agentGet, { user: 'outsider' })).toBe('404 NOT_FOUND')
    expect(await call(...agentGet, { key: KEYS.sdk })).toBe('403 INSUFFICIENT_SCOPE')
    expect(await call(...agentGet, { key: KEYS.read })).toBe('200 ok')
    expect(await call(...agentGet, { user: 'viewer' })).toBe('200 ok')
    expect(await call(...agentGet, { user: 'owner' })).toBe('200 ok')
    expect(await call(...agentPut, {}, body)).toBe('401 MISSING_AUTH')
    expect(await call(...agentPut, { user: 'outsider' }, body)).toMatch(/^(403|404) /)
    // Since review r5 a viewer role is no access in a changing request: refused as for an app the
    // caller cannot change (404 here, 403 where a route answers that way).
    expect(await call(...agentPut, { user: 'viewer' }, body)).toMatch(/^(403 FORBIDDEN|404 NOT_FOUND)$/)
    expect(await call(...agentPut, { key: KEYS.read }, body)).toBe('403 INSUFFICIENT_SCOPE')
    // Past auth: the handler's own check of the deliberately bad choice answers.
    expect(await call(...agentPut, { user: 'owner' }, body)).toBe('400 INVALID_AGENT')
  })

  it('Who pays: a console session of the app only; no API key', async () => {
    expect(await call(...payers, {})).toBe('401 MISSING_AUTH')
    expect(await call(...payers, { user: 'forged' })).toBe('401 INVALID_TOKEN')
    expect(await call(...payers, { key: KEYS.account })).toBe('401 MISSING_AUTH')
    expect(await call(...payers, { user: 'outsider' })).toBe('404 PROJECT_NOT_FOUND')
    expect(await call(...payers, { user: 'owner' })).toBe('200 ok')
  })
})

const deploys = ['api-loop', 'GET', `/v1/admin/releases/deploys?project_id=${P}`] as const

describe('the deploy timeline behind the forward (2026-12-10)', () => {
  it('members and an mcp:read key read it; no one else', async () => {
    expect(await call(...deploys, {})).toBe('401 MISSING_AUTH')
    expect(await call(...deploys, { user: 'forged' })).toBe('401 INVALID_TOKEN')
    expect(await call(...deploys, { user: 'outsider' })).toMatch(/^(403|404) /)
    expect(await call(...deploys, { key: KEYS.sdk })).toBe('403 INSUFFICIENT_SCOPE')
    expect(await call(...deploys, { key: KEYS.read })).toBe('200 ok')
    expect(await call(...deploys, { user: 'viewer' })).toBe('200 ok')
    expect(await call(...deploys, { user: 'owner' })).toBe('200 ok')
  })
})

describe('an older api while a deploy runs, or after a rollback of api alone', () => {
  it('api-loop passes Who pays on to api-repo, where it is served, and still serves who writes the fixes', () => {
    const loop = readFileSync(resolve(FN, 'api-loop/index.ts'), 'utf8')
    expect(loop).toContain('registerFixAgentRoutes(app)')
    expect(loop).not.toContain('registerCursorPayerRoutes(app)')
    expect(loop).toContain("'/v1/admin/projects/:id/cursor-payers',")
    expect(loop).toContain("proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\\/api-loop(?=\\/)/, '')")
    expect(loop).toContain('registerFixTogetherRoutes(app)')
    expect(readFileSync(resolve(FN, 'api-repo/index.ts'), 'utf8')).toContain('registerCursorPayerRoutes(app)')
  })

  it("api-more passes the app switcher's counts on to api-ext, where they are served", () => {
    const more = readFileSync(resolve(FN, 'api-more/index.ts'), 'utf8')
    expect(more).not.toContain('registerNeedsYouCountsRoutes(app)')
    expect(more).toContain("proxyToFunction(c.req.raw, 'api-ext', c.req.path.replace(/^\\/api-more(?=\\/)/, '')")
    expect(readFileSync(resolve(FN, 'api-ext/index.ts'), 'utf8')).toContain('registerNeedsYouCountsRoutes(app)')
  })
})
