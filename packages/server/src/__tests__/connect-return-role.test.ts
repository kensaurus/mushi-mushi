/**
 * Coming back from GitHub or Linear: the person's role is read again before the code is used, by
 * the rule the start asked (owners and admins of the app's team).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const id = (n: number) => `${n}000000a-0000-4000-8000-000000000000`
const [P, TEAM, OWNER, ADMIN, MEMBER, VIEWER, GUEST] = [1, 2, 3, 4, 5, 6, 7].map(id) as [string, string, string, string, string, string, string]

let db: FakeDb
let me = OWNER
const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: noop }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', me)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { ...(await importOriginal<Record<string, unknown>>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const SECRET = 'fake-connect-secret'
const ENV: Record<string, string> = {
  LINEAR_OAUTH_CLIENT_ID: 'fake-client', LINEAR_OAUTH_CLIENT_SECRET: 'fake-secret', SUPABASE_URL: 'http://fake.local', SUPABASE_SERVICE_ROLE_KEY: 'fake-role',
  ADMIN_ORIGIN: 'http://console.local', ADMIN_BASE_URL: 'http://console.local', MUSHI_GITHUB_CONNECT_SECRET: SECRET,
  GITHUB_APP_SLUG: 'fake-app', GITHUB_APP_ID: '42', GITHUB_APP_CLIENT_ID: 'fake-gh', GITHUB_APP_CLIENT_SECRET: 'fake-gh-secret',
}
let app: Hono
let linearReturns: (req: Request) => Promise<Response>
let connect: typeof import('../../supabase/functions/_shared/github-connect.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => ENV[k] }, serve: (fn: typeof linearReturns) => { linearReturns = fn } }
  connect = await import('../../supabase/functions/_shared/github-connect.ts')
  app = new Hono()
  ;(await import('../../supabase/functions/api/routes/github-connect.ts')).registerGithubConnectRoutes(app as never)
  ;(await import('../../supabase/functions/api/routes/integrations.ts')).registerIntegrationsRoutes(app as never)
  await import('../../supabase/functions/linear-oauth-callback/index.ts')
}, 120_000)

const asked: string[] = []
let roleFails = false
beforeEach(() => {
  me = OWNER
  roleFails = false
  asked.length = 0
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    asked.push(String(input))
    if (String(input).includes('graphql')) return Response.json({ data: { viewer: { id: 'u', name: 'U', organization: { id: 'o1', name: 'Shop team', urlKey: 'shop' } }, teams: { nodes: [] } } })
    if (String(input).includes('/user/installations/')) return Response.json({ repositories: [{ id: 101 }] })
    if (String(input).includes('/user/installations')) return Response.json({ installations: [{ id: 7, app_slug: 'fake-app', app_id: 42, account: { login: 'shop', type: 'User' }, suspended_at: null }] })
    if (String(input).endsWith('/user')) return Response.json({ login: 'shop' })
    return Response.json({ access_token: 'fake-token', token_type: 'Bearer', scope: 'read' })
  }))
  db = makeFakeDb({
    projects: [{ id: P, name: 'Shop', slug: 'shop', organization_id: TEAM, owner_id: OWNER, created_at: '2026-01-01' }],
    organization_members: [[OWNER, 'owner'], [ADMIN, 'admin'], [MEMBER, 'member'], [VIEWER, 'viewer']].map(([user_id, role]) => ({ organization_id: TEAM, user_id, role })),
    // On the app without its team: they look, whatever the row's role says.
    project_members: [{ project_id: P, user_id: GUEST, role: 'admin' }],
    project_settings: [{ project_id: P }],
    linear_oauth_states: [],
  }, {
    rpcError: (fn) => (roleFails ? { code: '57014', message: 'canceling statement' } : null),
    // As the database's own function answers (guest-app-rows-read-only.runtime.test.ts).
    rpc: (fn, a) => {
      if (fn !== 'project_access_role') return 'vault-1'
      if (a.p_user_id === OWNER) return 'owner'
      const role = (rows: string) => (db.tables[rows] as Array<{ user_id: string; role: string }>).find((r) => r.user_id === a.p_user_id)?.role
      return role('organization_members') ?? (role('project_members') ? 'viewer' : null)
    },
  })
})
afterEach(() => vi.unstubAllGlobals())

const github = async (who: string) => {
  const state = await connect.signConnectState(SECRET, { p: P, u: who, r: 'integrations', exp: Math.floor(Date.now() / 1000) + 600 })
  return new URL((await app.request(`/v1/webhooks/github/app-authorize?code=c1&state=${encodeURIComponent(state)}`)).headers.get('location')!)
}
const startLinear = async (who: string) => { me = who; return app.request('/v1/admin/linear-oauth/authorize', { headers: { 'X-Mushi-Project-Id': P } }) }
const linear = async (who: string) => {
  ;(db.tables.linear_oauth_states ??= []).push({ id: id(9), project_id: P, user_id: who, nonce: 'n1', created_at: new Date().toISOString() })
  return new URL((await linearReturns(new Request('http://fake.local/functions/v1/linear-oauth-callback?code=c1&state=n1'))).headers.get('location')!)
}

describe.each([['a viewer', VIEWER], ['a guest', GUEST], ['a member', MEMBER]])('%s', (_name, who) => {
  it('starts no Linear sign-in', async () => {
    expect((await startLinear(who)).status).toBe(403)
    expect(db.tables.linear_oauth_states).toEqual([])
  })
  it('connects nothing on the way back, and the code stays unused', async () => {
    expect((await github(who)).searchParams.get('github_error')).toBe('not_allowed')
    expect((await linear(who)).searchParams.get('linear_error')).toBe('not_allowed')
    expect(asked).toEqual([])
  })
})

it('an admin starts a Linear sign-in and connects both', async () => {
  expect((await startLinear(ADMIN)).status).toBe(200)
  expect(db.tables.linear_oauth_states).toMatchObject([{ project_id: P, user_id: ADMIN }])
  const back = await linear(ADMIN)
  expect([back.searchParams.get('linear_error'), back.searchParams.get('connected')]).toEqual([null, 'linear'])
  expect(db.tables.project_settings).toMatchObject([{ linear_workspace_name: 'Shop team' }])
  expect((await github(ADMIN)).hash).toContain('gh_grant=')
})

it.each([
  ['became a member', () => { (db.tables.organization_members!.find((m) => (m as { user_id: string }).user_id === ADMIN) as { role: string }).role = 'member' }],
  ['left the team', () => { db.tables.organization_members = db.tables.organization_members!.filter((m) => (m as { user_id: string }).user_id !== ADMIN) }],
])('an admin who %s before the answer connects nothing, and the code stays unused', async (_name, change) => {
  change()
  expect((await github(ADMIN)).searchParams.get('github_error')).toBe('not_allowed')
  expect((await linear(ADMIN)).searchParams.get('linear_error')).toBe('not_allowed')
  expect(asked).toEqual([])
})

it('a role that cannot be read connects nothing and says so', async () => {
  roleFails = true
  expect((await github(ADMIN)).searchParams.get('github_error')).toBe('role_not_read')
  expect((await linear(ADMIN)).searchParams.get('linear_error')).toBe('role_not_read')
  expect(asked).toEqual([])
})
