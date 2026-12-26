/**
 * FILE: packages/server/src/__tests__/upkeep-after-the-queue.test.ts
 * PURPOSE: Upkeep (ADR 0161) in the places that act on fixes by themselves:
 *            - "Decide for me" neither queues nor closes it, and decides nothing while it cannot tell;
 *            - a merge or a close is written down, but tells nobody, is not metered and never opens a bug again;
 *            - no worker takes its conflict, no follow-up and no proof check starts on it;
 *            - the queue offers a run to take along once, and only where a yes would work;
 *            - a train asks beforehand whether assertions left, and says why they did.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.hoisted(() => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
})
const told = vi.hoisted(() => ({ plugin: vi.fn(async () => undefined), team: vi.fn(async () => undefined), reporter: vi.fn(async () => undefined), product: vi.fn(async () => undefined), funnel: vi.fn(async () => undefined), files: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: told.plugin }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: told.team }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: told.reporter }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: told.product }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', async (original) => ({ ...(await original<object>()), emitFunnelStep: told.funnel }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/github.ts', async (original) => ({ ...(await original<object>()), fetchPullRequestFiles: told.files }))

import { finalizeFixClosedUnmerged, finalizeFixMerge, reconcileStuckFixingReports } from '../../supabase/functions/_shared/fix-merge.ts'
import { FOLLOWUP_CLOUD_AGENTS } from '../../supabase/functions/_shared/review-followup.ts'
import { upkeepHeld } from '../../supabase/functions/_shared/upkeep-held.ts'
import { UPKEEP_AGENT } from '../../supabase/functions/_shared/upkeep-link.ts'
import { upkeepOffers } from '../../supabase/functions/_shared/upkeep-offer.ts'
import { claimConflict } from '../../supabase/functions/_shared/work-conflicts.ts'
import { runAutoDecide } from '../../supabase/functions/merge-queue/auto-decide.ts'

const [APP, RUN, FIX, REPORT] = ['app-1', 'run-1', 'fix-1', 'rep-1']
const LONG_AGO = '2026-01-01T00:00:00.000Z'
let down: string | null = null
const asked: string[] = []
/** A database from before the migration: the table is there, its new column is not. */
let noColumn = false
type Db = Parameters<typeof finalizeFixMerge>[0]
const tables = (db: unknown) => (db as { table(t: string): Row[] }).table.bind(db) as (t: string) => Row[]

/** One upkeep pull request and one fix of a bug, both open. */
function app(over: { upkeep?: Row; fix?: Row } = {}) {
  const db = makeFakeDb({}, { autoId: true, failRead: (t) => (asked.push(t), t === down ? 'canceling statement due to statement timeout' : noColumn && t === 'skill_runs' ? { code: '42703', message: 'column skill_runs.kind does not exist' } : null) })
  const t = tables(db)
  t('skill_runs').push({ id: RUN, project_id: APP, kind: 'upkeep', status: 'collecting', end_as: 'pull_request', current_report_id: RUN })
  const pr = (n: number) => ({ project_id: APP, status: 'completed', branch: `b${n}`, commit_sha: 'a'.repeat(40), pr_url: `https://github.com/me/app/pull/${n}`, pr_number: n, pr_state: 'open', merged_at: null, shipped_at: null, combined_into: null, created_at: LONG_AGO, auto_decide_checked_at: null })
  t('fix_attempts').push({ ...pr(1), id: RUN, report_id: RUN, agent: UPKEEP_AGENT, ...over.upkeep }, { ...pr(2), id: FIX, report_id: REPORT, agent: 'cursor_cloud', ...over.fix })
  const report = (n: number) => ({ project_id: APP, status: 'fixing', category: 'other', severity: 'low', source: 'widget', reporter_token_hash: 'someone', fix_pr_url: `https://github.com/me/app/pull/${n}`, custom_metadata: null, updated_at: LONG_AGO })
  t('reports').push({ ...report(1), id: RUN, source: 'skill_run' }, { ...report(2), id: REPORT })
  t('project_settings').push({ project_id: APP, auto_decide_enabled: true, upkeep_enabled: true, owner_merges_only: false })
  return { db: db as unknown as Db, t, attempt: (id: string) => t('fix_attempts').find((r) => r.id === id) as never, report: (id: string) => t('reports').find((r) => r.id === id)! }
}
const heard = () => [told.plugin, told.team, told.reporter, told.product, told.funnel].reduce((n, f) => n + f.mock.calls.length, 0)

beforeEach(() => {
  down = null
  asked.length = 0
  noColumn = false
  vi.clearAllMocks()
})

describe('after a merge', () => {
  const merge = (db: Db, attempt: never) => finalizeFixMerge(db, attempt, { prUrl: 'https://github.com/me/app/pull/1', prNumber: 1, source: 'merge_queue' })
  it('upkeep is written down as merged and fixed, with no notice, no meter and no first fix', async () => {
    const a = app()
    expect(await merge(a.db, a.attempt(RUN))).toMatchObject({ justMerged: true, reportStatus: 'fixed' })
    expect(a.attempt(RUN)).toMatchObject({ pr_state: 'merged' })
    expect(a.report(RUN).status).toBe('fixed')
    expect(a.t('usage_events')).toEqual([])
    expect(heard()).toBe(0)
  })
  it('a fix of a bug does all of it, and is the first one also when upkeep merged before', async () => {
    const a = app({ upkeep: { pr_state: 'merged', merged_at: LONG_AGO, shipped_at: LONG_AGO } })
    await merge(a.db, a.attempt(FIX))
    expect(a.t('usage_events').map((u) => u.event_name)).toEqual(['fixes_succeeded'])
    await vi.waitFor(() => expect(told.funnel).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ step: 'first_fix_merged' })))
    expect([told.plugin, told.team, told.reporter, told.product].map((f) => f.mock.calls.length > 0)).toEqual([true, true, true, true])
  })
  it('a name alone makes no upkeep, and a link that cannot be read counts as upkeep', async () => {
    const named = app({ fix: { agent: UPKEEP_AGENT } })
    await merge(named.db, named.attempt(FIX))
    expect(named.t('usage_events')).toHaveLength(1)
    down = 'skill_runs'
    const unread = app()
    await merge(unread.db, unread.attempt(RUN))
    expect(unread.t('usage_events')).toEqual([])
  })
})

describe('after a close without a merge', () => {
  it('the report of upkeep is dismissed without a word, and the one of a bug goes back', async () => {
    const a = app()
    expect(await finalizeFixClosedUnmerged(a.db, a.attempt(RUN), { source: 'webhook' })).toMatchObject({ justClosed: true, reportStatus: 'dismissed' })
    expect(a.report(RUN)).toMatchObject({ status: 'dismissed', custom_metadata: null })
    expect(told.plugin).not.toHaveBeenCalled()
    await finalizeFixClosedUnmerged(a.db, a.attempt(FIX), { source: 'webhook' })
    expect(a.report(REPORT).status).toBe('classified')
    expect(told.plugin).toHaveBeenCalledTimes(1)
  })
  it('the repair of bugs that are stuck in Fixing dismisses it as well', async () => {
    const a = app({ upkeep: { pr_state: 'closed' }, fix: { pr_state: 'closed' } })
    expect(await reconcileStuckFixingReports(a.db)).toMatchObject({ reverted: 2 })
    expect([a.report(RUN).status, a.report(REPORT).status]).toEqual(['dismissed', 'classified'])
    expect(told.plugin).toHaveBeenCalledTimes(1)
  })
  it('and waits while the fix of an upkeep report is not written yet, or nobody can say what it is', async () => {
    const a = app({ fix: { pr_state: 'closed' } })
    a.t('fix_attempts').shift()
    a.report(RUN).custom_metadata = { source: 'upkeep' }
    expect(await reconcileStuckFixingReports(a.db)).toMatchObject({ reverted: 1 })
    expect(a.report(RUN).status).toBe('fixing')
    down = 'skill_runs'
    const b = app({ upkeep: { pr_state: 'closed' }, fix: { pr_state: 'closed' } })
    // The report of a bug goes back all the same, and the one of upkeep says why it waits.
    expect(await reconcileStuckFixingReports(b.db)).toMatchObject({ reverted: 1, flagged: 1 })
    expect([b.report(RUN).status, b.report(REPORT).status]).toEqual(['fixing', 'classified'])
    expect(b.report(RUN).processing_error).toBe('Mushi Mushi could not check this upkeep pull request just now. It looks again on its next run.')
  })
  it('and never asks about upkeep where there is none, nor sends a bug back while its fixes cannot be read', async () => {
    const a = app({ fix: { pr_state: 'closed' } })
    a.t('fix_attempts').shift()
    a.t('reports').shift()
    asked.length = 0
    expect(await reconcileStuckFixingReports(a.db)).toMatchObject({ reverted: 1 })
    expect(asked).not.toContain('skill_runs')
    down = 'fix_attempts'
    const b = app({ fix: { pr_state: 'closed' } })
    expect(await reconcileStuckFixingReports(b.db)).toMatchObject({ reverted: 0 })
    expect(b.report(REPORT).status).toBe('fixing')
  })
})

describe('"Decide for me"', () => {
  const approved = (a: ReturnType<typeof app>, verdict = 'merge') => {
    for (const id of [RUN, FIX]) a.t('fix_reviews').push({ id: `rv-${id}`, fix_attempt_id: id, status: 'completed', verdict, head_sha: 'h1', fixes_report: true, risk: 'low', skip_reason: null, completed_at: LONG_AGO, created_at: LONG_AGO, needs_human_decision: null, possibly_already_fixed: false })
    const asked: number[] = []
    const deps = {
      token: async () => 't',
      pull: async (_t: string, _r: unknown, n: number) => (asked.push(n), { number: n, draft: false, state: 'open', merged: false, headSha: 'h1', htmlUrl: null, headRef: null, baseRef: 'main' }),
      checks: async () => ({ pending: 0, failed: [], ran: ['test'] }),
      closePr: vi.fn(async () => undefined),
      requeueReview: vi.fn(async () => 'requeued'),
      files: async () => ({ files: [{ filename: 'src/a.ts' }], complete: true }),
    }
    return { deps: deps as never, closePr: deps.closePr, asked }
  }
  it.each(['merge', 'hold'])('leaves upkeep to a person, whatever the review says (%s)', async (verdict) => {
    const a = app()
    const { deps, asked } = approved(a, verdict)
    const { decisions } = await runAutoDecide(a.db as never, deps)
    expect(decisions.find((d) => d.fixAttemptId === RUN)).toMatchObject({ decision: 'wait', reason: 'This is upkeep: only a person sends it on or closes it.' })
    expect(asked).toEqual([2])
    expect(a.attempt(RUN)).toMatchObject({ pr_state: 'open' })
    expect(a.t('fix_merge_queue').map((q) => q.fix_attempt_id)).toEqual(verdict === 'merge' ? [FIX] : [])
  })
  it('goes on with the fixes while the link of upkeep cannot be read, and leaves upkeep alone', async () => {
    down = 'skill_runs'
    const a = app()
    const { deps } = approved(a)
    await runAutoDecide(a.db as never, deps)
    expect(a.t('fix_merge_queue').map((q) => q.fix_attempt_id)).toEqual([FIX])
  })
  it('never asks about upkeep in an app that has none', async () => {
    const a = app()
    a.t('fix_attempts').shift()
    const { deps } = approved(a)
    await runAutoDecide(a.db as never, deps)
    expect(asked).not.toContain('skill_runs')
  })
  it('goes on deciding about fixes on a database from before the migration', async () => {
    noColumn = true
    const a = app({ upkeep: { agent: 'cursor_cloud' } })
    const { deps } = approved(a)
    await runAutoDecide(a.db as never, deps)
    expect(a.t('fix_merge_queue').map((q) => q.fix_attempt_id).sort()).toEqual([FIX, RUN])
  })
})

describe('agents', () => {
  it('none that starts by itself works on it', () => {
    expect(FOLLOWUP_CLOUD_AGENTS).not.toContain(UPKEEP_AGENT)
    const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions', f), 'utf8')
    expect(read('fix-verifier/index.ts')).toContain("const VERIFIED_FIX_AGENTS: ReadonlySet<string> = new Set([...DISPATCHABLE_CLOUD_AGENTS, ...FIX_WORKER_AGENTS, 'mcp'])")
    for (const list of ['DISPATCHABLE_CLOUD_AGENTS', 'FIX_WORKER_AGENTS']) {
      expect(new RegExp(`export const ${list}[^=]*= (?:new Set\\()?\\[([^\\]]*)\\]`).exec(read('_shared/agent-adapters.ts'))?.[1]).not.toMatch(/upkeep|undefined/)
    }
  })
  it('a worker lane for conflicts takes the conflict of a fix and never the one of upkeep', async () => {
    const lane = { id: 'lane', host_id: 'host', project_id: APP, name: 'conflicts', repo: 'me/app' } as never
    const claim = async (ids: string[]) => {
      const a = app()
      ids.forEach((id, i) => a.t('fix_merge_queue').push({ id: `q-${id}`, fix_attempt_id: id, project_id: APP, repo: 'me/app', pr_number: i + 1, state: 'blocked', detail: 'Merge conflict: x', head_sha: 'a'.repeat(40), conflict_agents: 0, cursor_agent_id: null, local_claim_id: null, claimed_until: null, queued_at: `2026-01-0${i + 1}T00:00:00Z` }))
      return { a, got: await claimConflict(a.db as never, lane, new Date('2026-01-05T00:00:00Z'), '2026-01-05T01:00:00Z') }
    }
    expect((await claim([RUN, FIX])).got).toMatchObject({ claim: { fixAttemptId: FIX } })
    const alone = await claim([RUN])
    expect(alone.got).toEqual({ reason: expect.stringMatching(/^Merge conflict: no agent works on an upkeep pull request by itself/) })
    expect(alone.a.t('work_claims')).toEqual([])
    asked.length = 0
    expect((await claim([FIX])).got).toMatchObject({ claim: { fixAttemptId: FIX } })
    expect(asked).not.toContain('skill_runs')
    down = 'skill_runs'
    expect((await claim([RUN, FIX])).got).toMatchObject({ claim: { fixAttemptId: FIX } })
  })
})

describe('upkeep that can come along with the fixes', () => {
  const C = 'a'.repeat(40)
  let n = 0
  const job = (state: string, lines: number) => ({ skill_run_id: RUN, job: ++n, state, commit_sha: state === 'refused' ? 'f'.repeat(40) : C, branch: 'b', server_check: { lines }, machine_proof: null })
  /** A run that is still collecting: no report, no fix. */
  const open = (run: Row = {}, settings: Row = {}) => {
    const a = app()
    a.t('fix_attempts').shift()
    Object.assign(a.t('skill_runs')[0]!, { end_as: null, current_report_id: null, base_sha: 'e'.repeat(40), ...run })
    Object.assign(a.t('project_settings')[0]!, settings)
    a.t('skill_run_rounds').push(job('accepted', 30), job('machine_only', 12), job('refused', 500))
    return a
  }
  const offers = (a: ReturnType<typeof app>) => upkeepOffers(a.db as never, [APP])
  it('is offered with its size and with the press that works', async () => {
    expect(await offers(open())).toEqual([{ projectId: APP, runId: RUN, changes: 2, lines: 42, press: 'close', pullRequest: null, commit: C, jobOpen: false }])
    const busy = open()
    busy.t('skill_run_rounds').push(job('held', 0))
    expect(await offers(busy)).toMatchObject([{ jobOpen: true }])
    const opened = app()
    opened.t('skill_run_rounds').push(job('accepted', 30))
    opened.t('skill_runs')[0]!.head_sha = 'b'.repeat(40)
    expect(await offers(opened)).toEqual([{ projectId: APP, runId: RUN, changes: 1, lines: 30, press: 'queue', pullRequest: 1, commit: 'b'.repeat(40), jobOpen: false }])
    // Once the queue has looked at it, its row names the commit, also after somebody took it out.
    opened.t('fix_merge_queue').push({ fix_attempt_id: RUN, state: 'removed', queued_by: 'u1', head_sha: 'c'.repeat(40) })
    expect(await offers(opened)).toMatchObject([{ commit: 'c'.repeat(40) }])
  })
  it('is offered again when its row waits for a new press', async () => {
    const waits = (row: Row) => {
      const a = app()
      a.t('skill_run_rounds').push(job('accepted', 30))
      a.t('fix_merge_queue').push({ fix_attempt_id: RUN, head_sha: C, ...row })
      return offers(a)
    }
    // Whatever stands on the row: nobody has sent it on.
    for (const row of [{ state: 'blocked', detail: 'Will retry: fetch failed' }, { state: 'queued', detail: 'Put back in the queue.' }]) {
      expect(await waits({ ...row, queued_by: null })).toMatchObject([{ press: 'queue', pullRequest: 1, commit: C }])
      expect(await waits({ ...row, queued_by: 'u1' })).toEqual([])
    }
    expect(await waits({ state: 'merged', queued_by: null })).toEqual([])
  })
  it('is not offered when it comes along already, or when a yes would be refused', async () => {
    expect(await offers(open({ end_as: 'release' }))).toEqual([])
    expect(await offers(open({ status: 'done' }))).toEqual([])
    expect(await offers(open({}, { upkeep_enabled: false }))).toEqual([])
    expect(await offers(open({}, { owner_merges_only: true }))).toEqual([])
    const queued = app()
    queued.t('skill_run_rounds').push(job('accepted', 30))
    queued.t('fix_merge_queue').push({ fix_attempt_id: RUN, state: 'queued', queued_by: 'u1' })
    expect(await offers(queued)).toEqual([])
    const nothing = open()
    nothing.t('skill_run_rounds').length = 0
    expect(await offers(nothing)).toEqual([])
    down = 'skill_run_rounds'
    expect(await offers(open())).toEqual([])
  })
})

describe('assertions that left with removed code', () => {
  const ask = (a: ReturnType<typeof app>) => upkeepHeld(a.db as never, { projectId: APP, fixAttemptId: RUN, prNumber: 1 }, 't', { owner: 'me', repo: 'app' })
  const test = { filename: 'src/old.test.ts', status: 'modified', additions: 0, deletions: 1, patch: "@@ -1,2 +1,1 @@\n it('a', () => {\n-  expect(old()).toBe(1)" }
  it('hold it back and say why; without them it may ride; unread files wait', async () => {
    const a = app()
    a.t('skill_run_rounds').push({ skill_run_id: RUN, job: 1, state: 'accepted', server_check: { removedAssertions: [{ file: 'src/old.test.ts', names: ['old'], count: 1 }] }, machine_proof: null })
    told.files.mockResolvedValueOnce({ files: [test], complete: true })
    const held = await ask(a)
    expect(held).toMatchObject({ wait: false })
    expect(held!.detail).toMatch(/^It stays out of release trains: The PR removes assertions from/)
    expect(held!.detail).toMatch(/`?old`?/)
    told.files.mockResolvedValueOnce({ files: [{ filename: 'src/a.ts', status: 'modified', additions: 0, deletions: 1, patch: '@@ -1,2 +1,1 @@\n a\n-b' }], complete: true })
    expect(await ask(a)).toBeNull()
    told.files.mockResolvedValueOnce(null)
    expect(await ask(a)).toMatchObject({ wait: true })
  })
})
