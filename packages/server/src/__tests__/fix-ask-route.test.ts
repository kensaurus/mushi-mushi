/**
 * POST /v1/admin/projects/:id/fixes/ask and GET .../ask-options (MB-007): an
 * ask for changes continues the open pull request. Every refusal comes before
 * anything is stored, and nothing here ever closes the pull request.
 */
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(), adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: vi.fn(async () => ({ allowed: true })) }))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ invokeFixWorker: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status),
}))
import type { FixTogetherDeps } from '../../supabase/functions/api/routes/fix-together.ts'
import { registerFixAskRoutes, type FixAskDeps } from '../../supabase/functions/api/routes/fix-ask.ts'

const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`
const [P, R1, R2, F1, F2, KEY, ASK] = [id(1), id(2), id(3), id(4), id(5), id(6), id(7)]
const PR = 'https://github.com/o/r/pull/7'
const fix = (over: Record<string, unknown> = {}) => ({ id: F1, project_id: P, report_id: R1, agent: 'cursor_cloud', pr_url: PR, pr_number: 7, pr_state: 'draft', merged_at: null, combined_into: null, repo_id: null, external_agent_ref: { key_id: KEY, key_source: 'pool' }, ...over })
const combined = [fix(), fix({ id: F2, report_id: R2, combined_into: F1, pr_url: null })]

function setup(o: { run?: string; fixes?: unknown[]; takes?: string[]; pull?: Record<string, unknown> | null; rpcError?: { code: string; message: string }; ask?: Partial<FixAskDeps>; role?: string; lane?: boolean } = {}) {
  const rpcs: Array<Record<string, unknown>> = []
  const db = makeFakeDb({
    project_settings: [{ project_id: P, autofix_enabled: true, cursor_default_model: 'grok-4.7' }],
    reports: [{ id: R1 }, { id: R2 }], fix_attempts: (o.fixes ?? [fix()]) as never, work_queue: [], fix_change_requests: [], skill_runs: o.run ? [{ id: F1, kind: o.run }] : [],
    work_claims: o.lane ? [{ id: 'c', report_id: R1, lane_id: 'l1', kind: 'fix', claimed_at: '2026-12-07T08:00:00Z' }] : [],
    work_hosts: [{ id: 'h1', owner_user_id: 'u1', takes: o.takes ?? ['continue_pr'], revoked_at: null }],
    work_lanes: [{ id: 'l1', name: 'solo', project_id: P, host_id: 'h1', mode: 'fix' }],
  }, { autoId: true, uniques: { work_queue: ['lane_id', 'report_id'] } })
  ;(db as unknown as { rpc: unknown }).rpc = async (_n: string, a: Record<string, unknown>) => { rpcs.push(a); return o.rpcError ? { data: null, error: o.rpcError } : { data: ASK, error: null } }
  const github: string[] = []
  const audits: unknown[] = []
  let kicks = 0
  const deps = {
    getServiceClient: () => db, jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'u1'); await next() },
    callerCanAccessProject: async () => ({ allowed: true, role: o.role ?? 'owner' }), logAudit: async (...a: unknown[]) => { audits.push(a) }, invokeFixWorker: async () => {}, safety: async () => ({ allowed: true }),
    now: () => new Date('2026-12-07T10:00:00Z'), token: async () => 't', closePull: async () => { github.push('close'); return true }, comment: async () => { github.push('comment'); return true }, stopAgent: async () => {},
  } as unknown as FixTogetherDeps
  const ask: FixAskDeps = {
    flagOn: async () => true, integrationsKey: async () => true, kick: async () => { kicks++ },
    readPull: async () => (o.pull === null ? null : { open: true, headSha: 'h1', headRef: 'b', headRepoId: 1, baseRepoId: 1, mergeable: true, files: null, ...o.pull }),
    chosenKey: async (_d, _p, k) => ({ ok: true, key: { key: 's', keyId: k, source: 'pool', label: 'x' } }) as never, ...o.ask,
  }
  const app = new Hono()
  registerFixAskRoutes(app as never, deps, ask)
  const send = async (path: string, body?: unknown) => { const r = await app.request(`/v1/admin/projects/${P}/fixes/${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}); return { status: r.status, ...((await r.json()) as { data?: any; error?: { code: string; message: string; startOver?: boolean } }) } }
  return { db, rpcs, github, audits, kicks: () => kicks, post: (b: Record<string, unknown> = {}) => send('ask', { fixId: F1, answer: 'Keep it.', runner: 'cursor_cloud', ...b }), options: () => send(`${F1}/ask-options`) }
}

describe('asking for changes', () => {
  it('stores one ask for every report of the fix, with the chosen account, starts it, and leaves GitHub alone', async () => {
    const s = setup({ fixes: combined })
    expect(await s.post({ fixId: F2, cursorKeyId: KEY })).toMatchObject({ status: 200, data: { askId: ASK, runner: 'cursor_cloud', pr: { number: 7 } } })
    expect(s.rpcs).toEqual([expect.objectContaining({ p_fix_id: F1, p_report_ids: [R1, R2], p_pr_url: PR, p_body: 'Keep it.', p_asked_by: 'u1', p_head_sha: 'h1', p_key_id: KEY, p_key_kind: 'pool' })])
    expect([s.kicks(), s.github]).toEqual([1, []])
    expect(JSON.stringify(s.audits)).not.toContain('Keep it.')
    expect(s.audits).toHaveLength(2)
  })

  it("the app's own Cursor connection is its own choice, and is never replaced by another account", async () => {
    const s = setup()
    await s.post({ cursorKeyId: 'integrations' })
    expect(s.rpcs[0]).toMatchObject({ p_key_id: null, p_key_kind: 'legacy' })
    const gone = setup({ ask: { integrationsKey: async () => false } })
    expect((await gone.post({ cursorKeyId: 'integrations' })).error?.code).toBe('ACCOUNT_CANNOT_PAY')
    const spent = setup({ ask: { chosenKey: async () => ({ ok: false, message: "Work can't pay: it is out of usage." }) } })
    expect((await spent.post({ cursorKeyId: KEY })).error).toMatchObject({ code: 'ACCOUNT_CANNOT_PAY', message: expect.stringContaining('out of usage') })
    expect([gone.rpcs, spent.rpcs]).toEqual([[], []])
  })

  it("queues a worker's ask by its id only, and starts nothing in the cloud", async () => {
    const s = setup({ lane: true })
    expect((await s.post({ runner: 'worker' })).data.lane).toEqual({ id: 'l1', name: 'solo' })
    expect(s.db.table('work_queue')).toEqual([expect.objectContaining({ lane_id: 'l1', report_id: R1, person_answer: { kind: 'changes', ask: ASK } })])
    expect(s.kicks()).toBe(0)
  })

  it('refuses before it stores anything: an old worker, no lane, a combined fix on the built-in fixer, no open PR, no text, a viewer, flag off', async () => {
    const cases: Array<[ReturnType<typeof setup>, Record<string, unknown>, string]> = [
      [setup({ lane: true, takes: ['person_answer'] }), { runner: 'worker' }, 'WORKER_TOO_OLD'],
      [setup(), { runner: 'worker' }, 'NO_LANE'],
      [setup({ fixes: combined }), { runner: 'builtin' }, 'RUNNER_CANNOT'],
      [setup({ fixes: [fix({ agent: 'outside' })] }), { runner: 'builtin' }, 'RUNNER_CANNOT'],
      [setup({ fixes: [fix({ pr_state: 'closed' })] }), {}, 'NO_OPEN_PR'],
      [setup({ pull: { open: false } }), {}, 'NO_OPEN_PR'],
      [setup({ pull: null }), {}, 'GITHUB_READ_FAILED'],
      [setup(), { answer: '  ' }, 'INVALID_ANSWER'],
      [setup(), { answer: 'x'.repeat(8001) }, 'INVALID_ANSWER'],
      [setup({ ask: { flagOn: async () => false } }), {}, 'NOT_AVAILABLE'],
    ]
    for (const [s, body, code] of cases) { expect((await s.post(body)).error?.code, code).toBe(code); expect(s.rpcs, code).toEqual([]) }
    const viewer = setup({ role: 'viewer' })
    expect((await viewer.post()).status).toBe(403)
    expect(viewer.rpcs).toEqual([])
  })

  it('refuses the pull request of an upkeep run; only the run itself says that it is one', async () => {
    const s = setup({ fixes: [fix({ agent: 'upkeep' })], run: 'upkeep' })
    expect(await s.post()).toMatchObject({ status: 409, error: { code: 'UPKEEP_FIX', message: expect.stringContaining('Change its branch on GitHub, or close it') } })
    expect([s.rpcs, s.github, s.kicks()]).toEqual([[], [], 0])
    expect((await setup({ fixes: [fix({ agent: 'upkeep' })], run: 'scope' }).post()).status).toBe(200)
  })

  it('refuses it whoever should do it, and also for another fix on the report of the run', async () => {
    const other = () => {
      const s = setup({ lane: true, fixes: [fix({ agent: 'claude_code' })] })
      s.db.table('skill_runs').push({ id: R1, kind: 'upkeep' })
      return s
    }
    for (const make of [() => setup({ lane: true, fixes: [fix({ agent: 'upkeep' })], run: 'upkeep' }), other]) {
      for (const runner of ['cursor_cloud', 'worker', 'builtin']) {
        const s = make()
        expect((await s.post({ runner })).error?.code, runner).toBe('UPKEEP_FIX')
        expect([s.rpcs, s.db.table('work_queue'), s.kicks()]).toEqual([[], [], 0])
      }
      expect((await make().options()).data).toEqual({ continues: false, refused: expect.stringContaining('no agent changes it') })
    }
  })

  it('a branch that is gone or conflicts offers Start over, and closes nothing', async () => {
    for (const [pull, code] of [[{ headRepoId: null }, 'BRANCH_GONE'], [{ headRepoId: 2 }, 'BRANCH_GONE'], [{ mergeable: false }, 'CONFLICTS']] as const) {
      const s = setup({ pull })
      expect((await s.post()).error).toMatchObject({ code, startOver: true })
      expect([s.rpcs, s.github]).toEqual([[], []])
    }
    expect((await setup({ pull: { mergeable: null } }).post()).status).toBe(200)
  })

  it('a second ask, and a server without the migration, say so', async () => {
    expect((await setup({ rpcError: { code: '23505', message: 'x' } }).post()).error?.code).toBe('ALREADY_CHANGING')
    for (const code of ['42883', 'PGRST202']) expect((await setup({ rpcError: { code, message: 'x' } }).post()).error).toMatchObject({ code: 'NOT_SET_UP', message: expect.stringContaining('20261212300400') })
  })
})

describe('what the dialog offers', () => {
  it('goes back to whoever made the pull request, and starts on the account that paid', async () => {
    expect((await setup().options()).data).toEqual({ continues: true, runner: 'cursor_cloud', builtin: true, lanes: [{ id: 'l1', name: 'solo', ready: true }], laneId: null, startWith: KEY, repoId: null })
    expect((await setup({ lane: true }).options()).data).toMatchObject({ runner: 'worker', laneId: 'l1' })
    expect((await setup({ fixes: [fix({ agent: 'claude_code', external_agent_ref: null })] }).options()).data).toMatchObject({ runner: 'builtin', startWith: null })
    expect((await setup({ fixes: [fix({ external_agent_ref: { key_id: null, key_source: 'legacy' } })] }).options()).data.startWith).toBe('integrations')
    expect((await setup({ fixes: combined }).options()).data).toMatchObject({ builtin: false })
    // A person's own pull request: Mushi's fixer does not push to it.
    expect((await setup({ fixes: [fix({ agent: 'outside', external_agent_ref: null })] }).options()).data).toMatchObject({ builtin: false, runner: 'cursor_cloud' })
  })
  it('without the flag it says asking closes the pull request', async () => {
    expect((await setup({ ask: { flagOn: async () => false } }).options()).data).toEqual({ continues: false })
  })
  it('says the same about an upkeep pull request in an app that does not continue pull requests', async () => {
    const s = setup({ fixes: [fix({ agent: 'upkeep' })], run: 'upkeep', ask: { flagOn: async () => false } })
    expect((await s.post()).error?.code).toBe('UPKEEP_FIX')
  })
  it('an upkeep pull request is not offered to an agent, and says what a person can do, with the flag and without', async () => {
    for (const on of [true, false]) {
      const s = setup({ fixes: [fix({ agent: 'upkeep' })], run: 'upkeep', ask: { flagOn: async () => on } })
      expect((await s.options()).data).toEqual({ continues: false, refused: expect.stringContaining('Change its branch on GitHub, or close it') })
    }
  })
})
