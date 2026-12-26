/**
 * Every signed webhook, sent to its real handler with the real audit and
 * replay code: a delivery without a signature, with a wrong one, for a project
 * without a secret, or sent twice changes nothing after the first good one. A
 * delivery whose work failed answers 5xx and is handled when it is sent again.
 * Repeats are checked both ways the audit code can learn of them: from the
 * webhook_audit_open function, and from the table when it is not there yet.
 */
import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const SECRET = 'fake-signing-secret'
const SHA = 'b'.repeat(40)

const h = vi.hoisted(() => {
  const state = { auditFunction: true, vaultDown: false, db: null as unknown, env: {} as Record<string, string>, served: [] as Array<(req: Request) => Response | Promise<Response>> }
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
    // Not there yet: the lookup reads the tables, as this test needs.
    ...(fn === 'repo_binding_candidates' ? { then: (done: (r: unknown) => void) => done({ data: null, error: { code: 'PGRST202', message: 'not found' } }) } : {}),
    ...(fn === 'vault_get_secret' && state.vaultDown ? { then: (done: (r: unknown) => void) => done({ data: null, error: { message: 'vault unavailable' } }) } : {}),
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
  /** A table this hook needs, and a body that needs it when `body` does not. */
  needs: { table: string; body?: unknown }
}

const HOOKS: Record<string, Hook> = {
  'GitHub check run (api)': {
    send: (req) => api.fetch(req), path: '/v1/webhooks/github',
    body: { repository: { full_name: 'acme/shop' }, check_run: { head_sha: SHA, status: 'completed', conclusion: 'success' } },
    headers: { 'X-GitHub-Event': 'check_run' }, signature: ['X-Hub-Signature-256', 'sha256='], delivery: 'X-GitHub-Delivery',
    acted: () => db.tables.fix_attempts![0]!.check_run_conclusion === 'success',
    removeSecret: () => { settings().github_webhook_secret = null }, refused: 401, needs: { table: 'fix_attempts' },
  },
  'GitHub App (indexer)': {
    send: (req) => indexer(req), path: '/webhooks-github-indexer',
    body: { action: 'labeled', repository: { full_name: 'acme/shop' } },
    headers: { 'X-GitHub-Event': 'pull_request' }, signature: ['X-Hub-Signature-256', 'sha256='], delivery: 'X-GitHub-Delivery',
    acted: () => audits().at(-1) === 'accepted',
    removeSecret: () => { delete h.state.env.GITHUB_APP_WEBHOOK_SECRET }, refused: 401,
    needs: { table: 'fix_attempts', body: { action: 'edited', repository: { full_name: 'acme/shop' }, pull_request: { html_url: 'https://github.com/acme/shop/pull/7', number: 7 } } },
  },
  'Linear issue': {
    send: (req) => linear(req), path: '/webhooks-linear',
    body: { action: 'update', organizationId: 'org-1', data: { identifier: 'ENG-5', state: { type: 'completed' } }, updatedFrom: { stateId: 'before' } },
    headers: { 'linear-event': 'Issue' }, signature: ['linear-signature', ''], delivery: 'linear-delivery',
    acted: () => h.resolveIssue.mock.calls.length > 0,
    removeSecret: () => { settings().linear_webhook_secret_ref = null }, refused: 200, needs: { table: 'reports' },
  },
  'Linear agent session': {
    send: (req) => linearAgent(req), path: '/webhooks-linear-agent',
    body: { action: 'created', type: 'AgentSessionEvent', organizationId: 'org-1', data: { agentSession: { id: 'ags_1' } } },
    headers: {}, signature: ['linear-signature', ''], delivery: 'linear-delivery',
    acted: () => h.postActivity.mock.calls.length > 0,
    removeSecret: () => { settings().linear_webhook_secret_ref = null }, refused: 200, needs: { table: 'project_settings' },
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
  h.state.vaultDown = false
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test') }))
  h.state.env = { GITHUB_APP_WEBHOOK_SECRET: SECRET, SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' }
  h.resolveIssue.mockClear()
  h.postActivity.mockClear()
  h.state.db = db = makeFakeDb({
    webhook_audit_log: [],
    fix_attempts: [{ id: 'fix-1', project_id: PROJECT, commit_sha: SHA, check_run_status: 'queued', check_run_conclusion: null }],
    project_settings: [{ project_id: PROJECT, github_webhook_secret: SECRET, linear_webhook_secret_ref: SECRET, linear_access_token_ref: 'fake', linear_actor_token_ref: 'fake', linear_organization_id: 'org-1' }],
    report_external_issues: [{ report_id: 'report-1', project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: null }],
    reports: [{ id: 'report-1', project_id: PROJECT, status: 'fixing', reopened_at: null, reporter_token_hash: null }],
  }, { autoId: true })
})

it('an outcome that could not be stored is logged, and the delivery is still answered', async () => {
  const { log } = await import('../../supabase/functions/_shared/logger.ts')
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
  db.options.failWrite = (t, op) => (t === 'webhook_audit_log' && op === 'update' ? 'write refused' : null)
  const hook = HOOKS['GitHub check run (api)']!
  expect((await deliver(hook, signed(hook))).status).toBe(200)
  expect(warn).toHaveBeenCalledWith('audit resolve failed', expect.objectContaining({ outcome: 'accepted', err: 'write refused' }))
  warn.mockRestore()
})

describe('a signing secret that cannot be read right now', () => {
  const sentry = (path: string): Hook => ({ ...HOOKS['GitHub check run (api)']!, path: `${path}?projectId=${PROJECT}`, body: { action: 'ignored' }, headers: {}, signature: ['sentry-hook-signature', ''], delivery: 'request-id' })
  const hooks: Array<[string, () => Hook]> = [
    ['GitHub check run', () => HOOKS['GitHub check run (api)']!],
    ['Sentry', () => sentry('/v1/webhooks/sentry')],
    ['Sentry Seer', () => sentry('/v1/webhooks/sentry/seer')],
  ]
  it.each(hooks.flatMap(([name, hook]) => [[name, 'the settings row', hook], [name, 'Vault', hook]] as const))('%s, %s: answers 503, not a refusal', async (_name, what, hook) => {
    if (what === 'Vault') { h.state.vaultDown = true; Object.assign(settings(), { github_webhook_secret: 'vault://x', sentry_webhook_secret: 'vault://x' }) }
    else db.options.failRead = (t) => (t === 'project_settings' ? 'read refused' : null)
    const res = await deliver(hook(), signed(hook()))
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'SECRET_READ_FAILED' } })
    expect(audits()).toEqual(['error'])
  })

  it('a reference with nothing behind it, and an unknown project, stay a refusal', async () => {
    settings().github_webhook_secret = 'vault://gone'
    const hook = HOOKS['GitHub check run (api)']!
    expect((await deliver(hook, signed(hook))).status).toBe(401)
    db.options.failRead = (t) => (t === 'project_settings' ? { code: '22P02', message: 'invalid input syntax for type uuid' } : null)
    expect((await deliver(sentry('/v1/webhooks/sentry'), 'x')).status).toBe(403)
  })
})

describe('a fix whose merge could not be saved', () => {
  const PR = 'https://github.com/acme/shop/pull/7'
  const MERGED_AT = new Date().toISOString()
  const merged = (action = 'closed', pr: Row = {}): Hook => ({
    ...HOOKS['GitHub App (indexer)']!,
    body: { action, repository: { full_name: 'acme/shop' }, pull_request: { html_url: PR, number: 7, merged: action === 'closed', state: action === 'closed' ? 'closed' : 'open', merged_at: MERGED_AT, head: { sha: 'c'.repeat(40) }, ...pr } },
  })
  const attempt = (): Row => db.tables.fix_attempts![0]!
  beforeEach(() => { Object.assign(attempt(), { report_id: 'report-1', agent: 'claude_code', pr_url: PR, pr_number: 7, merged_at: null, shipped_at: null, combined_into: null, pr_state: 'open', status: 'completed', created_at: '2026-12-20T00:00:00Z' }) })

  // The state is written first; the merge itself is the second update of the table.
  const failNth = (table: string, n: number) => { let seen = 0; db.options.failWrite = (t, op) => (t === table && op === 'update' && ++seen === n ? 'write refused' : null) }

  it.each([
    ['the state of the pull request', () => failNth('fix_attempts', 1), 'fixed'],
    ['the merge', () => failNth('fix_attempts', 2), 'fixed'],
    ['the fixed report', () => failNth('reports', 1), 'fixing'],
  ])('%s: answers an error, does the rest, and the same delivery completes it later, counted once', async (_what, fail, reportNow) => {
    fail()
    expect((await deliver(merged(), signed(merged()))).status).toBe(500)
    expect(audits().at(-1)).toBe('error')
    expect(db.tables.reports![0]!.status).toBe(reportNow)
    delete db.options.failWrite
    expect((await deliver(merged(), signed(merged()))).status).toBe(200)
    expect(db.tables.reports![0]!.status).toBe('fixed')
    expect(attempt()).toMatchObject({ pr_state: 'merged', merged_at: expect.any(String) })
    expect((db.tables.usage_events ?? []).filter((e) => e.event_name === 'fixes_succeeded')).toHaveLength(1)
  })

  it('a report that could not be read is not taken for one that is gone', async () => {
    db.options.failRead = (t) => (t === 'reports' ? 'read refused' : null)
    expect((await deliver(merged(), signed(merged()))).status).toBe(500)
    delete db.options.failRead
    expect((await deliver(merged(), signed(merged()))).status).toBe(200)
    expect(db.tables.reports![0]!.status).toBe('fixed')
  })

  describe('closed without a merge', () => {
    const closed = merged('closed', { merged: false, merged_at: null, closed_at: MERGED_AT })
    const events = () => (db.tables.fix_events ?? []).filter((e) => String(e.dedupe_key).startsWith('pr_closed_unmerged'))

    it.each<[string, () => void, string]>([
      ['the state of the pull request', () => failNth('fix_attempts', 1), 'classified'],
      ['the report', () => failNth('reports', 1), 'fixing'],
      ['reading the report', () => { db.options.failRead = (t) => (t === 'reports' ? 'read refused' : null) }, 'fixing'],
    ])('%s: answers an error, does the rest, and the same delivery completes it later', async (_what, fail, reportNow) => {
      fail()
      expect((await deliver(closed, signed(closed))).status).toBe(500)
      expect(audits().at(-1)).toBe('error')
      expect(db.tables.reports![0]!.status).toBe(reportNow)
      delete db.options.failWrite
      delete db.options.failRead
      expect((await deliver(closed, signed(closed))).status).toBe(200)
      expect(db.tables.reports![0]!.status).toBe('classified')
      expect(attempt().pr_state).toBe('closed')
      expect(events()).toHaveLength(1)
    })

    it('other fixes of the report that cannot be read may be running: it stays in Fixing', async () => {
      let reads = 0
      // The first read of the table finds the fix of this pull request.
      db.options.failRead = (t) => (t === 'fix_attempts' && ++reads === 2 ? 'read refused' : null)
      expect((await deliver(closed, signed(closed))).status).toBe(500)
      expect(db.tables.reports![0]!.status).toBe('fixing')
      delete db.options.failRead
      expect((await deliver(closed, signed(closed))).status).toBe(200)
      expect(db.tables.reports![0]!.status).toBe('classified')
    })
  })

  it('a new head that could not be saved answers an error', async () => {
    const pushed = merged('synchronize', { head: { sha: 'd'.repeat(40) } })
    failNth('fix_attempts', 1)
    expect((await deliver(pushed, signed(pushed))).status).toBe(500)
    expect((await deliver(pushed, signed(pushed))).status).toBe(200)
    expect(attempt().commit_sha).toBe('d'.repeat(40))
  })
})

// ADR 0165: somebody took the old name of a renamed repository and opened a pull request with the same number.
describe('the same pull request address in somebody else\'s repository', () => {
  const PR = 'https://github.com/acme/shop/pull/7'
  // One moment for both calls of a case: the signature is over the same body.
  const AT = new Date().toISOString()
  const send = (event: string, id: number, body: Row): Hook => ({
    ...HOOKS['GitHub App (indexer)']!, headers: { 'X-GitHub-Event': event },
    body: { repository: { id, full_name: 'acme/shop' }, installation: { id: 9 }, ...body },
  })
  const merged = (id: number) => send('pull_request', id, { action: 'closed', pull_request: { html_url: PR, number: 7, merged: true, state: 'closed', merged_at: AT, head: { sha: 'c'.repeat(40) } } })
  const review = (id: number) => send('pull_request_review', id, { action: 'submitted', review: { id: 1, state: 'approved', user: { login: 'someone', type: 'User' }, submitted_at: AT }, pull_request: { html_url: PR } })
  beforeEach(() => {
    Object.assign(db.tables.fix_attempts![0]!, { report_id: 'report-1', agent: 'claude_code', pr_url: PR, pr_number: 7, merged_at: null, combined_into: null, pr_state: 'open', status: 'completed', created_at: '2026-12-20T00:00:00Z' })
    db.tables.project_repos = [{ id: 'row-1', project_id: PROJECT, repo_url: 'https://github.com/acme/shop', github_repo_id: 101, github_app_installation_id: 5, reconnect_needed_at: null }]
  })
  it.each([['a merge', merged], ['a review', review]])('%s there does nothing here', async (_what, hook) => {
    const before = JSON.stringify([db.tables.fix_attempts, db.tables.reports])
    const res = await deliver(hook(666), signed(hook(666)))
    expect(res.status).toBe(202)
    expect(await res.json()).toMatchObject({ ignored: 'pr_not_a_mushi_fix' })
    expect(JSON.stringify([db.tables.fix_attempts, db.tables.reports])).toBe(before)
  })
  // Merged pull requests keep the address they had, so the former name still leads to them after the move.
  it.each([['a merge', merged], ['a review', review]])('%s there does nothing here once ours has its new name', async (_what, hook) => {
    Object.assign(db.tables.project_repos![0]!, { repo_url: 'https://github.com/acme/store', former_names: ['acme/shop'] })
    const before = JSON.stringify([db.tables.fix_attempts, db.tables.reports])
    const res = await deliver(hook(666), signed(hook(666)))
    expect(res.status).toBe(202)
    expect(await res.json()).toMatchObject({ ignored: 'pr_not_a_mushi_fix' })
    expect(JSON.stringify([db.tables.fix_attempts, db.tables.reports])).toBe(before)
  })
  it('the merge in our own repository counts', async () => {
    expect((await deliver(merged(101), signed(merged(101)))).status).toBe(200)
    expect(db.tables.reports![0]!.status).toBe('fixed')
  })
})

// GitHub sends a delivery once: what is not handled now is lost.
describe('the database cannot be reached for a moment', () => {
  const PAGE = { code: '', message: '<!DOCTYPE html>\n<!--[if lt IE 7]> <html class="no-js ie6"> <![endif]--><head><title>db.test | 522: Connection timed out</title></head>', status: 522 }
  const EMPTY = { code: '', message: '', status: 523 }
  const waits: number[] = []
  beforeEach(() => {
    waits.length = 0
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => { waits.push(ms ?? 0); queueMicrotask(run); return 0 }) as never)
  })
  afterEach(() => { vi.restoreAllMocks() })
  const app = HOOKS['GitHub App (indexer)']!
  const check: Hook = { ...app, body: HOOKS['GitHub check run (api)']!.body, headers: { 'X-GitHub-Event': 'check_run' } }
  const edited: Hook = { ...app, body: app.needs.body }
  /** The first `n` reads of the table meet the outage. */
  const down = (table: string, n: number, how = PAGE) => { let left = n; db.options.failRead = (t) => (t === table && left-- > 0 ? how : null) }

  it.each<[string, Hook, string, typeof PAGE]>([
    ['the check for a repeat, a page', check, 'webhook_audit_log', PAGE],
    ['the check for a repeat, no text', check, 'webhook_audit_log', EMPTY],
    ['the apps of a repository', check, 'project_repos', PAGE],
    ['the fix of a check', check, 'fix_attempts', EMPTY],
    ['the fix of a pull request', edited, 'fix_attempts', PAGE],
    ['the app of a push', { ...app, headers: { 'X-GitHub-Event': 'push' }, body: { after: SHA, installation: { id: 7 }, repository: { name: 'shop', full_name: 'acme/shop', owner: { login: 'acme' } } } }, 'project_repos', PAGE],
  ])('%s: the third try works, and the delivery is handled', async (_what, hook, table, how) => {
    db.tables.project_repos = [{ project_id: PROJECT, repo_url: 'https://github.com/acme/shop', github_app_installation_id: 8, indexing_enabled: true }]
    down(table, 2, how)
    expect((await deliver(hook, signed(hook))).status).toBeLessThan(300)
    expect(audits()).toEqual(['accepted'])
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThan(5_000)
  })

  it.each<[string, Hook, string, typeof PAGE, string]>([
    ['the check for a repeat', check, 'webhook_audit_log', EMPTY, 'Could not check for a repeated delivery: replay lookup failed: [upstream gateway error] Error code 523 from the API gateway, no response body'],
    ['the fix of a pull request', edited, 'fix_attempts', PAGE, 'fix_attempts lookup failed: [upstream gateway error] db.test | 522: Connection timed out'],
  ])('%s, still down at the third try: the stored error names the status, not the page', async (_what, hook, table, how, message) => {
    let reads = 0
    db.options.failRead = (t) => (t === table ? (reads++, how) : null)
    expect((await deliver(hook, signed(hook))).status).toBeGreaterThanOrEqual(500)
    expect(reads).toBe(3)
    expect(db.tables.webhook_audit_log![0]).toMatchObject({ outcome: 'error', response_status: 503, error_message: message })
  })

  it('a pull request of a cloud agent is not taken for one of nobody when its fix cannot be read', async () => {
    const opened: Hook = { ...app, body: { action: 'opened', repository: { full_name: 'acme/shop' }, pull_request: { html_url: 'https://github.com/acme/shop/pull/8', number: 8, state: 'open', head: { ref: 'cursor/fix-1' } } } }
    db.tables.project_repos = [{ project_id: PROJECT, repo_url: 'https://github.com/acme/shop' }]
    let reads = 0
    // The first read looks for the pull request itself.
    db.options.failRead = (t) => (t === 'fix_attempts' && ++reads > 1 ? 'read refused' : null)
    expect((await deliver(opened, signed(opened))).status).toBe(500)
    expect(audits()).toEqual(['error'])
  })

  it('a handled delivery is stored as handled at the second try', async () => {
    let writes = 0
    db.options.failWrite = (t, op) => (t === 'webhook_audit_log' && op === 'update' && ++writes === 1 ? PAGE : null)
    expect((await deliver(edited, signed(edited))).status).toBeLessThan(300)
    expect(audits()).toEqual(['accepted'])
  })
})

it('two GitHub webhooks with their own secrets can send the same body', async () => {
  const other = '2000000b-0000-4000-8000-000000000000'
  db.tables.project_settings!.push({ project_id: other, github_webhook_secret: 'fake-other-secret' })
  db.tables.fix_attempts!.push({ id: 'fix-2', project_id: other, commit_sha: SHA, check_run_status: 'queued', check_run_conclusion: null })
  const hook = HOOKS['GitHub check run (api)']!
  expect((await deliver(hook, signed(hook), 'delivery-1')).status).toBe(200)
  expect((await deliver(hook, signed(hook, 'fake-other-secret'), 'delivery-2')).status).toBe(200)
  expect(db.tables.fix_attempts!.map((r) => r.check_run_conclusion)).toEqual(['success', 'success'])
})

// A repo can have its own webhook and the GitHub App: GitHub then sends the same
// body to both, and each does its own work.
it.each([['the repo webhook first', false], ['the App first', true]])('a repo webhook and the GitHub App both handle the same body, %s', async (_order, appFirst) => {
  const repo = HOOKS['GitHub check run (api)']!
  const app: Hook = { ...HOOKS['GitHub App (indexer)']!, body: repo.body, headers: repo.headers }
  const [first, second] = appFirst ? [app, repo] : [repo, app]
  expect((await deliver(first, signed(first), 'delivery-1')).status).toBeLessThan(300)
  expect((await deliver(second, signed(second), 'delivery-2')).status).toBeLessThan(300)
  expect(audits()).toEqual(['accepted', 'accepted'])
  expect(repo.acted()).toBe(true)
})

const NO_APP = () => { db.tables.project_settings = [] }
// Each is answered before a signature could be checked. The real delivery that
// follows with the same id must still be handled.
it.each<[string, string, Partial<Hook>, (() => void)?]>([
  ['an event the address does not handle', 'GitHub check run (api)', { headers: { 'X-GitHub-Event': 'ping' } }],
  ['a check without a repository', 'GitHub check run (api)', { body: { check_run: { head_sha: SHA } } }],
  ['a check of an unknown commit', 'GitHub check run (api)', { body: { repository: { full_name: 'acme/shop' }, check_run: { head_sha: 'c'.repeat(40) } } }],
  ['a push without a repository', 'GitHub check run (api)', { headers: { 'X-GitHub-Event': 'push' }, body: {} }],
  ['an issue event while no app is connected', 'Linear issue', {}, NO_APP],
  ['a session that is not new', 'Linear agent session', { body: { action: 'updated', type: 'AgentSessionEvent' } }],
  ['a session without an id', 'Linear agent session', { body: { action: 'created', type: 'AgentSessionEvent', data: {} } }],
  ['a session while no app is connected', 'Linear agent session', {}, NO_APP],
])('%s (%s), unsigned: 200, and it never counts as seen', async (_case, name, over, before) => {
  const hook = HOOKS[name]!
  const apps = db.tables.project_settings!
  before?.()
  expect((await deliver({ ...hook, ...over }, null)).status).toBe(200)
  expect(audits()).toEqual(['rejected_signature'])
  db.tables.project_settings = apps
  expect((await deliver(hook, signed(hook))).status).toBeLessThan(300)
  expect(audits()).toEqual(['rejected_signature', 'accepted'])
  expect(hook.acted()).toBe(true)
})

describe.each(Object.entries(HOOKS))('%s', (_name, hook) => {
  it.each([['from the audit function', true], ['from the audit table', false]])('a signed delivery is handled once; the same delivery again answers 200 and does nothing, %s', async (_from, auditFunction) => {
    h.state.auditFunction = auditFunction
    expect((await deliver(hook, signed(hook))).status).toBeLessThan(300)
    expect(hook.acted()).toBe(true)
    const rows = JSON.stringify(db.tables.fix_attempts)
    h.resolveIssue.mockClear()
    h.postActivity.mockClear()
    expect((await deliver(hook, signed(hook))).status).toBe(200)
    expect(audits()).toEqual(['accepted', 'rejected_replay'])
    expect(h.resolveIssue).not.toHaveBeenCalled()
    expect(h.postActivity).not.toHaveBeenCalled()
    expect(JSON.stringify(db.tables.fix_attempts)).toBe(rows)
  })

  it.each([['from the audit function', true], ['from the audit table', false]])('a delivery whose work failed answers 5xx and is not a repeat when it is sent again, %s', async (_from, auditFunction) => {
    h.state.auditFunction = auditFunction
    const event = hook.needs.body ? { ...hook, body: hook.needs.body } : hook
    db.options.failRead = (table) => (table === hook.needs.table ? 'connection lost' : null)
    expect((await deliver(event, signed(event))).status).toBeGreaterThanOrEqual(500)
    expect(audits()).toEqual(['error'])
    db.options.failRead = undefined
    expect((await deliver(event, signed(event))).status).toBeLessThan(300)
    expect(audits()).toEqual(['error', 'accepted'])
    expect(hook.acted()).toBe(true)
  })

  it('the same signed body under another delivery id is a duplicate', async () => {
    expect((await deliver(hook, signed(hook), 'delivery-1')).status).toBeLessThan(300)
    h.resolveIssue.mockClear()
    h.postActivity.mockClear()
    db.tables.fix_attempts![0]!.check_run_conclusion = 'failure'
    expect((await deliver(hook, signed(hook), 'delivery-2')).status).toBe(200)
    expect(audits()).toEqual(['accepted', 'rejected_replay'])
    expect(hook.acted()).toBe(false)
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
