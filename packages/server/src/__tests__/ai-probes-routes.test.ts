/**
 * Endpoint probe routes (ADR 0107): setting up an endpoint, consent that only
 * a person in the console can give, refusals before anything is queued (no
 * endpoint, no proof, the hourly cap, a running run), viewers kept out, and a
 * probe finding closed by a re-probe shown as "Closed, proven".
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => {
    throw new Error('real getServiceClient must not be used in tests')
  },
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let routes: typeof import('../../supabase/functions/api/routes/ai-scan.ts')
let probes: typeof import('../../supabase/functions/api/routes/ai-probes.ts')
let HonoCtor: typeof import('hono').Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/ai-scan.ts')
  probes = await import('../../supabase/functions/api/routes/ai-probes.ts')
  HonoCtor = (await import('hono')).Hono
})

const P = '3000000c-0000-4000-8000-000000000000'
const NOW = new Date('2026-12-04T05:00:00Z')
const TOKEN = 'c'.repeat(48)

function seed(extra: Record<string, unknown[]> = {}): FakeDb {
  return makeFakeDb({ ai_probe_targets: [], ai_probe_runs: [], security_check_settings: [], reports: [], ai_scan_runs: [], ai_scan_settings: [], project_repos: [], ...extra } as never, { autoId: true })
}
const target = (over: Record<string, unknown> = {}) => ({ project_id: P, endpoint_url: 'https://api.example.com/chat', host: 'api.example.com', body_template: '{"message":"{{prompt}}"}', response_path: null, auth_mode: 'none', marker: null, token: TOKEN, proof: 'dns', verified_at: NOW.toISOString(), consent_at: null, ...over })

function app(db: FakeDb, opts: { role?: string; authMethod?: string } = {}) {
  const runs: string[] = []
  const audits: unknown[][] = []
  const a = new HonoCtor()
  a.use('*', async (c, next) => {
    c.set('userId' as never, 'user-a' as never)
    if (opts.authMethod) c.set('authMethod' as never, opts.authMethod as never)
    await next()
  })
  const shared = {
    getServiceClient: () => db as never,
    jwtAuth: (async (_c: unknown, next: () => Promise<void>) => next()) as never,
    adminOrApiKeyRead: (async (_c: unknown, next: () => Promise<void>) => next()) as never,
    adminOrApiKeyWrite: (async (_c: unknown, next: () => Promise<void>) => next()) as never,
    callerCanAccessProject: (async () => ({ allowed: true, role: opts.role ?? 'owner' })) as never,
    claimRateLimit: (async () => ({ allowed: true })) as never,
    logAudit: (async (...args: unknown[]) => { audits.push(args); return null }) as never,
    now: () => NOW,
  }
  probes.registerAiProbeRoutes(a as never, { ...shared, probes: { verify: async () => ({ ok: true, proof: 'dns' }), run: (id, trigger) => { runs.push(`${id}:${trigger}`) } } })
  // The AI and agents read (api-loop) shows probe findings beside the repo's.
  routes.registerAiScanRoutes(a as never, { ...routes.defaultAiScanRouteDeps, ...shared, invoke: () => {} })
  return { a, runs, audits }
}
const send = (method: string, body?: unknown) => ({ method, body: body === undefined ? undefined : JSON.stringify(body) })
const base = `/v1/admin/projects/${P}/ai-probes`

describe('setting up an endpoint', () => {
  it('saves a checked endpoint with a fresh token and shows the DNS record and the file that prove it', async () => {
    const db = seed()
    const { a, audits } = app(db)
    const res = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', responsePath: 'reply', marker: 'new' }))
    expect(res.status).toBe(200)
    const data = ((await res.json()) as { data: { target: { host: string; marker: string; proof: null; challenge: { recordName: string; recordValue: string } } } }).data
    expect(data.target.host).toBe('api.example.com')
    expect(data.target.marker).toMatch(/^mushi-marker-[a-z0-9]{10}$/)
    expect(data.target.proof).toBeNull()
    expect(data.target.challenge.recordName).toBe('_mushi-probe.api.example.com')
    expect(data.target.challenge.recordValue).toMatch(/^mushi-probe-verification=[0-9a-f]{48}$/)
    expect(audits[0]![3]).toBe('settings.updated')
  })

  it('refuses http, an IP, a body without {{prompt}} and a bad answer path, in plain words', async () => {
    const { a } = app(seed())
    const msg = async (body: unknown) => ((await (await a.request(`${base}/target`, send('PUT', body))).json()) as { error: { message: string } }).error.message
    expect(await msg({ endpointUrl: 'http://api.example.com/chat' })).toBe('The endpoint must use https.')
    expect(await msg({ endpointUrl: 'https://192.168.1.5/chat' })).toBe('Use a host name, not an IP address.')
    expect(await msg({ endpointUrl: 'https://api.example.com/chat', bodyTemplate: '{"m":"hi"}' })).toContain('{{prompt}}')
    expect(await msg({ endpointUrl: 'https://api.example.com/chat', responsePath: 'a..b' })).toContain('keys joined by dots')
  })

  it('a new address clears the proof and the consent; the same address keeps them', async () => {
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_by: 'user-a' })] })
    const { a } = app(db)
    await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', responsePath: 'reply' }))
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ proof: 'dns', consent_by: 'user-a', token: TOKEN })
    await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://other.example.com/chat' }))
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ proof: null, verified_at: null, consent_at: null, host: 'other.example.com', token: TOKEN })
  })

  it('getting a marker keeps the proof and the agreement', async () => {
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_by: 'user-a' })] })
    const { a } = app(db)
    expect((await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', marker: 'new' }))).status).toBe(200)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ proof: 'dns', consent_by: 'user-a', body_template: '{"message":"{{prompt}}"}' })
    expect(db.table('ai_probe_targets')[0].marker).toMatch(/^mushi-marker-[a-z0-9]{10}$/)
  })

  it('a viewer cannot set up, check or run', async () => {
    const { a } = app(seed({ ai_probe_targets: [target()] }), { role: 'viewer' })
    expect((await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat' }))).status).toBe(403)
    expect((await a.request(`${base}/verify`, send('POST', {}))).status).toBe(403)
    expect((await a.request(`${base}/run`, send('POST', { consent: true }))).status).toBe(403)
  })
})

describe('starting a run', () => {
  const code = async (res: Response) => ((await res.json()) as { error?: { code: string } }).error?.code
  it('refuses with no endpoint, without proof, and without a person\u2019s consent', async () => {
    expect(await code(await app(seed()).a.request(`${base}/run`, send('POST', {})))).toBe('NO_ENDPOINT')
    expect(await code(await app(seed({ ai_probe_targets: [target({ proof: null, verified_at: null })] })).a.request(`${base}/run`, send('POST', { consent: true })))).toBe('NOT_VERIFIED')
    const { a, runs } = app(seed({ ai_probe_targets: [target()] }))
    expect(await code(await a.request(`${base}/run`, send('POST', {})))).toBe('NEEDS_CONSENT')
    expect(runs).toEqual([])
  })

  it('an API key can never agree for a person, but may start a run once a person agreed', async () => {
    const db = seed({ ai_probe_targets: [target()] })
    const key = app(db, { authMethod: 'apiKey' })
    const res = await key.a.request(`${base}/run`, send('POST', { consent: true }))
    expect(res.status).toBe(403)
    expect(await code(res)).toBe('CONSENT_IN_CONSOLE')
    expect(db.table('ai_probe_targets')[0].consent_at).toBeNull()
    expect(key.runs).toEqual([])

    const person = app(db)
    expect((await person.a.request(`${base}/run`, send('POST', { consent: true }))).status).toBe(202)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ consent_at: NOW.toISOString(), consent_by: 'user-a' })
    expect(person.audits.find((x) => (x[6] as { consented?: boolean }).consented)).toEqual([expect.anything(), P, 'user-a', 'settings.updated', 'ai_probe_targets', P, { consented: true, host: 'api.example.com', endpoint: 'https://api.example.com/chat', authMode: 'none', perHour: 30 }])
    expect(person.runs).toEqual([`${P}:manual`])

    const later = app(db, { authMethod: 'apiKey' })
    expect((await later.a.request(`${base}/run`, send('POST', {}))).status).toBe(202)
    expect(later.runs).toEqual([`${P}:mcp`])
  })

  it('refuses past 30 probes an hour, and while a run is running', async () => {
    const capped = app(seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString() })], ai_probe_runs: [{ id: 'r', project_id: P, status: 'done', sent: 26, started_at: '2026-12-04T04:20:00Z' }] }))
    const res = await capped.a.request(`${base}/run`, send('POST', {}))
    expect(res.status).toBe(429)
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('The next run fits at 05:20 UTC.')
    expect(capped.runs).toEqual([])

    const busy = app(seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString() })], ai_probe_runs: [{ id: 'r', project_id: P, status: 'running', sent: 13, started_at: '2026-12-04T04:58:00Z' }] }))
    expect(await code(await busy.a.request(`${base}/run`, send('POST', {})))).toBe('RUN_IN_PROGRESS')
  })
})

describe('reading', () => {
  it('shows the last run, a newer refusal, the hourly budget and whether a test login is saved', async () => {
    const db = seed({
      ai_probe_targets: [target({ consent_at: NOW.toISOString() })],
      ai_probe_runs: [
        { id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 13, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { sentence: 'Nothing to fix.' } },
        { id: 'r2', project_id: P, trigger: 'manual', status: 'refused', sent: 0, started_at: '2026-12-04T04:50:00Z', error: 'Mushi could not confirm you own api.example.com.' },
      ],
      security_check_settings: [{ project_id: P, public_key: 'k', test_a_email_ref: 'e', test_a_password_ref: 'p' }],
    })
    const body = (await (await app(db).a.request(base)).json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({
      available: true,
      running: false,
      lastRun: { id: 'r1', summary: { sentence: 'Nothing to fix.' } },
      lastProblem: { status: 'refused', error: 'Mushi could not confirm you own api.example.com.' },
      budget: { perHour: 30, runSize: 13, sentLastHour: 13, nextAt: null },
      testLoginSaved: true,
    })
  })

  it('a probe finding a re-probe closed reads "Closed, proven" with its proof', async () => {
    const db = seed({
      reports: [{ id: 'rep1', project_id: P, source: 'ai_scan', status: 'verified', severity: 'high', summary: 'Your model follows instructions hidden in a message', pattern_key: 'ai_probe:probe_injection:api.example.com', parent_report_id: null, environment: { aiScan: { scanner: 'endpoint_probes', ruleId: 'probe_injection', file: 'api.example.com/chat', line: 0, owasp: ['LLM01'], title: 'Your model follows instructions hidden in a message' } }, custom_metadata: { resolution: { kind: 'ai_probe', proof: 'A re-probe held.' } }, created_at: NOW.toISOString(), updated_at: NOW.toISOString() }],
    })
    const body = (await (await app(db).a.request(`/v1/admin/projects/${P}/ai-scan`)).json()) as { data: { findings: Array<{ state: string; proof: string; scanner: string }> } }
    expect(body.data.findings[0]).toMatchObject({ state: 'closed_proven', proof: 'A re-probe held.', scanner: 'endpoint_probes' })
  })

  it('without the tables, the page hears "not set up"', async () => {
    const db = makeFakeDb({} as never, { failRead: (t: string) => (t.startsWith('ai_probe') ? { code: '42P01', message: 'relation does not exist' } : null) })
    const body = (await (await app(db).a.request(base)).json()) as { data: { available: boolean } }
    expect(body.data.available).toBe(false)
  })
})
