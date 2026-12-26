/**
 * POST /v1/admin/projects/:id/fixes/redo ("Ask for changes", 2026-12-05): a
 * fix whose pull request is open is closed and started again, for the same
 * reports, with what the person wants changed. It goes back to the worker
 * lane that made the PR; a lane whose CLI cannot pass the text on is refused
 * while the PR is still open, never swapped for another agent.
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
// The close as fix-close does it, on the fake db: GitHub first, then the lead and its combined children read closed.
vi.mock('../../supabase/functions/_shared/fix-close.ts', () => ({
  closePullRequest: vi.fn(async () => true),
  closeFixPullRequest: async (
    db: { from: (t: string) => { update: (v: unknown) => { or: (f: string) => Promise<unknown> } } },
    input: { fix: { id: string } },
    closePull: () => Promise<boolean>,
  ) => {
    if (!(await closePull())) return { ok: false, message: 'GitHub did not close the pull request.' }
    await db.from('fix_attempts').update({ pr_state: 'closed' }).or(`id.eq.${input.fix.id},combined_into.eq.${input.fix.id}`)
    return { ok: true, message: 'Closed.' }
  },
}))

import { registerFixTogetherRoutes, REDO_PR_COMMENT, type FixTogetherDeps } from '../../supabase/functions/api/routes/fix-together.ts'

const P = '10000000-0000-4000-8000-000000000001'
const U = 'u-1'
const R = (n: number) => `20000000-0000-4000-8000-00000000000${n}`
const F = (n: number) => `30000000-0000-4000-8000-00000000000${n}`
const PR = 'https://github.com/o/r/pull/1435'
const report = (n: number) => ({ id: R(n), project_id: P, status: 'fixing', summary: `finding ${n}` })
const ASK = 'Keep Playwright, pinned to @playwright/mcp@0.0.86 with its args. Remove only Bash(*). No guard script.'

/** A combined fix on PR #1435: lead F1 (report 1) with children F2, F3 (reports 2, 3). */
function combined(over: Record<string, unknown> = {}) {
  const base = { project_id: P, status: 'completed', agent: 'local-cursor', branch: 'mushi/fix', commit_sha: 'abc', pr_url: PR, pr_number: 1435, pr_state: 'draft', merged_at: null, repo_id: 'repo-1', created_at: '2026-12-05T10:29:00Z' }
  return [
    { id: F(1), report_id: R(1), combined_into: null, ...base, ...over },
    { id: F(2), report_id: R(2), combined_into: F(1), ...base, ...over },
    { id: F(3), report_id: R(3), combined_into: F(1), ...base, ...over },
  ]
}

const lane = { id: 'l1', name: 'solo-boss', project_id: P, host_id: 'h1', mode: 'fix' }
const host = (takes: string[]) => ({ id: 'h1', owner_user_id: U, takes, revoked_at: null })

function setup(seed: Record<string, Array<Record<string, unknown>>>, opts: { closes?: boolean; safety?: FixTogetherDeps['safety']; token?: string | null; chosenKey?: FixTogetherDeps['chosenKey'] } = {}) {
  const db = makeFakeDb(
    {
      project_settings: [{ project_id: P, autofix_enabled: true, github_repo_url: 'https://github.com/o/r' }],
      project_repos: [{ id: 'repo-1', project_id: P, repo_url: 'https://github.com/o/r', is_primary: true }],
      reports: [report(1), report(2), report(3)],
      fix_attempts: combined(),
      fix_dispatch_jobs: [],
      work_claims: [{ id: 'c0', report_id: R(1), lane_id: 'l1', kind: 'fix', status: 'done', claimed_at: '2026-12-05T10:00:00Z', lease_until: '2026-12-05T10:30:00Z' }],
      work_queue: [],
      work_hosts: [host(['fix_together', 'person_answer'])],
      work_lanes: [lane],
      ...seed,
    },
    { autoId: true, uniques: { work_queue: ['lane_id', 'report_id'] } },
  )
  const audits: Array<{ action: string; resourceId?: string; meta?: Record<string, unknown> }> = []
  const invoked: string[] = []
  const github: string[] = []
  const deps: FixTogetherDeps = {
    getServiceClient: () => db as never,
    jwtAuth: (async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set('userId', U)
      await next()
    }) as never,
    callerCanAccessProject: (async () => ({ allowed: true, role: 'owner' })) as never,
    logAudit: (async (_db: unknown, _p: string, _u: string, action: string, _t: string, resourceId?: string, meta?: Record<string, unknown>) => {
      audits.push({ action, resourceId, meta })
    }) as never,
    invokeFixWorker: async (id) => {
      invoked.push(id)
    },
    safety: opts.safety ?? (async () => ({ allowed: true })),
    now: () => new Date('2026-12-05T11:00:00Z'),
    token: async () => (opts.token === undefined ? 'ghs_test' : opts.token),
    closePull: async (_t, ref, n) => {
      github.push(`close ${ref.owner}/${ref.repo}#${n}`)
      return opts.closes ?? true
    },
    stopAgent: async (_db, ask) => {
      github.push(`stop ${ask.cursor_agent_id}`)
    },
    comment: async (_t, ref, n, body) => {
      github.push(`comment ${ref.owner}/${ref.repo}#${n}: ${body}`)
      return true
    },
    chosenKey: opts.chosenKey ?? (async (_d, _p, keyId) => ({ ok: true, key: { key: 's', keyId, source: 'pool', label: 'Main' } }) as never),
  }
  const app = new Hono()
  registerFixTogetherRoutes(app as never, deps)
  const post = async (body: unknown) => {
    const res = await app.request(`/v1/admin/projects/${P}/fixes/redo`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    return { status: res.status, body: (await res.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } } }
  }
  return { db, audits, invoked, github, post }
}

describe('POST /v1/admin/projects/:id/fixes/redo (Ask for changes)', () => {
  it('refuses the pull request of an upkeep run and leaves it open; only the run itself says that it is one', async () => {
    const fixes = combined({ agent: 'upkeep' })
    const s = setup({ fix_attempts: fixes, skill_runs: [{ id: F(1), kind: 'upkeep' }] })
    expect(await s.post({ fixId: F(1), answer: ASK })).toMatchObject({ status: 409, body: { error: { code: 'UPKEEP_FIX', message: expect.stringContaining('Change its branch on GitHub, or close it') } } })
    expect([s.github, s.db.table('work_queue'), s.db.table('fix_attempts')[0]!.pr_state]).toEqual([[], [], 'draft'])
    expect((await setup({ fix_attempts: fixes, skill_runs: [{ id: F(1), kind: 'scope' }] }).post({ fixId: F(1), answer: ASK })).status).toBe(200)
  })

  it('refuses another fix on the report of an upkeep run as well, and leaves it open', async () => {
    const fixes = combined()
    const s = setup({ fix_attempts: fixes, skill_runs: [{ id: fixes[0]!.report_id, kind: 'upkeep' }] })
    expect((await s.post({ fixId: F(1), answer: ASK })).body.error?.code).toBe('UPKEEP_FIX')
    expect([s.github, s.db.table('work_queue')]).toEqual([[], []])
  })

  it('closes the combined PR and queues the same reports on the lane that made it, with the text for the agent', async () => {
    const s = setup({})
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      via: 'worker',
      lane: { id: 'l1', name: 'solo-boss' },
      groups: [{ leadReportId: R(1), reportIds: [R(1), R(2), R(3)] }],
      replaced: { number: 1435, url: PR },
    })
    // The comment never carries the person's words (the repository may be public).
    expect(s.github).toEqual([`comment o/r#1435: ${REDO_PR_COMMENT}`, 'close o/r#1435'])
    expect(s.github.join(' ')).not.toContain('Playwright')
    const q = s.db.table('work_queue')
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({
      lane_id: 'l1',
      report_id: R(1),
      combined_report_ids: [R(2), R(3)],
      person_answer: { text: ASK, by: U, kind: 'changes', replaces: PR, at: '2026-12-05T11:00:00.000Z' },
    })
    expect(s.db.table('fix_attempts').map((a) => a.pr_state)).toEqual(['closed', 'closed', 'closed'])
    // One audit row per report, naming the PR it replaced, never the text.
    expect(s.audits.map((a) => [a.action, a.resourceId])).toEqual([
      ['fix.changes_requested', R(1)],
      ['fix.changes_requested', R(2)],
      ['fix.changes_requested', R(3)],
    ])
    expect(s.audits[0]!.meta).toMatchObject({ replaced_pr_url: PR, via: 'worker' })
    expect(JSON.stringify(s.audits)).not.toContain('Playwright')
  })

  it('takes a child fix of the combined PR as the whole fix', async () => {
    const s = setup({})
    const res = await s.post({ fixId: F(3), answer: ASK })
    expect(res.body.data.groups).toEqual([{ leadReportId: R(1), reportIds: [R(1), R(2), R(3)] }])
  })

  it('refuses a lane whose CLI cannot pass the text on, and leaves the PR open', async () => {
    const s = setup({ work_hosts: [host(['fix_together'])] })
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.status).toBe(409)
    expect(res.body.error?.code).toBe('WORKER_TOO_OLD')
    expect(res.body.error?.message).toMatch(/solo-boss runs a Mushi Mushi CLI that cannot pass your changes.*The pull request is still open\./)
    expect(s.github).toEqual([])
    expect(s.db.table('work_queue')).toEqual([])
    expect(s.db.table('fix_attempts').every((a) => a.pr_state === 'draft')).toBe(true)
  })

  it('goes to Mushi cloud when asked, with the text in the dispatch', async () => {
    const s = setup({})
    const res = await s.post({ fixId: F(1), answer: ASK, via: 'cloud' })
    expect(res.body.data.via).toBe('cloud')
    const job = s.db.table('fix_dispatch_jobs')[0]!
    expect(job.dispatch_metadata).toMatchObject({ source: 'fix_redo', together: { report_ids: [R(1), R(2), R(3)] }, person_answer: { text: ASK, kind: 'changes', replaces: PR } })
    expect(s.invoked).toEqual([job.id])
    expect(s.db.table('work_queue')).toEqual([])
  })

  it('redoes a fix no lane made on Mushi cloud, even when the person has a lane that could take it', async () => {
    const s = setup({ work_claims: [] })
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.body.data.via).toBe('cloud')
    expect(s.db.table('work_queue')).toEqual([])
    expect(s.db.table('fix_dispatch_jobs')).toHaveLength(1)
  })

  // Copy honesty (2026-12-07): the console named "Mushi cloud" for every cloud redo, also on an app
  // whose fix agent is Cursor. The answer says which agent the fix worker will run (no override sent).
  it("says which agent runs a cloud redo: the app's fix agent, Mushi Mushi's own when none is set", async () => {
    const cursor = setup({ project_settings: [{ project_id: P, autofix_enabled: true, github_repo_url: 'https://github.com/o/r', autofix_agent: 'cursor_cloud' }] })
    expect((await cursor.post({ fixId: F(1), answer: ASK, via: 'cloud' })).body.data.agent).toBe('cursor_cloud')
    const unset = setup({})
    expect((await unset.post({ fixId: F(1), answer: ASK, via: 'cloud' })).body.data.agent).toBe('claude_code')
    const lane = setup({})
    const onLane = await lane.post({ fixId: F(1), answer: ASK })
    expect(onLane.body.data.via).toBe('worker')
    expect(onLane.body.data.agent).toBeNull()
  })

  it('checks the stops before it closes anything', async () => {
    const stopped: FixTogetherDeps['safety'] = async () => ({ allowed: false, code: 'SAFETY_STOP', reason: 'A safety stop holds fixes for this app.' })
    const s = setup({}, { safety: stopped })
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.status).toBe(423)
    expect(s.github).toEqual([])
    expect(s.db.table('fix_attempts').every((a) => a.pr_state === 'draft')).toBe(true)
  })

  it('starts nothing when GitHub does not close the PR', async () => {
    const s = setup({}, { closes: false })
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.status).toBe(502)
    expect(res.body.error?.message).toMatch(/did not close pull request #1435\. Nothing was started/)
    expect(s.db.table('work_queue')).toEqual([])
    expect(s.audits).toEqual([])
  })

  it('replaces a stale queue row of the same report so the text is not dropped', async () => {
    const s = setup({ work_queue: [{ id: 'q0', lane_id: 'l1', project_id: P, report_id: R(1), position: 5, source: 'console' }] })
    await s.post({ fixId: F(1), answer: ASK })
    const q = s.db.table('work_queue')
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({ report_id: R(1), person_answer: { kind: 'changes' } })
  })

  it('refuses without text, without an open PR, and after a merge', async () => {
    expect((await setup({}).post({ fixId: F(1), answer: '   ' })).body.error?.code).toBe('INVALID_ANSWER')
    expect((await setup({}).post({ fixId: F(1), answer: 'x'.repeat(8001) })).body.error?.code).toBe('INVALID_ANSWER')
    const closed = await setup({ fix_attempts: combined({ pr_state: 'closed' }) }).post({ fixId: F(1), answer: ASK })
    expect([closed.status, closed.body.error?.code]).toEqual([409, 'NO_OPEN_PR'])
    const merged = await setup({ fix_attempts: combined({ pr_state: 'closed', merged_at: '2026-12-05T10:40:00Z' }) }).post({ fixId: F(1), answer: ASK })
    expect([merged.status, merged.body.error?.code]).toEqual([409, 'ALREADY_MERGED'])
    expect((await setup({}, { token: null }).post({ fixId: F(1), answer: ASK })).body.error?.code).toBe('NO_GITHUB')
  })
})

// MB-007: an active ask counts as an agent on these reports, so a redo would close the PR and then start nothing.
describe('starting over while an ask for changes is active', () => {
  const ask = (over: Record<string, unknown> = {}) => ({
    fix_change_requests: [{ id: 'a1', project_id: P, fix_attempt_id: F(1), pr_url: PR, runner: 'cursor_cloud', status: 'running', created_at: '2026-12-05T10:50:00Z', cursor_agent_id: 'bc-1', cursor_run_id: 'run1', key_id: 'k1', key_kind: 'pool', ...over }],
    fix_change_request_reports: [1, 2, 3].map((n) => ({ request_id: 'a1', report_id: R(n) })),
  })

  it('stops the ask and its agent, then closes the PR and starts the fix again', async () => {
    const s = setup(ask())
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.body.data.groups).toEqual([{ leadReportId: R(1), reportIds: [R(1), R(2), R(3)] }])
    expect(s.db.table('fix_change_requests')[0]).toMatchObject({ status: 'needs_person', reason: 'You started over.' })
    expect(s.github).toEqual(['stop bc-1', `comment o/r#1435: ${REDO_PR_COMMENT}`, 'close o/r#1435'])
  })

  it('a refusal leaves both the ask and the PR alone', async () => {
    const s = setup(ask(), { token: null })
    expect((await s.post({ fixId: F(1), answer: ASK })).status).toBe(409)
    expect(s.db.table('fix_change_requests')[0]!.status).toBe('running')
    expect(s.github).toEqual([])
  })

  it('says so when the ask was stopped but GitHub did not close the PR', async () => {
    const s = setup(ask(), { closes: false })
    const res = await s.post({ fixId: F(1), answer: ASK })
    expect(res.body.error).toMatchObject({ code: 'GITHUB_CLOSE_FAILED', message: expect.stringContaining('The changes being made were stopped') })
  })

  it('an ask that already ended is left as it is', async () => {
    const s = setup(ask({ status: 'completed' }))
    await s.post({ fixId: F(1), answer: ASK })
    expect(s.db.table('fix_change_requests')[0]!.status).toBe('completed')
    expect(s.github[0]).toContain('comment')
  })
})

// MB-007: a CLI from before continue_pr cuts the person's section at 2,500 characters.
describe('a long text on a worker lane', () => {
  const long = 'x'.repeat(1501)
  it('is refused, with the PR open, when the machine would cut it', async () => {
    const s = setup({})
    const res = await s.post({ fixId: F(1), answer: long })
    expect(res.body.error).toMatchObject({ code: 'WORKER_TOO_OLD', message: expect.stringContaining('1,500') })
    expect(s.github).toEqual([])
  })
  it('goes through on a machine that keeps it whole, and at 1,500 on any', async () => {
    const s = setup({ work_hosts: [host(['fix_together', 'person_answer', 'continue_pr'])] })
    expect((await s.post({ fixId: F(1), answer: long })).status).toBe(200)
    expect((await setup({}).post({ fixId: F(1), answer: 'x'.repeat(1500) })).status).toBe(200)
  })
})

it('starting over while a worker makes the changes frees its claim, so the new fix is queued', async () => {
  const s = setup({
    fix_change_requests: [{ id: 'a1', project_id: P, fix_attempt_id: F(1), runner: 'worker', status: 'running', created_at: '2026-12-05T10:50:00Z', cursor_agent_id: null, cursor_run_id: null }],
    fix_change_request_reports: [1, 2, 3].map((n) => ({ request_id: 'a1', report_id: R(n) })),
    work_claims: [{ id: 'c1', report_id: R(1), lane_id: 'l1', kind: 'fix', status: 'active', claimed_at: '2026-12-05T10:55:00Z', lease_until: '2026-12-05T11:30:00Z', person_answer: { kind: 'changes', ask: 'a1' } }],
  })
  const res = await s.post({ fixId: F(1), answer: ASK })
  expect(res.body.data.groups).toEqual([{ leadReportId: R(1), reportIds: [R(1), R(2), R(3)] }])
  expect(s.db.table('work_claims')[0]).toMatchObject({ status: 'done', outcome: 'stopped' })
})

// Start over on Cursor spends too (lead, 2026-12-07): the account the person chose pays, checked
// while the pull request is still open, and never another one.
describe('Start over: who pays', () => {
  const KEY = '40000000-0000-4000-8000-000000000001'
  const jobKey = (s: ReturnType<typeof setup>) => (s.db.table('fix_dispatch_jobs')[0]?.dispatch_metadata as { cursor_key_id?: string } | undefined)?.cursor_key_id

  it('puts the chosen account on the new fix, which is the one billed', async () => {
    const s = setup({})
    const res = await s.post({ fixId: F(1), answer: ASK, via: 'cloud', cursorKeyId: KEY })
    expect(res.status).toBe(200)
    expect(jobKey(s)).toBe(KEY)
    const auto = setup({})
    await auto.post({ fixId: F(1), answer: ASK, via: 'cloud' })
    expect(jobKey(auto)).toBeUndefined()
  })

  it('refuses before closing anything when that account cannot pay', async () => {
    const s = setup({}, { chosenKey: async () => ({ ok: false, message: "Main can't pay: it is out of usage." }) })
    const res = await s.post({ fixId: F(1), answer: ASK, via: 'cloud', cursorKeyId: KEY })
    expect(res.status).toBe(409)
    expect(res.body.error).toMatchObject({ code: 'ACCOUNT_CANNOT_PAY', message: expect.stringContaining('still open') })
    expect(s.github).toEqual([])
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
  })

  it('a bad id is refused, and a worker lane is never given an account', async () => {
    expect((await setup({}).post({ fixId: F(1), answer: ASK, via: 'cloud', cursorKeyId: 'not-an-id' })).body.error?.code).toBe('INVALID_CURSOR_KEY')
    const lane = setup({})
    expect((await lane.post({ fixId: F(1), answer: ASK, cursorKeyId: KEY })).body.data.via).toBe('worker')
    expect(lane.db.table('fix_dispatch_jobs')).toEqual([])
  })
})
