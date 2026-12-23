/**
 * Every signed webhook, sent to its real handler with the real audit and
 * replay code: a delivery without a signature, with a wrong one, for a project
 * without a secret, or sent twice changes nothing after the first good one.
 * Repeats are checked both ways the audit code can learn of them: from the
 * webhook_audit_open function, and from the table when it is not there yet.
 */
import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const SECRET = 'fake-signing-secret'
const SHA = 'b'.repeat(40)

const h = vi.hoisted(() => {
  const state = { auditFunction: true, db: null as unknown, env: {} as Record<string, string>, served: [] as Array<(req: Request) => Response | Promise<Response>> }
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => state.env[k] }, serve: (fn: (req: Request) => Response) => { state.served.push(fn) } }
  // webhook_audit_open (migration 20261129050017): add the pending row, and say
  // whether this delivery id was accepted before.
  const rpc = (fn: string, args: Record<string, string | null>) => ({
    single: async () => {
      if (fn !== 'webhook_audit_open' || !state.auditFunction) return { data: null, error: { code: 'PGRST202', message: 'not found' }, status: 404 }
      const rows = (state.db as { tables: Record<string, Array<Record<string, unknown>>> }).tables.webhook_audit_log!
      const replayed = args.p_delivery_id !== null && rows.some((r) => r.webhook_source === args.p_source && r.delivery_id === args.p_delivery_id && r.outcome === 'accepted')
      const id = `audit-${rows.length + 1}`
      rows.push({ id, webhook_source: args.p_source, delivery_id: args.p_delivery_id, body_hash: args.p_body_hash, outcome: 'pending' })
      return { data: { id, delivery_replayed: replayed }, error: null, status: 200 }
    },
  })
  const client = new Proxy({}, { get: (_t, key) => { if (key === 'rpc') return rpc; const v = (state.db as Record<PropertyKey, unknown>)[key]; return typeof v === 'function' ? v.bind(state.db) : v } })
  return { state, client, resolveIssue: vi.fn(async () => {}), postActivity: vi.fn(async () => undefined) }
})
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => h.client }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => h.client }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), ensureSentry: vi.fn(), withSentry: (fn: unknown) => fn, sentryHonoErrorHandler: (_e: unknown, c: { json: (b: unknown, s: number) => Response }) => c.json({ ok: false }, 500) }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (original) => {
  const pass = async (_c: unknown, next: () => Promise<void>) => { await next() }
  return { ...(await original<object>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/github.ts', async (original) => ({
  ...(await original<object>()),
  fetchLatestCheckRun: vi.fn(async () => ({ status: 'completed', conclusion: 'success' })),
  resolveProjectGithubToken: vi.fn(async () => 'fake'),
}))
vi.mock('../../supabase/functions/_shared/integrations.ts', async (original) => ({ ...(await original<object>()), resolveExternalIssue: h.resolveIssue }))
vi.mock('../../supabase/functions/_shared/plugins.ts', async (original) => ({ ...(await original<object>()), dispatchPluginEvent: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/linear-agent.ts', () => ({ getLinearActorToken: vi.fn(async () => 'fake'), getAgentSessionContext: vi.fn(async () => null), postAgentActivity: h.postActivity }))

const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
const api = new Hono()
registerPublicRoutes(api as never)
const { handler: linearAgent } = await import('../../supabase/functions/webhooks-linear-agent/index.ts')
h.state.served.length = 0
await import('../../supabase/functions/webhooks-linear/index.ts')
const linear = h.state.served.pop()!
await import('../../supabase/functions/webhooks-github-indexer/index.ts')
const indexer = h.state.served.pop()!

let db: FakeDb
const settings = (): Row => db.tables.project_settings![0]!
const hex = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('hex')

interface Hook {
  send: (req: Request) => Response | Promise<Response>
  path: string
  body: unknown
  headers: Record<string, string>
  signature: [name: string, prefix: string]
  delivery: string
  /** True once the delivery had its effect. */
  acted: () => boolean
  removeSecret: () => void
  /** What a refusal answers: Linear retries anything but a 200, so it gets one. */
  refused: number
}

const HOOKS: Record<string, Hook> = {
  'GitHub check run (api)': {
    send: (req) => api.fetch(req), path: '/v1/webhooks/github',
    body: { repository: { full_name: 'acme/shop' }, check_run: { head_sha: SHA, status: 'completed', conclusion: 'success' } },
    headers: { 'X-GitHub-Event': 'check_run' }, signature: ['X-Hub-Signature-256', 'sha256='], delivery: 'X-GitHub-Delivery',
    acted: () => db.tables.fix_attempts![0]!.check_run_conclusion === 'success',
    removeSecret: () => { settings().github_webhook_secret = null }, refused: 401,
  },
  'GitHub App (indexer)': {
    send: (req) => indexer(req), path: '/webhooks-github-indexer',
    body: { action: 'labeled', repository: { full_name: 'acme/shop' } },
    headers: { 'X-GitHub-Event': 'pull_request' }, signature: ['X-Hub-Signature-256', 'sha256='], delivery: 'X-GitHub-Delivery',
    acted: () => audits().includes('accepted'),
    removeSecret: () => { delete h.state.env.GITHUB_APP_WEBHOOK_SECRET }, refused: 401,
  },
  'Linear issue': {
    send: (req) => linear(req), path: '/webhooks-linear',
    body: { action: 'update', organizationId: 'org-1', data: { identifier: 'ENG-5', state: { type: 'completed' } } },
    headers: { 'linear-event': 'Issue' }, signature: ['linear-signature', ''], delivery: 'linear-delivery',
    acted: () => h.resolveIssue.mock.calls.length > 0,
    removeSecret: () => { settings().linear_webhook_secret_ref = null }, refused: 200,
  },
  'Linear agent session': {
    send: (req) => linearAgent(req), path: '/webhooks-linear-agent',
    body: { action: 'created', type: 'AgentSessionEvent', organizationId: 'org-1', data: { agentSession: { id: 'ags_1' } } },
    headers: {}, signature: ['linear-signature', ''], delivery: 'linear-delivery',
    acted: () => h.postActivity.mock.calls.length > 0,
    removeSecret: () => { settings().linear_webhook_secret_ref = null }, refused: 200,
  },
}

const audits = () => (db.tables.webhook_audit_log ?? []).map((r) => r.outcome)
let sender = 0

function deliver(hook: Hook, signature: string | null, delivery = 'delivery-1') {
  const body = JSON.stringify(hook.body)
  const headers: Record<string, string> = { ...hook.headers, 'content-type': 'application/json', [hook.delivery]: delivery, 'cf-connecting-ip': `203.0.113.${++sender}` }
  if (signature !== null) headers[hook.signature[0]] = hook.signature[1] + signature
  return hook.send(new Request(`https://api.test${hook.path}`, { method: 'POST', headers, body }))
}
const signed = (hook: Hook, secret = SECRET) => hex(JSON.stringify(hook.body), secret)

beforeEach(() => {
  h.state.auditFunction = true
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test') }))
  h.state.env = { GITHUB_APP_WEBHOOK_SECRET: SECRET, SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' }
  h.resolveIssue.mockClear()
  h.postActivity.mockClear()
  h.state.db = db = makeFakeDb({
    webhook_audit_log: [],
    fix_attempts: [{ id: 'fix-1', project_id: PROJECT, commit_sha: SHA, check_run_status: 'queued', check_run_conclusion: null }],
    project_settings: [{ id: 's-1', project_id: PROJECT, github_webhook_secret: SECRET, linear_webhook_secret_ref: SECRET, linear_access_token_ref: 'fake', linear_actor_token_ref: 'fake', linear_organization_id: 'org-1' }],
    report_external_issues: [{ report_id: 'report-1', project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: null }],
  }, { autoId: true })
})

describe.each(Object.entries(HOOKS))('%s', (_name, hook) => {
  it.each([['from the audit function', true], ['from the audit table', false]])('a signed delivery is handled once; the same delivery again is a duplicate, %s', async (_from, auditFunction) => {
    h.state.auditFunction = auditFunction
    expect((await deliver(hook, signed(hook))).status).toBeLessThan(300)
    expect(hook.acted()).toBe(true)
    const rows = JSON.stringify(db.tables.fix_attempts)
    h.resolveIssue.mockClear()
    h.postActivity.mockClear()
    expect((await deliver(hook, signed(hook))).status).toBe(409)
    expect(audits()).toEqual(['accepted', 'rejected_replay'])
    expect(h.resolveIssue).not.toHaveBeenCalled()
    expect(h.postActivity).not.toHaveBeenCalled()
    expect(JSON.stringify(db.tables.fix_attempts)).toBe(rows)
  })

  it.each([
    ['no signature', () => null],
    ['an empty signature', () => ''],
    ['a signature made with another secret', () => signed(hook, 'another-secret')],
    ['the signature of another body', () => hex('{}', SECRET)],
  ])('%s changes nothing', async (_case, signature) => {
    expect((await deliver(hook, signature())).status).toBe(hook.refused)
    expect(hook.acted()).toBe(false)
    expect(audits()).toEqual(['rejected_signature'])
  })

  it('without a secret nothing is trusted, also not a signature made with an empty one', async () => {
    hook.removeSecret()
    expect((await deliver(hook, signed(hook), 'd-1')).status).toBe(hook.refused)
    expect((await deliver(hook, signed(hook, ''), 'd-2')).status).toBe(hook.refused)
    expect(hook.acted()).toBe(false)
  })

  it('a stored secret that cannot be read is no secret', async () => {
    const unreadable = 'vault://00000000-0000-4000-8000-000000000000'
    hook.removeSecret()
    Object.assign(settings(), { github_webhook_secret: unreadable, linear_webhook_secret_ref: unreadable })
    for (const guess of [unreadable, 'null', 'undefined', '']) {
      expect((await deliver(hook, signed(hook, guess), `d-${guess}`)).status).toBe(hook.refused)
    }
    expect(hook.acted()).toBe(false)
  })

  it('a refused delivery does not use up its delivery id', async () => {
    await deliver(hook, signed(hook, 'another-secret'))
    expect((await deliver(hook, signed(hook))).status).toBeLessThan(300)
    expect(hook.acted()).toBe(true)
  })
})
