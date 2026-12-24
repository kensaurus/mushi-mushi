/**
 * When another service gives no answer, the error holds the whole address, and the address of a
 * chat webhook is its key. What is returned and what is kept in a table says who did not answer
 * and what to do, and not the address.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const KEY = 'a1b2c3d4'.repeat(4)
const BOT = `1234567890:${'AAbb-Cc_1'.repeat(4)}`
const HOOK = `https://hooks.example.com/services/T0/${KEY}`
let db: FakeDb

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  reportError: () => {}, reportMessage: () => {}, ensureSentry: () => {}, sentryHonoErrorHandler: () => new Response(null, { status: 500 }),
  withSentry: (_name: string, handler: unknown) => handler,
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'owner'); c.set('projectId', PROJECT); c.set('projectName', 'Shop'); c.set('authMethod', 'apiKey'); await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/api/shared.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveOwnedProject: async () => ({ project: { id: PROJECT, organization_role: 'owner' } }),
}))
vi.mock('../../supabase/functions/_shared/telegram.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveTelegramBotToken: async () => BOT,
}))

/** What Deno's fetch throws when the connection fails. */
const refused = (url: unknown) => new TypeError(`error sending request for url (${String(url)}): client error (Connect): tcp connect error`)
const lines: string[] = []

beforeEach(() => {
  lines.length = 0
  db = makeFakeDb({
    project_settings: [{ project_id: PROJECT, discord_webhook_url: HOOK, teams_webhook_url: HOOK }],
    integration_health_history: [],
    webhook_audit_log: [],
  })
  vi.stubGlobal('Deno', { env: { get: () => undefined }, resolveDns: async (_h: string, type: string) => (type === 'A' ? ['93.184.216.34'] : []), serve: () => {} })
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => { throw refused(url) }))
  for (const kind of ['log', 'warn', 'error'] as const) vi.spyOn(console, kind).mockImplementation((...line) => { lines.push(line.map(String).join(' ')) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** No key in what is said, kept or logged; the log still names the host. */
const nowhere = (...said: unknown[]) => {
  expect(JSON.stringify([...said, lines])).not.toMatch(new RegExp(`${KEY}|AAbb`))
}

it.each([['discord', 'Discord'], ['teams', 'Microsoft Teams']])('the %s test says what to check, and keeps the same sentence', async (kind, name) => {
  const { registerSettingsResearchRoutes } = await import('../../supabase/functions/api/routes/settings-research.ts')
  const app = new Hono()
  registerSettingsResearchRoutes(app as never)
  const res = await app.request(`/v1/admin/projects/${PROJECT}/integrations/${kind}/test`, { method: 'POST' })

  const body = await res.json()
  const kept = db.table('integration_health_history')
  expect(res.status).toBe(502)
  expect(body).toEqual({ ok: false, error: `${name} did not answer. Check the address and try again.` })
  expect(kept).toMatchObject([{ kind, status: 'down', message: `${name} did not answer. Check the address and try again.` }])
  expect(lines.join('\n')).toContain('https://hooks.example.com/…')
  nowhere(body, kept)
})

it('saving a Telegram bot names Telegram, not the bot token', async () => {
  const { registerTelegramAdminRoutes } = await import('../../supabase/functions/api/routes/telegram-admin.ts')
  const app = new Hono()
  registerTelegramAdminRoutes(app as never)
  const res = await app.request('/v1/admin/telegram/setup', { method: 'POST' })
  const body = await res.json()
  expect(res.status).toBe(502)
  expect(body.error.message).toBe('Telegram did not answer. Try again in a few minutes.')
  nowhere(body)
})

it('a Telegram bot whose token or address is refused is not reported as connected, and nothing is kept', async () => {
  const { registerTelegramAdminRoutes } = await import('../../supabase/functions/api/routes/telegram-admin.ts')
  const app = new Hono()
  registerTelegramAdminRoutes(app as never)
  const setup = async (answer: object, status: number) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer, { status })))
    const res = await app.request('/v1/admin/telegram/setup', { method: 'POST' })
    return { status: res.status, body: await res.json(), hash: db.table('project_settings')[0]!.telegram_webhook_secret_hash }
  }
  db.tables.project_settings![0]!.telegram_webhook_secret_hash = 'before'
  const refused401 = await setup({ ok: false, error_code: 401, description: 'Unauthorized' }, 401)
  expect(refused401).toMatchObject({ status: 400, hash: 'before', body: { error: { code: 'TELEGRAM_SET_WEBHOOK_FAILED', message: expect.stringContaining('does not know this bot token') } } })
  const refused400 = await setup({ ok: false, error_code: 400, description: 'bad webhook: HTTPS url must be provided' }, 400)
  expect(refused400).toMatchObject({ status: 502, hash: 'before', body: { error: { message: expect.stringContaining('refused the webhook address (HTTP 400)') } } })
  const good = await setup({ ok: true, result: true }, 200)
  expect(good.status).toBe(200)
  expect(good.hash).toMatch(/^[0-9a-f]{64}$/)
  nowhere(refused401, refused400, good)
})

it('a plugin delivery keeps a sentence, and says when it took too long', async () => {
  const { postSignedWebhook } = await import('../../supabase/functions/_shared/plugins.ts')
  const send = () => postSignedWebhook({ url: HOOK, secret: 'fake', event: 'test.delivery', projectId: PROJECT, pluginSlug: 'p', deliveryId: 'd-1', rawBody: '{}', timeoutMs: 20 })
  const sent = await send()
  expect(sent).toMatchObject({ status: 'error', excerpt: 'The plugin’s server did not answer. Check the address and try again.' })

  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason))))
  expect(await send()).toMatchObject({ status: 'timeout', excerpt: 'The plugin’s server did not answer in time. Try again in a few minutes.' })
  nowhere(sent)
})

it('the daily summary keeps which channel did not answer', async () => {
  const { deliverDigest } = await import('../../supabase/functions/_shared/operator-digest.ts')
  const fail = async () => { throw refused(`https://api.telegram.org/bot${BOT}/sendMessage`) }
  const deps = { sendSlack: fail, sendDiscord: fail, sendTeams: fail, sendTelegram: fail, sendEmail: fail, sendPush: fail, adminRecipients: async () => [] }
  const sent = await deliverDigest({} as never, {
    organization_id: PROJECT, enabled: true, slack_project_id: PROJECT, discord_project_id: PROJECT, teams_project_id: PROJECT, telegram_project_id: PROJECT, email: false, web_push: false,
  }, { title: 'Daily', lines: ['a'], text: 'Daily\na', hasContent: true }, deps as never)
  expect(sent.channels.map((c) => c.detail)).toEqual(['Slack', 'Discord', 'Microsoft Teams', 'Telegram'].map((n) => `${n} did not answer. Try again in a few minutes.`))
  nowhere(sent)
})

it('the channel notices and web push name the host only', async () => {
  const { postSlackWebhook } = await import('../../supabase/functions/_shared/ops-slack.ts')
  const sent = await postSlackWebhook(`https://hooks.slack.com/services/T0/${KEY}`, { text: 'x' })
  expect(sent).toMatchObject({ ok: false, error: expect.stringContaining('network: error sending request for url (https://hooks.slack.com/…)') })
  nowhere(sent)
})

const VAULT = { slack_bot_token_ref: 'slack-ref', sentry_org_slug: 'shop', sentry_auth_token_ref: 'vault://sentry-ref' }
const check = async (kind: string) => {
  db.tables.projects = [{ id: PROJECT, name: 'Shop', owner_id: 'owner' }]
  db.tables.project_integrations = [{ project_id: PROJECT, integration_type: 'reward_webhook', config: { webhook_url: HOOK } }]
  Object.assign(db.tables.project_settings![0]!, VAULT)
  db.rpc = (async () => ({ data: 'made-up-token', error: null })) as never
  const { registerModernizationHealthSuperRoutes } = await import('../../supabase/functions/api/routes/modernization-health-super.ts')
  const app = new Hono()
  registerModernizationHealthSuperRoutes(app as never)
  const res = await app.request(`/v1/admin/health/integration/${kind}?project_id=${PROJECT}`, { method: 'POST' })
  const said = await res.json()
  const kept = db.table('integration_health_history')
  nowhere(said, kept)
  return { detail: said.data?.detail, kept: kept.map((r) => r.message) }
}

it.each([
  ['reward_webhook', 'Your webhook did not answer. Check the address and try again.'],
  ['sentry', 'Sentry did not answer. Try again in a few minutes.'],
  ['slack', 'Slack did not answer. Try again in a few minutes.'],
])('a check of %s that gets no answer says so, in the answer and in the history members read', async (kind, says) => {
  expect(await check(kind)).toEqual({ detail: says, kept: [says] })
})

it('a check whose answer cannot be read says that, and one that never ran does not blame the service', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>typed words</html>', { status: 200 })))
  const unread = 'Slack answered with something Mushi Mushi could not read (HTTP 200).'
  expect(await check('slack')).toEqual({ detail: unread, kept: [unread] })
  const { checkFailed } = await import('../../supabase/functions/_shared/no-answer.ts')
  expect(checkFailed('Sentry', new Error('typed'), 0, { address: false })).toBe('Mushi Mushi could not run the Sentry check. Try again in a few minutes.')
})

it('a signed endpoint that does not answer is named without its address', async () => {
  const { httpConnector } = await import('../../supabase/functions/_shared/connectors/http.ts')
  const ctx = { config: { endpoint: HOOK }, readCredential: 'made-up', organizationId: PROJECT, now: () => new Date(0) }
  const sent = await httpConnector.probe(ctx as never)
  expect(sent).toMatchObject({ ok: false, reason: 'Your endpoint did not answer. Check the address and try again.' })
  nowhere(sent)
})
