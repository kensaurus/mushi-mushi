/**
 * FILE: ci-upkeep-routes.test.ts
 * PURPOSE: The routes of what upkeep finds in the CI by itself (ADR 0162), through the real sign-in check, the real
 *          app access check and the real handlers on an in-memory database: who gets in, what the page is told, what
 *          an answer does, and a rule that switches itself off and is switched on again. All names are made up.
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db, getUserClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f, ensureSentry: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
const agent = vi.hoisted(() => ({ id: '' }))
vi.mock('../../supabase/functions/_shared/fix-decisions.ts', async (real) => ({ ...(await real<object>()), isAgentAccount: (u: string) => u === agent.id }))

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ORG, OTHER_ORG, APP, SISTER, OTHER_APP, OWNER, MEMBER, VIEWER, STRANGER, AGENT] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id) as [string, string, string, string, string, string, string, string, string, string]
const key = (n: number) => n.toString(16).padStart(64, '0')

let app: Hono
let db: FakeDb
let hash: (raw: string) => Promise<string>

const find = (over: Row = {}) => ({ rule: 'often_red', repo: 'example/shop', workflow: 'Checks', job: 'Nightly', machineHoursWeek: 1, earlierHoursWeek: 0, waitingHoursWeek: 0.2, red: 14, finished: 14, scheduled: true, runs: [{ id: 7001, attempt: 1 }, { id: 7000, attempt: 2 }], ...over })
const finding = (n: number, rule: string, over: Row = {}) => ({ id: id(200 + n), project_id: APP, gate_run_id: id(100), rule_id: `${rule}@1`, finding_key: key(n), suggested_fix: { find: find({ rule, ...over }) } })
const answers = (said: string, n: number, over: Row = {}) => Array.from({ length: n }, (_, i) => ({ id: `${said}-${i}`, project_id: SISTER, rule: 'often_red@1', finding_key: key(1000 + i + (said === 'useful' ? 500 : 0)), answer: said, answered_at: '2026-12-01T00:00:00Z', ...over }))

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;({ hashApiKey: hash } = await import('../../supabase/functions/_shared/api-key-mint.ts'))
  const { registerCiUpkeepRoutes } = await import('../../supabase/functions/api/routes/ci-upkeep.ts')
  app = new Hono()
  registerCiUpkeepRoutes(app as never)
}, 120_000)
afterAll(() => vi.unstubAllGlobals())

beforeEach(async () => {
  agent.id = AGENT
  const keyRow = async (name: string, project: string, scopes: string[], n: number) => ({
    id: id(300 + n), key_hash: await hash(`mushi_test_${name}`), key_prefix: name, label: name, project_id: project, is_org_scoped: false, allowed_project_ids: null,
    is_active: true, scopes, owner_user_id: OWNER, last_seen_origin: null, browser_seen_at: null, expires_at: null, projects: { name: 'App' },
  })
  db = makeFakeDb(
    {
      organizations: [{ id: ORG, owner_id: OWNER, plan_id: 'pro' }, { id: OTHER_ORG, owner_id: STRANGER, plan_id: 'pro' }],
      organization_members: [[OWNER, 'owner'], [MEMBER, 'member'], [VIEWER, 'viewer'], [AGENT, 'member']].map(([user_id, role]) => ({ organization_id: ORG, user_id, role })).concat({ organization_id: OTHER_ORG, user_id: STRANGER, role: 'owner' }),
      projects: [{ id: APP, owner_id: OWNER, organization_id: ORG }, { id: SISTER, owner_id: OWNER, organization_id: ORG }, { id: OTHER_APP, owner_id: STRANGER, organization_id: OTHER_ORG }],
      project_members: [],
      project_api_keys: await Promise.all([keyRow('sdk', APP, ['report:write'], 1), keyRow('agent', APP, ['mcp:read', 'mcp:write', 'worker:run'], 2), keyRow('otherApp', OTHER_APP, ['mcp:write'], 3)]),
      project_settings: [{ project_id: APP, ci_upkeep_enabled: true, upkeep_enabled: false }],
      gate_runs: [
        { id: id(99), project_id: APP, gate: 'upkeep', status: 'pass', started_at: '2027-02-15T00:00:00Z', completed_at: null, summary: {} },
        { id: id(100), project_id: APP, gate: 'ci_upkeep', status: 'pass', started_at: '2027-02-14T08:00:00Z', completed_at: '2027-02-14T08:00:05Z', summary: { days: 14, jobs: 900, repos: [], reposLeftOut: 0, unjudged: [] } },
      ],
      gate_findings: [finding(1, 'often_red'), finding(2, 'time_limit', { job: 'Build', machineHoursWeek: 5, atLimit: 4, limitMinutes: 20, limitSeen: 'github', scheduled: undefined, drawn: [{ is: 'green', seconds: 900 }, { is: 'limit', seconds: 1200 }] })],
      ci_upkeep_answers: [], audit_logs: [],
    },
    { autoId: true, uniques: { ci_upkeep_answers: ['project_id', 'rule', 'finding_key'], project_settings: ['project_id'] } },
  )
  ;(db as unknown as { auth: unknown }).auth = { getClaims: async (token: string) => ({ data: { claims: { sub: token.slice(6), role: 'authenticated', aal: 'aal2', session_id: id(90), amr: [] } }, error: null }) }
  state.db = db
})

async function call(who: string, method: string, tail = '', body?: unknown, project = APP) {
  const auth: Record<string, string> = who.startsWith('key:') ? { 'X-Mushi-Api-Key': `mushi_test_${who.slice(4)}` } : { Authorization: `Bearer jwt---${who}` }
  const res = await app.request(`/v1/admin/projects/${project}/ci-upkeep${tail}`, { method, headers: { 'Content-Type': 'application/json', ...auth }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = (await res.json()) as { data?: Record<string, any>; error?: { code: string } }
  return { status: res.status, data: json.data ?? {}, code: json.error?.code ?? '' }
}
const see = async () => (await call(OWNER, 'GET')).data
const said = (answer: string, n = 1, who = OWNER) => call(who, 'POST', '/answers', { findingId: id(200 + n), answer })

describe('who gets in', () => {
  const routes: Array<[string, string, unknown]> = [
    ['GET', '', undefined],
    ['PUT', '/settings', { enabled: false }],
    ['POST', '/answers', { findingId: id(201), answer: 'useful' }],
    ['POST', '/rules/often_red/on', {}],
  ]
  it.each(routes)('%s %s', async (method, tail, body) => {
    db.table('ci_upkeep_answers').push(...answers('not_useful', 20))
    const all = () => JSON.stringify([db.table('project_settings'), db.table('ci_upkeep_answers')])
    const before = all()
    // No key at all: an app's SDK key stands in public web pages.
    for (const k of ['key:sdk', 'key:agent', 'key:otherApp']) expect((await call(k, method, tail, body)).status, k).toBe(401)
    expect(await call(STRANGER, method, tail, body)).toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect((await call(VIEWER, method, tail, body)).status).toBe(method === 'GET' ? 200 : 404)
    expect(await call(AGENT, method, tail, body)).toMatchObject(method === 'GET' ? { status: 200 } : { status: 403, code: 'PERSON_ONLY' })
    expect(all()).toBe(before)
    expect((await call(MEMBER, method, tail, body)).status).toBe(200)
    if (method !== 'GET') expect(all()).not.toBe(before)
  })
})

describe('what the page is told', () => {
  it('the newest look of this gate, the find worth most first, in words', async () => {
    const seen = await see()
    expect(seen).toMatchObject({ enabled: true, look: { at: '2027-02-14T08:00:05Z', days: 14, jobs: 900 }, failedAt: null })
    expect(seen.finds.map((f: Row) => [f.job, f.answer])).toEqual([['Build', null], ['Nightly', null]])
    expect(seen.finds[1]).toMatchObject({ findingId: id(201), title: '“Nightly” was red in every scheduled run', facts: [expect.stringContaining('14')], advice: expect.any(String), machineHoursWeek: 1, waitingHoursWeek: 0.2 })
    // What the drawing needs, and nothing drawn for a find from before it.
    expect(seen.finds[0]).toMatchObject({ drawn: [{ is: 'green', seconds: 900 }, { is: 'limit', seconds: 1200 }], limitMinutes: 20 })
    expect(seen.finds[1].drawn).toEqual([])
    expect(seen.finds[1]).toMatchObject({ runs: [{ id: 7001, attempt: 1, url: 'https://github.com/example/shop/actions/runs/7001/attempts/1' }, { id: 7000, attempt: 2, url: 'https://github.com/example/shop/actions/runs/7000/attempts/2' }], fixPrompt: expect.stringContaining('https://github.com/example/shop/actions/runs/7000/attempts/2') })
  })
  it('the order is the number that a line shows: machine hours', async () => {
    const row = db.table('gate_findings').find((r) => (r.suggested_fix as { find: Row }).find.job === 'Nightly')!
    Object.assign((row.suggested_fix as { find: Row }).find, { machineHoursWeek: 0.1, earlierHoursWeek: 500 })
    expect((await see()).finds.map((f: Row) => f.job)).toEqual(['Build', 'Nightly'])
  })
  it('an app without settings or a look', async () => {
    Object.assign(db.table('project_settings')[0]!, { project_id: SISTER })
    db.table('gate_runs').splice(0)
    expect(await see()).toMatchObject({ enabled: false, look: null, failedAt: null, finds: [] })
  })
  it('a look that never ended is one that failed, and one that just started is not', async () => {
    const started = (at: string) => db.table('gate_runs').push({ id: id(450), project_id: APP, gate: 'ci_upkeep', status: 'running', started_at: at, completed_at: null, summary: null })
    started('2027-02-15T09:00:00Z')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-15T09:30:00Z') })
    try {
      expect((await see()).failedAt).toBeNull()
      vi.setSystemTime(new Date('2027-02-15T10:01:00Z'))
      expect(await see()).toMatchObject({ failedAt: '2027-02-15T09:00:00Z', finds: [{}, {}] })
    } finally {
      vi.useRealTimers()
    }
  })
  it('a newer look that failed leaves the older list, and says so', async () => {
    db.table('gate_runs').push(...Array.from({ length: 40 }, (_, i) => ({ id: id(400 + i), project_id: APP, gate: 'ci_upkeep', status: 'error', started_at: `2027-02-15T09:${String(i).padStart(2, '0')}:00Z`, completed_at: null, summary: { error: 'GitHub answered 502' } })))
    const seen = await see()
    expect(seen.finds).toHaveLength(2)
    expect(seen.failedAt).toBe('2027-02-15T09:39:00Z')
    // The reason is for the logs: it can hold words of a database.
    expect(JSON.stringify(seen)).not.toContain('502')
  })
})

describe('the switch', () => {
  it('goes on for an app without a settings row, and leaves the other upkeep alone', async () => {
    db.table('project_settings').splice(0)
    expect((await call(OWNER, 'PUT', '/settings', { enabled: true })).data).toEqual({ enabled: true })
    expect(db.table('project_settings')).toMatchObject([{ project_id: APP, ci_upkeep_enabled: true }])
    expect(db.table('project_settings')[0]).not.toHaveProperty('upkeep_enabled')
  })
  it('takes nothing else', async () => {
    for (const body of [{}, { enabled: 'yes' }, { enabled: true, upkeep_enabled: true }]) expect((await call(OWNER, 'PUT', '/settings', body)).status).toBe(400)
  })
})

describe('answers', () => {
  it('the last one about a find counts, and what is not useful goes to the end', async () => {
    expect((await said('useful', 2)).data).toMatchObject({ answer: 'useful', rule: { rule: 'time_limit', answers: 1, notUseful: 0, off: false } })
    expect((await said('not_useful', 2)).data.rule).toMatchObject({ answers: 1, notUseful: 1 })
    expect(db.table('ci_upkeep_answers')).toMatchObject([{ project_id: APP, rule: 'time_limit@1', finding_key: key(2), answer: 'not_useful', answered_by: OWNER }])
    expect((await see()).finds.map((f: Row) => [f.job, f.answer])).toEqual([['Nightly', null], ['Build', 'not_useful']])
  })
  it('only about a find of this app and of these rules', async () => {
    db.table('gate_findings').push({ ...finding(3, 'often_red'), project_id: OTHER_APP }, { ...finding(4, 'often_red'), rule_id: 'knip:exports' }, { ...finding(5, 'often_red'), finding_key: null })
    for (const n of [3, 4, 5, 6]) expect((await said('useful', n)).status, String(n)).toBe(404)
    expect((await said('rule_on')).status).toBe(400)
    expect(db.table('ci_upkeep_answers')).toEqual([])
  })
  it('a rule that is not useful switches itself off for the organization, until a person switches it on', async () => {
    db.table('ci_upkeep_answers').push(...answers('useful', 17), ...answers('not_useful', 2))
    expect((await see()).finds).toHaveLength(2)
    expect((await said('not_useful')).data.rule).toEqual({ rule: 'often_red', answers: 20, notUseful: 3, off: true })
    const seen = await see()
    expect(seen.finds.map((f: Row) => f.job)).toEqual(['Build'])
    expect(seen.rules.find((r: Row) => r.off)).toEqual({ rule: 'often_red', answers: 20, notUseful: 3, off: true })

    expect((await call(OWNER, 'POST', '/rules/often_red/on')).data.rule).toEqual({ rule: 'often_red', answers: 0, notUseful: 0, off: false })
    expect((await see()).finds).toHaveLength(2)
  })
  it('answers of another organization do not count', async () => {
    db.table('ci_upkeep_answers').push(...answers('not_useful', 30, { project_id: OTHER_APP }))
    expect((await see()).rules.find((r: Row) => r.rule === 'often_red')).toMatchObject({ answers: 0, off: false })
  })
  it('switching on a rule that is on throws no answers away', async () => {
    await said('not_useful')
    expect((await call(OWNER, 'POST', '/rules/often_red/on')).data.rule).toMatchObject({ answers: 1, notUseful: 1 })
    expect((await call(OWNER, 'POST', '/rules/got_slower/on')).status).toBe(404)
  })
})
