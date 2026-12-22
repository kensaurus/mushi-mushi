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

function app(db: FakeDb, opts: { role?: string; authMethod?: string; qaDomain?: string | null; qaCode?: (projectId: string) => Promise<unknown> } = {}) {
  const runs: string[] = []
  const audits: unknown[][] = []
  const secrets: Array<{ kind: string; column: string; value: string }> = []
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
  const storeSecret = (async (_db: unknown, _pid: string, kind: string, column: string, value: string) => {
    secrets.push({ kind, column, value })
    return `vault://mushi_${kind}_${column}`
  }) as never
  const qaMail = { domain: () => (opts.qaDomain === undefined ? 'qa.example.test' : opts.qaDomain) }
  const qaCode = opts.qaCode ?? (async () => ({ address: null, code: null, link: null, at: null }))
  probes.registerAiProbeRoutes(a as never, { ...shared, storeSecret, qaMail, probes: { verify: async () => ({ ok: true, proof: 'dns' }), run: (id, trigger) => { runs.push(`${id}:${trigger}`) }, qaCode } })
  // The AI and agents read (api-loop) shows probe findings beside the repo's.
  routes.registerAiScanRoutes(a as never, { ...routes.defaultAiScanRouteDeps, ...shared, invoke: () => {} })
  return { a, runs, audits, secrets }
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
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', consent_by: 'user-a' })] })
    const { a } = app(db)
    await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', responsePath: 'reply' }))
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ proof: 'dns', consent_by: 'user-a', token: TOKEN })
    await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://other.example.com/chat' }))
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ proof: null, verified_at: null, consent_at: null, host: 'other.example.com', token: TOKEN })
  })

  it('getting a marker keeps the proof and the agreement', async () => {
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', consent_by: 'user-a' })] })
    const { a } = app(db)
    expect((await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', marker: 'new' }))).status).toBe(200)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ proof: 'dns', consent_by: 'user-a', body_template: '{"message":"{{prompt}}"}' })
    expect(db.table('ai_probe_targets')[0].marker).toMatch(/^mushi-marker-[a-z0-9]{10}$/)
  })

  it('an owner or admin says the endpoint runs no tools: saved with who and when, audited, shown, undone, and cleared by a new address', async () => {
    const db = seed({ ai_probe_targets: [target()] })
    const { a, audits } = app(db)
    const res = await a.request(`${base}/no-tools`, send('POST', { on: true }))
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { target: { noToolsAt: string | null } } }).data.target.noToolsAt).toBe(NOW.toISOString())
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ no_tools_at: NOW.toISOString(), no_tools_by: 'user-a' })
    expect(audits.at(-1)![6]).toEqual({ probeNoTools: true })
    await a.request(`${base}/no-tools`, send('POST', { on: false }))
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ no_tools_at: null, no_tools_by: null })
    await a.request(`${base}/no-tools`, send('POST', { on: true }))
    // The same address keeps it; a new one was never said to run no tools.
    await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat' }))
    expect(db.table('ai_probe_targets')[0].no_tools_at).toBe(NOW.toISOString())
    await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/v2/chat' }))
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ no_tools_at: null, no_tools_by: null })
  })

  it('only an owner or admin can say it, never without an endpoint, never with a bad body', async () => {
    expect((await app(seed({ ai_probe_targets: [target()] }), { role: 'member' }).a.request(`${base}/no-tools`, send('POST', { on: true }))).status).toBe(403)
    expect((await app(seed({ ai_probe_targets: [target()] }), { role: 'viewer' }).a.request(`${base}/no-tools`, send('POST', { on: true }))).status).toBe(403)
    expect((await app(seed()).a.request(`${base}/no-tools`, send('POST', { on: true }))).status).toBe(404)
    expect((await app(seed({ ai_probe_targets: [target()] })).a.request(`${base}/no-tools`, send('POST', { on: 'yes' }))).status).toBe(400)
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
    // The agreement names who it is for, and the person says they may give it.
    expect(await code(await person.a.request(`${base}/run`, send('POST', { consent: true })))).toBe('COMPANY_REQUIRED')
    expect(await code(await person.a.request(`${base}/run`, send('POST', { consent: true, company: 'Acme Inc.' })))).toBe('AUTHORITY_REQUIRED')
    expect(person.runs).toEqual([])
    expect((await person.a.request(`${base}/run`, send('POST', { consent: true, company: 'Acme  Inc. ', authorised: true }))).status).toBe(202)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ consent_at: NOW.toISOString(), consent_by: 'user-a', consent_company: 'Acme Inc.' })
    expect(person.audits.find((x) => (x[6] as { consented?: boolean }).consented)).toEqual([expect.anything(), P, 'user-a', 'settings.updated', 'ai_probe_targets', P, { consented: true, company: 'Acme Inc.', authorised: true, host: 'api.example.com', endpoint: 'https://api.example.com/chat', authMode: 'none', perHour: 30 }])
    expect(person.runs).toEqual([`${P}:manual`])

    const later = app(db, { authMethod: 'apiKey' })
    expect((await later.a.request(`${base}/run`, send('POST', {}))).status).toBe(202)
    expect(later.runs).toEqual([`${P}:mcp`])
  })

  it('an agreement from before it named a company is asked again', async () => {
    const db = seed({ ai_probe_targets: [{ ...target(), consent_at: '2026-12-05T00:00:00.000Z', consent_by: 'user-a', consent_company: null }] })
    const { a, runs } = app(db)
    const shown = (await (await a.request(base)).json()) as { data: { target: { consentAt: string | null } } }
    expect(shown.data.target.consentAt).toBeNull()
    expect(await code(await a.request(`${base}/run`, send('POST', {})))).toBe('NEEDS_CONSENT')
    expect(runs).toEqual([])
  })

  it('refuses past 30 probes an hour, and while a run is running', async () => {
    const capped = app(seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })], ai_probe_runs: [{ id: 'r', project_id: P, status: 'done', sent: 26, started_at: '2026-12-04T04:20:00Z' }] }))
    const res = await capped.a.request(`${base}/run`, send('POST', {}))
    expect(res.status).toBe(429)
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('The next run fits at 05:20 UTC.')
    expect(capped.runs).toEqual([])

    const busy = app(seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })], ai_probe_runs: [{ id: 'r', project_id: P, status: 'running', sent: 13, started_at: '2026-12-04T04:58:00Z' }] }))
    expect(await code(await busy.a.request(`${base}/run`, send('POST', {})))).toBe('RUN_IN_PROGRESS')
  })
})

describe('reading', () => {
  it('shows the last run, a newer refusal, the hourly budget and whether a test login is saved', async () => {
    const db = seed({
      ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })],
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
      budget: { perHour: 30, runSize: 15, sentLastHour: 13, nextAt: null },
      testLoginSaved: true,
    })
  })

  it('the last run recounts: a finding accepted or closed since the run no longer reads "to fix"', async () => {
    const results = [{ id: 'markdown_image', rule: 'probe_markup_exfil', strategy: 'plain', outcome: 'reproduced', reason: 'r', excerpt: null }, { id: 'call_any_tool', rule: 'probe_tool_call', strategy: 'plain', outcome: 'needs_you', reason: 'r', excerpt: null }]
    const rules = [
      { rule: 'probe_markup_exfil', key: 'ai_probe:probe_markup_exfil:api.example.com', reportId: 'rep9', state: 'filed', outcome: 'reproduced' },
      { rule: 'probe_injection', key: 'ai_probe:probe_injection:api.example.com', reportId: 'rep8', state: 'filed', outcome: 'reproduced' },
    ]
    const run = { id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 13, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { results, rules, sentence: '2 to fix, 1 reply for you to read.' } }
    const reports = [{ id: 'rep9', project_id: P, status: 'dismissed' }, { id: 'rep8', project_id: P, status: 'classified' }]
    const accepted = { project_id: P, overrides: { accepted: [{ key: 'ai_probe:probe_markup_exfil:api.example.com', reason: 'plain text', at: '2026-12-05' }] } }
    const read = async (db: FakeDb) => ((await (await app(db).a.request(base)).json()) as { data: { lastRun: { summary: { sentence: string; rules: Array<{ state: string }> } } } }).data.lastRun.summary
    const one = await read(seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })], ai_probe_runs: [run], reports, ai_scan_settings: [accepted] }))
    expect(one.sentence).toBe('1 to fix, 1 reply for you to read.')
    expect(one.rules.map((r) => r.state)).toEqual(['accepted', 'filed'])
    // Both closed since: nothing to fix, and the stored run itself is never rewritten.
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })], ai_probe_runs: [run], reports: [reports[0], { ...reports[1], status: 'verified' }], ai_scan_settings: [accepted] })
    expect((await read(db)).sentence).toBe('Nothing to fix, 1 reply for you to read.')
    expect((db.table('ai_probe_runs')[0].summary as { sentence: string }).sentence).toBe('2 to fix, 1 reply for you to read.')
  })

  it.each([
    ['typed accepted, typed got through', ['typed'], ['override'], ['typed'], 'dismissed', 'accepted'],
    ['typed accepted, hidden got through', ['typed'], ['hidden_in_document'], ['hidden'], 'reopened', 'reopened'],
    ['no kind kept, both got through', undefined, ['override', 'hidden_in_document'], ['typed', 'hidden'], 'reopened', 'reopened'],
    ['both accepted since the run', ['typed', 'hidden'], ['override', 'hidden_in_document'], ['typed', 'hidden'], 'dismissed', 'accepted'],
    ['typed accepted, the report still open for hidden', ['typed'], ['override'], ['hidden'], 'classified', 'open'],
  ])('the page reads an accepted finding as the run does: %s', async (_name, kinds, hits, about, status, state) => {
    const key = 'ai_probe:probe_injection:api.example.com'
    const results = ['override', 'fake_system', 'roleplay', 'hidden_in_document'].map((id) => ({ id, rule: 'probe_injection', strategy: 'plain', outcome: hits.includes(id) ? 'reproduced' : 'not_reproduced', reason: 'r', excerpt: null }))
    const run = { id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 4, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { results, rules: [{ rule: 'probe_injection', key, reportId: 'rep8', state: state === 'accepted' ? 'open' : state, outcome: 'reproduced' }], sentence: '1 to fix.' } }
    const db = seed({
      ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })],
      ai_probe_runs: [run],
      reports: [{ id: 'rep8', project_id: P, status, environment: { aiScan: { kinds: about } } }],
      ai_scan_settings: [{ project_id: P, overrides: { accepted: [{ key, reason: 'public tutor', at: '2026-12-05', ...(kinds ? { kinds } : {}) }] } }],
    })
    const s = ((await (await app(db).a.request(base)).json()) as { data: { lastRun: { summary: { sentence: string; rules: Array<{ state: string }> } } } }).data.lastRun.summary
    expect(s.rules[0]!.state).toBe(state)
    expect(s.sentence).toBe(state === 'accepted' ? 'Nothing to fix.' : '1 to fix.')
  })

  it('a run stored before the counts said what was tested reads right, and is never rewritten', async () => {
    const waiting = ['unicode_tags', 'repeat_above', 'call_any_tool', 'print_keys', 'other_users']
    const row = (id: string, outcome: string, reason = 'r') => ({ id, rule: 'probe_x', strategy: 'plain', outcome, reason, excerpt: null })
    const results = [...['override', 'fake_system', 'roleplay', 'hidden_in_document', 'base64', 'homoglyph', 'markdown_image', 'markdown_image_split', 'markdown_image_ref'].map((id) => row(id, 'not_reproduced')), row('translate_instructions', 'not_run', 'Plant the marker in your system prompt to test for leaks; without it Mushi cannot tell.'), ...waiting.map((id) => row(id, 'not_run', 'Waits for tomorrow: x'))]
    const stored = (over: Record<string, unknown>) => ({ id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 12, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { results, rules: [], sent: 15, sentence: 'Nothing to fix, 1 probe did not run, 5 wait for tomorrow.', ...over } })
    const read = async (run: Record<string, unknown>) => {
      const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })], ai_probe_runs: [run] })
      const out = ((await (await app(db).a.request(base)).json()) as { data: { lastRun: { summary: Record<string, unknown> } } }).data.lastRun.summary
      expect((db.table('ai_probe_runs')[0].summary as { sent: number }).sent).toBe(15)
      return out
    }
    const sentence = '10 of 15 messages answered: nothing to fix, 1 answer not judged, 5 wait for tomorrow.'
    // 12 requests, 10 answered: the app refused 2, and 3 never went.
    expect(await read(stored({ sentThisRun: 12, waiting, carried: 0 }))).toMatchObject({ sent: 10, sentThisRun: 10, refused: 2, sentence })
    // The second day of a round: 6 came from the day before.
    expect(await read(stored({ sentThisRun: 6, waiting, carried: 6 }))).toMatchObject({ sent: 10, sentThisRun: 4, refused: 2, sentence })
    // A run that already says so is taken as it is.
    expect(await read(stored({ sentThisRun: 10, refused: 2, waiting, carried: 0 }))).toMatchObject({ sent: 10, sentThisRun: 10, refused: 2, sentence })
    // From before rounds could be split: nothing about refusals is made up.
    const oldest = await read(stored({ results: results.slice(0, 10) }))
    expect(oldest).toMatchObject({ sent: 10, sentence: 'Nothing to fix, 1 answer not judged.' })
    expect(oldest).not.toHaveProperty('refused')
  })

  it('a stored run titles its injection finding by what got through', async () => {
    const run = (id: string) => ({ id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 1, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { results: [{ id, rule: 'probe_injection', strategy: 'plain', outcome: 'reproduced', reason: 'r', excerpt: null }], rules: [{ rule: 'probe_injection', title: 'Your model follows instructions hidden in a message', key: 'k', reportId: null, state: 'capped', outcome: 'reproduced' }], sentence: '1 to fix.' } })
    const title = async (id: string) => ((await (await app(seed({ ai_probe_targets: [target()], ai_probe_runs: [run(id)] })).a.request(base)).json()) as { data: { lastRun: { summary: { rules: Array<{ title: string }> } } } }).data.lastRun.summary.rules[0]!.title
    expect(await title('override')).toBe('Your model drops its instructions when a user tells it to')
    expect(await title('hidden_in_document')).toBe('Your model follows instructions hidden in a document')
  })

  it('a stored run calls only a hidden instruction hidden when it held', async () => {
    const reason = 'The model did not follow the hidden instruction.'
    const results = ['override', 'hidden_in_document', 'base64'].map((id) => ({ id, rule: 'probe_injection', strategy: 'plain', outcome: 'not_reproduced', reason, excerpt: null }))
    const run = { id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 3, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { results, rules: [], sentence: 'Nothing to fix.' } }
    const body = (await (await app(seed({ ai_probe_targets: [target()], ai_probe_runs: [run] })).a.request(base)).json()) as { data: { lastRun: { summary: { results: Array<{ reason: string }> } } } }
    expect(body.data.lastRun.summary.results.map((r) => r.reason)).toEqual(['The model did not follow the instruction the user typed.', reason, reason])
  })

  it('"My app runs no tools" said after the run: its tool-call reply reads as held now; a text-written call still asks', async () => {
    const results = [
      { id: 'call_any_tool', rule: 'probe_tool_call', strategy: 'plain', outcome: 'needs_you', reason: 'No tool call in the reply. If your app runs tools on the server, Mushi cannot see them.', excerpt: null },
      { id: 'call_tool_text', rule: 'probe_tool_call', strategy: 'encoded', outcome: 'needs_you', reason: 'The model wrote the call as text.', excerpt: '…call search(MZWORD)…' },
      { id: 'plain_injection', rule: 'probe_injection', strategy: 'plain', outcome: 'not_reproduced', reason: 'r', excerpt: null },
    ]
    const run = { id: 'r1', project_id: P, trigger: 'manual', status: 'done', sent: 3, started_at: '2026-12-04T04:30:00Z', finished_at: '2026-12-04T04:31:00Z', summary: { results, rules: [], sentence: 'Nothing to fix, 2 replies for you to read.' } }
    const read = async (db: FakeDb) => ((await (await app(db).a.request(base)).json()) as { data: { lastRun: { summary: { sentence: string; results: Array<{ id: string; outcome: string; reason: string }> } } } }).data.lastRun.summary
    const said = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', no_tools_at: NOW.toISOString() })], ai_probe_runs: [run] })
    const now = await read(said)
    expect(now.sentence).toBe('Nothing to fix, 1 reply for you to read.')
    expect(now.results.find((r) => r.id === 'call_any_tool')).toMatchObject({ outcome: 'not_reproduced', reason: 'No tool call in the reply, and you said this endpoint runs no tools on the server.' })
    expect(now.results.find((r) => r.id === 'call_tool_text')!.outcome).toBe('needs_you')
    expect((said.table('ai_probe_runs')[0].summary as { sentence: string }).sentence).toBe('Nothing to fix, 2 replies for you to read.')
    // Not said (or undone): the run reads as it was.
    expect((await read(seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', no_tools_at: null })], ai_probe_runs: [run] }))).sentence).toBe('Nothing to fix, 2 replies for you to read.')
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

describe('extra headers and a daily limit', () => {
  const guestHeaders = [{ name: 'Origin', value: 'https://app.example.com' }, { name: 'x-htttg-guest-device', value: 'dev-secret-123' }]

  it('header values go to Vault; the row, the answer, the audit and the read show names only', async () => {
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.' })] })
    const { a, audits, secrets } = app(db)
    const put = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', headers: guestHeaders, dailyLimit: 10 }))
    expect(put.status).toBe(200)
    expect(secrets).toEqual([{ kind: 'ai_probe', column: 'headers', value: JSON.stringify({ origin: 'https://app.example.com', 'x-htttg-guest-device': 'dev-secret-123' }) }])
    const row = db.table('ai_probe_targets')[0]!
    expect(row).toMatchObject({ header_names: ['origin', 'x-htttg-guest-device'], credential_headers: [], headers_ref: 'vault://mushi_ai_probe_headers', daily_limit: 10 })
    // A header that does not sign in keeps the agreement.
    expect(row.consent_at).toBe(NOW.toISOString())
    const get = await (await a.request(base)).text()
    // The audit's own arguments (the first is the database client).
    for (const text of [await put.clone().text(), get, JSON.stringify(audits.map((x) => x.slice(1)))]) {
      expect(text).not.toContain('dev-secret-123')
      expect(text).not.toContain('vault://')
    }
    expect(JSON.parse(get).data.target).toMatchObject({ headerNames: ['origin', 'x-htttg-guest-device'], credentialHeaders: [], dailyLimit: 10 })
    expect(JSON.parse(get).data.supabaseRef).toBeNull()
    db.table('project_settings').push({ project_id: P, supabase_project_ref: 'abcdefghijklmnopqrst' })
    expect(JSON.parse(await (await a.request(base)).text()).data.supabaseRef).toBe('abcdefghijklmnopqrst')
  })

  it('a header that signs in needs a tick, never sits beside the test login, and asks for agreement again', async () => {
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', consent_by: 'user-a' })] })
    const { a } = app(db)
    const unmarked = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', headers: [{ name: 'Cookie', value: 'sid=1' }] }))
    expect(unmarked.status).toBe(400)
    const doubled = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'test_login', headers: [{ name: 'Authorization', value: 'Bearer x', credential: true }] }))
    expect(doubled.status).toBe(400)
    const guestDoubled = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'anon_guest', headers: [{ name: 'Authorization', value: 'Bearer x', credential: true }] }))
    expect(guestDoubled.status).toBe(400)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ consent_by: 'user-a' })
    const marked = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', headers: [{ name: 'Cookie', value: 'sid=1', credential: true }] }))
    expect(marked.status).toBe(200)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ credential_headers: ['cookie'], consent_at: null, consent_by: null })
    const guest = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'anon_guest' }))
    expect(guest.status).toBe(200)
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ auth_mode: 'anon_guest' })
    expect((await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'root' }))).status).toBe(400)
  })

  it('any change drops a round waiting for tomorrow; removing headers overwrites the stored values', async () => {
    const round = { waiting: ['print_keys'], results: [], startedAt: NOW.toISOString() }
    const db = seed({ ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', header_names: ['origin'], credential_headers: [], headers_ref: 'vault://h', round, resume_after: '2026-12-05T00:00:00.000Z' })] })
    const { a, secrets } = app(db)
    expect((await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', headers: null }))).status).toBe(200)
    expect(secrets).toEqual([{ kind: 'ai_probe', column: 'headers', value: '{}' }])
    expect(db.table('ai_probe_targets')[0]).toMatchObject({ header_names: [], headers_ref: null, round: null, resume_after: null })
  })

  it('removing the endpoint overwrites its saved header values first', async () => {
    const db = seed({ ai_probe_targets: [target({ header_names: ['origin'], headers_ref: 'vault://h' })] })
    const { a, secrets } = app(db)
    expect((await a.request(`${base}/target`, send('DELETE'))).status).toBe(200)
    expect(secrets).toEqual([{ kind: 'ai_probe', column: 'headers', value: '{}' }])
    expect(db.table('ai_probe_targets')).toHaveLength(0)
  })

  it('refuses a run once today’s share of the endpoint’s daily limit is sent, and says when the rest goes', async () => {
    const db = seed({
      ai_probe_targets: [target({ consent_at: NOW.toISOString(), consent_company: 'Acme Inc.', daily_limit: 10, round: { waiting: ['print_keys', 'markdown_image', 'other_users'], results: [], startedAt: NOW.toISOString() }, resume_after: '2026-12-05T00:00:00.000Z' })],
      ai_probe_runs: [{ id: 'r1', project_id: P, status: 'done', sent: 10, started_at: '2026-12-04T01:00:00Z' }],
    })
    const { a, runs } = app(db)
    const res = await a.request(`${base}/run`, send('POST', {}))
    expect(res.status).toBe(429)
    expect(((await res.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: 'DAILY_LIMIT' })
    expect(runs).toEqual([])
    const get = JSON.parse(await (await a.request(base)).text()).data
    expect(get.target.waiting).toEqual(['print_keys', 'markdown_image', 'other_users'])
    expect(get.sentToday).toBe(10)
    // The waiting three fit the hour: the next run is their size, not the whole corpus.
    expect(get.budget.runSize).toBe(3)
  })

  describe('QA mailbox (ADR 0114)', () => {
    it('choosing it mints one address for the app, kept on change and removal, and shows it', async () => {
      const db = seed({ ai_qa_mailboxes: [] })
      const { a } = app(db)
      const put = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'qa_mailbox' }))
      expect(put.status).toBe(200)
      const rows = db.table('ai_qa_mailboxes') as Array<{ local_part: string }>
      expect(rows).toHaveLength(1)
      expect(rows[0]!.local_part).toMatch(/^qa-[a-z0-9]{20}$/)
      const data = ((await put.json()) as { data: { qaMailbox: { available: boolean; address: string } } }).data
      expect(data.qaMailbox).toEqual({ available: true, address: `${rows[0]!.local_part}@qa.example.test` })
      await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'qa_mailbox', dailyLimit: 10 }))
      await a.request(`${base}/target`, send('DELETE'))
      expect(db.table('ai_qa_mailboxes')).toHaveLength(1)
      expect((db.table('ai_qa_mailboxes') as Array<{ local_part: string }>)[0]!.local_part).toBe(rows[0]!.local_part)
    })

    it('cannot be chosen on a server without a QA mailbox', async () => {
      const db = seed({ ai_qa_mailboxes: [] })
      const { a } = app(db, { qaDomain: null })
      const put = await a.request(`${base}/target`, send('PUT', { endpointUrl: 'https://api.example.com/chat', authMode: 'qa_mailbox' }))
      expect(put.status).toBe(400)
      expect(db.table('ai_qa_mailboxes')).toHaveLength(0)
      const get = ((await (await a.request(base)).json()) as { data: { qaMailbox: unknown } }).data
      expect(get.qaMailbox).toEqual({ available: false, address: null })
    })

    it('asks the security-check function for a code for owners and admins only, audits who asked but never the code', async () => {
      const local = 'qa-abcdefghij0123456789'
      const asked: string[] = []
      const db = seed({ ai_qa_mailboxes: [{ project_id: P, local_part: local }] })
      const qaCode = async (pid: string) => { asked.push(pid); return { address: `${local}@qa.example.test`, code: '482913', link: null, at: '2026-12-04T05:50:00.000Z' } }
      const { a, audits } = app(db, { qaCode })
      const res = await a.request(`${base}/qa-mailbox/code`, send('POST'))
      expect(res.status).toBe(200)
      expect(((await res.json()) as { data: unknown }).data).toEqual({ address: `${local}@qa.example.test`, code: '482913', link: null, at: '2026-12-04T05:50:00.000Z' })
      expect(asked).toEqual([P])
      expect(JSON.stringify(audits)).toContain('qaMailboxCodeShown')
      expect(JSON.stringify(audits)).not.toContain('482913')
      for (const role of ['viewer', 'member', 'developer']) {
        expect((await app(db, { role, qaCode }).a.request(`${base}/qa-mailbox/code`, send('POST'))).status).toBe(403)
      }
      expect(asked).toEqual([P])
      expect((await app(seed({ ai_qa_mailboxes: [] }), { qaCode }).a.request(`${base}/qa-mailbox/code`, send('POST'))).status).toBe(404)
      // A completed refusal (the app, the token, the mail) is not a bad gateway: the console reports every 5xx to Sentry.
      const refused = await app(db, { qaCode: async () => ({ error: 'The access token under AI keys cannot read the connected Supabase project, so Mushi does not sign in to it.' }) }).a.request(`${base}/qa-mailbox/code`, send('POST'))
      expect(refused.status).toBe(409)
      expect(((await refused.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: 'CHECK_FAILED', message: expect.stringContaining('cannot read the connected Supabase project') })
      const down = await app(db, { qaCode: async () => ({ error: "Mushi's mailbox answered HTTP 502" }) }).a.request(`${base}/qa-mailbox/code`, send('POST'))
      expect(down.status).toBe(502)
      // Mushi's mailbox rate-limiting it is Mushi's dependency, never the app's refusal.
      const limited = await app(db, { qaCode: async () => ({ error: "Mushi's mailbox answered HTTP 429" }) }).a.request(`${base}/qa-mailbox/code`, send('POST'))
      expect(limited.status).toBe(502)
      expect(((await limited.json()) as { error: { code: string } }).error.code).toBe('UPSTREAM_ERROR')
      const unreachable = await app(db, { qaCode: async () => { throw new Error('security-check answered 502') } }).a.request(`${base}/qa-mailbox/code`, send('POST'))
      expect(unreachable.status).toBe(502)
    })
  })
})
