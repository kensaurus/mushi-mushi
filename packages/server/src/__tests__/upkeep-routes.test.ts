/**
 * FILE: upkeep-routes.test.ts
 * PURPOSE: The upkeep routes (ADR 0161) through the real key check, the real app access check and the real
 *          handlers, on an in-memory database with GitHub answered by hand.
 *            - who gets in: every route with an SDK key, a key of another app, a viewer, a member, a person in the
 *              console, and with upkeep off;
 *            - one job at a time, held by the key that asked; a second key that knows the hold gets nowhere, and
 *              the first holder of a job that changed hands neither;
 *            - "accepted" only from the server's own reading of the commit; without GitHub "machine_only"; a bad
 *              answer from GitHub decides nothing;
 *            - what a person said to leave alone, and what was tried, stays out of the jobs;
 *            - a worker lane: who gets a job, that only the worker's running claim opens it, and what a job
 *              becomes when its claim ends (work-upkeep.ts);
 *            - what an installed CLI reads from the answers.
 */
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { parseJob } from '../../../cli/src/upkeep/job.ts'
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

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [ORG, OTHER_ORG, APP, OTHER_APP, OWNER, MEMBER, VIEWER, STRANGER] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [string, string, string, string, string, string, string, string]
const START = 'a'.repeat(40)
const COMMIT = 'c'.repeat(40)
const NOW = new Date('2026-12-28T10:00:00Z')

/** Name → scopes, app (null: a key of the account) and owner. */
const KEYS = {
  sdk: { scopes: ['report:write'], app: APP, owner: OWNER },
  reader: { scopes: ['mcp:read'], app: APP, owner: OWNER },
  agent: { scopes: ['mcp:read', 'mcp:write'], app: APP, owner: OWNER },
  second: { scopes: ['mcp:write'], app: APP, owner: OWNER },
  worker: { scopes: ['worker:run'], app: APP, owner: OWNER },
  worker2: { scopes: ['worker:run'], app: APP, owner: OWNER },
  otherApp: { scopes: ['mcp:write', 'worker:run'], app: OTHER_APP, owner: STRANGER },
  member: { scopes: ['mcp:write'], app: null, owner: MEMBER },
  viewer: { scopes: ['mcp:write'], app: null, owner: VIEWER },
} as const
type Who = keyof typeof KEYS | 'console' | 'consoleViewer'
const keyOf = (who: string) => `mushi_test_${who}`

let app: Hono
let db: FakeDb
/** What GitHub answers: path after /repos/me/app → [status, body]. */
let github: Record<string, [number, unknown]>
let hash: (raw: string) => Promise<string>

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;({ hashApiKey: hash } = await import('../../supabase/functions/_shared/api-key-mint.ts'))
  const { registerUpkeepRoutes } = await import('../../supabase/functions/api/routes/upkeep.ts')
  app = new Hono()
  registerUpkeepRoutes(app as never)
  const { defaultWorkRouteDeps, registerWorkRoutes } = await import('../../supabase/functions/api/routes/work.ts')
  registerWorkRoutes(app as never, { ...defaultWorkRouteDeps, claimRateLimit: async () => ({ allowed: true }), safety: async () => ({ allowed: true }) as never })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url).replace('https://api.github.com/repos/me/app', '')
    const [status, body] = github[path] ?? [404, { message: 'Not Found' }]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }))
  vi.useFakeTimers({ toFake: ['Date'] })
}, 120_000)
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The person in the console: their authenticators, and when they last verified (null: not in this session). One check is claimed once. */
const person: { factors: unknown[] | null; checkedAt: number | null; claims: Row[]; onClaim: () => void } = { factors: [], checkedAt: null, claims: [], onClaim: () => {} }
const verify = () => { person.checkedAt = Math.floor(Date.now() / 1000) + person.claims.length }
function claimProof(a: Row): Row {
  if (person.claims.some((c) => c.p_amr_at === a.p_amr_at)) return { ok: false, code: 'proof_used' }
  person.claims.push(a)
  person.onClaim()
  return { ok: true, proof_id: id(700 + person.claims.length) }
}

beforeEach(async () => {
  vi.setSystemTime(NOW)
  Object.assign(person, { factors: [{ id: 'f1', type: 'totp', created_at: '2026-12-01T00:00:00Z', counts: true }], checkedAt: null, claims: [], onClaim: () => {} })
  github = {}
  const keys = await Promise.all(
    Object.entries(KEYS).map(async ([name, k], i) => ({
      id: id(100 + i), key_hash: await hash(keyOf(name)), key_prefix: name, label: `${name} key`, project_id: k.app, is_org_scoped: k.app === null, allowed_project_ids: null,
      is_active: true, scopes: [...k.scopes], owner_user_id: k.owner, last_seen_origin: null, browser_seen_at: null, expires_at: null, projects: { name: 'App' },
    })),
  )
  db = makeFakeDb(
    {
      organizations: [{ id: ORG, owner_id: OWNER, plan_id: 'pro' }, { id: OTHER_ORG, owner_id: STRANGER, plan_id: 'pro' }],
      organization_members: [
        { organization_id: ORG, user_id: OWNER, role: 'owner' }, { organization_id: ORG, user_id: MEMBER, role: 'member' },
        { organization_id: ORG, user_id: VIEWER, role: 'viewer' }, { organization_id: OTHER_ORG, user_id: STRANGER, role: 'owner' },
      ],
      projects: [{ id: APP, owner_id: OWNER, organization_id: ORG }, { id: OTHER_APP, owner_id: STRANGER, organization_id: OTHER_ORG }],
      project_members: [],
      project_api_keys: keys,
      project_settings: [{ project_id: APP, ...ON }, { project_id: OTHER_APP, ...ON }],
      project_repos: [],
      gate_runs: [], gate_findings: [], skill_runs: [], skill_run_rounds: [], fix_attempts: [], audit_logs: [], setting_marks: [],
    },
    {
      autoId: true,
      selectedOnly: true,
      maxRows: 1000,
      uniques: { skill_run_rounds: ['skill_run_id', 'job'], project_settings: ['project_id'] },
      partialUniques: {
        skill_run_rounds: { keys: ['skill_run_id'], where: (r) => r.state === 'held' || r.state === 'awaiting_proof' },
        skill_runs: { keys: ['project_id'], where: (r) => r.kind === 'upkeep' && r.status === 'collecting' },
      },
      defaults: {
        gate_runs: () => ({ started_at: new Date().toISOString() }),
        skill_runs: () => ({ created_at: new Date().toISOString(), sealed_at: null, end_as: null, end_by: null, current_report_id: null, claimed_until: null, head_sha: null, branch: null, stop_reason: null }),
        skill_run_rounds: () => ({ created_at: new Date().toISOString(), commit_sha: null, branch: null, reason: null, detail: null, server_check: null, machine_proof: null, finished_at: null }),
      },
      rpc: (fn, a) => (fn === 'take_over_upkeep_job' ? takeOver(a) : fn === 'seal_upkeep_run' ? seal(a) : fn === 'person_factors' ? person.factors : fn === 'claim_person_proof' ? claimProof(a) : null),
    },
  )
  ;(db as unknown as { auth: unknown }).auth = { getClaims: async (token: string) => ({ data: { claims: { sub: token.slice(6), role: 'authenticated', aal: 'aal2', session_id: id(90), amr: person.checkedAt === null ? [] : [{ method: 'totp', timestamp: person.checkedAt }] } }, error: null }) }
  state.db = db
})

const ON = { upkeep_enabled: true, upkeep_kinds: ['unused', 'copied'], upkeep_run_on: 'own_agent', upkeep_jobs_per_day: 3, upkeep_stop_percent: 80, upkeep_window: 'last_48h', release_mode: 'train', github_installation_token_ref: null }

/** The two functions of the migration, as far as these tests need them; Postgres proves them in upkeep-runs-migration.runtime.test.ts. */
function takeOver(a: Row): Row[] {
  const j = db.table('skill_run_rounds').find((r) => r.skill_run_id === a.p_run && (r.state === 'held' || r.state === 'awaiting_proof') && Date.parse(String(r.held_until)) <= Date.now())
  if (!j) return []
  for (const c of db.table('work_claims')) if (c.skill_run_round_id === j.id && c.status === 'active') Object.assign(c, { status: 'expired', outcome: 'lease_expired' })
  const again = Number(j.holds) < 2
  Object.assign(j, { holds: 2, hold_id: crypto.randomUUID() }, again
    ? { state: 'held', held_by: a.p_held_by, held_by_key: a.p_key, held_until: new Date(Date.now() + Number(a.p_minutes) * 60_000).toISOString(), commit_sha: null, branch: null, server_check: null }
    : { state: 'given_back', reason: 'time_ran_out', held_until: null, finished_at: new Date().toISOString() })
  return [{ ...j }]
}
function seal(a: Row): string {
  const run = db.table('skill_runs').find((r) => r.id === a.p_run && r.sealed_at === null)
  if (!run) return 'not_open'
  if (db.table('skill_run_rounds').some((r) => r.skill_run_id === a.p_run && (r.state === 'held' || r.state === 'awaiting_proof'))) return 'job_open'
  Object.assign(run, { sealed_at: new Date().toISOString(), end_as: a.p_end_as, end_by: a.p_end_by, stop_reason: a.p_note, ...(a.p_end_as === 'drop' ? { status: 'stopped' } : a.p_end_as === 'by_hand' ? { status: 'done' } : {}) })
  return 'sealed'
}

interface Answer { status: number; data: Record<string, any>; error: { code: string; message: string } }
async function call(who: Who, method: string, tail: string, body?: unknown, project = APP): Promise<Answer> {
  const auth: Record<string, string> = who === 'console' ? { Authorization: `Bearer jwt---${OWNER}` } : who === 'consoleViewer' ? { Authorization: `Bearer jwt---${VIEWER}` } : { 'X-Mushi-Api-Key': keyOf(who) }
  const res = await app.request(`/v1/admin/projects/${project}/upkeep${tail}`, { method, headers: { 'Content-Type': 'application/json', ...auth }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } }
  return { status: res.status, data: json.data ?? {}, error: json.error ?? { code: '', message: '' } }
}

const unused = (name: string, size = 10, more: Row = {}) => ({ kind: 'unused', names: [name], files: [`src/${name}.ts`], size, line: 3, tool: 'knip', rule: 'exports', ...more })
const sendList = (items: Row[] = [unused('old')], more: Row = {}, who: Who = 'agent') => call(who, 'POST', '/items', { commit: START, items, ...more })
const next = (who: Who = 'agent') => call(who, 'POST', '/next', {})
const measured = (n: number) => ({ typecheck: true, tests: true, found: { unused: n, copied: 0, large_file: 0, backlog: 0 } })
const numbers = { lines: 4, movedLines: 0, testLines: 0, files: 1, removedAssertions: [] }
const green = (commit = COMMIT, start = START) => ({ commit, result: { outcome: 'ok', start, commit, numbers, before: measured(3), after: measured(2), usedBy: [] } })
const rounds = () => db.table('skill_run_rounds')

/** The app has GitHub, and the job's branch ends in a commit with these files. */
function withGithub(files: Row[] = [patch('src/old.ts')], more: { parent?: string; branch?: string } = {}): void {
  db.table('project_repos').push({ project_id: APP, repo_url: 'https://github.com/me/app', is_primary: true, github_app_installation_id: null })
  db.table('project_settings')[0]!.github_installation_token_ref = 'token'
  github[''] = [200, { default_branch: 'main' }]
  github['/git/ref/heads/main'] = [200, { object: { sha: START } }]
  github[`/commits/${COMMIT}`] = [200, { parents: [{ sha: more.parent ?? START }], files }]
}
const patch = (filename: string, removed = 3, more: Row = {}): Row => ({ filename, status: 'modified', additions: 0, deletions: removed, patch: `@@ -1,${removed + 1} +1,1 @@\n${Array.from({ length: removed }, (_, i) => `-const gone${i} = ${i}`).join('\n')}\n const stays = 1`, ...more })
const pushed = (branch: string, sha = COMMIT) => { github[`/git/ref/heads/${branch}`] = [200, { object: { sha } }] }

async function heldJob(who: Who = 'agent'): Promise<Record<string, any>> {
  const r = await next(who)
  expect(r.data.job, JSON.stringify(r)).toBeTruthy()
  return r.data.job
}

describe('who gets in', () => {
  /** Each route on an app with a list, and for the job routes a real job of `agent` that the call would change. */
  const routes: Array<{ name: string; method: string; tail: (job: Row) => string; body: (job: Row) => unknown; job?: 'held' | 'awaiting_proof' | 'given_back'; member: [number, string] }> = [
    { name: 'read', method: 'GET', tail: () => '', body: () => undefined, member: [200, ''] },
    { name: 'items', method: 'POST', tail: () => '/items', body: () => ({ commit: START, items: [] }), member: [201, ''] },
    { name: 'next', method: 'POST', tail: () => '/next', body: () => ({}), member: [201, ''] },
    { name: 'send', method: 'POST', tail: (j) => `/jobs/${j.id}/send`, body: (j) => ({ holdId: j.holdId, commit: COMMIT }), job: 'held', member: [403, 'OTHER_KEY'] },
    { name: 'prove', method: 'POST', tail: (j) => `/jobs/${j.id}/prove`, body: () => green(), job: 'awaiting_proof', member: [200, ''] },
    { name: 'give-back', method: 'POST', tail: (j) => `/jobs/${j.id}/give-back`, body: (j) => ({ holdId: j.holdId, reason: 'x' }), job: 'held', member: [403, 'OTHER_KEY'] },
    { name: 'settings', method: 'PUT', tail: () => '/settings', body: () => ({ jobsPerDay: 9 }), member: [401, 'MISSING_AUTH'] },
    { name: 'close', method: 'POST', tail: () => '/close', body: () => ({}), job: 'given_back', member: [401, 'MISSING_AUTH'] },
    { name: 'put-back', method: 'POST', tail: () => '/put-back', body: () => ({ findingId: db.table('gate_findings')[0]!.id }), member: [401, 'MISSING_AUTH'] },
  ]
  const personOnly = (name: string) => ['settings', 'close', 'put-back'].includes(name)
  const all = () => JSON.stringify([db.table('gate_runs'), db.table('gate_findings'), db.table('skill_runs'), rounds(), db.table('project_settings')])

  it.each(routes)('$name', async ({ name, method, tail, body, job: state, member }) => {
    await sendList()
    let job: Row = {}
    if (state) {
      job = await heldJob()
      if (state === 'awaiting_proof') await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
      if (state === 'given_back') await call('agent', 'POST', `/jobs/${job.id}/give-back`, { holdId: job.holdId, reason: 'x' })
      expect(rounds()[0]!.state).toBe(state)
    }
    const before = all()
    const answer = async (who: Who) => {
      const r = await call(who, method, tail(job), body(job))
      return [who, r.status, r.error.code]
    }
    // A key without the right scope is stopped before the app is looked at; all others by the app's own check.
    const keyOnly = (code: [number, string]): [number, string] => (personOnly(name) ? [401, 'MISSING_AUTH'] : code)
    expect(await answer('sdk')).toEqual(['sdk', ...keyOnly([403, 'INSUFFICIENT_SCOPE'])])
    expect(await answer('reader')).toEqual(['reader', ...keyOnly([403, 'INSUFFICIENT_SCOPE'])])
    expect(await answer('otherApp')).toEqual(['otherApp', ...keyOnly([404, 'NOT_FOUND'])])
    const looks: [number, string] = method === 'GET' ? [200, ''] : [404, 'NOT_FOUND']
    expect(await answer('viewer')).toEqual(['viewer', ...keyOnly(looks)])
    expect(await answer('consoleViewer')).toEqual(['consoleViewer', ...looks])
    expect(all()).toBe(before)

    // The same call from a member's key gets past all of that.
    expect(await answer('member')).toEqual(['member', ...member])
    if (name === 'prove') expect(rounds()[0]!.state).toBe('machine_only')
  })

  it('a key gets nothing while upkeep is off, not even the reading; a person still sees the settings', async () => {
    db.table('project_settings')[0]!.upkeep_enabled = false
    for (const { method, tail, body } of routes.filter((r) => !personOnly(r.name))) {
      const r = await call('agent', method, tail({ id: id(50), holdId: id(51) }), body({ holdId: id(51) }))
      expect([r.status, r.error.code]).toEqual([409, 'UPKEEP_OFF'])
    }
    const seen = (await call('console', 'GET', '')).data
    expect(seen.settings.enabled).toBe(false)
    // Nothing is promised that a key would then be refused.
    expect(seen.next).toEqual({ ready: false, why: 'off', text: 'Clean-up is off for this app.' })
  })

  it('jobs go to keys only', async () => {
    await sendList()
    expect((await call('console', 'POST', '/next', {})).error.code).toBe('KEY_NEEDED')
    expect((await heldJob('worker')).number).toBe(1)
  })
})

describe('the list', () => {
  it('is stored as information, without a second row for the same item, and an empty one counts too', async () => {
    expect((await sendList([unused('old'), unused('old', 10, { line: 9 }), unused('b')], { missing: ['jscpd is not installed.'] })).data.stored).toBe(2)
    expect(db.table('gate_findings').map((f) => [f.severity, f.rule_id, f.message])).toEqual([['info', 'knip:exports', 'Nothing uses old in src/old.ts'], ['info', 'knip:exports', 'Nothing uses b in src/b.ts']])
    expect(db.table('gate_runs')[0]).toMatchObject({ gate: 'upkeep', status: 'pass', findings_count: 2, commit_sha: START })
    vi.setSystemTime(NOW.getTime() + 60_000)
    await sendList([])
    const seen = (await call('console', 'GET', '')).data
    expect(seen.list).toMatchObject({ total: 0, missing: [] })
    expect(seen.next).toMatchObject({ ready: false, why: 'nothing_left' })
  })

  it('names the command that really sends a list, before the first one and after an empty one', async () => {
    const text = async () => (await call('console', 'GET', '')).data.next.text
    expect(await text()).toContain('mushi code-health find --send')
    await sendList([])
    expect(await text()).toContain('mushi code-health find --send')
  })

  it('half a list is never the newest one', async () => {
    await sendList()
    vi.setSystemTime(NOW.getTime() + 60_000)
    db.options.failWrite = (t, op) => (t === 'gate_findings' && op === 'insert' ? 'out of room' : null)
    expect((await sendList([unused('b')])).status).toBe(500)
    db.options.failWrite = undefined
    expect((await call('agent', 'GET', '')).data.list.items.map((i: Row) => i.names)).toEqual([['old']])
  })

  it('reads and remembers more rows than one page holds', async () => {
    const many = Array.from({ length: 1010 }, (_, i) => unused(`n${i}`, 1))
    await sendList(many)
    for (const f of db.table('gate_findings')) Object.assign(f, { allowlisted: true, allowlist_reason: 'keep' })
    vi.setSystemTime(NOW.getTime() + 60_000)
    await sendList(many)
    expect((await next()).data).toMatchObject({ job: null, why: 'nothing_left', kept: { left_alone: 1010 } })
  })

  it('what a person left alone stays left alone in the next list, wherever its line went', async () => {
    await sendList([unused('old'), unused('b', 5)])
    db.table('gate_findings').find((f) => f.file_path === 'src/old.ts')!.allowlisted = true
    vi.setSystemTime(NOW.getTime() + 60_000)
    await sendList([unused('old', 10, { line: 77 }), unused('b', 5)])
    expect((await heldJob()).job.item.names).toEqual(['b'])
  })

  it('a file that an open fix changes makes no job, however many fixes are open', async () => {
    await sendList([unused('old')])
    const fix = (n: number, files: string[]) => ({ id: id(1000 + n), project_id: APP, pr_state: 'open', merged_at: null, files_changed: files })
    db.table('fix_attempts').push(...Array.from({ length: 1000 }, (_, i) => fix(i, ['src/other.ts'])), fix(1000, ['src/old.ts']))
    expect((await next()).data).toMatchObject({ job: null, why: 'nothing_left', kept: { open_elsewhere: 1 } })
  })

  it('a list that was only given to be seen makes no job', async () => {
    await sendList([unused('old')], { listedOnly: true })
    expect((await call('agent', 'GET', '')).data.list).toMatchObject({ total: 1, listedOnly: true })
    expect((await next()).data).toMatchObject({ job: null, why: 'no_list' })
  })

  it('refuses a body with more in it than places and names', async () => {
    expect((await call('agent', 'POST', '/items', { commit: START, items: [unused('a\u0000b')] })).status).toBe(400)
    for (const empty of ['', '  ']) expect((await call('agent', 'POST', '/items', { commit: START, items: [unused(empty)] })).status).toBe(400)
    expect((await call('agent', 'POST', '/items', { commit: 'main', items: [] })).status).toBe(400)
    await sendList([{ ...unused('old'), code: 'const secret = 1' }])
    expect(JSON.stringify(db.table('gate_findings'))).not.toContain('secret')
  })

  it('takes thirty lists an hour from an app, and a counter that does not answer lets none in', async () => {
    let says = 'rate_limit_exceeded: scope=upkeep_list count=30 cap=30 window=01:00:00'
    db.options.rpcError = (fn) => (fn === 'scoped_rate_limit_claim' ? { code: 'P0001', message: says } : null)
    expect([(await sendList()).status, (await sendList()).error.code]).toEqual([429, 'RATE_LIMITED'])
    says = 'function public.scoped_rate_limit_claim does not exist'
    expect((await sendList()).status).toBe(500)
    expect(db.table('gate_runs')).toEqual([])
    // The names of the function's arguments in the database.
    expect(db.rpcCalls.find((r) => r.fn === 'scoped_rate_limit_claim')!.args).toEqual({ p_user_id: APP, p_scope: 'upkeep_list', p_max_per_window: 30, p_window: '1 hour' })
  })

  it('clears old lists away but not what was left alone', async () => {
    await sendList([unused('gone')])
    db.table('gate_findings')[0]!.allowlisted = true
    for (let i = 1; i <= 7; i++) {
      vi.setSystemTime(NOW.getTime() + i * 60_000)
      await sendList([unused('old')])
    }
    expect(db.table('gate_findings').map((f) => f.file_path).sort()).toEqual(['src/gone.ts', ...Array(5).fill('src/old.ts')])
  })
})

describe('the next job', () => {
  it('gives the largest item in words of the server, once', async () => {
    await sendList([unused('small', 2), unused('big', 40)])
    const job = await heldJob()
    expect(job).toMatchObject({ number: 1, heldUntil: '2026-12-28T10:45:00.000Z', job: { start: START, item: { names: ['big'] } } })
    expect(job.job.id).toMatch(/^[0-9a-f]{8}-1$/)
    expect(job.branch).toBe(`mushi/upkeep-job/${job.job.id}`)
    expect(job.task).toContain('nothing uses `big` in `src/big.ts`')
    expect(db.table('skill_runs')[0]).toMatchObject({ kind: 'upkeep', status: 'collecting', auto_merge: false, base_sha: START, project_id: APP })
    expect((await next('second')).data).toMatchObject({ job: null, why: 'job_open', text: expect.stringContaining('2026-12-28 10:45 UTC') })
  })

  it('two who ask at the same moment get one job between them', async () => {
    await sendList(['a', 'b', 'c'].map((n) => unused(n)))
    const both = await Promise.all([next('agent'), next('second')])
    expect(both.map((r) => r.status).every((n) => n < 300), JSON.stringify(both)).toBe(true)
    expect(both.filter((r) => r.data.job)).toHaveLength(1)
    expect([db.table('skill_runs').length, rounds().length]).toEqual([1, 1])
  })

  it('never shows the hold to a reader', async () => {
    await sendList()
    const job = await heldJob()
    expect(JSON.stringify((await call('agent', 'GET', '')).data)).not.toContain(job.holdId)
  })

  it('leaves kinds that are off or never given out, items for a person and files of an open fix alone', async () => {
    db.table('project_settings')[0]!.upkeep_kinds = ['unused']
    db.table('fix_attempts').push({ project_id: APP, pr_state: 'open', merged_at: null, files_changed: ['src/busy.ts'] })
    await sendList([unused('busy'), unused('pay', 10, { forPerson: { name: 'chargeCard', word: 'charge' } }), { kind: 'backlog', names: ['BL-1'], files: ['docs/BACKLOG.md'], size: 1 }, { kind: 'copied', names: [], files: ['src/a.ts', 'src/b.ts'], size: 12, hash: 'h1' }])
    expect((await next()).data).toMatchObject({ job: null, why: 'nothing_left', kept: { kind_off: 1, kind_not_offered: 1, open_elsewhere: 1, for_a_person: 1 } })
  })

  it('says for each entry why it makes no job, also while the run waits for something else', async () => {
    db.table('fix_attempts').push({ project_id: APP, pr_state: 'open', merged_at: null, files_changed: ['src/busy.ts'] })
    await sendList([unused('busy'), unused('pay', 10, { forPerson: { name: 'chargeCard', word: 'charge' } }), { kind: 'backlog', names: ['BL-1'], files: ['docs/BACKLOG.md'], size: 1 }, unused('free'), unused('taken', 20)])
    await heldJob()
    const seen = (await call('console', 'GET', '')).data
    expect(seen.next.why).toBe('job_open')
    const whys = seen.list.items.map((i: { names: string[]; why: string | null }) => [i.names[0], i.why])
    // The ones a job can take come first: only 500 are sent.
    expect(whys[0]).toEqual(['free', null])
    expect(Object.fromEntries(whys)).toEqual({ busy: 'open_elsewhere', pay: 'for_a_person', 'BL-1': 'kind_not_offered', free: null, taken: 'tried_lately' })
  })

  it('starts from the newest commit on GitHub, and gives out nothing while GitHub cannot be read', async () => {
    withGithub()
    github['/git/ref/heads/main'] = [200, { object: { sha: 'd'.repeat(40) } }]
    await sendList()
    github[''] = [502, {}]
    expect((await next()).data).toMatchObject({ job: null, why: 'repository_unreadable' })
    expect(db.table('skill_runs')).toEqual([])
    github[''] = [200, { default_branch: 'main' }]
    expect((await heldJob()).job.start).toBe('d'.repeat(40))
  })

  it('a worker app, too many jobs a day, and three failures in a row each say what to do', async () => {
    db.table('project_settings')[0]!.upkeep_run_on = 'lane'
    expect((await next()).data.why).toBe('worker_lane')
    Object.assign(db.table('project_settings')[0]!, { upkeep_run_on: 'own_agent', upkeep_jobs_per_day: 2 })
    await sendList(['a', 'b', 'c', 'd', 'e'].map((n) => unused(n)))
    const fail = async (reason: string) => {
      const j = await heldJob()
      expect((await call('agent', 'POST', `/jobs/${j.id}/give-back`, { holdId: j.holdId, reason })).status).toBe(200)
    }
    // Gone before anybody worked: neither a job of the day nor a failure.
    await fail('already_gone')
    await fail('no_idea')
    await fail('no_idea')
    expect((await next()).data).toMatchObject({ why: 'daily_limit', text: expect.stringContaining('2026-12-29 10:00 UTC') })
    db.table('project_settings')[0]!.upkeep_jobs_per_day = 5
    await fail('no_idea')
    expect((await next()).data.why).toBe('failed_three_times')
    expect((await call('console', 'POST', '/close', {})).data).toMatchObject({ closed: true, changes: 0 })
    await fail('no_idea')
  })
})

describe('a job, from hold to proof', () => {
  it('the server reads the commit, a machine proves it, and the next job builds on it', async () => {
    withGithub()
    await sendList([unused('old'), unused('b', 5)])
    const job = await heldJob()
    pushed(job.branch)
    const sent = await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    expect(sent.data, JSON.stringify(sent)).toMatchObject({ state: 'awaiting_proof', checkedBy: 'server', provedBy: '2026-12-29T10:00:00.000Z' })
    expect((await next()).data).toMatchObject({ why: 'proof_owed', text: expect.stringContaining(`mushi upkeep prove 1 ${COMMIT.slice(0, 12)}`) })
    // Another machine with another key of the app: it knows the commit, not the hold.
    const proved = await call('worker', 'POST', `/jobs/${job.id}/prove`, green())
    expect(proved.data, JSON.stringify(proved)).toMatchObject({ state: 'accepted', checkedBy: 'server_and_machine' })
    expect(rounds()[0]).toMatchObject({ state: 'accepted', server_check: { lines: 3, changed: ['src/old.ts'] }, machine_proof: { before: measured(3), after: measured(2) }, held_until: null, proof_by_key: id(104) })
    expect(db.table('skill_runs')[0]).toMatchObject({ head_sha: COMMIT, branch: job.branch })
    // Who proved it stands beside the proof, by the name of the key; never the hold.
    const seen = await call('console', 'GET', '')
    expect(seen.data.run.jobs[0]).toMatchObject({ provenBy: { key: 'worker key', at: NOW.toISOString() } })
    expect(JSON.stringify(seen)).not.toContain(job.holdId)
    const second = await heldJob()
    expect(second.job).toMatchObject({ start: COMMIT, item: { names: ['b'] } })
    // A machine that has only the number finds the same job.
    const shown = (await call('worker', 'GET', '')).data.run.jobs[1]
    expect({ id: shown.name, start: shown.start, item: shown.item }).toEqual(second.job)
    // The answers got lost: the same calls again change nothing.
    expect((await call('worker', 'POST', `/jobs/${job.id}/prove`, green())).data.state).toBe('accepted')
    expect((await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })).data).toMatchObject({ state: 'accepted', commit: COMMIT })
    expect((await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: 'f'.repeat(40) })).error.code).toBe('HOLD_GONE')
    expect(rounds()).toHaveLength(2)
  })

  it('the next job builds on an accepted commit even when the run\'s own note of it is old', async () => {
    await sendList([unused('old'), unused('b', 5)])
    const job = await heldJob()
    await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    db.options.failWrite = (t) => (t === 'skill_runs' ? 'a bad moment' : null)
    expect((await call('agent', 'POST', `/jobs/${job.id}/prove`, green())).data.state).toBe('machine_only')
    db.options.failWrite = undefined
    expect(db.table('skill_runs')[0]!.head_sha).toBeNull()
    expect((await heldJob()).job.start).toBe(COMMIT)
    expect(db.table('skill_runs')[0]!.head_sha).toBe(COMMIT)
  })

  it('without GitHub it is checked on the machine only, and says so', async () => {
    await sendList()
    const job = await heldJob()
    expect((await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })).data).toMatchObject({ checkedBy: 'machine_only', text: expect.stringContaining('checked on your machine') })
    expect((await call('agent', 'POST', `/jobs/${job.id}/prove`, green())).data).toMatchObject({ state: 'machine_only', checkedBy: 'machine_only' })
    expect((await call('console', 'GET', '')).data.run.jobs[0]).toMatchObject({ state: 'machine_only', checkedBy: 'machine_only', serverCheck: null })
  })

  it.each([
    ['too many lines', [patch('src/old.ts', 150)], {}, 'too_many_lines'],
    ['another file is gone', [patch('src/other.ts', 3, { status: 'removed' })], {}, 'file_deleted'],
    ['a file about sign-in', [patch('src/auth/session.ts')], {}, 'never_touch'],
    ['not on top of the start', [patch('src/old.ts')], { parent: 'e'.repeat(40) }, 'wrong_parent'],
    ['a comment that hides it', [patch('src/old.ts', 1, { patch: '@@ -1,2 +1,2 @@\n-export const old = 1\n+/** @public */ export const old = 1\n const stays = 1' })], {}, 'check_silenced'],
    ['a file GitHub shows no text of', [patch('src/old.ts', 3, { patch: undefined })], {}, 'unseen'],
  ])('refuses a commit: %s', async (_name, files, more, code) => {
    withGithub(files, more)
    await sendList()
    const job = await heldJob()
    pushed(job.branch)
    const send = () => call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    const r = await send()
    // A result, not an error: it can name files, and only a result is marked as data for the agent.
    expect([r.status, r.data.state, r.data.reason]).toEqual([200, 'refused', code])
    expect(r.data.problems.length).toBeGreaterThan(0)
    expect(r.data.text).not.toContain('src/')
    // Its answer got lost: the same call again says the same and changes nothing.
    const before = JSON.stringify(rounds())
    expect((await send()).data).toEqual(r.data)
    expect(JSON.stringify(rounds())).toBe(before)
    expect(rounds()[0]).toMatchObject({ state: 'refused', reason: code, commit_sha: COMMIT, held_until: null })
    expect((await call('agent', 'POST', `/jobs/${job.id}/prove`, green())).error.code).toBe('HOLD_GONE')
  })

  it('assertions about the removed item may leave, others may not, as on the machine', async () => {
    const test = (lines: string[]) => ({ filename: 'src/old.test.ts', status: 'modified', additions: 0, deletions: lines.length, patch: `@@ -2,${lines.length} +2,0 @@\n${lines.map((l) => `-${l}`).join('\n')}` })
    const before = "import { old } from './old'\nimport { stays } from './stays'\ntest('old', () => { expect(old()).toBe(1) })\ntest('stays', () => { expect(stays()).toBe(1) })\n"
    for (const [lines, state] of [[["test('old', () => { expect(old()).toBe(1) })"], 'awaiting_proof'], [["test('stays', () => { expect(stays()).toBe(1) })"], 'refused']] as const) {
      db.table('skill_run_rounds').length = 0
      db.table('project_repos').length = 0
      withGithub([patch('src/old.ts'), test([...lines])])
      github[`/contents/src/old.test.ts?ref=${START}`] = [200, before]
      await sendList()
      const job = await heldJob()
      pushed(job.branch)
      await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
      expect(rounds()[0]!.state).toBe(state)
    }
  })

  it('a bad answer from GitHub or a commit that is not on the branch decides nothing', async () => {
    withGithub()
    await sendList()
    const job = await heldJob()
    const send = () => call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    expect((await send()).error.code).toBe('NOT_PUSHED')
    pushed(job.branch, 'e'.repeat(40))
    expect((await send()).error.code).toBe('NOT_PUSHED')
    pushed(job.branch)
    const good = github[`/commits/${COMMIT}`]!
    github[`/commits/${COMMIT}`] = [500, {}]
    expect([(await send()).status, rounds()[0]!.state]).toEqual([503, 'held'])
    github[`/commits/${COMMIT}`] = good
    expect((await send()).data.checkedBy).toBe('server')
  })

  it('a stored access that does not open is a fault, not "no GitHub"', async () => {
    await call('otherApp', 'POST', '/items', { commit: START, items: [unused('old')] }, OTHER_APP)
    const job = (await call('otherApp', 'POST', '/next', {}, OTHER_APP)).data.job
    // Connected while the job was held, and the secret behind it is gone.
    db.table('project_repos').push({ project_id: OTHER_APP, repo_url: 'https://github.com/me/app', is_primary: true, github_app_installation_id: null })
    db.table('project_settings')[1]!.github_installation_token_ref = `vault://${id(70)}`
    const r = await call('otherApp', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT }, OTHER_APP)
    expect([r.status, r.error.code, rounds()[0]!.state]).toEqual([503, 'GITHUB_UNREADABLE', 'held'])
    // It was not counted as a try either: the key gets the same job when it asks again.
    expect((await call('otherApp', 'POST', '/next', {}, OTHER_APP)).data).toMatchObject({ job: { id: job.id }, again: true })
  })
})

describe('whose job it is', () => {
  const sendAs = (who: Who, job: Record<string, any>, holdId = job.holdId, commit = COMMIT) => call(who, 'POST', `/jobs/${job.id}/send`, { holdId, commit })

  it('a second key of the app that knows the hold cannot send or give back', async () => {
    await sendList()
    const job = await heldJob()
    expect((await sendAs('second', job)).error.code).toBe('OTHER_KEY')
    expect((await call('second', 'POST', `/jobs/${job.id}/give-back`, { holdId: job.holdId, reason: 'mine_now' })).error.code).toBe('OTHER_KEY')
    expect(rounds()[0]!.state).toBe('held')
    // The key that held it was deleted: nobody is "the same nobody".
    rounds()[0]!.held_by_key = null
    expect((await sendAs('agent', job)).error.code).toBe('OTHER_KEY')
  })

  it('a key of another app cannot reach it under its own app either', async () => {
    await sendList()
    const job = await heldJob()
    for (const [tail, body] of [['send', { holdId: job.holdId, commit: COMMIT }], ['prove', green()], ['give-back', { holdId: job.holdId, reason: 'x' }]] as const) {
      expect((await call('otherApp', 'POST', `/jobs/${job.id}/${tail}`, body, OTHER_APP)).status).toBe(404)
    }
    expect(rounds()[0]!.state).toBe('held')
  })

  it('a job whose time ran out goes to the next one who asks, and the first holder is refused, also with the same key', async () => {
    await sendList()
    const first = await heldJob()
    vi.setSystemTime(NOW.getTime() + 46 * 60_000)
    const again = await heldJob()
    expect([again.id, again.number]).toEqual([first.id, 1])
    expect(again.holdId).not.toBe(first.holdId)
    expect(again.job.id).toBe(`${first.job.id}-2`)
    expect((await sendAs('agent', first)).error).toMatchObject({ code: 'HOLD_GONE', message: expect.stringContaining('Ask for the next job') })
    await sendAs('agent', again, again.holdId, 'f'.repeat(40))
    // A late proof is about the first holder's commit.
    expect((await call('agent', 'POST', `/jobs/${first.id}/prove`, green())).error.code).toBe('OTHER_COMMIT')
    expect((await call('agent', 'POST', `/jobs/${first.id}/prove`, { ...green('f'.repeat(40)), holdId: first.holdId })).error.code).toBe('HOLD_GONE')
    expect(rounds()[0]!.state).toBe('awaiting_proof')
  })

  it('a proof that comes after the job was taken over changes nothing for the new holder', async () => {
    await sendList()
    const first = await heldJob()
    await sendAs('agent', first)
    vi.setSystemTime(NOW.getTime() + 24 * 60 * 60_000 + 1)
    const now = await heldJob('second')
    expect(now.id).toBe(first.id)
    const before = JSON.stringify(rounds())
    for (const more of [{}, { holdId: first.holdId }]) {
      const r = await call('worker', 'POST', `/jobs/${first.id}/prove`, { ...green(), ...more })
      expect([r.status, r.error.code]).toEqual([409, 'HOLD_GONE'])
      expect(r.error.message).toMatch(/Nothing was changed\./)
    }
    expect(JSON.stringify(rounds())).toBe(before)
    expect((await sendAs('second', now, now.holdId, 'f'.repeat(40))).data.state).toBe('awaiting_proof')
  })

  it('the same key that asks again gets the job it has, not a second one, and nobody else gets it', async () => {
    await sendList([unused('old'), unused('b', 5)])
    const first = await heldJob()
    // The answer got lost ten minutes ago: the time that is left does not grow.
    vi.setSystemTime(NOW.getTime() + 10 * 60_000)
    const before = JSON.stringify(rounds())
    const r = await next()
    expect([r.status, r.data]).toEqual([200, { job: first, again: true }])
    expect((await next('second')).data).toMatchObject({ job: null, why: 'job_open' })
    expect(JSON.stringify(await next('second'))).not.toContain(first.holdId)
    expect(JSON.stringify(rounds())).toBe(before)
    // With the commit given it is done with, and what is owed is the proof.
    await sendAs('agent', first)
    expect((await next()).data).toMatchObject({ job: null, why: 'proof_owed' })
  })

  it('a late change still counts while nobody else has the job', async () => {
    await sendList()
    const job = await heldJob()
    vi.setSystemTime(NOW.getTime() + 60 * 60_000)
    expect((await sendAs('agent', job)).data.state).toBe('awaiting_proof')
  })

  it('after the second time it rests and the next item comes', async () => {
    await sendList([unused('old'), unused('b', 5)])
    await heldJob()
    vi.setSystemTime(NOW.getTime() + 46 * 60_000)
    await heldJob()
    vi.setSystemTime(NOW.getTime() + 92 * 60_000)
    const job = await heldJob()
    expect(job).toMatchObject({ number: 2, job: { item: { names: ['b'] } } })
    expect(rounds()[0]).toMatchObject({ state: 'given_back', reason: 'time_ran_out' })
  })

  it('what happens between reading and writing is seen: the job was taken over while GitHub answered', async () => {
    withGithub()
    await sendList()
    const job = await heldJob()
    pushed(job.branch)
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string) => {
      rounds()[0]!.hold_id = id(99)
      return real(url)
    })
    expect((await sendAs('agent', job)).error.code).toBe('HOLD_GONE')
    vi.stubGlobal('fetch', real)
    expect(rounds()[0]).toMatchObject({ state: 'held', commit_sha: null })
  })
})

describe('a proof', () => {
  const sent = async () => {
    await sendList()
    const job = await heldJob()
    await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    return job
  }

  it.each([
    ['no tests ran', (p: any) => (p.result.after.tests = null)],
    ['the tests were red before', (p: any) => (p.result.before.tests = false)],
    ['the type check is red', (p: any) => (p.result.after.typecheck = false)],
    ['the list grew', (p: any) => (p.result.after.found.copied = 1)],
    ['it started from another commit', (p: any) => (p.result.start = 'e'.repeat(40))],
  ])('is no yes when %s', async (_name, spoil) => {
    const job = await sent()
    const proof = green()
    spoil(proof)
    expect((await call('agent', 'POST', `/jobs/${job.id}/prove`, proof)).error.code).toBe('PROOF_INCOMPLETE')
    expect(rounds()[0]!.state).toBe('awaiting_proof')
  })

  it('that failed ends the job with its reason, as plain cut text', async () => {
    const job = await sent()
    const r = await call('second', 'POST', `/jobs/${job.id}/prove`, { commit: COMMIT, result: { outcome: 'refused', reason: 'tests_red_after', problems: ['The tests are red after the change.'], detail: `\u001b[31m${'x'.repeat(5000)}` } })
    expect(r.data).toEqual({ state: 'refused', reason: 'tests_red_after' })
    expect(rounds()[0]).toMatchObject({ state: 'refused', reason: 'tests_red_after', machine_proof: null })
    expect(String(rounds()[0]!.detail)).toHaveLength(1000)
    expect(String(rounds()[0]!.detail)).not.toContain('\u001b')
  })

  it('a project that was red before does not cost the item its turn', async () => {
    const job = await sent()
    await call('agent', 'POST', `/jobs/${job.id}/prove`, { commit: COMMIT, result: { outcome: 'given_back', reason: 'tests_red_before', problems: [] } })
    expect((await heldJob()).job.item.names).toEqual(['old'])
  })
})

describe('a worker does jobs by itself only when a person verified that it is them', () => {
  const save = (body: Row) => call('console', 'PUT', '/settings', body)
  const now = () => { const s = db.table('project_settings')[0]!; return [s.upkeep_enabled, s.upkeep_run_on, s.upkeep_jobs_per_day] }
  const stored = (on: boolean, who: 'own_agent' | 'lane', jobs = 3) => Object.assign(db.table('project_settings')[0]!, { upkeep_enabled: on, upkeep_run_on: who, upkeep_jobs_per_day: jobs })
  const refused = async (body: Row, code = 'PERSON_PROOF_REQUIRED') => {
    const before = now()
    const r = await save(body)
    expect([r.status, r.error.code], JSON.stringify(body)).toEqual([403, code])
    expect(now()).toEqual(before)
    return r.error as unknown as { reason: string; changes: Row[] }
  }
  it('choosing a worker asks, with upkeep on and off, and so does turning it on while a worker is chosen', async () => {
    for (const [on, body] of [[true, { runOn: 'lane', jobsPerDay: 3 }], [false, { runOn: 'lane', jobsPerDay: 3 }], [false, { enabled: true, runOn: 'lane', jobsPerDay: 3 }]] as const) {
      stored(on, 'own_agent')
      expect((await refused(body)).reason).toBe('not_fresh')
    }
    stored(false, 'lane')
    await refused({ enabled: true, jobsPerDay: 3 })
    // Both halves, one after the other, in both orders: the one that makes a worker start is always checked.
    stored(false, 'own_agent')
    expect((await save({ enabled: true })).status).toBe(200)
    await refused({ runOn: 'lane', jobsPerDay: 3 })
    stored(false, 'own_agent')
    verify()
    expect((await save({ runOn: 'lane', jobsPerDay: 3 })).status).toBe(200)
    await refused({ enabled: true, jobsPerDay: 3 })
    expect(person.claims).toHaveLength(1)
  })
  it('more jobs a day asks while a worker does them', async () => {
    stored(true, 'lane')
    await refused({ jobsPerDay: 4 })
    verify()
    expect((await save({ jobsPerDay: 4 })).status).toBe(200)
    expect(now()).toEqual([true, 'lane', 4])
    stored(true, 'own_agent')
    expect((await save({ jobsPerDay: 50 })).status).toBe(200)
  })
  it('off, fewer, back to the own agent, other kinds and the same again never ask', async () => {
    for (const body of [{ enabled: false }, { enabled: false, jobsPerDay: 50 }, { jobsPerDay: 2 }, { runOn: 'own_agent', jobsPerDay: 50 }, { kinds: ['unused'] }, { enabled: true, runOn: 'lane', jobsPerDay: 3, kinds: ['copied'] }]) {
      stored(true, 'lane')
      expect((await save(body)).status, JSON.stringify(body)).toBe(200)
    }
    expect(person.claims).toEqual([])
  })
  it('one check is for one change of one app, and is used once', async () => {
    verify()
    const saved = await save({ runOn: 'lane', jobsPerDay: 3 })
    expect(saved.data.settings).toMatchObject({ runOn: 'lane', jobsPerDay: 3 })
    expect(person.claims).toMatchObject([{ p_purpose: 'setting_loosen', p_items: [`upkeep_worker:${APP}:"on own_agent 3">"on lane 3"`] }])
    expect(db.table('setting_marks')).toMatchObject([{ scope: 'project', scope_id: APP, key: 'upkeep_worker', to_value: 'on lane 3', set_by: OWNER, proof_id: id(701) }])
    // The same check opens neither another number nor another app.
    expect((await refused({ jobsPerDay: 9 })).reason).toBe('proof_used')
    db.table('organization_members').push({ organization_id: OTHER_ORG, user_id: OWNER, role: 'owner' })
    expect((await call('console', 'PUT', '/settings', { runOn: 'lane', jobsPerDay: 3 }, OTHER_APP)).status).toBe(403)
    expect(db.table('project_settings')[1]!.upkeep_run_on).toBe('own_agent')
  })
  it('the check is for the number of jobs a day that the request names: when it changes meanwhile, it asks again', async () => {
    expect((await save({ runOn: 'lane' })).status).toBe(400)
    verify()
    person.onClaim = () => { db.table('project_settings')[0]!.upkeep_jobs_per_day = 40 }
    const r = await call('console', 'PUT', '/settings', { runOn: 'lane', jobsPerDay: 3 })
    expect([r.status, r.error.code]).toEqual([403, 'PERSON_PROOF_REQUIRED'])
    expect((r.error as unknown as { changes: Row[] }).changes).toEqual([{ key: 'upkeep_worker', from: 'on own_agent 40', to: 'on lane 3' }])
    expect(now()).toEqual([true, 'own_agent', 40])
    person.onClaim = () => {}
    verify()
    expect((await save({ runOn: 'lane', jobsPerDay: 3 })).status).toBe(200)
    expect(now()).toEqual([true, 'lane', 3])
  })
  it('two saves at the same moment never add up to a worker nobody checked', async () => {
    stored(false, 'own_agent')
    verify()
    const both = await Promise.all([save({ runOn: 'lane', jobsPerDay: 3 }), save({ enabled: true, jobsPerDay: 50 })])
    const [on, who, jobs] = now()
    expect(both.some((r) => r.status === 200)).toBe(true)
    expect(on && who === 'lane' && jobs === 50).toBe(false)
    expect(on && who === 'lane').toBe(false)
  })
  it("an agent's account is refused with a fresh check, and a key reaches nothing here", async () => {
    vi.stubEnv('MUSHI_AGENT_USER_IDS', OWNER)
    verify()
    await refused({ runOn: 'lane', jobsPerDay: 3 }, 'AGENT_ACCOUNT')
    stored(true, 'lane')
    await refused({ jobsPerDay: 9 }, 'AGENT_ACCOUNT')
    expect((await save({ enabled: false })).status).toBe(200)
    vi.unstubAllEnvs()
    stored(false, 'own_agent')
    for (const key of ['agent', 'worker'] as const) expect((await call(key, 'PUT', '/settings', { runOn: 'lane', jobsPerDay: 3 })).status).toBe(401)
    expect(person.claims).toEqual([])
  })
  it('without an authenticator it is saved and reads not verified; unreadable authenticators or settings save nothing', async () => {
    person.factors = null
    await refused({ runOn: 'lane', jobsPerDay: 3 })
    person.factors = []
    expect((await save({ runOn: 'lane', jobsPerDay: 3 })).status).toBe(200)
    expect(db.table('setting_marks')).toMatchObject([{ key: 'upkeep_worker', proof_id: null, by_agent: false }])
    stored(false, 'own_agent')
    db.options.failRead = (t: string) => (t === 'project_settings' ? 'timeout' : null)
    verify()
    expect((await save({ runOn: 'lane', jobsPerDay: 3 })).status).toBeGreaterThanOrEqual(500)
    db.options.failRead = undefined
    expect(now()).toEqual([false, 'own_agent', 3])
  })
  it('an app without a settings row gets one', async () => {
    db.tables.project_settings = []
    verify()
    expect((await save({ enabled: true, runOn: 'lane', jobsPerDay: 2 })).status).toBe(200)
    expect(now()).toEqual([true, 'lane', 2])
  })
})

describe('what a person left alone can be put back', () => {
  const putBack = (findingId: unknown) => call('console', 'POST', '/put-back', { findingId })
  const alone = () => db.table('gate_findings').filter((f) => f.allowlisted).map((f) => f.file_path)

  it('in every list of the app, so the next list does not leave it alone again', async () => {
    await sendList([unused('old'), unused('b')])
    for (const f of db.table('gate_findings')) Object.assign(f, { allowlisted: true, allowlist_reason: 'keep' })
    // The newer list takes both over.
    await sendList([unused('old'), unused('b')])
    db.table('gate_findings').push({ ...db.table('gate_findings')[0]!, id: id(77), project_id: OTHER_APP })
    const newest = (await call('console', 'GET', '')).data.list.items.find((i: Row) => (i.names as string[])[0] === 'old')
    expect(newest.leftAlone).toBe(true)
    expect(await putBack(newest.findingId)).toMatchObject({ status: 200, data: { leftAlone: false } })
    expect(new Set(alone())).toEqual(new Set(['src/b.ts', 'src/old.ts']))
    expect(db.table('gate_findings').filter((f) => f.allowlisted && f.file_path === 'src/old.ts').map((f) => f.project_id)).toEqual([OTHER_APP])
    await sendList([unused('old'), unused('b')])
    expect((await heldJob()).job.item.names).toEqual(['old'])
    // Said twice: the same answer, and written once.
    expect((await putBack(newest.findingId)).status).toBe(200)
    expect(db.table('audit_logs').filter((a) => a.action === 'gate_finding.put_back')).toHaveLength(1)
  })

  it('only an entry of an upkeep list of this app, and never by an agent', async () => {
    await sendList()
    const row = db.table('gate_findings')[0]!
    Object.assign(row, { allowlisted: true, allowlist_reason: 'keep' })
    for (const wrong of [id(78), 'x', undefined]) expect([400, 404]).toContain((await putBack(wrong)).status)
    db.table('gate_findings').push({ ...row, id: id(79), finding_key: null })
    expect((await putBack(id(79))).status).toBe(404)
    expect((await call('console', 'POST', '/put-back', { findingId: row.id }, OTHER_APP)).status).toBe(404)
    vi.stubEnv('MUSHI_AGENT_USER_IDS', OWNER)
    expect((await putBack(row.id)).error.code).toBe('PERSON_ONLY')
    vi.unstubAllEnvs()
    expect(alone()).toEqual(['src/old.ts', 'src/old.ts'])
  })
})

describe('what a person decides', () => {
  it('turning it off gives the open job back; the limits are kept', async () => {
    await sendList()
    const job = await heldJob()
    const r = await call('console', 'PUT', '/settings', { enabled: false, jobsPerDay: 9 })
    expect(r.data).toMatchObject({ givenBack: 1, settings: { enabled: false, jobsPerDay: 9, kinds: ['unused', 'copied'] } })
    expect(rounds()[0]).toMatchObject({ state: 'given_back', reason: 'turned_off' })
    expect((await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })).error.code).toBe('UPKEEP_OFF')
    expect((await call('console', 'PUT', '/settings', { jobsPerDay: 500 })).status).toBe(400)
    for (const kind of ['large_file', 'backlog']) expect((await call('console', 'PUT', '/settings', { kinds: ['unused', kind] })).status, kind).toBe(400)
    // Nothing reads these two columns, so nobody is shown them or may set them.
    for (const unread of [{ stopPercent: 50 }, { window: 'any_time' }]) expect((await call('console', 'PUT', '/settings', unread)).status).toBe(400)
    expect(Object.keys((await call('console', 'GET', '')).data.settings)).toEqual(['enabled', 'kinds', 'runOn', 'jobsPerDay', 'trains', 'ownerMerges'])
  })

  it('stops a job without its hold, and closes a run that then names its branch', async () => {
    await sendList([unused('old'), unused('b', 5)])
    const job = await heldJob()
    await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    await call('agent', 'POST', `/jobs/${job.id}/prove`, green())
    const second = await heldJob()
    expect((await call('console', 'POST', '/close', {})).error.code).toBe('JOB_OPEN')
    expect((await call('console', 'POST', `/jobs/${second.id}/give-back`, { reason: 'x' })).data.state).toBe('given_back')
    expect((await call('console', 'POST', '/close', {})).data).toEqual({ closed: true, how: 'pull_request', changes: 1, branch: job.branch, commit: COMMIT })
    expect((await next()).data).toMatchObject({ job: null, why: 'run_closed', text: 'This run is closed. Its 1 change goes out in one pull request. The next run starts when that is merged or closed.' })
    // skill-runs could not open it and wrote down why: nobody is told that it goes out.
    db.table('skill_runs')[0]!.stop_reason = 'This app has no GitHub connection.'
    const stuck = { why: 'no_pull_request', text: 'This run is closed, but its pull request is not open. The page Code clean-up says why.' }
    expect((await next()).data).toMatchObject({ job: null, ...stuck })
    expect((await call('console', 'GET', '')).data).toMatchObject({ next: stuck, run: { note: 'This app has no GitHub connection.' } })
  })

  describe('how a closed run ends', () => {
    const close = (how?: string, commit: string | null = COMMIT) => call('console', 'POST', '/close', { ...(how ? { how } : {}), ...(how === 'release' && commit ? { commit } : {}) })
    const theRun = () => db.table('skill_runs')[0]!
    const oneChange = async () => {
      await sendList([unused('old'), unused('b', 5)])
      const job = await heldJob()
      await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
      await call('agent', 'POST', `/jobs/${job.id}/prove`, green())
      return job
    }
    it('with a pull request, or with the next release for the person who says so; both can change until it is open', async () => {
      await oneChange()
      expect((await close()).data.how).toBe('pull_request')
      expect((await close('release')).data.how).toBe('release')
      expect(theRun()).toMatchObject({ status: 'collecting', end_as: 'release', end_by: OWNER })
      theRun().claimed_until = new Date(NOW.getTime() + 60_000).toISOString()
      expect((await close('drop')).error.code).toBe('BUSY')
      Object.assign(theRun(), { claimed_until: null, current_report_id: theRun().id })
      db.table('fix_attempts').push({ id: theRun().id, project_id: APP, pr_url: 'https://github.com/me/app/pull/4', pr_number: 4, pr_state: 'open', commit_sha: COMMIT })
      expect((await close('drop')).error.code).toBe('HAS_PULL_REQUEST')
      expect((await call('console', 'GET', '')).data.run).toMatchObject({ closed: true, closedAs: 'release', pullRequest: { url: 'https://github.com/me/app/pull/4', number: 4, state: 'open', isProvenCommit: true } })
      db.table('fix_attempts')[0]!.commit_sha = 'd'.repeat(40)
      expect((await call('console', 'GET', '')).data.run.pullRequest.isProvenCommit).toBe(false)
    })
    it('goes with the next release only for the commit the page showed', async () => {
      await oneChange()
      for (const commit of [null, 'd'.repeat(40)]) {
        const no = await close('release', commit)
        expect([no.status, no.error]).toEqual([409, { code: 'NEW_COMMIT', message: 'This has a new commit since you opened the page. Please look again.' }])
      }
      expect(theRun()).toMatchObject({ sealed_at: null, end_as: null })
      expect((await close('release')).data.how).toBe('release')
      expect(theRun()).toMatchObject({ end_as: 'release', head_sha: COMMIT })
    })
    it.each([['before the run is closed', false], ['while the run is closed', true]])('does not take a job along that is accepted meanwhile, its note written %s', async (_when, noteAfter) => {
      await oneChange()
      const LATE = 'd'.repeat(40)
      const job = await heldJob()
      await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: LATE })
      const late = rounds().at(-1)!
      // Closing the run takes a moment; both answers come from the real handlers.
      const rpc = db.rpc.bind(db)
      let proven: Promise<{ status: number }> | undefined
      vi.spyOn(db, 'rpc').mockImplementation((async (fn: string, a: Row) => {
        if (fn === 'seal_upkeep_run') {
          proven = call('agent', 'POST', `/jobs/${job.id}/prove`, green(LATE, String(late.start_sha)))
          if (noteAfter) for (let i = 0; i < 500 && late.state === 'awaiting_proof'; i++) await new Promise((r) => setTimeout(r, 0))
          else await proven
        }
        return rpc(fn, a)
      }) as never)
      const no = await close('release')
      expect((await proven)!.status).toBe(200)
      expect([no.status, no.error]).toEqual([409, { code: 'NEW_COMMIT', message: 'This has a new commit since you opened the page. Please look again.' }])
      // The run is closed, with its own pull request and nobody's word for the release.
      expect(theRun()).toMatchObject({ status: 'collecting', sealed_at: expect.any(String), end_as: 'pull_request' })
      expect((await close('release')).error.code).toBe('NEW_COMMIT')
      expect((await close('release', LATE)).data).toMatchObject({ how: 'release', changes: 2, commit: LATE })
      expect(theRun()).toMatchObject({ end_as: 'release', end_by: OWNER })
    })
    it.each([['by_hand', 'done', /by hand/], ['drop', 'stopped', /Dropped/]])('%s ends it at once, also while upkeep is off', async (how, status, why) => {
      await oneChange()
      await call('console', 'PUT', '/settings', { enabled: false })
      expect((await close('pull_request')).error.code).toBe('UPKEEP_OFF')
      expect((await close(how)).data).toMatchObject({ how, changes: 1, commit: COMMIT })
      expect(theRun()).toMatchObject({ status, end_as: how, stop_reason: expect.stringMatching(why) })
    })
    it("an AI agent's account closes, drops and opens the pull request, but never sends it on", async () => {
      await oneChange()
      vi.stubEnv('MUSHI_AGENT_USER_IDS', OWNER)
      const no = await close('release')
      expect([no.status, no.error]).toEqual([403, { code: 'PERSON_ONLY', message: "Only a person sends upkeep on. An AI agent's account can close this run, drop it or open its pull request." }])
      expect(theRun().sealed_at).toBeNull()
      expect((await close('pull_request')).data.how).toBe('pull_request')
      expect((await close('release')).status).toBe(403)
      expect((await close('drop')).data.how).toBe('drop')
      vi.unstubAllEnvs()
    })
    it('is not put into the queue where only the owner merges, and no other word is taken', async () => {
      await oneChange()
      db.table('project_settings')[0]!.owner_merges_only = true
      expect((await call('console', 'GET', '')).data.settings.ownerMerges).toBe(true)
      expect((await close('release')).error.code).toBe('OWNER_MERGES')
      expect((await close('merge')).status).toBe(400)
      expect(theRun().sealed_at).toBeNull()
    })
  })

  it('"nothing to do" is a good answer, not a failure, and the item rests', async () => {
    await sendList([unused('old')])
    const job = await heldJob()
    const giveBack = (reason: string) => call('agent', 'POST', `/jobs/${job.id}/give-back`, { holdId: job.holdId, reason, nothingToDo: true, detail: 'A script calls it.' })
    expect((await giveBack('used_by_name')).data.state).toBe('nothing_to_do')
    // Its answer got lost: the same call again says the same. Another reason comes too late.
    const before = JSON.stringify(rounds())
    expect((await giveBack('used_by_name')).data).toEqual({ state: 'nothing_to_do' })
    expect((await giveBack('already_gone')).error.code).toBe('HOLD_GONE')
    expect(JSON.stringify(rounds())).toBe(before)
    expect((await next()).data).toMatchObject({ why: 'nothing_left', kept: { tried_lately: 1 } })
    vi.setSystemTime(NOW.getTime() + 31 * 24 * 60 * 60_000)
    expect((await heldJob()).job.item.names).toEqual(['old'])
  })
})

describe('a worker lane', () => {
  const HOSTS = { worker: id(301), worker2: id(302) } as const
  const LANES = { worker: id(311), worker2: id(312) } as const
  type W = keyof typeof HOSTS
  const keyId = (who: string) => String(db.table('project_api_keys').find((k) => k.key_prefix === who)!.id)
  const claims = () => db.table('work_claims')

  /** Two machines, each with a Cursor lane for the app, which gives its upkeep to a worker. */
  async function workers(host: Row = {}, lane: Row = {}): Promise<void> {
    await sendList([unused('old', 30), unused('other', 10)])
    db.table('project_settings')[0]!.upkeep_run_on = 'lane'
    for (const w of ['worker', 'worker2'] as const) {
      db.table('work_hosts').push({ id: HOSTS[w], owner_user_id: OWNER, api_key_id: keyId(w), host_id: w, hostname: w, platform: 'linux', status: { sandbox: { state: 'bwrap' } }, takes: ['upkeep'], revoked_at: null, last_heartbeat_at: NOW.toISOString(), ...host })
      db.table('work_lanes').push({ id: LANES[w], host_id: HOSTS[w], project_id: APP, name: w, mode: 'fix', agent: 'cursor', model: 'm1', concurrency: 1, paused: false, stop_at: null, drain: false, prune_own: false, min_severity: null, ...lane })
    }
  }
  async function post(who: Who, path: string, body: unknown): Promise<Answer> {
    const auth: Record<string, string> = who === 'console' ? { Authorization: `Bearer jwt---${OWNER}` } : { 'X-Mushi-Api-Key': keyOf(who) }
    const res = await app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify(body) })
    const json = (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } }
    return { status: res.status, data: json.data ?? {}, error: json.error ?? { code: '', message: '' } }
  }
  const claim = (who: W = 'worker') => post(who, '/v1/worker/claim', { laneId: LANES[who] })
  async function claimed(who: W = 'worker'): Promise<Row & { id: string; upkeep: Record<string, any> }> {
    const r = await claim(who)
    expect(r.data.claim?.kind, JSON.stringify(r)).toBe('upkeep')
    return r.data.claim
  }
  const done = (c: { id: string }, outcome: string, failureKind: string | null = null, who: W = 'worker') => post(who, `/v1/worker/claims/${c.id}/done`, { outcome, failureKind, detail: 'why', ...(outcome === 'pushed' ? { headAfter: COMMIT } : {}) })
  const send = (c: { upkeep: Record<string, any> }, who: Who = 'worker') => call(who, 'POST', `/jobs/${c.upkeep.id}/send`, { holdId: c.upkeep.holdId, commit: COMMIT })

  it('gets the job a person\'s own agent would get, held by its claim, and one at a time', async () => {
    await workers()
    const c = await claimed()
    expect(c).toMatchObject({ kind: 'upkeep', agent: 'cursor', model: 'm1', upkeep: { number: 1, job: { start: START, item: { names: ['old'] } } } })
    expect(rounds()[0]).toMatchObject({ state: 'held', held_by: 'worker', held_by_key: null })
    expect(db.table('skill_runs')[0]!.run_on).toBe('lane')
    expect(claims()[0]).toMatchObject({ id: c.id, kind: 'upkeep', skill_run_round_id: c.upkeep.id, report_id: null, status: 'active' })
    expect((await claim('worker2')).data).toMatchObject({ claim: null, reason: expect.stringContaining('Nothing to work on') })
    expect((await next('agent')).data).toMatchObject({ job: null, why: 'worker_lane' })
    expect(rounds()).toHaveLength(1)
  })

  const WAITS: Array<[string, Row, Row, string | null]> = [
    ['a lane that can', {}, {}, null],
    ['no lane for fixes', {}, { mode: 'skill' }, 'No worker lane of this app takes fixes'],
    ['a lane that takes only its queue', {}, { min_severity: 'queue_only' }, 'No worker lane of this app takes fixes'],
    ['a machine that was taken away', { revoked_at: NOW.toISOString() }, {}, 'No worker lane of this app takes fixes'],
    ['Claude Code lanes', {}, { agent: 'claude' }, 'need a lane that runs Cursor'],
    ['an older worker', { takes: ['fix_together'] }, {}, 'the newest Mushi Mushi, Cursor signed in, and the sandbox'],
    ['a machine without the sandbox', { status: { sandbox: { state: 'off' } } }, {}, 'the newest Mushi Mushi, Cursor signed in, and the sandbox'],
    ['a paused lane', {}, { paused: true }, 'paused'],
    ['a lane that finishes its work and takes nothing new', {}, { drain: true }, 'paused, finishing or past its stop date'],
    ['a machine that is off', { last_heartbeat_at: '2026-01-01T00:00:00.000Z' }, {}, 'mushi work --daemon'],
  ]
  it.each(WAITS)('the console says what keeps the jobs waiting: %s', async (_name, host, lane, says) => {
    await workers(host, lane)
    const { next: seen } = (await call('console', 'GET', '')).data
    if (!says) return expect(seen).toMatchObject({ ready: true, item: { names: ['old'] } })
    expect(seen).toMatchObject({ ready: false, why: 'no_worker', text: expect.stringContaining(says) })
    // Every one of them has a way on for somebody without such a worker.
    expect(seen.text).toContain('your own agent')
  })

  const NO: Array<[string, Row, Row, Row]> = [
    ['an older worker', { takes: ['fix_together'] }, {}, {}],
    ['a lane set to Claude Code', {}, { agent: 'claude' }, {}],
    ['a lane whose machine does not say what it runs', {}, { agent: null }, {}],
    ['a machine without the sandbox', { status: { sandbox: { state: 'off' } }, unsandboxed_decision: 'allowed' }, {}, {}],
    ['a lane that takes only its queue', {}, { min_severity: 'queue_only' }, {}],
    ['a lane for skill runs', {}, { mode: 'skill' }, {}],
    ['a paused lane', {}, { paused: true }, {}],
    ['an app that uses your own agent', {}, {}, { upkeep_run_on: 'own_agent' }],
    ['an app with upkeep off', {}, {}, { upkeep_enabled: false }],
  ]
  it.each(NO)('%s gets none', async (_name, host, lane, settings) => {
    await workers(host, lane)
    Object.assign(db.table('project_settings')[0]!, settings)
    const r = await claim()
    expect([r.status, r.data.claim]).toEqual([200, null])
    expect(rounds()).toEqual([])
  })

  it('a machine that runs Cursor by default may take one', async () => {
    await workers({ status: { sandbox: { state: 'bwrap' }, agent: 'cursor' } }, { agent: null })
    await claimed()
  })

  it('an open report goes first', async () => {
    await workers()
    db.table('reports').push({ id: id(400), project_id: APP, severity: 'high', status: 'classified', source: 'user', summary: 'It breaks', created_at: NOW.toISOString() })
    db.table('work_queue').push({ lane_id: LANES.worker, report_id: id(400), position: 1, source: 'console', created_at: NOW.toISOString() })
    expect((await claim()).data.claim?.kind).toBe('fix')
  })

  it('the job answers to the worker with the running claim, and to nobody else', async () => {
    await workers()
    const c = await claimed()
    for (const who of ['worker2', 'agent', 'member'] as const) expect([who, (await send(c, who)).error.code]).toEqual([who, 'OTHER_KEY'])
    db.table('work_hosts')[0]!.revoked_at = NOW.toISOString()
    expect((await send(c)).error.code).toBe('OTHER_KEY')
    db.table('work_hosts')[0]!.revoked_at = null
    expect((await call('worker', 'POST', `/jobs/${c.upkeep.id}/send`, { holdId: id(77), commit: COMMIT })).error.code).toBe('HOLD_GONE')
    expect((await send(c)).data.state).toBe('awaiting_proof')
    expect((await call('worker', 'POST', `/jobs/${c.upkeep.id}/prove`, green())).data.state).toBe('machine_only')
    expect((await done(c, 'pushed')).status).toBe(200)
    expect(rounds()[0]!.state).toBe('machine_only')
    const second = await claimed('worker2')
    expect(second.upkeep).toMatchObject({ number: 2, job: { start: COMMIT, item: { names: ['other'] } } })
  })

  it('says every end of a job in the words of the worker', async () => {
    await workers()
    db.table('project_settings')[0]!.upkeep_jobs_per_day = 10
    // A machine with one key for all apps of the account.
    Object.assign(db.table('project_api_keys').find((k) => k.key_prefix === 'worker')!, { project_id: null, is_org_scoped: true })
    const a = await claimed()
    // packages/cli/src/worker/upkeep.ts sends these bodies.
    expect((await call('worker', 'POST', `/jobs/${a.upkeep.id}/give-back`, { holdId: a.upkeep.holdId, reason: 'agent_changed_nothing', detail: 'A script calls it.', nothingToDo: true })).data).toEqual({ state: 'nothing_to_do' })
    expect((await done(a, 'no_change')).status).toBe(200)
    const b = await claimed()
    expect(b.upkeep.job.item.names).toEqual(['other'])
    await send(b)
    const { holdId: _holdId, ...body } = green() as Record<string, unknown>
    expect((await call('worker', 'POST', `/jobs/${b.upkeep.id}/prove`, { ...body, result: { outcome: 'refused', reason: 'tests_red_after', problems: ['The tests are red after the change.'] } })).data).toMatchObject({ state: 'refused' })
    expect((await done(b, 'refused')).status).toBe(200)
    expect(rounds().map((r) => [r.state, r.reason])).toEqual([['nothing_to_do', 'agent_changed_nothing'], ['refused', 'tests_red_after']])
  })

  it('settings the project does not have yet are not the fault of the item', async () => {
    await workers()
    const c = await claimed()
    const said = { holdId: c.upkeep.holdId, detail: 'No test command.' }
    expect((await call('worker', 'POST', `/jobs/${c.upkeep.id}/give-back`, { ...said, reason: 'no_config' })).data).toEqual({ state: 'given_back' })
    await done(c, 'refused')
    // Offered again, where another reason lets it rest.
    const again = await claimed()
    expect(again.upkeep.job.item.names).toEqual(['old'])
    await call('worker', 'POST', `/jobs/${again.upkeep.id}/give-back`, { ...said, holdId: again.upkeep.holdId, reason: 'too_large' })
    await done(again, 'refused')
    expect((await claimed()).upkeep.job.item.names).toEqual(['other'])
  })

  it('an ended claim opens nothing', async () => {
    await workers()
    const c = await claimed()
    claims()[0]!.status = 'done'
    expect((await send(c)).error.code).toBe('OTHER_KEY')
  })

  it('a worker that went silent: a held job goes to the next one, a sent commit keeps its time for a proof', async () => {
    await workers()
    const c = await claimed()
    // The heartbeat can give a claim more time than its job has left, or less.
    claims()[0]!.lease_until = new Date(NOW.getTime() - 1).toISOString()
    const second = await claimed('worker2')
    expect(second.upkeep).toMatchObject({ id: c.upkeep.id, number: 1, branch: expect.stringMatching(/-1-2$/) })
    expect(claims().map((x) => [x.status, x.outcome ?? null])).toEqual([['expired', 'lease_expired'], ['active', null]])
    expect((await done(c, 'failed', 'infra')).error.code).toBe('CLAIM_ENDED')
    expect(rounds()[0]).toMatchObject({ state: 'held', holds: 2 })

    await send(second, 'worker2')
    claims()[1]!.lease_until = new Date(NOW.getTime() - 1).toISOString()
    expect(rounds()[0]).toMatchObject({ state: 'awaiting_proof', commit_sha: COMMIT })
    // The next worker makes only the proof. Two lanes never make the same one, and the third claim is the last.
    const proof = await claimed()
    expect(proof.upkeep).toMatchObject({ id: c.upkeep.id, holdId: second.upkeep.holdId, commit: COMMIT, branch: second.upkeep.branch })
    expect((await claim('worker2')).data.claim).toBeNull()
    expect((await done(proof, 'failed', 'infra')).status).toBe(200)
    expect(rounds()[0]!.state).toBe('awaiting_proof')
    expect((await claim('worker2')).data.claim).toBeNull()
    expect((await call('agent', 'POST', `/jobs/${c.upkeep.id}/prove`, green())).data.state).toBe('machine_only')
  })

  it.each([
    ['failed', 'infra', 'worker_stopped'],
    ['stopped', null, 'worker_stopped'],
    ['timeout', 'code', 'agent_timed_out'],
    ['no_change', null, 'worker_gave_up'],
    ['skipped', null, 'worker_failed'],
  ])('a claim that ends as %s with its job still open gives it back as %s %s', async (outcome, kind, reason) => {
    await workers()
    const c = await claimed()
    expect((await done(c, outcome, kind)).status).toBe(200)
    expect(rounds()[0]).toMatchObject({ state: 'given_back', reason, detail: 'why' })
  })

  it('a machine that gave out costs the item nothing, but three in a row are looked at', async () => {
    await workers()
    db.table('project_settings')[0]!.upkeep_jobs_per_day = 10
    for (let i = 0; i < 3; i++) {
      const c = await claimed()
      expect(c.upkeep.job.item.names).toEqual(['old'])
      await done(c, 'stopped')
    }
    expect((await claim()).data.claim).toBeNull()
    expect((await call('console', 'GET', '')).data.next).toMatchObject({ ready: false, why: 'failed_three_times' })
    // One that never came to work on a job counts as nothing.
    for (const r of rounds()) r.reason = 'worker_failed'
    for (let i = 0; i < 2; i++) await done(await claimed(), 'skipped')
    // But a machine that never can does not try all day.
    expect((await claim()).data.claim).toBeNull()
    expect((await call('console', 'GET', '')).data.next).toMatchObject({ ready: false, why: 'worker_fails', text: expect.stringContaining('5 times in the last 24 hours') })
    for (const r of rounds()) r.created_at = new Date(NOW.getTime() - 25 * 3_600_000).toISOString()
    await claimed()
  })

  it('a person who stops the run, the job or upkeep ends both, the job and the claim', async () => {
    await workers()
    db.table('project_settings')[0]!.upkeep_jobs_per_day = 10
    const a = await claimed()
    expect((await post('console', `/v1/admin/work/claims/${a.id}/stop`, {})).status).toBe(200)
    expect(rounds()[0]).toMatchObject({ state: 'given_back', reason: 'stopped_by_person' })
    const b = await claimed()
    expect((await call('console', 'POST', `/jobs/${b.upkeep.id}/give-back`, { reason: 'stop' })).status).toBe(200)
    expect(claims()[1]).toMatchObject({ status: 'done', outcome: 'stopped' })
    await claimed()
    expect((await call('console', 'PUT', '/settings', { enabled: false })).data.givenBack).toBe(1)
    expect(claims()[2]).toMatchObject({ status: 'done', outcome: 'stopped' })
    expect(rounds()[2]!.reason).toBe('turned_off')
  })

  it('a claim that cannot be stored leaves no job behind, and a fault in upkeep takes no other work away', async () => {
    await workers()
    const insert = db.from.bind(db)
    const spy = vi.spyOn(db, 'from').mockImplementation(((table: string) => {
      const q = insert(table) as any
      if (table === 'work_claims') q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'x' } }) }) })
      return q
    }) as never)
    expect((await claim()).data).toMatchObject({ claim: null })
    expect(rounds()[0]).toMatchObject({ state: 'given_back', reason: 'worker_failed' })
    spy.mockImplementation(((table: string) => {
      if (table === 'skill_runs') throw new Error('no such table')
      return insert(table)
    }) as never)
    expect(await claim()).toMatchObject({ status: 200, data: { claim: null, reason: expect.stringContaining('Nothing to work on') } })
    spy.mockRestore()
  })
})

/**
 * What the `mushi` CLI, its worker and the MCP tools read from the six answers, as CLI 0.55 does. An installed CLI
 * stays at its version while the server moves on. So a field may come to an answer, but none of these may go, change
 * its type or get another word. Do not adapt this list to a new CLI: it is about the ones people already have.
 */
describe('installed CLIs go on working', () => {
  const uuid = z.string().uuid()
  const sha = z.string().regex(/^[0-9a-f]{40}$/)
  const time = z.string().refine((t) => !Number.isNaN(Date.parse(t)))
  /** Read by the CLI's own parser. */
  const theJob = z.object({ id: z.string(), start: sha, item: z.object({ kind: z.string() }).passthrough() }).passthrough().transform((j) => parseJob(JSON.stringify(j)))
  const reads = {
    items: z.object({ stored: z.number() }),
    run: z.object({ run: z.object({ jobs: z.array(z.object({ id: uuid, number: z.number(), name: z.string(), state: z.string(), item: z.object({}).passthrough(), start: sha, commit: sha.nullable() })) }).nullable() }),
    job: z.object({ job: z.object({ id: uuid, number: z.number(), holdId: uuid, heldUntil: time, job: theJob }), again: z.boolean().optional() }),
    noJob: z.object({ job: z.null(), why: z.string(), text: z.string().min(1) }),
    sent: z.object({ state: z.literal('awaiting_proof'), text: z.string().min(1) }),
    refused: z.object({ state: z.literal('refused'), reason: z.string(), problems: z.array(z.string()).min(1), text: z.string().min(1) }),
  }
  const ask = async <T extends z.ZodTypeAny>(shape: T, ...args: Parameters<typeof call>): Promise<z.infer<T>> => {
    const r = await call(...args)
    expect(r.status, JSON.stringify(r)).toBeLessThan(300)
    return shape.parse(r.data)
  }
  const state = (word: string) => z.object({ state: z.literal(word) })

  it('through a whole job, with GitHub', async () => {
    withGithub()
    expect(await ask(reads.run, 'agent', 'GET', '')).toEqual({ run: null })
    expect(await ask(reads.items, 'agent', 'POST', '/items', { commit: START, items: [unused('old'), unused('b', 5), unused('c', 2)] })).toEqual({ stored: 3 })
    const { job, again } = await ask(reads.job, 'agent', 'POST', '/next', {})
    expect(again).toBeUndefined()
    expect((await ask(reads.job, 'agent', 'POST', '/next', {})).again).toBe(true)
    // The number leads another machine to the same job.
    const seen = (await ask(reads.run, 'worker', 'GET', '')).run!.jobs[0]!
    expect(seen).toMatchObject({ id: job.id, number: job.number, state: 'held', commit: null })
    expect(parseJob(JSON.stringify({ id: seen.name, start: seen.start, item: seen.item }))).toEqual(job.job)
    expect((await call('agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })).error.code).toBe('NOT_PUSHED')
    pushed(`mushi/upkeep-job/${job.job.id}`)
    await ask(reads.sent, 'agent', 'POST', `/jobs/${job.id}/send`, { holdId: job.holdId, commit: COMMIT })
    expect((await ask(reads.run, 'worker', 'GET', '')).run!.jobs[0]).toMatchObject({ state: 'awaiting_proof', commit: COMMIT })
    await ask(reads.noJob, 'agent', 'POST', '/next', {})
    await ask(state('accepted'), 'worker', 'POST', `/jobs/${job.id}/prove`, green())
    // The other two go back, one with nothing to do.
    const second = (await ask(reads.job, 'agent', 'POST', '/next', {})).job
    await ask(state('nothing_to_do'), 'agent', 'POST', `/jobs/${second.id}/give-back`, { holdId: second.holdId, reason: 'already_gone', nothingToDo: true })
    const third = (await ask(reads.job, 'agent', 'POST', '/next', {})).job
    await ask(state('given_back'), 'agent', 'POST', `/jobs/${third.id}/give-back`, { holdId: third.holdId, reason: 'no_idea' })
  })

  it('without GitHub, and for a commit that breaks a limit', async () => {
    await sendList([unused('old'), unused('b', 5)])
    const first = (await ask(reads.job, 'agent', 'POST', '/next', {})).job
    await ask(reads.sent, 'agent', 'POST', `/jobs/${first.id}/send`, { holdId: first.holdId, commit: COMMIT })
    await ask(state('machine_only'), 'agent', 'POST', `/jobs/${first.id}/prove`, green())
    const second = (await ask(reads.job, 'agent', 'POST', '/next', {})).job
    const next = 'd'.repeat(40)
    withGithub()
    github[`/commits/${next}`] = [200, { parents: [{ sha: COMMIT }], files: [patch('src/b.ts', 150)] }]
    pushed(`mushi/upkeep-job/${second.job.id}`, next)
    await ask(reads.refused, 'agent', 'POST', `/jobs/${second.id}/send`, { holdId: second.holdId, commit: next })
  })

  it('a missing app or job is named, so it is not taken for a server without upkeep', async () => {
    const named = /project not found|no such upkeep job/i
    expect(await call('otherApp', 'GET', '')).toMatchObject({ status: 404, error: { message: expect.stringMatching(named) } })
    for (const [step, body] of [['send', { holdId: id(51), commit: COMMIT }], ['prove', green()], ['give-back', { holdId: id(51), reason: 'x' }]] as const) {
      expect(await call('agent', 'POST', `/jobs/${id(50)}/${step}`, body), step).toMatchObject({ status: 404, error: { message: expect.stringMatching(named) } })
    }
  })
})
