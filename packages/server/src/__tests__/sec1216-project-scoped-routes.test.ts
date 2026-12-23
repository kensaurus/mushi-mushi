/**
 * FILE: packages/server/src/__tests__/sec1216-project-scoped-routes.test.ts
 * PURPOSE: Routes that name a project in the path, or write into one, check
 *          the caller against THAT project with the scope the action needs:
 *            - GET  /v1/admin/projects/:pid/integrations: someone who cannot
 *              open :pid gets 403 (the JWT path used to check the caller's own
 *              first project), and a report:write SDK key is refused;
 *            - POST /v1/admin/projects/:pid/integrations/slack/test: mcp:write,
 *              no viewers, and the platform bot and its default channel only
 *              for an operator's project (resolveProjectSlackBot);
 *            - POST /v1/admin/codebase/upload and /v1/sync/codebase/upload
 *              change the index that steers diagnoses, so mcp:write.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const OPERATOR = 'c0000000-0000-4000-8000-000000000001'
const ALICE = 'c0000000-0000-4000-8000-000000000002'
const BOB = 'c0000000-0000-4000-8000-000000000003'
const VIEWER = 'c0000000-0000-4000-8000-000000000004'
const ORG_A = 'a0000000-0000-4000-8000-0000000000a1'
const P_ALICE = 'b0000000-0000-4000-8000-000000000001'
const P_BOB = 'b0000000-0000-4000-8000-000000000002'
const P_OPERATOR = 'b0000000-0000-4000-8000-000000000003'

type Caller =
  | { kind: 'jwt'; userId: string }
  | { kind: 'key'; userId: string; projectId: string; scopes: string[] }

let db: FakeDb
let caller: Caller
const posted: Array<{ url: string; body: Record<string, unknown> }> = []

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../supabase/functions/_shared/auth.ts')>()
  type C = { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }
  const setCaller = (c: C) => {
    c.set('userId', caller.userId)
    if (caller.kind === 'key') {
      c.set('authMethod', 'apiKey')
      c.set('projectId', caller.projectId)
      c.set('apiKeyScopes', caller.scopes)
      c.set('apiKeyBrowserSignals', { last_seen_origin: null, browser_seen_at: null })
    } else {
      c.set('authMethod', 'jwt')
    }
  }
  const pass = async (c: C, next: () => Promise<void>) => {
    setCaller(c)
    await next()
  }
  return {
    ...actual,
    jwtAuth: pass,
    apiKeyAuth: pass,
    adminOrApiKey: (opts?: { scope?: string }) => async (c: C, next: () => Promise<void>) => {
      if (caller.kind === 'key' && opts?.scope && !actual.keyGrantsAnyScope(caller.scopes, [opts.scope as never])) {
        return c.json({ ok: false, error: { code: 'INSUFFICIENT_SCOPE' } }, 403)
      }
      setCaller(c)
      await next()
    },
  }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next() }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/embeddings.ts', () => ({ createEmbedding: async () => [0.1, 0.2] }))

const env: Record<string, string> = {
  SLACK_BOT_TOKEN: 'xoxb-operator-bot', // check-no-secrets: ignore-line — literal fixture, not a credential
  SLACK_CHANNEL_ID: 'C0OPERATOR',
  MUSHI_OPERATOR_USER_IDS: OPERATOR,
}

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k], toObject: () => ({ ...env }) } }
  // One after another: loads that overlap can hand a mock a half-loaded original (vitest), seen on a busy machine.
  const routes = [
    await import('../../supabase/functions/api/routes/settings-research.ts').then((m) => m.registerSettingsResearchRoutes),
    await import('../../supabase/functions/api/routes/codebase.ts').then((m) => m.registerCodebaseRoutes),
    await import('../../supabase/functions/api/routes/sync.ts').then((m) => m.registerSyncRoutes),
  ]
  app = new Hono()
  for (const register of routes) register(app as never)
}, 120_000)

beforeEach(() => {
  posted.length = 0
  db = makeFakeDb({
    organizations: [{ id: ORG_A, name: 'Alice team', owner_id: ALICE }],
    organization_members: [
      { organization_id: ORG_A, user_id: ALICE, role: 'owner' },
      { organization_id: ORG_A, user_id: VIEWER, role: 'viewer' },
    ],
    projects: [
      { id: P_ALICE, name: 'Alice app', owner_id: ALICE, organization_id: ORG_A },
      { id: P_BOB, name: 'Bob app', owner_id: BOB, organization_id: null },
      { id: P_OPERATOR, name: 'Operator app', owner_id: OPERATOR, organization_id: null },
    ],
    project_members: [],
    project_settings: [
      { project_id: P_ALICE, slack_channel_id: null, slack_webhook_url: null, slack_bot_token_ref: null },
      { project_id: P_BOB, discord_webhook_url: 'https://discord.test/hook', teams_webhook_url: null, slack_bot_token_ref: null },
      { project_id: P_OPERATOR, slack_channel_id: null, slack_webhook_url: null, slack_bot_token_ref: null },
    ],
    project_codebase_files: [],
    integration_health_history: [],
  }, { autoId: true })
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    posted.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const get = (path: string) => app.request(path)
const post = (path: string, body: unknown = {}) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('GET /v1/admin/projects/:pid/integrations', () => {
  it("refuses a signed-in user who cannot open the project, and does not show its webhooks", async () => {
    caller = { kind: 'jwt', userId: ALICE }
    const res = await get(`/v1/admin/projects/${P_BOB}/integrations`)
    expect(res.status).toBe(403)
    expect(JSON.stringify(await res.json())).not.toContain('Discord webhook configured')
  })

  it('answers for a project the caller can open', async () => {
    caller = { kind: 'jwt', userId: BOB }
    const res = await get(`/v1/admin/projects/${P_BOB}/integrations`)
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).toContain('Discord webhook configured')
  })

  it('refuses a public SDK key (report:write) and a key bound to another project', async () => {
    caller = { kind: 'key', userId: BOB, projectId: P_BOB, scopes: ['report:write'] }
    expect((await get(`/v1/admin/projects/${P_BOB}/integrations`)).status).toBe(403)
    caller = { kind: 'key', userId: BOB, projectId: P_BOB, scopes: ['mcp:read'] }
    expect((await get(`/v1/admin/projects/${P_BOB}/integrations`)).status).toBe(200)
    caller = { kind: 'key', userId: ALICE, projectId: P_ALICE, scopes: ['mcp:read'] }
    expect((await get(`/v1/admin/projects/${P_BOB}/integrations`)).status).toBe(403)
  })
})

describe('POST /v1/admin/projects/:pid/integrations/slack/test', () => {
  const slackPosts = () => posted.filter((p) => p.url.startsWith('https://slack.com/api/chat.postMessage'))

  it("never posts with the platform bot for a project that is not the operator's", async () => {
    caller = { kind: 'jwt', userId: ALICE }
    const res = await post(`/v1/admin/projects/${P_ALICE}/integrations/slack/test`)
    expect(res.status).toBe(200)
    expect((await res.json()).data.ok).toBe(false)
    expect(slackPosts()).toEqual([])
  })

  it("does not post into the operator's channel even when the project saved a channel id", async () => {
    db.table('project_settings').find((r) => r.project_id === P_ALICE)!.slack_channel_id = 'C0OPERATOR'
    caller = { kind: 'jwt', userId: ALICE }
    await post(`/v1/admin/projects/${P_ALICE}/integrations/slack/test`)
    expect(slackPosts()).toEqual([])
  })

  it("uses the platform bot for the operator's own project", async () => {
    caller = { kind: 'jwt', userId: OPERATOR }
    const res = await post(`/v1/admin/projects/${P_OPERATOR}/integrations/slack/test`)
    expect((await res.json()).data.ok).toBe(true)
    expect(slackPosts()).toHaveLength(1)
    expect(slackPosts()[0].body.channel).toBe('C0OPERATOR')
  })

  it('needs mcp:write from a key, refuses viewers, and checks the project in the path', async () => {
    caller = { kind: 'key', userId: OPERATOR, projectId: P_OPERATOR, scopes: ['mcp:read'] }
    expect((await post(`/v1/admin/projects/${P_OPERATOR}/integrations/slack/test`)).status).toBe(403)
    caller = { kind: 'jwt', userId: VIEWER }
    expect((await post(`/v1/admin/projects/${P_ALICE}/integrations/slack/test`)).status).toBe(403)
    caller = { kind: 'jwt', userId: ALICE }
    expect((await post(`/v1/admin/projects/${P_OPERATOR}/integrations/slack/test`)).status).toBe(403)
    expect(slackPosts()).toEqual([])
  })
})

describe('codebase upload', () => {
  const body = { filePath: 'src/auth.ts', source: 'export function check() { return true }' }

  for (const path of ['/v1/admin/codebase/upload', '/v1/sync/codebase/upload']) {
    it(`${path} refuses a read-only key and writes nothing`, async () => {
      caller = { kind: 'key', userId: ALICE, projectId: P_ALICE, scopes: ['report:write', 'mcp:read'] }
      const res = await post(path, body)
      expect(res.status).toBe(403)
      expect(db.table('project_codebase_files')).toEqual([])
    })

    it(`${path} accepts an mcp:write key`, async () => {
      caller = { kind: 'key', userId: ALICE, projectId: P_ALICE, scopes: ['mcp:write'] }
      const res = await post(path, body)
      expect(res.status).not.toBe(403)
      expect(res.status).not.toBe(401)
    })
  }
})
