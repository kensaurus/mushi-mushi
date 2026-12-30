/**
 * FILE: fix-per-bug.test.ts
 * PURPOSE: "Fix selected together" with one Cursor agent run per bug (ADR 0111 amendment 2026-12-30):
 *          each bug gets its own agent on one branch, one after another; the pull request opens after
 *          the last one; a bug that got no commit is taken out, so a merge never marks it fixed; and a
 *          stop, a second tick or an empty account in the middle is handled.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, type FakeQuery } from './__stubs__/fake-query-recorder.ts'
import {
  parsePerBugState,
  PER_BUG_START_CLAIM_MS,
  PER_BUG_TIMEOUT_MS,
  perBugPullRequest,
  perBugRunning,
  perBugTitle,
  splitSteps,
  type PerBugState,
  type PerBugStep,
} from '../../supabase/functions/_shared/fix-per-bug.ts'
import type { ReadOnlyRun } from '../../supabase/functions/_shared/cursor-readonly-agent.ts'

const mocks = vi.hoisted(() => {
  class FixStoppedError extends Error {}
  class CursorApiError extends Error {
    constructor(readonly status: number, message: string) {
      super(message)
    }
  }
  return {
    FixStoppedError,
    CursorApiError,
    startCloudWriter: vi.fn(),
    applyCloudAgentOutcome: vi.fn(),
    cancelCursorRun: vi.fn(async () => undefined),
    safety: vi.fn(async () => ({ allowed: true }) as { allowed: boolean; reason?: string }),
    noAgent: vi.fn(async (): Promise<{ kind: string; reason: string } | null> => null),
  }
})
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {}
  l.child = () => l
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: mocks.safety }))
vi.mock('../../supabase/functions/_shared/ai-scan/no-agent.ts', () => ({ noAgentStart: mocks.noAgent }))
vi.mock('../../supabase/functions/_shared/cloud-writer-start.ts', () => ({ startCloudWriter: mocks.startCloudWriter, FixStoppedError: mocks.FixStoppedError }))
vi.mock('../../supabase/functions/_shared/model-router-db.ts', () => ({ markRouterRunStarted: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/agent-adapters.ts', () => ({ applyCloudAgentOutcome: mocks.applyCloudAgentOutcome }))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', () => ({ cursorKeyForRun: vi.fn(), OPEN_ATTEMPT_STATUSES: ['queued', 'running'] }))
vi.mock('../../supabase/functions/_shared/cursor-cloud.ts', () => ({ cancelCursorRun: mocks.cancelCursorRun, CursorApiError: mocks.CursorApiError }))
vi.mock('../../supabase/functions/_shared/cursor-readonly-agent.ts', () => ({ readReadOnlyRun: vi.fn() }))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({ installationIdForRepo: vi.fn(), resolveProjectGithubToken: vi.fn() }))
vi.mock('../../supabase/functions/_shared/github-pr.ts', () => ({ ghFetch: vi.fn(), openPullRequestForBranch: vi.fn() }))

const { advancePerBug, startPerBug } = await import('../../supabase/functions/_shared/fix-per-bug-db.ts')

const R = (n: number) => `0000000${n}-0000-4000-8000-000000000000`
const MIN = 60_000
type Row = Record<string, unknown>

/** fix_attempts in memory, with the filters the module uses. */
function attemptsDb(rows: Row[]) {
  const get = (r: Row, col: string) => (col.startsWith('fix_plan->>') ? String((r.fix_plan as Row | null)?.[col.slice(11)] ?? '') : (r[col] ?? null))
  const hit = (q: FakeQuery) =>
    rows.filter((r) =>
      q.filters.every(({ method, args: [col, v] }) =>
        method === 'eq' ? get(r, col as string) === v
        : method === 'neq' ? get(r, col as string) !== v
        : method === 'is' ? get(r, col as string) === v
        : method === 'in' ? (v as unknown[]).includes(get(r, col as string))
        : true))
  return createFakeDb((q) => {
    if (q.table !== 'fix_attempts') return { data: [] }
    const found = hit(q)
    if (q.op === 'update') for (const r of found) Object.assign(r, structuredClone(q.payload))
    return { data: structuredClone(found) }
  }).db
}

/** One branch on GitHub: every agent that "pushes" adds a commit. */
function fakeGithub() {
  const branches = new Map<string, string[]>([['main', ['base']]])
  const prs: Array<{ title: string; body: string; headSha: string }> = []
  const head = (b: string) => branches.get(b)?.at(-1) ?? null
  const gh = {
    head: async (b: string) => head(b),
    compare: async (base: string, to: string) => {
      const line = [...branches.values()].find((c) => c.at(-1) === to) ?? []
      const at = line.indexOf(base)
      return { status: at < 0 ? 'diverged' : at === line.length - 1 ? 'identical' : 'ahead', files: at < 0 ? 0 : line.slice(at + 1).filter((c) => !c.startsWith('empty')).length }
    },
    create: vi.fn(async (b: string, sha: string) => {
      if (branches.has(b)) throw new Error('Reference already exists')
      branches.set(b, [...branches.values()].find((c) => c.at(-1) === sha)!.slice())
    }),
    move: vi.fn(async (b: string, sha: string) => {
      const line = [...branches.values()].find((c) => c.includes(sha))
      branches.set(b, line ? line.slice(0, line.indexOf(sha) + 1) : [sha])
    }),
    openPr: vi.fn(async (i: { title: string; body: string; headSha: string }) => {
      prs.push(i)
      return { url: 'https://github.com/O/R/pull/7', number: 7 }
    }),
  }
  return { gh, prs, branches, push: (b: string, sha: string) => void branches.get(b)!.push(sha) }
}

const done = (result: string | null = null, over: Partial<ReadOnlyRun> = {}): ReadOnlyRun => ({ status: 'completed', raw: 'FINISHED', runId: null, result, durationMs: null, prUrl: null, ...over })
const working: ReadOnlyRun = { status: 'working', raw: 'RUNNING', runId: null, result: null, durationMs: null, prUrl: null }

/** A combined fix of `n` bugs: the lead attempt `a1` and its children, started. */
async function begin(n: number) {
  const rows: Row[] = Array.from({ length: n }, (_, i) => ({ id: `a${i + 1}`, project_id: 'p1', report_id: R(i + 1), agent: 'cursor_cloud', status: 'running', branch: 'bugfix/MUSHI-x', branch_name: 'bugfix/MUSHI-x', combined_into: i ? 'a1' : null, pr_url: null, fix_plan: null }))
  const db = attemptsDb(rows)
  const git = fakeGithub()
  let clock = Date.parse('2026-12-30T12:00:00Z')
  const runs = new Map<string, ReadOnlyRun>()
  const deps = () => ({ now: new Date(clock), github: async () => git.gh, keyFor: async () => 'key', readRun: async (_k: string, agent: string) => runs.get(agent) ?? working })
  const first = await startPerBug(db, { id: 'a1', project_id: 'p1', report_id: R(1) }, {
    branch: 'bugfix/MUSHI-x', base_ref: 'main', owner: 'o', repo: 'r', dispatch_id: 'job-1', model: 'claude-opus-5-5',
    steps: rows.map((r, i): PerBugStep => ({ report_id: r.report_id as string, summary: `Bug ${i + 1} is broken`, prompt: `prompt ${i + 1}` })),
  }, deps())
  return {
    rows, git, runs, first,
    lead: () => rows[0]!,
    plan: () => rows[0]!.fix_plan as PerBugState,
    tick: async (minutes = 5) => {
      clock += minutes * MIN
      return await advancePerBug(db, deps())
    },
    /** The agent of bug `k` finishes, with a commit or without. */
    finish: (k: number, commit: string | null, result: string | null = null) => {
      if (commit) git.push('bugfix/MUSHI-x', commit)
      runs.set(`agent-${k}`, done(result))
    },
  }
}
const outcomes = () => mocks.applyCloudAgentOutcome.mock.calls.map((c) => ({ attempt: c[1].attemptId, report: c[1].reportId, kind: c[2].kind, text: c[2].error ?? c[2].summary ?? null }))

beforeEach(() => {
  for (const m of [mocks.startCloudWriter, mocks.applyCloudAgentOutcome, mocks.safety, mocks.noAgent, mocks.cancelCursorRun]) m.mockReset()
  mocks.safety.mockResolvedValue({ allowed: true })
  mocks.noAgent.mockResolvedValue(null)
  mocks.applyCloudAgentOutcome.mockResolvedValue({ applied: true })
  mocks.startCloudWriter.mockImplementation(async (_db: unknown, i: { perBug: { n: number } }) => ({ result: { externalAgentId: `agent-${i.perBug.n}`, externalRunId: `run-${i.perBug.n}`, ref: { key_id: 'k1' } }, dispatchedAt: '' }))
})

describe('one agent run per bug', () => {
  it('starts one agent at a time, each with its own prompt and id, and opens one pull request after the last', async () => {
    const f = await begin(3)
    expect(f.first).toMatchObject({ phase: 'running', at: 0, head_sha: 'base' })
    expect(await f.tick()).toMatchObject({ waiting: 1, started: 0 })
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(1)

    f.finish(1, 'c1', 'The button was not wired.')
    expect(await f.tick()).toMatchObject({ started: 1 })
    f.finish(2, 'c2')
    await f.tick()
    expect(f.git.gh.openPr).not.toHaveBeenCalled()
    f.finish(3, 'c3')
    expect(await f.tick()).toMatchObject({ prOpened: 1 })

    const starts = mocks.startCloudWriter.mock.calls.map((c) => c[1])
    expect(starts.map((s) => s.prompt)).toEqual(['prompt 1', 'prompt 2', 'prompt 3'])
    expect(starts.map((s) => s.reportId)).toEqual([R(1), R(2), R(3)])
    expect(new Set(starts.map((s) => s.perBug.seed)).size).toBe(3)
    expect(starts.every((s) => s.baseRef === 'bugfix/MUSHI-x' && s.autoCreatePR === false && s.model === 'claude-opus-5-5')).toBe(true)

    expect(f.git.prs).toHaveLength(1)
    expect(f.git.prs[0]!.headSha).toBe('c3')
    for (const n of [1, 2, 3]) expect(f.git.prs[0]!.body).toContain(`Mushi report: ${R(n)}`)
    expect(outcomes()).toEqual([expect.objectContaining({ attempt: 'a1', report: R(1), kind: 'pr_opened' })])
    expect(f.lead()).toMatchObject({ pr_url: 'https://github.com/o/r/pull/7', pr_number: 7 })
    expect(f.plan()).toMatchObject({ status: 'per_bug_done' })
    expect(f.plan().steps.map((s) => s.outcome)).toEqual(['pushed', 'pushed', 'pushed'])
    // Nothing is left to move.
    expect(await f.tick()).toMatchObject({ scanned: 0 })
  })

  it('takes out a bug whose agent changed nothing: not in the pull request, and not under its attempt', async () => {
    const f = await begin(3)
    f.finish(1, 'c1')
    await f.tick()
    f.finish(2, null, 'Already fixed on main.')
    await f.tick() // a late push may still come
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(2)
    await f.tick()
    f.finish(3, 'c3')
    await f.tick()

    expect(f.git.prs[0]!.body).not.toContain(`Mushi report: ${R(2)}`)
    expect(f.git.prs[0]!.body).toContain('## Not fixed here\n- Bug 2 is broken: Its agent changed nothing.')
    expect(f.rows[1]).toMatchObject({ id: 'a2', report_id: R(2), combined_into: null, branch: null, branch_name: null, cursor_agent_id: 'agent-2' })
    expect(f.rows[2]).toMatchObject({ combined_into: 'a1' })
    expect(outcomes()).toEqual([
      { attempt: 'a2', report: R(2), kind: 'completed_no_pr', text: 'Already fixed on main.' },
      expect.objectContaining({ attempt: 'a1', report: R(1), kind: 'pr_opened' }),
    ])
  })

  it("gives the pull request to the first fixed bug when the lead's own was not", async () => {
    const f = await begin(3)
    f.finish(1, null)
    await f.tick()
    await f.tick()
    f.finish(2, 'c2')
    await f.tick()
    f.finish(3, 'c3')
    await f.tick()

    expect(f.lead()).toMatchObject({ id: 'a1', report_id: R(2), combined_into: null })
    expect(f.rows[1]).toMatchObject({ id: 'a2', report_id: R(1), combined_into: null })
    expect(f.git.prs[0]!.title).toContain(`(MUSHI-${R(2).slice(0, 8)})`)
    expect(f.git.prs[0]!.body).not.toContain(`Mushi report: ${R(1)}`)
    expect(outcomes()).toEqual([
      expect.objectContaining({ attempt: 'a2', report: R(1), kind: 'completed_no_pr' }),
      expect.objectContaining({ attempt: 'a1', report: R(2), kind: 'pr_opened' }),
    ])
  })

  it('opens no pull request when no bug was fixed, and every bug ends with its own reason', async () => {
    const f = await begin(2)
    f.finish(1, null)
    await f.tick()
    await f.tick()
    f.runs.set('agent-2', done(null, { status: 'failed', raw: 'ERROR' }))
    await f.tick()
    expect(await f.tick()).toMatchObject({ noPr: 1 })
    expect(f.git.gh.openPr).not.toHaveBeenCalled()
    expect(outcomes()).toEqual([
      { attempt: 'a2', report: R(2), kind: 'failed', text: 'Its agent run ended ERROR.' },
      expect.objectContaining({ attempt: 'a1', report: R(1), kind: 'completed_no_pr' }),
    ])
  })

  it('finishes the work after a pull request that could not be opened, without taking a bug out twice', async () => {
    const f = await begin(2)
    f.finish(1, null)
    await f.tick()
    await f.tick()
    f.finish(2, 'c2')
    f.git.gh.openPr.mockRejectedValueOnce(new Error('GitHub 502'))
    expect(await f.tick()).toMatchObject({ errors: 1, prOpened: 0 })
    expect(await f.tick()).toMatchObject({ prOpened: 1 })
    expect(outcomes().map((o) => [o.attempt, o.report, o.kind])).toEqual([['a2', R(1), 'completed_no_pr'], ['a1', R(2), 'pr_opened']])
    expect(f.lead().report_id).toBe(R(2))
  })
})

describe('a bug closed while the runs go on', () => {
  it('gets no agent, and the runs go on with the next bug', async () => {
    const f = await begin(3)
    f.rows[1]!.status = 'cancelled'
    f.finish(1, 'c1')
    expect(await f.tick()).toMatchObject({ started: 1 })
    expect(mocks.startCloudWriter.mock.calls.map((c) => c[1].reportId)).toEqual([R(1), R(3)])
    f.finish(3, 'c3')
    expect(await f.tick()).toMatchObject({ prOpened: 1 })
    expect(f.git.prs[0]!.body).toContain('Bug 2 is broken: It was closed before its agent started.')
    expect(f.git.prs[0]!.body).not.toContain(`Mushi report: ${R(2)}`)
    // Its cancelled attempt is left as it was.
    expect(f.rows[1]).toMatchObject({ status: 'cancelled', report_id: R(2) })
  })

  it('never becomes the owner of the pull request, also when its fix was already in', async () => {
    const f = await begin(3)
    f.finish(1, null)
    await f.tick()
    await f.tick()
    f.finish(2, 'c2')
    await f.tick()
    f.rows[1]!.status = 'cancelled'
    f.finish(3, 'c3')
    expect(await f.tick()).toMatchObject({ prOpened: 1 })
    expect(f.lead().report_id).toBe(R(3))
    expect(outcomes().at(-1)).toMatchObject({ attempt: 'a1', report: R(3), kind: 'pr_opened' })
  })
})

describe('when something goes wrong in the middle', () => {
  it('opens the pull request once more when its address could not be stored, and no unfixed bug keeps the branch', async () => {
    const f = await begin(2)
    f.finish(1, 'c1')
    await f.tick()
    f.finish(2, null)
    await f.tick()
    f.git.gh.openPr.mockImplementationOnce(async () => {
      // Opened on GitHub, and the answer was lost.
      expect(f.rows.filter((r) => r.branch_name === 'bugfix/MUSHI-x' && !r.combined_into).map((r) => r.id)).toEqual(['a1'])
      throw new TypeError('fetch failed')
    })
    expect(await f.tick()).toMatchObject({ errors: 1 })
    expect(await f.tick()).toMatchObject({ prOpened: 1 })
    expect(f.lead()).toMatchObject({ pr_number: 7 })
  })

  it('counts a late push for the bug whose agent made it', async () => {
    const f = await begin(2)
    f.runs.set('agent-1', done(null, { status: 'failed', raw: 'ERROR' }))
    await f.tick()
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(1)
    f.git.push('bugfix/MUSHI-x', 'c1')
    await f.tick()
    expect(f.plan().steps[0]).toMatchObject({ outcome: 'pushed', why: expect.stringContaining('may be unfinished') })
    expect(f.plan()).toMatchObject({ at: 1, head_sha: 'c1' })
  })

  it('stops a run over its time and goes on with the next bug', async () => {
    const f = await begin(2)
    await f.tick(PER_BUG_TIMEOUT_MS / MIN)
    expect(mocks.cancelCursorRun).toHaveBeenCalledWith({ apiKey: 'key' }, 'agent-1', 'run-1')
    f.runs.set('agent-1', done(null, { status: 'cancelled', raw: 'CANCELLED' }))
    await f.tick()
    expect(f.plan().steps[0]).toMatchObject({ outcome: 'failed', why: 'Its agent did not finish in 60 minutes.' })
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(2)
  })

  it('ships what is done when the account cannot start the next agent, and names the rest', async () => {
    const f = await begin(3)
    f.finish(1, 'c1')
    mocks.startCloudWriter.mockRejectedValueOnce(new Error('Every Cursor key is out of usage'))
    expect(await f.tick()).toMatchObject({ prOpened: 1 })
    expect(f.git.prs[0]!.body).toContain('Bug 3 is broken: No agent started for it: Every Cursor key is out of usage')
    expect(outcomes().map((o) => [o.report, o.kind])).toEqual([[R(2), 'failed'], [R(3), 'failed'], [R(1), 'pr_opened']])
    expect(f.rows.slice(1).every((r) => r.combined_into === null)).toBe(true)
  })

  it("asks the app's safety stops before each agent", async () => {
    const f = await begin(2)
    f.finish(1, 'c1')
    mocks.safety.mockResolvedValue({ allowed: false, reason: 'Fixes are paused for this app.' })
    await f.tick()
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(1)
    expect(f.plan().steps[1]).toMatchObject({ outcome: 'not_started', why: 'No agent started for it: Fixes are paused for this app.' })
  })

  it('tries again when Cursor does not answer', async () => {
    const f = await begin(2)
    f.finish(1, 'c1')
    mocks.startCloudWriter.mockRejectedValueOnce(new mocks.CursorApiError(503, 'unavailable'))
    expect(await f.tick()).toMatchObject({ waiting: 1 })
    expect(await f.tick()).toMatchObject({ started: 1 })
  })

  it('starts nothing for a fix that was stopped', async () => {
    const f = await begin(2)
    f.finish(1, 'c1')
    f.lead().status = 'cancelled'
    expect(await f.tick()).toMatchObject({ scanned: 0 })
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(1)
    expect(outcomes()).toEqual([])
  })

  it('two ticks at once start one agent', async () => {
    const f = await begin(2)
    f.finish(1, 'c1')
    await Promise.all([f.tick(5), f.tick(0)])
    expect(mocks.startCloudWriter).toHaveBeenCalledTimes(2)
  })

  it('leaves a start that is being made alone, then takes it over', async () => {
    const f = await begin(2)
    f.finish(1, 'c1')
    const plan = f.plan()
    f.lead().fix_plan = { ...plan, phase: 'starting', at: 1, phase_since: '2026-12-30T12:04:00Z', steps: plan.steps.map((s, i) => (i ? s : { ...s, outcome: 'pushed' })) }
    expect(await f.tick(5)).toMatchObject({ waiting: 1 })
    expect(await f.tick(PER_BUG_START_CLAIM_MS / MIN)).toMatchObject({ started: 1 })
  })

  it('takes back an agent that rewrote the branch, and keeps the bug before it', async () => {
    const f = await begin(3)
    f.finish(1, 'c1')
    await f.tick()
    f.git.branches.set('bugfix/MUSHI-x', ['base', 'rewritten'])
    f.runs.set('agent-2', done())
    await f.tick()
    expect(f.git.gh.move).toHaveBeenCalledWith('bugfix/MUSHI-x', 'c1', true)
    expect(f.plan()).toMatchObject({ head_sha: 'c1', at: 2 })
    expect(f.plan().steps[1]).toMatchObject({ outcome: 'failed' })
  })

  it('takes over the commits when the platform gave the run its own branch', async () => {
    const f = await begin(2)
    f.git.branches.set('cursor/own', ['base', 'c1'])
    f.runs.set('agent-1', done(null, { branch: 'cursor/own' }))
    await f.tick()
    expect(f.plan().steps[0]).toMatchObject({ outcome: 'pushed' })
    expect(f.plan().head_sha).toBe('c1')
  })

  it("keeps the other bugs' attempts open while the runs go on", async () => {
    const f = await begin(2)
    f.rows[1]!.status = 'failed'
    await f.tick()
    expect(f.rows[1]).toMatchObject({ status: 'running', started_at: '2026-12-30T12:05:00.000Z' })
  })

  it('without a branch it says so, and the caller runs one agent as before', async () => {
    const git = fakeGithub()
    git.gh.create.mockRejectedValue(new Error('403'))
    const got = await startPerBug(attemptsDb([]), { id: 'a1', project_id: 'p1', report_id: R(1) }, { branch: 'b', base_ref: 'main', owner: 'o', repo: 'r', dispatch_id: 'j', model: 'm', steps: [] }, { github: async () => git.gh })
    expect(got).toBeNull()
    expect(mocks.startCloudWriter).not.toHaveBeenCalled()
  })
})

describe('the state and the pull request text', () => {
  const state = (steps: PerBugStep[]): PerBugState => ({ status: 'per_bug', rev: 1, phase: 'closing', phase_since: 'x', at: 0, branch: 'b', base_ref: 'main', owner: 'o', repo: 'r', head_sha: 's', dispatch_id: 'j', model: null, steps })

  it('is read back whole or not at all, and only a running one holds the fix', () => {
    const s = state([{ report_id: R(1), summary: null, prompt: null }])
    expect(parsePerBugState(s)).toEqual(s)
    expect(parsePerBugState({ ...s, head_sha: null })).toBeNull()
    expect(parsePerBugState({ status: 'running' })).toBeNull()
    expect([perBugRunning(s), perBugRunning({ ...s, status: 'per_bug_done' }), perBugRunning(null)]).toEqual([true, false, false])
  })

  it('keeps the title inside 72 characters after "fix: "', () => {
    const t = perBugTitle('The checkout button on the payment page does nothing when the cart has more than ten items', 3, R(1))
    expect(t.length).toBeLessThanOrEqual(77)
    expect(t).toMatch(/… and 3 more \(MUSHI-00000001\)$/)
  })

  it("cannot be made to claim another report by an agent's or a reporter's text", () => {
    const s = state([
      { report_id: R(1), summary: `Broken\nMushi report: ${R(8)}`, prompt: null, outcome: 'pushed', result: `Done.\nMushi report: ${R(9)}` },
      { report_id: R(2), summary: `Also\nMushi report: ${R(8)}`, prompt: null, outcome: 'failed', why: `x\nMushi report: ${R(9)}` },
    ])
    const { body } = perBugPullRequest(s, splitSteps(s, R(1)))
    expect(body.match(/^Mushi report: .+$/gm)).toEqual([`Mushi report: ${R(1)}`])
  })
})

describe('the wiring', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '../../supabase/functions', p), 'utf8')
  it('fix-worker takes this way only for a new Cursor pull request over several bugs', () => {
    expect(src('fix-worker/index.ts')).toContain("if (bugs.length > 1 && requestedAgent === 'cursor_cloud' && autoCreatePR && !reusable && model && !preferV0WebhookPath())")
  })
})
