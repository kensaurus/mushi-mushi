/**
 * FILE: packages/server/src/__tests__/openapi-real-answers.test.ts
 * PURPOSE: The API reference is a promise, and its examples are written by the
 *          same hand as its schemas. So the real route handlers run here on a
 *          fake database, and what they answer is held against the document:
 *          the status is listed, the body fits the schema, and no key is left
 *          out. The document's own request examples are the bodies sent.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { schemaProblems, undeclaredKeys } from './json-schema-check.ts'

type Json = Record<string, any>

const P = '10000000-0000-4000-8000-000000000001'
const REPORT = '10000000-0000-4000-8000-000000000002'
const OPEN_REPORT = '10000000-0000-4000-8000-000000000003'
const CHILD = '10000000-0000-4000-8000-000000000004'
const NOTICE = '10000000-0000-4000-8000-000000000005'
const FEATURE = '10000000-0000-4000-8000-000000000006'
const MISSING = '10000000-0000-4000-8000-0000000000ff'
const ORG = '10000000-0000-4000-8000-000000000007'
const PERSON = '10000000-0000-4000-8000-000000000008'
const TIER = '10000000-0000-4000-8000-000000000009'
const KEY = '10000000-0000-4000-8000-00000000000a'
const OWNER = '10000000-0000-4000-8000-00000000000b'
const TOKEN = 'rk1_' + 'a'.repeat(64)
const T0 = '2026-12-01T00:00:00+00:00'
const T1 = '2026-12-02T00:00:00+00:00'

let db: FakeDb
let env: Record<string, string> = {}
let scopes: string[] = []
/** GitHub, as the routes see it: the path after api.github.com to its answer. Anything else is a 404. */
let github: Record<string, unknown> = {}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db, getUserClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), tagLangfuseTrace: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const logger: Json = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child: () => logger }
  return { log: logger, createLogger: () => logger }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('apiKeyScopes', scopes)
    c.set('apiKeyId', KEY)
    c.set('authMethod', 'apiKey')
    c.set('userId', OWNER)
    await next()
  }
  return { ...(await importOriginal<Json>()), jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/webhook-middleware.ts', () => {
  class ReplayAttackError extends Error {}
  class RateLimitError extends Error {}
  return { createWebhookMiddleware: () => ({}), ReplayAttackError, RateLimitError }
})
vi.mock('../../supabase/functions/api/routes/cli-auth.ts', () => ({ claimIpRateLimit: async () => (limited ? { retryAfterSeconds: 60 } : null), extractClientIp: () => '203.0.113.1' }))
vi.mock('../../supabase/functions/_shared/notifications.ts', async (importOriginal) => ({
  ...(await importOriginal<Json>()),
  createNotification: async () => ({ sent: [], skipped: [], failed: [] }),
}))

// Who a signed token belongs to: `user:<id>` stands for a token signed for that person.
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', async (importOriginal) => ({
  ...(await importOriginal<Json>()),
  verifyEndUserToken: async (_db: unknown, _p: string, token?: string | null) => (token?.startsWith('user:') ? { externalUserId: token.slice(5), endUserId: PERSON } : null),
  checkEndUserToken: async (_db: unknown, _p: string, token?: string | null) => (token?.startsWith('user:') ? { externalUserId: token.slice(5) } : null),
}))
vi.mock('../../supabase/functions/_shared/verify-host-jwt.ts', () => ({
  verifyHostJwt: async ({ token }: { token: string }) => {
    if (!token.startsWith('host:')) throw new Error('bad signature')
    return { sub: token.slice(5) }
  },
  markJwtVerified: async () => {},
}))
// The assistant's model call: it answers `reply`, or throws it.
let reply: Json | Error = {}
vi.mock('../../supabase/functions/_shared/claude-messages.ts', () => ({
  claudeGenerateObject: async () => {
    if (reply instanceof Error) throw reply
    return { object: { text: '', steps: [], question: '', options: [], ...reply }, usage: { promptTokens: 10, completionTokens: 5 } }
  },
}))
vi.mock('../../supabase/functions/_shared/llm-failover.ts', async (importOriginal) => ({
  ...(await importOriginal<Json>()),
  withAnthropicOrOpenAi: async (_db: unknown, _p: string, primary: (k: unknown) => Promise<unknown>) => ({
    result: await primary({ key: 'k', source: 'byok', model: 'example-model' }), usedProvider: 'anthropic', model: 'example-model', fallbackUsed: false,
  }),
}))
vi.mock('../../supabase/functions/_shared/github.ts', async (importOriginal) => ({ ...(await importOriginal<Json>()), resolveProjectGithubToken: async () => 'example-token' }))
vi.mock('../../supabase/functions/_shared/observability.ts', () => ({ createTrace: () => ({ id: 'trace-1', span: () => ({ end: () => {} }), end: async () => {} }) }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ logLlmInvocation: async () => {} }))
vi.mock('../../supabase/functions/_shared/llm-cost.ts', () => ({ priceLlmCall: async () => ({ costUsd: 0 }) }))

let app: Hono
let spec: Json
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => env[k] } }
  app = new Hono()
  const { registerPublicRoutes } = await import('../../supabase/functions/api/routes/public.ts')
  registerPublicRoutes(app as never)
  const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')
  registerRewardsRoutes(app as never)
  const { registerReleasesRoutes } = await import('../../supabase/functions/api/routes/releases.ts')
  registerReleasesRoutes(app as never)
  const { registerSessionRoutes } = await import('../../supabase/functions/api/routes/sessions.ts')
  registerSessionRoutes(app as never)
  const { registerEventRoutes } = await import('../../supabase/functions/api/routes/events.ts')
  registerEventRoutes(app as never)
  const { registerSdkAssistantRoutes } = await import('../../supabase/functions/api/routes/sdk-assistant.ts')
  registerSdkAssistantRoutes(app as never)
  const { registerRecipeIngestRoutes } = await import('../../supabase/functions/api/routes/recipe-ingest.ts')
  registerRecipeIngestRoutes(app as never)
  const { registerSecurityProofRoutes } = await import('../../supabase/functions/api/routes/security-proof.ts')
  registerSecurityProofRoutes(app as never)
  const { registerUxCaptureBuildRoutes } = await import('../../supabase/functions/api/routes/ux-capture-build.ts')
  registerUxCaptureBuildRoutes(app as never)
  const { registerUxTimelineRoutes } = await import('../../supabase/functions/api/routes/ux-timeline.ts')
  registerUxTimelineRoutes(app as never)
  const { registerPdcaRoutes } = await import('../../supabase/functions/api/routes/pdca.ts')
  registerPdcaRoutes(app as never)
  const { buildSpec } = await import('../../supabase/functions/api/routes/openapi.ts')
  spec = buildSpec('https://example.com/functions/v1/api') as Json
}, 60_000)

const operation = (id: string): { method: string; path: string; op: Json } => {
  for (const [path, item] of Object.entries(spec.paths as Json)) {
    for (const [method, op] of Object.entries(item as Json)) if ((op as Json).operationId === id) return { method: method.toUpperCase(), path, op: op as Json }
  }
  throw new Error(`no operation ${id}`)
}

interface Call { params?: Record<string, string>; query?: string; body?: unknown; headers?: Record<string, string> }

/** Call the real route for an operation and hold its answer against the document. */
async function answer(id: string, { params = {}, query = '', body, headers = {} }: Call = {}): Promise<{ status: number; json: Json }> {
  const { method, path, op } = operation(id)
  const example = op.requestBody?.content?.['application/json']?.example
  const sent = body === undefined ? example : body
  const res = await app.request(path.replace(/\{(\w+)\}/g, (_m, k: string) => params[k] ?? `no-${k}`) + query, {
    method,
    headers: { ...(sent === undefined ? {} : { 'content-type': 'application/json' }), 'X-Reporter-Token': 'device-token', ...headers },
    ...(sent === undefined ? {} : { body: typeof sent === 'string' ? sent : JSON.stringify(sent) }),
  })
  const json = (await res.json()) as Json
  const listed = op.responses[String(res.status)] as Json | undefined
  expect(listed, `${id} answered ${res.status} ${JSON.stringify(json.error ?? '')}, which the document does not list`).toBeDefined()
  const response = listed!.$ref ? spec.components.responses[(listed!.$ref as string).split('/').pop()!] : listed
  const schema = response.content['application/json'].schema as Json
  expect(schemaProblems(spec, schema, json, `${id} ${res.status}`)).toEqual([])
  expect(undeclaredKeys(spec, schema, json, `${id} ${res.status}`)).toEqual([])
  for (const header of Object.keys(response.headers ?? {})) expect(res.headers.get(header), `${id} ${res.status} sends no ${header}`).toBeTruthy()
  if (json.error?.code) expect(`${response.description}`, `${id} ${res.status} does not name ${json.error.code}`).toContain(json.error.code)
  return { status: res.status, json }
}

const report = (id: string, extra: Row = {}): Row => ({
  id, project_id: P, status: 'fixed', title: null, summary: 'Save fails', description: 'It does nothing.', user_category: 'bug', app_version: '1.4.0',
  environment: { url: 'https://example.com/settings?tab=1' }, report_group_id: null, fixed_in_version: '1.4.1', created_at: T0, regression_count: 0,
  reporter_token_hash: TOKEN, end_user_id: null, ...extra,
})

/** What the migrated mushi_apply_reporter_feedback answers for the seeded reports. */
function feedback(args: Json): Json {
  const id = args.p_report_id
  if (id === OPEN_REPORT) return { ok: true, code: 'SIGNAL_RECORDED', report_id: id, status: 'classified' }
  if (args.p_signal === 'confirms') return { ok: true, code: 'VERIFIED', report_id: id, status: 'verified' }
  return { ok: true, code: 'REOPENED', report_id: id, child_report_id: CHILD, status: 'reopened' }
}

beforeEach(async () => {
  env = {}
  scopes = ['report:write']
  github = {}
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const { host, pathname } = new URL(String(url))
    const found = host === 'api.github.com' ? github[pathname] : undefined
    return new Response(JSON.stringify(found ?? {}), { status: found === undefined ? 404 : 200 })
  })
  reply = { kind: 'answer', text: 'Open Settings, then Profile.' }
  const { forgetCounting } = await import('../../supabase/functions/_shared/count-visits.ts')
  forgetCounting()
  const { reporterKey } = await import('../../supabase/functions/_shared/reporter-token.ts')
  const key = await reporterKey('device-token')
  db = makeFakeDb(
    {
      projects: [{ id: P, name: 'Example app', organization_id: ORG, owner_id: OWNER }],
      project_settings: [{ project_id: P, reporter_email_enabled: true, reporter_push_enabled: true, rewards_enabled: true, assistant_enabled: true }],
      end_users: [{ id: PERSON, organization_id: ORG, external_user_id: 'user-42', opted_in_to_rewards: true, rewards_consent_at: '2026-12-23T00:00:00Z', rewards_consent_text: '2026-12-23' }],
      end_user_activity: [{ end_user_id: PERSON, project_id: P, action: 'report.submitted', points_awarded: 10, rejected_reason: null, metadata: { report_id: REPORT }, created_at: T0 }],
      end_user_points: [{ end_user_id: PERSON, total_points: 120, points_30d: 60, points_lifetime: 120, current_tier_id: TIER, reward_tiers: { id: TIER, slug: 'contributor', display_name: 'Contributor', points_threshold: 100, perks: {} } }],
      reward_tiers: [
        { id: TIER, organization_id: ORG, slug: 'contributor', display_name: 'Contributor', points_threshold: 100, perks: {} },
        { id: OPEN_REPORT, organization_id: ORG, slug: 'champion', display_name: 'Champion', points_threshold: 500, perks: { badge: 'gold' } },
      ],
      reports: [report(REPORT, { reporter_token_hash: key }), report(OPEN_REPORT, { reporter_token_hash: key, status: 'classified', fixed_in_version: null }), report(CHILD, { reporter_token_hash: key, status: 'reopened', parent_report_id: REPORT, reopened_at: T1 })],
      reporter_notifications: [
        { id: NOTICE, project_id: P, report_id: REPORT, reporter_token_hash: key, status: 'sent', notification_type: 'fixed', payload: { reportId: REPORT, version: '1.4.1', fixReason: 'live' }, read_at: null, created_at: T1 },
        { id: MISSING.replace('ff', 'fe'), project_id: P, report_id: OPEN_REPORT, reporter_token_hash: key, status: 'sent', notification_type: 'comment_reply', payload: { reportId: OPEN_REPORT, message: 'Which browser?', commentId: 1 }, read_at: null, created_at: T1 },
        { id: MISSING.replace('ff', 'fd'), project_id: P, report_id: OPEN_REPORT, reporter_token_hash: key, status: 'sent', notification_type: 'points_awarded', payload: { reportId: OPEN_REPORT, message: '+50', points: 50 }, read_at: null, created_at: T0 },
      ],
      report_comments: [
        { id: 1, report_id: OPEN_REPORT, project_id: P, author_kind: 'admin', author_name: 'Team', body: 'Which browser?', visible_to_reporter: true, created_at: T1 },
        { id: 2, report_id: OPEN_REPORT, project_id: P, author_kind: 'reporter', author_name: 'Reporter', body: 'Safari', visible_to_reporter: true, reporter_token_hash: key, created_at: T1 },
      ],
      fix_attempts: [{ report_id: REPORT, shipped_at: T1, live_at: T1, pr_url: null }],
      feature_requests_with_stats: [{ id: FEATURE, project_id: P, subject: 'Dark mode', body: 'A dark theme, please.', status: 'open', vote_count: 3, comment_count: 0, created_at: T0, user_email: 'someone@example.com' }],
      published_apps: [{ id: 'app-1', project_id: P, slug: 'example-app', name: 'Example app', visibility: 'public' }],
      support_tickets: [{ id: FEATURE, project_id: P, category: 'feature' }, { id: MISSING, project_id: P, category: 'bug' }],
    },
    {
      autoId: true,
      selectedOnly: true,
      defaults: { report_comments: () => ({ id: 3, created_at: T1 }) },
      rpc: (fn, args) => {
        if (fn === 'mushi_apply_reporter_feedback') return feedback(args)
        if (fn === 'export_subject') return { subject: args.p_external_user_id, generated_at: T1, reports: [], identity: { end_user: { id: PERSON } } }
        if (fn === 'erase_end_user') return { end_users: 1, sessions: 3, page_views: 12, product_events: 40 }
        return null
      },
      rpcError: (fn) => (limited && fn.endsWith('rate_limit_claim') ? { code: 'P0001', message: 'rate_limit_exceeded' } : null),
    },
  )
  limited = false
})
let limited = false

describe('what a reporter sees', () => {
  it('lists, opens and marks reports', async () => {
    const { json } = await answer('listReporterReports')
    expect(json.data.reports).toHaveLength(3)
    expect((await answer('listReporterReports', { query: '?status=open' })).json.data.reports.map((r: Json) => r.id).sort()).toEqual([OPEN_REPORT, CHILD])
    expect((await answer('getReporterReport', { params: { id: REPORT } })).json.data.can_verify).toBe(true)
    expect((await answer('getReporterReport', { params: { id: OPEN_REPORT } })).json.data.timeline.map((t: Json) => t.kind)).toContain('reporter_comment')
    expect((await answer('markReporterReportRead', { params: { id: REPORT } })).status).toBe(200)
    expect((await answer('getReporterReport', { params: { id: MISSING } })).status).toBe(404)
  })

  it('reads and answers messages', async () => {
    expect((await answer('listReporterComments', { params: { id: OPEN_REPORT } })).json.data.comments).toHaveLength(2)
    expect((await answer('sendReporterReply', { params: { id: REPORT } })).json.data.feedback.code).toBe('VERIFIED')
    expect((await answer('sendReporterReply', { params: { id: OPEN_REPORT }, body: { body: 'Safari 19' } })).json.data.feedback).toBeNull()
    expect((await answer('sendReporterReply', { params: { id: OPEN_REPORT }, body: { feedback_signal: 'noise' } })).json.data.feedback.code).toBe('SIGNAL_RECORDED')
    for (const body of [{}, { body: 'x'.repeat(2001) }, { feedback_signal: 'great' }]) expect((await answer('sendReporterReply', { params: { id: REPORT }, body })).status).toBe(400)
    limited = true
    expect((await answer('sendReporterReply', { params: { id: REPORT } })).status).toBe(429)
  })

  it('reopens only what was closed', async () => {
    expect((await answer('reopenReporterReport', { params: { id: REPORT } })).json.data.outcome.child_report_id).toBe(CHILD)
    expect((await answer('reopenReporterReport', { params: { id: OPEN_REPORT } })).status).toBe(409)
  })

  it('counts, lists and clears updates', async () => {
    const { json } = await answer('getReporterUpdates')
    // Three notices, one of them points: those are not news.
    expect(json.data).toMatchObject({ unread_total: 2 })
    expect(json.data.latest.map((l: Json) => l.kind).sort()).toEqual(['comment', 'fixed'])
    expect((await answer('listReporterNotifications')).json.data.notifications).toHaveLength(3)
    expect((await answer('markReporterNotificationRead', { params: { id: NOTICE } })).status).toBe(200)
    expect((await answer('markReporterNotificationRead', { params: { id: MISSING } })).status).toBe(200)
    expect((await answer('markAllReporterNotificationsRead')).json.data.unread_total).toBe(0)
  })

  it('keeps notification choices', async () => {
    expect((await answer('getReporterNotificationPrefs')).json.data.available).toEqual({ email: false, push: false })
    expect((await answer('updateReporterNotificationPrefs')).status).toBe(409)
    expect((await answer('updateReporterNotificationPrefs', { body: { channels: { push: 'yes' } } })).status).toBe(422)
    expect((await answer('updateReporterNotificationPrefs', { body: 'not json' })).status).toBe(400)
    expect((await answer('updateReporterNotificationPrefs', { body: { email: null } })).json.data.verification_sent).toBe(false)
    expect((await answer('addReporterPushSubscription')).status).toBe(409)
    env = { VAPID_PUBLIC_KEY: 'a', VAPID_PRIVATE_KEY: 'b', VAPID_SUBJECT: 'mailto:push@example.com' }
    expect((await answer('addReporterPushSubscription')).json.data).toEqual({ subscribed: true })
    expect((await answer('removeReporterPushSubscription')).json.data).toEqual({ removed: 1 })
    expect((await answer('removeReporterPushSubscription', { body: {} })).status).toBe(422)
    limited = true
    expect((await answer('addReporterPushSubscription')).status).toBe(429)
    expect((await answer('updateReporterNotificationPrefs')).status).toBe(429)
  })

  it('votes on a feature request, and only on one', async () => {
    const { json } = await answer('getReporterFeatureBoard')
    expect(JSON.stringify(json)).not.toContain('someone@example.com')
    expect((await answer('toggleReporterFeatureVote', { params: { id: FEATURE } })).json.data).toEqual({ voted: true, action: 'added' })
    expect((await answer('toggleReporterFeatureVote', { params: { id: FEATURE } })).json.data).toEqual({ voted: false, action: 'removed' })
    expect((await answer('toggleReporterFeatureVote', { params: { id: MISSING } })).status).toBe(400)
    expect((await answer('toggleReporterFeatureVote', { params: { id: CHILD } })).status).toBe(404)
  })

  it('refuses a caller who does not say who the reporter is', async () => {
    const signed = (hash: string, ts: string) => ({ 'X-Reporter-Token-Hash': hash, 'X-Reporter-Ts': ts, 'X-Reporter-Hmac': 'f'.repeat(64), 'X-Mushi-Api-Key': 'k' })
    const now = String(Date.now())
    expect((await answer('getReporterUpdates', { headers: { 'X-Reporter-Token': '' } })).json.error.code).toBe('MISSING_TOKEN')
    expect((await answer('getReporterUpdates', { headers: signed('nope', now) })).json.error.code).toBe('BAD_TOKEN_HASH')
    expect((await answer('getReporterUpdates', { headers: signed('a'.repeat(64), 'soon') })).json.error.code).toBe('BAD_TIMESTAMP')
    expect((await answer('getReporterUpdates', { headers: signed('a'.repeat(64), '1') })).json.error.code).toBe('STALE_REQUEST')
    expect((await answer('getReporterUpdates', { headers: signed('a'.repeat(64), now) })).json.error.code).toBe('INVALID_HMAC')
  })
})

describe('one signed-in person of the app', () => {
  const me = { query: '?userId=user-42' }
  const signed = { 'X-Mushi-User-Token': 'user:user-42' }

  it('takes activity, and says why when it counts nothing', async () => {
    expect((await answer('sendActivity')).status).toBe(201)
    expect((await answer('sendActivity', { body: { user_id: 'user-42', opted_in: false, events: [{ action: 'x' }] } })).json.data).toEqual({ accepted: 0, total: 1, reason: 'consent_needs_identity' })
    expect((await answer('sendActivity', { body: { user_id: 'user-42', events: [{ action: 'report_fixed' }] } })).json.error.code).toBe('SERVER_ONLY_ACTION')
    expect((await answer('sendActivity', { headers: { 'X-Mushi-User-Token': 'user:someone-else' } })).json.error.code).toBe('IDENTITY_SUBJECT_MISMATCH')
    expect((await answer('sendActivity', { body: { user_id: 'user-42', events: [] } })).status).toBe(422)
    expect((await answer('sendActivity', { body: 'not json' })).status).toBe(400)
    db.tables.host_auth_providers = [{ project_id: P, enabled: true }]
    expect((await answer('sendActivity', { headers: { 'X-Mushi-Host-Jwt': 'forged' } })).json.error.code).toBe('HOST_JWT_INVALID')
    expect((await answer('sendActivity', { headers: { 'X-Mushi-Host-Jwt': 'host:user-42' } })).status).toBe(201)
    expect((await answer('sendActivity')).json.data.reason).toBe('identity_required')
    db.tables.host_auth_providers = []
    expect((await answer('sendActivity', { headers: signed, body: { user_id: 'user-42', opted_in: false, events: [{ action: 'x' }] } })).json.data.reason).toBe('declined')
    db.tables.project_settings[0]!.rewards_enabled = false
    expect((await answer('sendActivity')).json.data.reason).toBe('rewards_disabled')
    limited = true
    expect((await answer('sendActivity')).status).toBe(429)
  })

  it('changes consent only for the person themselves', async () => {
    const people = structuredClone(db.tables.end_users)
    db.tables.end_users = []
    expect((await answer('setRewardsConsent')).json.error.code).toBe('IDENTITY_PROOF_REQUIRED')
    expect(db.tables.end_users).toEqual([]) // the public key alone adds nobody
    db.tables.end_users = people
    expect((await answer('setRewardsConsent', { headers: { 'X-Mushi-User-Token': 'user:someone-else' } })).json.error.code).toBe('IDENTITY_SUBJECT_MISMATCH')
    expect((await answer('setRewardsConsent', { headers: signed })).json.data).toEqual({ opted_in: true })
    expect((await answer('setRewardsConsent', { headers: signed, body: {} })).status).toBe(422)
    db.tables.host_auth_providers = [{ project_id: P, enabled: true }]
    expect((await answer('setRewardsConsent', { headers: signed })).json.error.code).toBe('HOST_JWT_REQUIRED')
    expect((await answer('setRewardsConsent', { headers: { 'X-Mushi-Host-Jwt': 'host:someone-else' } })).json.error.code).toBe('HOST_JWT_SUBJECT_MISMATCH')
    expect((await answer('setRewardsConsent', { headers: { 'X-Mushi-Host-Jwt': 'host:user-42' } })).status).toBe(200)
    limited = true
    expect((await answer('setRewardsConsent', { headers: signed })).status).toBe(429)
  })

  it('reads points, tier and history', async () => {
    const { json } = await answer('getMyPoints', me)
    expect(json.data).toMatchObject({ total_points: 120, tier: { slug: 'contributor' }, next_tier: { slug: 'champion' } })
    expect((await answer('getMyPoints', { query: '?userId=nobody' })).json.data).toMatchObject({ total_points: 0, tier: null })
    expect((await answer('getMyTier', me)).json.data.slug).toBe('contributor')
    expect((await answer('getMyTier', { query: '?userId=nobody' })).json.data).toBeNull()
    expect((await answer('getMyPointsHistory', me)).json.data.items).toHaveLength(1)
    for (const id of ['getMyPoints', 'getMyTier', 'getMyPointsHistory']) {
      expect((await answer(id)).status).toBe(400)
      expect((await answer(id, { ...me, headers: { 'X-Mushi-User-Token': 'user:someone-else' } })).status).toBe(403)
    }
    limited = true
    for (const id of ['getMyPoints', 'getMyTier', 'getMyPointsHistory']) expect((await answer(id, me)).status).toBe(429)
  })

  it('shows the board of contributors', async () => {
    const person = db.tables.end_users![0]!
    db.tables.end_user_points![0] = { ...db.tables.end_user_points![0]!, organization_id: ORG, end_users: { ...person, display_name: 'Aki', anti_fraud_flags: [] } }
    db.tables.end_user_sessions = [{ project_id: P, end_user_id: PERSON }]
    const { json } = await answer('getContributorBoard', { query: '?limit=5' })
    expect(json.data).toMatchObject([{ display_name: 'Aki', email_hash: null, total_points: 120 }])
    limited = true
    expect((await answer('getContributorBoard')).status).toBe(429)
  })

  it('lists the releases that thank a person', async () => {
    db.tables.end_user_sessions = [{ project_id: P, end_user_id: PERSON }]
    db.tables.release_credits = [{
      id: MISSING, end_user_id: PERSON, contribution_type: 'reporter', display_name_at_time: 'Aki', notified_at: null,
      releases: { id: OPEN_REPORT, project_id: P, version: '1.4.1', title: 'Saving works again', body_md: 'Fixed: Save.', published_at: T1, ai_generated: true, ai_model: 'example-model', body_edited_at: null },
    }]
    const { json } = await answer('getMyReleaseCredits', { headers: { 'X-Mushi-User-Id': 'user-42' } })
    expect(json.data).toMatchObject([{ releases: { version: '1.4.1', ai_label: 'Drafted with AI' } }])
    expect((await answer('getMyReleaseCredits', { headers: { 'X-Mushi-User-Id': 'nobody' } })).json.data).toEqual([])
    expect((await answer('getMyReleaseCredits')).json.data).toEqual([])
  })

  it('hands out and deletes data only with proof', async () => {
    for (const id of ['exportMyData', 'deleteMyData']) {
      expect((await answer(id)).status).toBe(400)
      expect((await answer(id, me)).json.error.code).toBe('IDENTITY_PROOF_REQUIRED')
      expect((await answer(id, { query: '?userId=nobody' })).json.error.code).toBe('IDENTITY_PROOF_REQUIRED')
      expect((await answer(id, { ...me, headers: { 'X-Mushi-User-Token': 'user:someone-else' } })).status).toBe(403)
    }
    expect((await answer('exportMyData', { ...me, headers: signed })).json.data.project.reports).toEqual([])
    expect((await answer('exportMyData', { query: '?userId=nobody', headers: { 'X-Mushi-User-Token': 'user:nobody' } })).json.data).toBeNull()
    db.tables.project_retention_policies = [{ project_id: P, legal_hold: true }]
    expect((await answer('deleteMyData', { ...me, headers: signed })).json.error.code).toBe('LEGAL_HOLD')
    db.tables.project_retention_policies = []
    expect((await answer('deleteMyData', { ...me, headers: signed })).json.data).toMatchObject({ deleted: true, erased: { end_users: 1 } })
    expect((await answer('deleteMyData', { query: '?userId=nobody', headers: { 'X-Mushi-User-Token': 'user:nobody' } })).json.data).toEqual({ deleted: false })
    limited = true
    for (const id of ['exportMyData', 'deleteMyData']) expect((await answer(id, { ...me, headers: signed })).status).toBe(429)
  })
})

describe('the app’s releases', () => {
  it('lists them, with who has been told when asked', async () => {
    db.tables.releases = [{ id: MISSING, project_id: P, version: '1.4.1', title: 'Saving works again', status: 'published', published_at: T1, credited_reporter_ids: [PERSON], fixed_report_ids: [REPORT], fulfilled_ticket_ids: [], created_at: T0, updated_at: T1, body_md: 'Fixed: Save.' }]
    db.tables.release_credits = [{ id: KEY, release_id: MISSING, notified_at: T1 }]
    expect((await answer('listReleases', { query: '?status=published' })).json).toMatchObject({ data: [{ version: '1.4.1' }], meta: { total: 1, limit: 20, offset: 0 } })
    expect((await answer('listReleases', { query: '?credits=1' })).json.data[0].credit_summary).toEqual({ credited: 1, told: 1 })
    expect((await answer('listReleases', { query: '?status=draft' })).json.data).toEqual([])
  })
})

describe('what the SDK counts', () => {
  const counting = ['sendSessionEvent', 'sendProductEvents', 'sendDiscoveryEvent']

  it('takes visits, events and pages', async () => {
    for (const id of counting) expect((await answer(id)).json.data.accepted).toBeTruthy()
    for (const kind of ['session_heartbeat', 'page_view', 'session_end']) expect((await answer('sendSessionEvent', { body: { kind, session_id: 'visit-1', route: '/a?b=1' } })).json.data).toEqual({ accepted: true })
    expect((await answer('sendSessionEvent', { body: { kind: 'session_start', session_id: 'v2', user_agent: 'HeadlessChrome/140' } })).json.data.automated).toBe(true)
    expect((await answer('sendProductEvents', { headers: { 'user-agent': 'HeadlessChrome/140' } })).json.data).toEqual({ accepted: 0, dropped: 1, reason: 'automated_agent' })
    db.tables.discovery_events = [{ id: OPEN_REPORT, project_id: P, route: '/settings', user_id_hash: null, observed_at: new Date().toISOString() }]
    expect((await answer('sendDiscoveryEvent')).json.data).toEqual({ accepted: false, reason: 'throttled' })
  })

  it('says so when the app does not count visits', async () => {
    db.tables.project_settings[0]!.visits_enabled = false
    for (const id of counting) expect((await answer(id)).json.data.recorded).toBe(false)
  })

  it('refuses what it cannot read', async () => {
    for (const id of counting) {
      expect((await answer(id, { body: 'not json' })).status).toBe(400)
      expect((await answer(id, { body: {} })).status).toBe(422)
    }
    expect((await answer('sendProductEvents', { body: 'x'.repeat(65 * 1024) })).status).toBe(413)
    limited = true
    for (const id of counting) expect((await answer(id)).status).toBe(429)
  })
})

describe('the in-app assistant', () => {
  it('answers, or asks back', async () => {
    expect((await answer('askAssistant')).json.data).toMatchObject({ kind: 'answer', ai_generated: true })
    reply = { kind: 'answer', text: 'Like this.', steps: [{ label: 'Open Settings', detail: '' }, { label: 'Tap Profile', detail: 'At the top.' }] }
    expect((await answer('askAssistant')).json.data.steps).toHaveLength(2)
    reply = { kind: 'clarify', question: 'Which name?', options: ['Mine', 'The team’s'] }
    expect((await answer('askAssistant')).json.data.options).toHaveLength(2)
  })

  it('says why it cannot', async () => {
    const { LlmFailoverError } = await import('../../supabase/functions/_shared/llm-failover.ts')
    expect((await answer('askAssistant', { body: 'not json' })).status).toBe(400)
    expect((await answer('askAssistant', { body: { message: ' ' } })).status).toBe(400)
    reply = new Error('overloaded')
    expect((await answer('askAssistant')).status).toBe(502)
    reply = new LlmFailoverError({ code: 'NO_KEYS_CONFIGURED', provider: 'anthropic', attempts: 0, lastError: 'no keys' })
    expect((await answer('askAssistant')).json.error.code).toBe('ASSISTANT_NEEDS_KEY')
    db.tables.project_settings[0]!.assistant_enabled = false
    expect((await answer('askAssistant')).status).toBe(403)
    db.tables.project_settings[0]!.assistant_enabled = true
    limited = true
    expect((await answer('askAssistant')).status).toBe(429)
  })
})

describe('what CI sends', () => {
  const events = (...list: Json[]) => ({ body: { events: list } })
  const release = (version: string) => ({ type: 'release.published', targetId: 'web', version })

  it('takes builds, deploys and releases', async () => {
    expect((await answer('sendRecipeEvents')).json.data).toEqual({ received: 1, stored: 1, autoReleaseChecked: 0 })
    expect((await answer('sendRecipeEvents', events({ type: 'build.completed', id: 'b1', conclusion: 'success', completedAt: '2026-12-01T00:00:00Z' }))).json.data.stored).toBe(1)
    expect((await answer('sendRecipeEvents', events(release('1.0.0')))).json.data.autoReleaseSkipped).toBe('key_lacks_mcp_write')
    scopes = ['mcp:write']
    expect((await answer('sendRecipeEvents', events(release('1.0.0'), release('1.1.0')))).json.data).toEqual({ received: 2, stored: 2, autoReleaseChecked: 1, autoReleaseVersion: '1.1.0', autoReleaseIgnoredVersions: ['1.0.0'] })
    expect((await answer('sendRecipeEvents', events())).status).toBe(400)
    db.tables.project_api_key_origins = [{ key_id: KEY, origin_kind: 'native' }]
    expect((await answer('sendRecipeEvents')).json.error.code).toBe('CI_KEY_REQUIRED')
    db.tables.project_api_key_origins = []
    limited = true
    expect((await answer('sendRecipeEvents')).status).toBe(429)
  })

  it('files what a scanner found, once', async () => {
    expect((await answer('sendSecurityResult')).json.error.code).toBe('INSUFFICIENT_SCOPE')
    scopes = ['mcp:write']
    const first = (await answer('sendSecurityResult')).json.data
    expect(first).toMatchObject({ status: 'findings', lane: 'dependencies' })
    expect(first.filed).toHaveLength(1)
    const second = (await answer('sendSecurityResult')).json.data
    expect(second.filed).toEqual([])
    expect(second.linked).toHaveLength(1)
    expect((await answer('sendSecurityResult', { body: { tool: 'gitleaks', status: 'skipped', skip_reason: 'No changes.' } })).json.data.status).toBe('skipped')
    expect((await answer('sendSecurityResult', { body: { tool: 'gitleaks', report: { nothing: true } } })).status).toBe(422)
    expect((await answer('sendSecurityResult', { body: { tool: 'other' } })).status).toBe(400)
    expect((await answer('sendSecurityResult', { headers: { 'content-length': '99999999' } })).status).toBe(413)
    limited = true
    expect((await answer('sendSecurityResult')).status).toBe(429)
  })

  it('looks a build up before it takes the screens', async () => {
    const runId = operation('sendCaptureBuildReady').op.requestBody.content['application/json'].example.runId
    expect((await answer('sendCaptureBuildReady', { body: {} })).status).toBe(400)
    expect((await answer('sendCaptureBuildReady', { headers: { 'X-Mushi-Project-Id': REPORT } })).status).toBe(403)
    expect((await answer('sendCaptureBuildReady')).json.error.code).toBe('GITHUB_NOT_CONNECTED')
    db.tables.project_repos = [{ project_id: P, repo_url: 'https://github.com/example/app', role: 'app', is_primary: true, default_branch: 'main', github_app_installation_id: null }]
    expect((await answer('sendCaptureBuildReady')).json.error.code).toBe('BUILD_NOT_FOUND')
    const { CAPTURE_WORKFLOW_PATH } = await import('../../supabase/functions/_shared/ux-capture-workflow.ts')
    github = {
      '/repos/example/app/actions/runs/1234567890': { path: CAPTURE_WORKFLOW_PATH, repository: { full_name: 'example/app' } },
      '/repos/example/app/actions/runs/1234567890/artifacts': { artifacts: [{ id: 5, name: 'mushi-debug-apk', expired: false }] },
    }
    expect((await answer('sendCaptureBuildReady')).status).toBe(404)
    expect((await answer('sendCaptureBuildReady', { body: { githubRunId: 1234567890, appId: 'com.example.app' } })).json.error.code).toBe('NO_COMPUTER')
    const { newWorkerCaptureProgress } = await import('../../supabase/functions/_shared/screens-capture-queue.ts')
    db.tables.ux_runs = [{ id: CHILD, project_id: P, local_run_id: runId, status: 'queued', started_at: T0, error: null, claim_id: null, current_progress: newWorkerCaptureProgress({ pages: [], repo: 'example/app', hostname: 'example-pc' }) }]
    expect((await answer('sendCaptureBuildReady')).json.data).toMatchObject({ runId, capturedOn: 'example-pc' })
    db.tables.ux_runs[0]!.status = 'running'
    expect((await answer('sendCaptureBuildReady')).json.error.code).toBe('RUN_ENDED')
  })
})

describe('the app’s tests', () => {
  it('rewrites the tests that failed', async () => {
    const runner = (status: number, body: Json) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }))
    runner(200, { ok: true, improved: 2, message: 'improved 2 stories' })
    expect((await answer('improveFailedTests')).status).toBe(403)
    const mine = { body: { project_id: P } }
    expect((await answer('improveFailedTests', mine)).json.data).toEqual({ improved: 2, message: 'improved 2 stories' })
    expect((await answer('improveFailedTests', { body: {} })).status).toBe(200)
    runner(500, { ok: false, error: 'No AI key' })
    expect((await answer('improveFailedTests', mine)).json.error.code).toBe('IMPROVE_FAILED')
    vi.stubGlobal('fetch', async () => { throw new Error('down') })
    expect((await answer('improveFailedTests', mine)).json.error.code).toBe('IMPROVE_UNREACHABLE')
    limited = true
    expect((await answer('improveFailedTests', mine)).json.error.code).toBe('RATE_LIMITED')
  })
})

describe('the app’s screens', () => {
  const params = { pid: P }
  const other = { pid: REPORT }

  it('keeps the newest screenshots under a version', async () => {
    expect((await answer('pinScreens', { params: other })).status).toBe(403)
    expect((await answer('pinScreens', { params, body: {} })).status).toBe(400)
    expect((await answer('pinScreens', { params, body: { release_id: REPORT } })).status).toBe(404)
    expect((await answer('pinScreens', { params })).json.error.code).toBe('NO_CAPTURES')
    db.tables.ux_runs = [{ id: CHILD, project_id: P, kind: 'scorecard', status: 'done', pr_state: null, platform: 'web', started_at: T0 }]
    db.tables.ux_surfaces = [{ run_id: CHILD, project_id: P, surface_key: 'settings', kind: 'page', path: '/settings', label: 'Settings', status: 'baseline', score: 8, thumbs: { scorecard: ['settings/early.png', 'settings/settled.png'] }, facts: { viewport: { width: 1440 } } }]
    db.tables.releases = [{ id: REPORT, project_id: P, version: '2.0.0' }]
    let refused: Json | null = { message: 'gone' }
    ;(db as unknown as Json).storage = { from: () => ({ copy: async () => ({ error: refused }), remove: async () => ({ error: null }) }) }
    expect((await answer('pinScreens', { params })).status).toBe(200)
    refused = null
    expect((await answer('pinScreens', { params, body: { release_id: REPORT, surfaces: ['settings'] } })).json.data).toEqual({ version: '2.0.0', release_id: REPORT, pinned: 1, failed: 0, screens: 1 })
    expect((await answer('pinScreens', { params })).status).toBe(201)
    limited = true
    expect((await answer('pinScreens', { params })).status).toBe(429)
  })
})
