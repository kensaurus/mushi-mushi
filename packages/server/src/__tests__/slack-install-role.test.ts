/**
 * Connecting Slack and listing its channels: for the team's owners and admins, as for the other
 * integrations (ADR 0093). The role is read when the install starts and again when Slack sends the
 * person back, before the code is exchanged.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const id = (n: number) => `${n}000000a-0000-4000-8000-000000000000`
const [P, TEAM, OWNER, MEMBER, VIEWER, GUEST, , ADMIN] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [string, string, string, string, string, string, string, string]

let db: FakeDb
let me = OWNER
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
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

const ENV: Record<string, string> = { SLACK_CLIENT_ID: 'fake-client', SLACK_CLIENT_SECRET: 'fake-secret', SUPABASE_URL: 'http://fake.local', ADMIN_BASE_URL: 'http://console.local' }
let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => ENV[k] } }
  const { registerSettingsResearchRoutes } = await import('../../supabase/functions/api/routes/settings-research.ts')
  app = new Hono()
  registerSettingsResearchRoutes(app as never)
})

const team = { id: TEAM, name: 'Team', slug: 'team', is_personal: false }
const slack = vi.fn(async () => new Response(JSON.stringify({ ok: true, access_token: 'fake-token', team: { id: 'T1', name: 'Shop' } })))
beforeEach(() => {
  me = OWNER
  slack.mockClear()
  vi.stubGlobal('fetch', slack)
  db = makeFakeDb({
    projects: [{ id: P, name: 'Shop', slug: 'shop', organization_id: TEAM, owner_id: OWNER, created_at: '2026-01-01' }],
    organization_members: [[OWNER, 'owner'], [ADMIN, 'admin'], [MEMBER, 'member'], [VIEWER, 'viewer']].map(([user_id, role]) => ({ organization_id: TEAM, user_id, role, organizations: team })),
    // On the app without its team: they look, whatever the row's role says.
    project_members: [{ project_id: P, user_id: GUEST, role: 'admin' }],
    organizations: [team],
    project_settings: [{ project_id: P }],
  })
  ;(db as unknown as { rpc: unknown }).rpc = async (fn: string) => (fn === 'vault_store_secret' ? { data: 'vault-1', error: null } : { data: null, error: { code: 'PGRST202', message: 'no such function' } })
})
afterEach(() => vi.unstubAllGlobals())

const ask = (path: string, who: string) => { me = who; return app.request(path, { headers: { 'X-Mushi-Project-Id': P } }) }
const start = (who: string) => ask('/v1/admin/integrations/slack/install', who)
const stateFor = async (who: string) => new URL(((await (await start(who)).json()) as { data: { url: string } }).data.url).searchParams.get('state')!
const finish = async (state: string) => (await app.request(`/v1/webhooks/slack/oauth-callback?code=c1&state=${encodeURIComponent(state)}`)).headers.get('location')
const saved = () => db.tables.project_settings![0] as Record<string, unknown>

describe.each([['a member', () => MEMBER], ['a viewer', () => VIEWER], ['a guest', () => GUEST]] as const)('%s', (_name, who) => {
  it('starts no install and reads no channel names', async () => {
    for (const path of ['install', 'channels']) {
      const res = await ask(`/v1/admin/integrations/slack/${path}`, who())
      expect(res.status, path).toBe(403)
      expect(((await res.json()) as { error: { code: string } }).error.code, path).toBe('ROLE_REQUIRED')
    }
    expect(slack).not.toHaveBeenCalled()
  })
})

it.each([['the owner', () => OWNER], ['an admin', () => ADMIN]] as const)('%s connects Slack', async (_name, who) => {
  expect(await finish(await stateFor(who()))).toBe('http://console.local/integrations/config?slack_connected=1')
  expect(saved()).toMatchObject({ slack_bot_token_ref: 'vault-1', slack_team_id: 'T1' })
})

const becomes = (role: string) => () => { (db.tables.organization_members!.find((m) => (m as { user_id: string }).user_id === ADMIN) as { role: string }).role = role }
it.each([
  ['became a member', becomes('member')],
  ['became a viewer', becomes('viewer')],
  ['left the team', () => { db.tables.organization_members = db.tables.organization_members!.filter((m) => (m as { user_id: string }).user_id !== ADMIN) }],
] as const)('an admin who %s before Slack answered connects nothing, and the code stays unused', async (_name, change) => {
  const state = await stateFor(ADMIN)
  change()
  expect(await finish(state)).toBe('http://console.local/integrations/config?slack_error=not_allowed')
  expect(slack).not.toHaveBeenCalled()
  expect(saved().slack_bot_token_ref).toBeUndefined()
})

it('a state that names no person is refused', async () => {
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
  const payload = new TextEncoder().encode(`${P}:${id(7)}:${Date.now() + 60_000}`)
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(ENV.SLACK_CLIENT_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const state = `${b64(payload)}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, payload)))}`
  expect(await finish(state)).toBe('http://console.local/integrations/config?slack_error=invalid_state')
  expect(slack).not.toHaveBeenCalled()
})
