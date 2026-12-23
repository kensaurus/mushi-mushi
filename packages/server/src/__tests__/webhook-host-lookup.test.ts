/**
 * Plugin webhooks, Jira and an app's own storage go to a host the customer chose.
 * Each request looks the name up first and is not sent when the name gives a
 * private address; a self-hosted server has one setting for each.
 */
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const INSIDE = 'https://inside.example.com'
const OUTSIDE = 'https://outside.example.com'
const env: Record<string, string> = {}
const secrets: Record<string, string> = {}
let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'owner'); c.set('authMethod', 'jwt'); await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{"access_token":"fake"}'))
const called = () => fetchMock.mock.calls.map((c) => new URL(String(c[0])).origin)
let lookup: (host: string) => Promise<string[]>

beforeEach(() => {
  for (const k of Object.keys(env)) delete env[k]
  lookup = async (host) => [host === 'inside.example.com' ? '10.0.0.5' : '93.184.216.34']
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, resolveDns: async (host: string, type: string) => (type === 'A' ? lookup(host) : []) })
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset().mockImplementation(async () => new Response('{"access_token":"fake"}'))
})
afterEach(() => vi.unstubAllGlobals())

describe('plugin webhooks', () => {
  const send = async (url: string, timeoutMs?: number) =>
    (await import('../../supabase/functions/_shared/plugins.ts')).postSignedWebhook({ url, timeoutMs, secret: 'fake', event: 'test.delivery', projectId: PROJECT, pluginSlug: 'p', deliveryId: 'd-1', rawBody: '{}' })

  it('a name with a private address is blocked, a public one is called', async () => {
    expect(await send(`${INSIDE}/hook`)).toMatchObject({ status: 'blocked', httpStatus: null })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await send(`${OUTSIDE}/hook`)).toMatchObject({ status: 'ok', httpStatus: 200 })
  })

  it('a lookup that never answers ends with the time limit', async () => {
    lookup = () => new Promise(() => {})
    expect(await send(`${OUTSIDE}/hook`, 20)).toMatchObject({ status: 'timeout' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('MUSHI_ALLOW_PRIVATE_APP_HOSTS=1 lets a self-hosted server call a name in its own network', async () => {
    env.MUSHI_ALLOW_PRIVATE_APP_HOSTS = '1'
    expect(await send(`${INSIDE}/hook`)).toMatchObject({ status: 'ok' })
    expect(await send('https://10.0.0.5/hook')).toMatchObject({ status: 'blocked' })
  })

  it('the test delivery follows the same rule', async () => {
    const { sendTestDelivery } = await import('../../supabase/functions/_shared/plugins.ts')
    const plugin = { project_id: PROJECT, plugin_slug: 'p', plugin_name: 'p', webhook_url: `${INSIDE}/hook`, webhook_secret_vault_ref: 'ref' } as Row
    const fake = makeFakeDb({ project_plugins: [plugin], plugin_dispatch_log: [] }, { rpc: () => 'fake-secret' })
    expect(await sendTestDelivery(fake as never, PROJECT, 'p')).toMatchObject({ ok: false, excerpt: 'blocked: PRIVATE_HOST' })
    expect(fetchMock).not.toHaveBeenCalled()
    fake.tables.project_plugins![0]!.webhook_url = `${OUTSIDE}/hook`
    expect(await sendTestDelivery(fake as never, PROJECT, 'p')).toMatchObject({ ok: true, httpStatus: 200 })
    expect(fake.tables.plugin_dispatch_log).toMatchObject([{ status: 'ok', event: 'test.delivery' }])
  })
})

describe("an app's own storage", () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const name = (key: string) => `mushi/storage/${PROJECT}/${key}`
  async function adapter(row: Row) {
    const storage = await import('../../supabase/functions/_shared/storage.ts')
    storage.invalidateStorageCache()
    Object.assign(secrets, { [name('access_key')]: 'fake-id', [name('secret_key')]: 'fake-secret' })
    db = makeFakeDb(
      { project_storage_settings: [{ project_id: PROJECT, bucket: 'b', region: 'auto', path_prefix: '', signed_url_ttl_secs: 600, access_key_vault_ref: name('access_key'), secret_key_vault_ref: name('secret_key'), ...row }] },
      { rpc: (_fn, args) => secrets[String(Object.values(args)[0])] ?? null },
    )
    return storage.getStorageAdapter(PROJECT)
  }
  const file = { key: 'a.txt', body: new Uint8Array([1]), contentType: 'text/plain' }

  it('a name with a private address gets no upload and no delete', async () => {
    const s3 = await adapter({ provider: 'minio', endpoint: INSIDE })
    await expect(s3.upload(file)).rejects.toThrow('PRIVATE_HOST')
    await expect(s3.delete('a.txt')).rejects.toThrow('PRIVATE_HOST')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a public name works, and a redirect is not followed', async () => {
    const s3 = await adapter({ provider: 's3', endpoint: OUTSIDE })
    await s3.upload(file)
    await s3.delete('a.txt')
    expect(called()).toEqual([OUTSIDE, OUTSIDE])
    expect(fetchMock.mock.calls.map((c) => c[1]?.redirect)).toEqual(['manual', 'manual'])
  })

  it('a screenshot is read from a public name only', async () => {
    const { readStoredImage } = await import('../../supabase/functions/_shared/report-objects.ts')
    const path = `storage://s3/b/${PROJECT}/a1.png`
    await adapter({ provider: 's3', endpoint: INSIDE })
    expect(await readStoredImage(db as never, PROJECT, path)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    await adapter({ provider: 's3', endpoint: OUTSIDE })
    expect(await readStoredImage(db as never, PROJECT, path)).toMatchObject({ mediaType: 'image/png' })
    expect(called()).toEqual([OUTSIDE])
  })

  it('MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT=1 opens storage in the own network', async () => {
    env.MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT = '1'
    const s3 = await adapter({ provider: 'minio', endpoint: 'http://10.0.0.5:9000' })
    await s3.upload(file)
    expect(called()).toEqual(['http://10.0.0.5:9000'])
  })

  it('that setting also lets the console save such an address, on the usual MinIO port', async () => {
    const { registerAdminOpsRoutes } = await import('../../supabase/functions/api/routes/admin-ops.ts')
    const app = new Hono()
    registerAdminOpsRoutes(app as never)
    const save = async (endpoint: string) => {
      db = makeFakeDb({ projects: [{ id: PROJECT, name: 'App', owner_id: 'owner', organization_id: 'team' }], organization_members: [{ organization_id: 'team', user_id: 'owner', role: 'owner' }], project_members: [], project_storage_settings: [] })
      const res = await app.request(`/v1/admin/storage/${PROJECT}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'minio', bucket: 'b', endpoint }) })
      return res.status
    }
    expect(await save('http://10.0.0.5:9000')).toBe(400)
    expect(await save('https://outside.example.com:9000')).toBe(400)
    env.MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT = '1'
    expect(await save('http://10.0.0.5:9000')).toBe(200)
    expect(db.tables.project_storage_settings).toMatchObject([{ endpoint: 'http://10.0.0.5:9000' }])
    expect(await save('http://user:pass@10.0.0.5:9000')).toBe(400)
  })

  it.each([`${INSIDE}/token`, 'http://outside.example.com/token'])('a Google key file cannot send the sign-in to %s', async (token_uri) => {
    secrets[name('service_account_json')] = JSON.stringify({ client_email: 'a@example.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri })
    const gcs = await adapter({ provider: 'gcs', service_account_vault_ref: name('service_account_json') })
    await expect(gcs.upload(file)).rejects.toThrow('outbound-blocked')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Jira', () => {
  const config = (baseUrl: string) => ({ baseUrl, email: 'a@example.com', apiToken: 'fake', projectKey: 'APP' })
  const jiraDb = (baseUrl: string) => makeFakeDb({
    project_integrations: [{ id: 'i-1', project_id: PROJECT, integration_type: 'jira', is_active: true, config: config(baseUrl), last_synced_at: null }],
    project_settings: [],
    report_external_issues: [{ id: 'x-1', report_id: 'r-1', project_id: PROJECT, system: 'jira', external_id: 'APP-1', resolved_at: null }],
  })
  const report = { id: 'r-1', summary: 'Broken', description: 'It broke', category: 'bug', severity: 'high' }
  const integrations = () => import('../../supabase/functions/_shared/integrations.ts')
  const probe = async (baseUrl: string) =>
    (await import('../../supabase/functions/_shared/integration-probes.ts')).probeIntegration('jira', jiraDb(baseUrl) as never, {}, config(baseUrl), PROJECT)
  beforeEach(() => { fetchMock.mockImplementation(async () => new Response('{"key":"APP-1"}')) })

  it('a name with a private address gets no new issue, no closed issue and no check', async () => {
    const { createExternalIssue, resolveExternalIssue } = await integrations()
    const fake = jiraDb(INSIDE)
    expect(await createExternalIssue(fake as never, PROJECT, report)).toEqual([])
    await resolveExternalIssue('r-1', PROJECT, fake as never)
    expect(fake.tables.report_external_issues![0]!.resolved_at).toBeNull()
    expect(await probe(INSIDE)).toMatchObject({ status: 'down', detail: expect.stringContaining('private address') })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a public name works, and a redirect is not followed', async () => {
    const { createExternalIssue, resolveExternalIssue } = await integrations()
    const fake = jiraDb(OUTSIDE)
    fake.tables.report_external_issues = [] // opening the issue stores the link that closing it reads
    expect(await createExternalIssue(fake as never, PROJECT, report)).toMatchObject([{ externalId: 'APP-1', provider: 'jira' }])
    await resolveExternalIssue('r-1', PROJECT, fake as never)
    expect(fake.tables.report_external_issues![0]!.resolved_at).not.toBeNull()
    expect(await probe(OUTSIDE)).toMatchObject({ status: 'ok' })
    expect(called()).toEqual([OUTSIDE, OUTSIDE, OUTSIDE])
    expect(fetchMock.mock.calls.map((c) => c[1]?.redirect)).toEqual(['manual', 'manual', 'manual'])
  })

  it('an answer that is not a success is no issue', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 302, headers: { location: INSIDE } }))
    expect(await (await integrations()).createExternalIssue(jiraDb(OUTSIDE) as never, PROJECT, report)).toEqual([])
  })

  it('MUSHI_ALLOW_PRIVATE_APP_HOSTS=1 opens Jira in the own network, by name', async () => {
    env.MUSHI_ALLOW_PRIVATE_APP_HOSTS = '1'
    expect(await probe(INSIDE)).toMatchObject({ status: 'ok' })
    expect(await probe('https://10.0.0.5')).toMatchObject({ status: 'down' })
    expect(called()).toEqual([INSIDE])
  })
})

describe('the reward webhook check', () => {
  const ping = async (webhook_url: string) =>
    (await import('../../supabase/functions/_shared/integration-probes.ts')).probeIntegration('reward_webhook', makeFakeDb({}) as never, {}, { webhook_url }, PROJECT)

  // Reward deliveries call public addresses only, so the check must not say more.
  it.each([['off', undefined], ['on', '1']])('follows the rule of the deliveries, with the self-host setting %s', async (_name, value) => {
    if (value) env.MUSHI_ALLOW_PRIVATE_APP_HOSTS = value
    expect(await ping(`${INSIDE}/hook`)).toMatchObject({ status: 'down', detail: expect.stringContaining('private address') })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await ping(`${OUTSIDE}/hook`)).toMatchObject({ status: 'ok', httpStatus: 200 })
  })

  it('a receiver that refuses the unsigned ping is reachable', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('', { status: 401 }))
    expect(await ping(`${OUTSIDE}/hook`)).toMatchObject({ status: 'ok', httpStatus: 401 })
  })
})

describe('the OpenAI-compatible key check', () => {
  // The address needs no lookup: a key's own address must be on the provider
  // list, and any other one is the operator's OPENAI_BASE_URL.
  const check = async (base_url: string | null) => {
    const fake = makeFakeDb({
      projects: [{ id: PROJECT, organization_id: 'team', owner_id: 'owner' }],
      organizations: [{ id: 'team', ai_provider: 'openai' }],
      project_settings: [],
      byok_keys: base_url ? [{ id: 'k-1', provider_slug: 'openai', project_id: PROJECT, organization_id: null, vault_secret_id: 's-1', label: null, priority: 1, status: 'active', cooldown_until: null, test_status: 'ok', base_url }] : [],
    }, { rpc: () => 'fake-key' })
    return (await import('../../supabase/functions/_shared/integration-probes.ts')).probeIntegration('claude_code_agent', fake as never, {}, {}, PROJECT)
  }

  it('a key with an address that is not on the provider list is not used', async () => {
    expect(await check(`${OUTSIDE}/v1`)).toMatchObject({ status: 'unknown' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await check('https://api.groq.com/openai/v1')).toMatchObject({ status: 'ok' })
    expect(called()).toEqual(['https://api.groq.com'])
  })

  it("the operator's own model server is checked where it runs", async () => {
    Object.assign(env, { OPENAI_API_KEY: 'fake', OPENAI_BASE_URL: 'http://ollama:11434/v1', MUSHI_ALLOW_PRIVATE_LLM_BASE_URL: 'true' })
    expect(await check(null)).toMatchObject({ status: 'ok' })
    expect(called()).toEqual(['http://ollama:11434'])
  })
})
