/**
 * FILE: ci-upkeep-routes.test.ts
 * PURPOSE: The routes of what upkeep finds in the CI by itself (ADR 0162), through the real sign-in check, the real
 *          app access check and the real handlers on an in-memory database: who gets in, what the page is told, what
 *          an answer does, and a rule that switches itself off and is switched on again. All names are made up.
 */
import { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { CI_RULE_ID } from '../../supabase/functions/_shared/ci-upkeep-answers.ts'
import type { CiFindRule } from '../../supabase/functions/_shared/ci-upkeep-rules.ts'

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

// GitHub, and the work that goes on behind an answer: a test waits for it with done().
const github = vi.hoisted(() => ({ tasks: [] as Promise<unknown>[], token: async (): Promise<string | null> => null }))
vi.mock('../../supabase/functions/_shared/background.ts', async (real) => ({ ...(await real<object>()), runInBackground: (task: Promise<unknown>) => { github.tasks.push(task) } }))
vi.mock('../../supabase/functions/_shared/ci-upkeep-look-deps.ts', () => ({ ciLookDeps: { resolveToken: () => github.token(), requiredChecks: async () => null } }))
const done = () => Promise.all(github.tasks.splice(0))

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ORG, OTHER_ORG, APP, SISTER, OTHER_APP, OWNER, MEMBER, VIEWER, STRANGER, AGENT] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id) as [string, string, string, string, string, string, string, string, string, string]
const key = (n: number) => n.toString(16).padStart(64, '0')

let app: Hono
let db: FakeDb
let hash: (raw: string) => Promise<string>

const find = (over: Row = {}) => ({ rule: 'often_red', repo: 'example/shop', workflow: 'Checks', job: 'Nightly', machineHoursWeek: 1, earlierHoursWeek: 0, waitingHoursWeek: 0.2, red: 14, finished: 14, scheduled: true, runs: [{ id: 7001, attempt: 1 }, { id: 7000, attempt: 2 }], ...over })
const finding = (n: number, rule: string, over: Row = {}) => ({ id: id(200 + n), project_id: APP, gate_run_id: id(100), rule_id: CI_RULE_ID[rule as CiFindRule], finding_key: key(n), suggested_fix: { find: find({ rule, ...over }) } })
const answers = (said: string, n: number, over: Row = {}) => Array.from({ length: n }, (_, i) => ({ id: `${said}-${i}`, project_id: SISTER, rule: 'often_red@1', finding_key: key(1000 + i + (said === 'useful' ? 500 : 0)), answer: said, answered_at: '2026-12-01T00:00:00Z', ...over }))

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;({ hashApiKey: hash } = await import('../../supabase/functions/_shared/api-key-mint.ts'))
  const { registerCiUpkeepRoutes } = await import('../../supabase/functions/api/routes/ci-upkeep.ts')
  app = new Hono()
  registerCiUpkeepRoutes(app as never)
}, 120_000)
afterEach(() => void vi.useRealTimers())
afterAll(() => vi.unstubAllGlobals())

beforeEach(async () => {
  agent.id = AGENT
  github.tasks.length = 0
  github.token = async () => null
  const keyRow = async (name: string, project: string, scopes: string[], n: number) => ({
    id: id(300 + n), key_hash: await hash(`mushi_test_${name}`), key_prefix: name, label: name, project_id: project, is_org_scoped: false, allowed_project_ids: null,
    is_active: true, scopes, owner_user_id: OWNER, last_seen_origin: null, browser_seen_at: null, expires_at: null, projects: { name: 'App' },
  })
  db = makeFakeDb(
    {
      organizations: [{ id: ORG, owner_id: OWNER, plan_id: 'pro' }, { id: OTHER_ORG, owner_id: STRANGER, plan_id: 'pro' }],
      organization_members: [[OWNER, 'owner'], [MEMBER, 'member'], [VIEWER, 'viewer'], [AGENT, 'member']].map(([user_id, role]) => ({ organization_id: ORG, user_id, role })).concat({ organization_id: OTHER_ORG, user_id: STRANGER, role: 'owner' }),
      projects: [{ id: APP, name: 'Shop', slug: 'shop', owner_id: OWNER, organization_id: ORG }, { id: SISTER, name: 'Blog', slug: 'blog', owner_id: OWNER, organization_id: ORG }, { id: OTHER_APP, name: 'Elsewhere', slug: 'elsewhere', owner_id: STRANGER, organization_id: OTHER_ORG }],
      project_repos: [{ project_id: APP, repo_url: 'https://github.com/example/shop', default_branch: 'main', github_app_installation_id: null }],
      ci_jobs: [], ci_commit_trees: [],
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
const look = (who = OWNER, project = APP) => call(who, 'POST', '/look', {}, project)
async function apps(who: string, org = ORG) {
  const res = await app.request(`/v1/admin/orgs/${org}/ci-upkeep`, { headers: who.startsWith('key:') ? { 'X-Mushi-Api-Key': `mushi_test_${who.slice(4)}` } : { Authorization: `Bearer jwt---${who}` } })
  return { status: res.status, apps: ((await res.json()) as { data?: { apps: Row[] } }).data?.apps ?? [] }
}
const at = (time: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(time) })
const said = (answer: string, n = 1, who = OWNER) => call(who, 'POST', '/answers', { findingId: id(200 + n), answer })

describe('who gets in', () => {
  const routes: Array<[string, string, unknown]> = [
    ['GET', '', undefined],
    ['PUT', '/settings', { enabled: false }],
    ['POST', '/look', {}],
    ['POST', '/answers', { findingId: id(201), answer: 'useful' }],
    ['POST', '/rules/often_red/on', {}],
  ]
  it.each(routes)('%s %s', async (method, tail, body) => {
    at('2027-02-15T09:00:00Z')
    db.table('ci_upkeep_answers').push(...answers('not_useful', 20))
    const all = () => JSON.stringify([db.table('project_settings'), db.table('ci_upkeep_answers'), db.table('gate_runs')])
    const before = all()
    // No key at all: an app's SDK key stands in public web pages.
    for (const k of ['key:sdk', 'key:agent', 'key:otherApp']) expect((await call(k, method, tail, body)).status, k).toBe(401)
    expect(await call(STRANGER, method, tail, body)).toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect((await call(VIEWER, method, tail, body)).status).toBe(method === 'GET' ? 200 : 404)
    expect(await call(AGENT, method, tail, body)).toMatchObject(method === 'GET' ? { status: 200 } : { status: 403, code: 'PERSON_ONLY' })
    expect(all()).toBe(before)
    expect(github.tasks).toEqual([])
    expect((await call(MEMBER, method, tail, body)).status).toBe(tail === '/look' ? 202 : 200)
    await done()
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
    // No edge function call lives past 400 s.
    at('2027-02-15T09:06:00Z')
    expect(await see()).toMatchObject({ failedAt: null, running: { startedAt: '2027-02-15T09:00:00Z' }, finds: [{}, {}] })
    at('2027-02-15T09:08:00Z')
    expect(await see()).toMatchObject({ failedAt: '2027-02-15T09:00:00Z', failedWhy: 'never_ended', running: null, finds: [{}, {}] })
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

describe('Check now', () => {
  beforeEach(() => void at('2027-02-15T09:00:00Z'))
  const runs = () => db.table('gate_runs').filter((r) => r.gate === 'ci_upkeep')

  it('answers at once, and the page sees it run and then the result', async () => {
    let answer = (_: null) => {}
    db.table('ci_jobs').push({ id: 'j1', project_id: APP, repo: 'example/shop', run_id: 1, run_attempt: 1, event: 'push', from_fork: false, head_branch: 'main', head_sha: null, gh_created_at: '2027-02-14T09:00:00Z', job_name: 'Build', workflow_name: 'Checks', conclusion: 'success', infra: false, runner_labels: [] })
    github.token = () => new Promise<null>((r) => { answer = r })
    expect(await look()).toMatchObject({ status: 202, data: { running: { startedAt: '2027-02-15T09:00:00.000Z' } } })
    // The older list stays on the page while it runs.
    expect(await see()).toMatchObject({ running: { startedAt: '2027-02-15T09:00:00.000Z' }, look: { jobs: 900 }, finds: [{}, {}] })
    expect((await apps(OWNER)).apps.find((a) => a.projectId === APP)).toMatchObject({ running: { startedAt: '2027-02-15T09:00:00.000Z' } })
    answer(null)
    await done()
    expect(await see()).toMatchObject({ running: null, failedAt: null, look: { jobs: 1 }, finds: [] })
    expect(runs().at(-1)).toMatchObject({ status: 'pass', triggered_by: 'person' })
    expect(db.table('audit_logs')).toMatchObject([{ action: 'inventory.gates_run', resource_type: 'ci_upkeep', actor_id: OWNER }])
  })
  it('works with the daily look off, and leaves it off', async () => {
    db.table('project_settings')[0]!.ci_upkeep_enabled = false
    expect((await look()).status).toBe(202)
    await done()
    expect(await see()).toMatchObject({ enabled: false, queue: null, look: { jobs: 0 } })
  })
  it('does not start a second one while one runs, also not one of the daily look', async () => {
    db.table('gate_runs').push({ id: id(450), project_id: APP, gate: 'ci_upkeep', status: 'running', triggered_by: 'cron', started_at: '2027-02-15T08:59:00Z', completed_at: null, summary: {} })
    expect(await look()).toMatchObject({ status: 409, code: 'TASK_ALREADY_RUNNING' })
    expect(github.tasks).toEqual([])
    // One that never ended does not block for an hour.
    at('2027-02-15T09:06:30Z')
    expect((await look()).status).toBe(202)
  })
  it('two presses at the same moment make one look', async () => {
    const got = await Promise.all([look(), look(MEMBER)])
    expect(got.map((r) => r.status).sort()).toEqual([202, 409])
    expect(github.tasks).toHaveLength(1)
    expect(runs().filter((r) => r.status === 'running' || r.started_at === '2027-02-15T09:00:00.000Z')).toHaveLength(1)
  })
  it('waits two minutes after a look, and says when', async () => {
    await look()
    await done()
    runs().at(-1)!.completed_at = '2027-02-15T09:00:50Z'
    at('2027-02-15T09:01:00Z')
    expect(await see()).toMatchObject({ restUntil: '2027-02-15T09:02:50.000Z' })
    const res = await app.request(`/v1/admin/projects/${APP}/ci-upkeep/look`, { method: 'POST', headers: { Authorization: `Bearer jwt---${OWNER}` } })
    expect([res.status, res.headers.get('Retry-After')]).toEqual([429, '110'])
    expect(await res.json()).toMatchObject({ error: { code: 'RATE_LIMITED', message: expect.stringContaining('again in 2 minutes') } })
    at('2027-02-15T09:03:00Z')
    expect((await look()).status).toBe(202)
  })
  it('without a repository it says what to connect, and stores no look that found nothing', async () => {
    const before = runs().length
    expect(await look(OWNER, SISTER)).toMatchObject({ status: 409, code: 'GITHUB_NOT_CONNECTED' })
    expect(runs()).toHaveLength(before)
    expect((await call(OWNER, 'GET', '', undefined, SISTER)).data).toMatchObject({ connected: false, look: null })
  })
  it('one that failed says whose fault it was, and not the words of the error', async () => {
    db.table('ci_jobs').push({ id: 'j1', project_id: APP, repo: 'example/shop', run_id: 1, event: 'push', from_fork: false, head_branch: 'main', head_sha: null, gh_created_at: '2027-02-14T09:00:00Z', job_name: 'Build', runner_labels: [] })
    github.token = async () => { throw new Error('installation token mint failed: 503') }
    await look()
    await done()
    const seen = await see()
    expect(seen).toMatchObject({ running: null, failedAt: '2027-02-15T09:00:00.000Z', failedWhy: 'github', finds: [{}, {}] })
    expect((await apps(OWNER)).apps.find((a) => a.projectId === APP)).toMatchObject({ failed: { why: 'github' }, finds: 2 })
    expect(JSON.stringify(seen)).not.toContain('503')
  })
  it('an app that waits for its daily look knows how many are ahead', async () => {
    db.table('project_settings').push({ project_id: SISTER, ci_upkeep_enabled: true })
    db.table('gate_runs').splice(0, 2, { id: id(451), project_id: APP, gate: 'ci_upkeep', status: 'pass', started_at: '2027-02-13T08:00:00Z', completed_at: '2027-02-13T08:01:00Z', summary: { days: 14, jobs: 3 } })
    expect((await see()).queue).toEqual({ ahead: 1 })
    expect((await call(OWNER, 'GET', '', undefined, SISTER)).data.queue).toEqual({ ahead: 0 })
  })
})

describe('all apps', () => {
  beforeEach(() => void at('2027-02-15T09:00:00Z'))
  it('one line for each app of the team, with the numbers of its own page', async () => {
    const got = await apps(OWNER)
    expect(got.apps).toMatchObject([
      { projectId: SISTER, name: 'Blog', enabled: false, connected: false, look: null, finds: 0, machineHoursWeek: 0 },
      { projectId: APP, name: 'Shop', enabled: true, connected: true, mayChange: true, running: null, failed: null, look: { jobs: 900 }, finds: 2, machineHoursWeek: 6 },
    ])
  })
  it('a job that two rules found has its hours once, and a rule that is off counts nowhere', async () => {
    db.table('gate_findings').push(finding(3, 'repeated_on_main', { job: 'Build', machineHoursWeek: 4 }))
    expect((await apps(OWNER)).apps[1]).toMatchObject({ finds: 3, machineHoursWeek: 6 })
    db.table('ci_upkeep_answers').push(...answers('not_useful', 20))
    expect((await apps(OWNER)).apps[1]).toMatchObject({ finds: 2, machineHoursWeek: 5 })
  })
  it('who sees what: a viewer and an agent account may only read, and nobody reads another team', async () => {
    for (const who of [VIEWER, AGENT]) expect((await apps(who)).apps.map((a) => a.mayChange), who).toEqual([false, false])
    expect((await apps(MEMBER)).apps.map((a) => a.mayChange)).toEqual([true, true])
    expect(await apps(STRANGER)).toMatchObject({ status: 403, apps: [] })
    expect(await apps(OWNER, OTHER_ORG)).toMatchObject({ status: 403, apps: [] })
    expect((await apps(STRANGER, OTHER_ORG)).apps.map((a) => a.name)).toEqual(['Elsewhere'])
    for (const k of ['key:sdk', 'key:agent']) expect((await apps(k)).status, k).toBe(401)
  })
  it('leaves out what is not of this team, and is not for a guest who was given one app', async () => {
    const GUEST = id(11)
    db.table('project_members').push({ project_id: SISTER, user_id: GUEST, role: 'member' }, { project_id: OTHER_APP, user_id: OWNER, role: 'member' })
    expect((await apps(OWNER)).apps.map((a) => a.name)).toEqual(['Blog', 'Shop'])
    expect(await apps(GUEST)).toMatchObject({ status: 403, apps: [] })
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
    expect(db.table('ci_upkeep_answers')).toMatchObject([{ project_id: APP, rule: 'time_limit@2', finding_key: key(2), answer: 'not_useful', answered_by: OWNER }])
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
