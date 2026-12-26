/**
 * With a team chosen and no app (an empty workspace, or "all apps"), reports, fixes, queue, judge
 * and the dashboard listed and counted the apps of every team (2026-12-24). Lists cover the chosen
 * team now; opening or changing one named row still works for an app of another team.
 * The real handlers and access helpers, on an in-memory db.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const [ONE, TWO, EMPTY, OTHER, APP_1, APP_2, APP_X] = [1, 2, 3, 4, 11, 12, 13].map(id) as [string, string, string, string, string, string, string]
const PERSON = id(21)
let db: FakeDb
let caller: Record<string, unknown> = {}
const asked = vi.hoisted(() => [] as unknown[])
/** What the embedding call throws, when set. */
let refuse: Error | null = null
const logAudit = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
  for (const [k, v] of Object.entries({ userId: PERSON, authMethod: 'jwt', ...caller })) c.set(k, v)
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  await runForRequestMethod(c.req.method, next)
}
vi.mock('../../supabase/functions/_shared/auth.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), jwtAuth: (c: never, n: never) => pass(c, n), apiKeyAuth: (c: never, n: never) => pass(c, n), adminOrApiKey: () => (c: never, n: never) => pass(c, n) }))
vi.mock('../../supabase/functions/api/middleware/auth.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), requireAuth: (c: never, n: never) => pass(c, n), requireAuthOrApiKey: (c: never, n: never) => pass(c, n) }))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), requireFeature: () => async (_c: unknown, n: () => Promise<void>) => n() }))
vi.mock('../../supabase/functions/_shared/audit.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), logAudit }))
vi.mock('../../supabase/functions/_shared/nl-query.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), executeNaturalLanguageQuery: async (_db: unknown, apps: string[]) => { asked.push(apps); return { sql: '', explanation: '', results: [], summary: 'from a model' } } }))
vi.mock('../../supabase/functions/_shared/embeddings.ts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), createEmbedding: async (_q: string, o: { projectId: string }) => { asked.push(o.projectId); if (refuse) throw refuse; return [0] } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  app = new Hono()
  const r = '../../supabase/functions/api/routes/'
  for (const f of ['reports', 'query-fixes-repo', 'queue', 'judge', 'dashboard', 'graph-query', 'report-pipeline', 'reporter-admin', 'prompt-lab', 'prompt-lab-governance', 'mcp-admin', 'intelligence-synthetic', 'evolution', 'admin-ops', 'skills']) {
    const mod = (await import(/* @vite-ignore */ `${r}${f}.ts`)) as Record<string, (a: unknown) => void>
    for (const [k, fn] of Object.entries(mod)) if (/^register\w*Routes$/.test(k)) fn(app)
  }
}, 120_000)

const NOW = new Date().toISOString()
beforeEach(() => {
  caller = {}
  refuse = null
  logAudit.mockClear()
  asked.length = 0
  // Row n1 is of the first team's app, n2 of the second's, n3 of a team the person is not on.
  const three = (n: number, over: (k: number) => object = () => ({})) =>
    [APP_1, APP_2, APP_X].map((project_id, i) => ({ id: id(n * 10 + i + 1), project_id, created_at: NOW, updated_at: NOW, ...over(i + 1) }))
  db = makeFakeDb({
    organizations: [ONE, TWO, EMPTY, OTHER].map((o) => ({ id: o, name: o })),
    organization_members: [ONE, TWO, EMPTY].map((organization_id) => ({ organization_id, user_id: PERSON, role: 'owner' })),
    project_members: [],
    projects: [
      { id: APP_1, name: 'First', slug: 'first', organization_id: ONE, owner_id: PERSON, created_at: '2026-01-01' },
      { id: APP_2, name: 'Second', slug: 'second', organization_id: TWO, owner_id: PERSON, created_at: '2026-01-02' },
      { id: APP_X, name: 'Else', slug: 'else', organization_id: OTHER, owner_id: id(99), created_at: '2026-01-03' },
    ],
    project_settings: [APP_1, APP_2, APP_X].map((project_id, i) => ({ project_id, reporter_updates_mode: 'auto', byok_status_checked_at: `checked-${i + 1}` })),
    reports: three(10, () => ({ status: 'new', category: 'bug', severity: 'high', kind: 'bug', lane: 'bug', is_signal: false, restricted_at: null, description: 'x', custom_metadata: { source: null }, 'custom_metadata->>source': null })),
    fix_attempts: three(20, (k) => ({ report_id: id(100 + k), status: 'completed', started_at: NOW })),
    processing_queue: three(30, (k) => ({ status: 'dead_letter', stage: 'stage1', report_id: id(100 + k), attempts: 3, max_attempts: 3 })),
    classification_evaluations: three(40, (k) => ({ report_id: id(100 + k), judge_score: 0.5 })),
    graph_nodes: three(50, () => ({ node_type: 'component', label: 'c' })),
    intelligence_generation_jobs: three(60, () => ({ status: 'completed' })),
    prompt_versions: three(70, () => ({ stage: 'stage1', version: 'v2', is_active: false, is_candidate: true })),
    skill_sources: three(90, () => ({ repo_slug: 'a/skills', ref: 'main', enabled: true })),
    agent_skills: [1, 2, 3].map((k) => ({ id: id(950 + k), source_id: id(900 + k), slug: `skill-${k}`, category: 'other', title: 's', description: 'd', body_md: 'b', chain_slugs: [], is_active: true, updated_at: NOW })),
    reporter_notifications: three(80, () => ({ status: 'held' })),
  })
})

const send = (path: string, team?: string, init: { method?: string; body?: unknown; app?: string } = {}) =>
  app.request(path, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(team ? { 'X-Mushi-Org-Id': team } : {}), ...(init.app ? { 'X-Mushi-Project-Id': init.app } : {}) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
const data = async (path: string, team?: string, init = {}) => {
  const res = await send(path, team, init)
  expect(res.status, path).toBe(200)
  return ((await res.json()) as { data: Record<string, unknown> }).data
}

describe('lists cover the apps of the chosen team', () => {
  it.each([
    ['/v1/admin/reports', 'reports'],
    ['/v1/admin/fixes', 'fixes'],
    ['/v1/admin/queue', 'items'],
    ['/v1/admin/judge/evaluations', 'evaluations'],
    ['/v1/admin/intelligence/jobs', 'jobs'],
    ['/v1/admin/graph/nodes', 'nodes'],
  ])('%s', async (path, key) => {
    const apps = async (team?: string, init = {}) => ((await data(path, team, init))[key] as Array<{ project_id: string }>).map((r) => r.project_id).sort()
    expect(await apps(EMPTY)).toEqual([])
    expect(await apps(ONE)).toEqual([APP_1])
    expect(await apps(TWO)).toEqual([APP_2])
    expect(await apps()).toEqual([APP_1, APP_2])
    // A named app keeps its answer, also when it is of another team.
    expect(await apps(ONE, { app: APP_2 })).toEqual([APP_2])
    expect(await apps(ONE, { app: APP_X })).toEqual([])
  })

  it.each([
    ['/v1/admin/fixes/summary', (d: Record<string, unknown>) => d.total],
    ['/v1/admin/queue/summary', (d: Record<string, unknown>) => (d.byStatus as Record<string, number>).dead_letter ?? 0],
    ['/v1/admin/judge/distribution', (d: Record<string, unknown>) => d.total],
    ['/v1/admin/reports/stats', (d: Record<string, unknown>) => d.projectCount],
    ['/v1/admin/fixes/stats', (d: Record<string, unknown>) => d.projectCount],
    ['/v1/admin/queue/stats', (d: Record<string, unknown>) => d.projectCount],
    ['/v1/admin/judge/stats', (d: Record<string, unknown>) => d.projectCount],
    ['/v1/admin/dashboard/stats', (d: Record<string, unknown>) => d.projectCount],
    ['/v1/admin/inbox/stats', (d: Record<string, unknown>) => d.projectCount],
    ['/v1/admin/dashboard', (d: Record<string, unknown>) => ((d.projects as unknown[] | undefined) ?? []).length],
  ])('%s', async (path, n) => {
    expect([n(await data(path, EMPTY)), n(await data(path, ONE)), n(await data(path))]).toEqual([0, 1, 2])
  })

  it('the skill catalog, while a link to one skill of another team opens', async () => {
    const slugs = async (team?: string) => ((await data('/v1/admin/skills', team)) as unknown as Array<{ slug: string }>).map((x) => x.slug).sort()
    expect([await slugs(EMPTY), await slugs(ONE), await slugs()]).toEqual([[], ['skill-1'], ['skill-1', 'skill-2']])
    expect((await send('/v1/admin/skills/skill-2', ONE)).status).toBe(200)
    expect((await send('/v1/admin/skills/skill-3', ONE)).status).toBe(404)
  })

  it('an account key, the CLI and MCP get what they got, with or without a team', async () => {
    caller = { authMethod: 'apiKey', isOrgScopedKey: true }
    const apps = async (team?: string) => ((await data('/v1/admin/fixes', team)).fixes as Array<{ project_id: string }>).map((r) => r.project_id).sort()
    expect(await apps()).toEqual([APP_1, APP_2])
    expect(await apps(ONE)).toEqual([APP_1, APP_2])
    caller = { authMethod: 'apiKey', projectId: APP_2 }
    expect(await apps(ONE)).toEqual([APP_2])
  })
})

/** One of each kind of route that checks a named row: `k` picks the row (2: another team of theirs, 3: not theirs). */
const NAMED: Array<[string, (k: number) => { path: string; method?: string; body?: unknown }]> = [
  ['open one fix', (k) => ({ path: `/v1/admin/fixes/${id(200 + k)}` })],
  ['the timeline of a fix', (k) => ({ path: `/v1/admin/fixes/${id(200 + k)}/timeline` })],
  ['the timeline of a report', (k) => ({ path: `/v1/admin/reports/${id(100 + k)}/timeline` })],
  ['a short report link', (k) => ({ path: `/v1/admin/report-id/${id(100 + k).slice(0, 8)}` })],
  ['one node of the graph', (k) => ({ path: `/v1/admin/graph/node/${id(500 + k)}` })],
  ['retry one queue job', (k) => ({ path: `/v1/admin/queue/${id(300 + k)}/retry`, method: 'POST' })],
  ['cancel one job', (k) => ({ path: `/v1/admin/intelligence/jobs/${id(600 + k)}/cancel`, method: 'POST' })],
  ['the logs of an app in the path', (k) => ({ path: `/v1/admin/mcp/logs/${[APP_1, APP_2, APP_X][k - 1]}` })],
  ['a setting for an app in the body', (k) => ({ path: '/v1/admin/reporter-updates-mode', method: 'PUT', body: { mode: 'review', project_id: [APP_1, APP_2, APP_X][k - 1] } })],
  ['delete a prompt version', (k) => ({ path: `/v1/admin/prompt-lab/prompts/${id(700 + k)}`, method: 'DELETE' })],
]
describe('one named row of another team', () => {
  it.each(NAMED)('%s: opens as without a team', async (_name, at) => {
    const go = async (k: number, team?: string) => {
      const { path, ...init } = at(k)
      return (await send(path, team, init)).status
    }
    const status = await go(2, ONE)
    expect([400, 403, 404, 500]).not.toContain(status)
    // Somebody else's row stays closed, with and without a team.
    expect([403, 404]).toContain(await go(3, ONE))
    expect([403, 404]).toContain(await go(3))
  })

  it('a change to several reports reaches the ones of another team', async () => {
    const res = await send('/v1/admin/reports/bulk', ONE, { method: 'POST', body: { ids: [id(102), id(103)], action: 'set_severity', value: 'low' } })
    expect(res.status, await res.clone().text()).toBe(200)
    const severity = (k: number) => (db.tables.reports as Array<{ id: string; severity: string }>).find((r) => r.id === id(100 + k))!.severity
    expect([severity(2), severity(3)]).toEqual(['low', 'high'])
  })
})

describe('an answer about one app, none named', () => {
  it('privacy status is of the chosen team, and there is none in an empty one', async () => {
    const checked = async (team?: string, init = {}) => (await data('/v1/admin/privacy-status', team, init)).last_audit_at
    expect(await checked(TWO)).toBe('checked-2')
    expect(await checked(ONE)).toBe('checked-1')
    expect(await checked()).toBe('checked-1')
    expect(await checked(ONE, { app: APP_2 })).toBe('checked-2')
    expect((await send('/v1/admin/privacy-status', EMPTY)).status).toBe(404)
  })

  it('the audit row of an evidence refresh goes to an app of the chosen team', async () => {
    const refresh = (team?: string) => send('/v1/admin/compliance/evidence/refresh', team, { method: 'POST' })
    expect((await refresh(TWO)).status).toBe(200)
    expect(logAudit.mock.calls.map((a) => a[1])).toEqual([APP_2])
    expect((await refresh(EMPTY)).status).toBe(403)
    expect(logAudit).toHaveBeenCalledTimes(1)
  })
})

describe('a question to an AI, no app named: the apps of the chosen team, and the first one pays', () => {
  const post = async (path: string, body: unknown, team?: string, init = {}) => (await (await send(path, team, { method: 'POST', body, ...init })).json()) as { ok: boolean; data?: { summary?: string; results?: unknown[] }; error?: { code: string } }

  it('a question about the data', async () => {
    const ask = (team?: string, init = {}) => post('/v1/admin/query', { question: 'how many bugs?' }, team, init)
    await ask(TWO)
    await ask(ONE)
    await ask()
    await ask(ONE, { app: APP_2 })
    expect(asked).toEqual([[APP_2], [APP_1], [APP_1, APP_2], [APP_2]])
    asked.length = 0
    expect((await ask(EMPTY)).data).toEqual({ results: [], summary: 'This workspace has no app yet, so there is no data to ask about.' })
    expect(asked).toEqual([])
  })

  it('a search for similar reports', async () => {
    const find = (team?: string, more = {}) => post('/v1/admin/reports/similarity', { query: 'login fails', ...more }, team)
    await find(TWO)
    await find(ONE)
    await find(ONE, { projectId: APP_2 })
    expect(asked).toEqual([APP_2, APP_1, APP_2])
    asked.length = 0
    expect((await find(EMPTY)).data).toEqual({ results: [] })
    expect((await find(ONE, { projectId: APP_X })).error?.code).toBe('FORBIDDEN')
    expect(asked).toEqual([])
  })

  it('a search over several apps runs under the strictest AI privacy setting, and says what to do when it may not run', async () => {
    const { EmbeddingKeyError } = await import('../../supabase/functions/_shared/embeddings.ts')
    const { clearOpenRouterPrivacyCache } = await import('../../supabase/functions/_shared/byok.ts')
    clearOpenRouterPrivacyCache()
    db.tables.project_settings = [{ project_id: APP_2, openrouter_privacy: 'zero_retention' }]
    const find = async (more = {}) => (await post('/v1/admin/reports/similarity', { query: 'login fails', ...more })).error
    await find()
    await find({ projectId: APP_1 })
    expect(asked).toEqual([APP_2, APP_1])
    refuse = new EmbeddingKeyError('own_key_needed', 'x')
    expect(await find()).toEqual({ code: 'OWN_AI_KEY_NEEDED', message: 'This search needs a working OpenAI or OpenRouter key of your own, because AI privacy of an app in it is set to "Keep nothing". Search one app, or add a key or change AI privacy in Settings → AI keys.' })
    refuse = new Error('Embedding API error: 503')
    expect((await find())?.code).toBe('SIMILARITY_FAILED')
    clearOpenRouterPrivacyCache()
  })

  describe.each([
    ['/v1/admin/query', 'question', 'question', { p_user_id: PERSON, p_max_per_hour: 60 }],
    ['/v1/admin/reports/similarity', 'query', 'search text', { p_user_id: PERSON, p_scope: 'reports-similarity', p_max_per_window: 120, p_window: '1 hour' }],
  ])('%s', (path, field, words, claim) => {
    const claims: unknown[] = []
    let limit: string | null = null
    beforeEach(() => {
      claims.length = 0
      limit = null
      const rpc = db.rpc.bind(db)
      db.rpc = ((fn: string, args: Record<string, unknown>) => {
        if (!/rate_limit_claim$/.test(fn)) return rpc(fn, args)
        claims.push(args)
        return Promise.resolve({ data: null, error: limit ? { message: limit } : null })
      }) as never
    })
    const ask = async (text: unknown) => {
      const res = await send(path, ONE, { method: 'POST', body: { [field]: text } })
      return { status: res.status, retry: res.headers.get('retry-after'), error: ((await res.json()) as { error?: { code: string; message: string } }).error }
    }

    it('20,000 characters are taken, more is refused before anything is read or counted', async () => {
      const reads = vi.spyOn(db, 'from')
      expect(await ask('q'.repeat(20_001))).toEqual({ status: 400, retry: null, error: { code: 'QUESTION_TOO_LONG', message: `Your ${words} is longer than 20,000 characters. Shorten it and try again.` } })
      expect([reads.mock.calls, claims, asked]).toEqual([[], [], []])
      expect((await ask('q'.repeat(20_000))).status).toBe(200)
      expect([claims, asked.length]).toEqual([[claim], 1])
    })

    it.each([
      ['used up', 'rate_limit_exceeded', 429, 'RATE_LIMITED', '3600'],
      ['cannot be read', 'no such function', 503, 'RATE_LIMIT_UNAVAILABLE', '30'],
    ])('no AI call when the hourly limit is %s', async (_n, message, status, code, retry) => {
      limit = message
      const got = await ask('login fails')
      expect([got.status, got.error?.code, got.retry, asked]).toEqual([status, code, retry, []])
    })
  })

  it.each([
    ['used up', 'rate_limit_exceeded', 429, 'RATE_LIMITED'],
    ['cannot be read', 'no such function', 503, 'RATE_LIMIT_UNAVAILABLE'],
  ])('own SQL does not run when the hourly limit is %s', async (_n, message, status, code) => {
    const ran = vi.fn()
    const rpc = db.rpc.bind(db)
    db.rpc = ((fn: string, args: Record<string, unknown>) => {
      if (/rate_limit_claim$/.test(fn)) return Promise.resolve({ data: null, error: message ? { message } : null })
      if (fn !== 'execute_readonly_query') return rpc(fn, args)
      ran()
      return Promise.resolve({ data: [], error: null })
    }) as never
    const run = () => send('/v1/admin/query/raw', ONE, { method: 'POST', body: { sql: 'SELECT id FROM reports WHERE project_id = $1 LIMIT 1' } })
    const res = await run()
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([status, code])
    expect(ran).not.toHaveBeenCalled()
    message = ''
    expect((await run()).status).toBe(200)
    expect(ran).toHaveBeenCalledTimes(1)
  })

  it('a question that is not text is refused', async () => {
    for (const question of [['a'], { a: 1 }, 7, '']) expect((await post('/v1/admin/query', { question })).error?.code).toBe('MISSING_QUESTION')
    expect(asked).toEqual([])
  })
})
