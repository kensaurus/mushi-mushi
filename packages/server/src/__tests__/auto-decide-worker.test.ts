/**
 * FILE: packages/server/src/__tests__/auto-decide-worker.test.ts
 * PURPOSE: The "Decide for me" tick (ADR 0055) acts on what it decided: an
 *          approved PR joins the merge queue (never one a person took out), a
 *          held PR is closed with a comment and its report goes back to the
 *          fix lanes, the third failed PR parks the report, and a dry run
 *          writes nothing.
 */

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

import { runAutoDecide, type AutoDecideDeps } from '../../supabase/functions/merge-queue/auto-decide.ts'
import { createFakeDb, eqValue, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const NOW = new Date('2026-10-30T12:00:00Z')
const DAY_AGO = new Date(NOW.getTime() - 24 * 3600_000).toISOString()

interface Pr {
  id: string
  report: string
  n: number
  verdict: 'merge' | 'fix_first' | 'hold'
  fixesReport?: boolean
  agent?: string
  /** The AI review's risk and the files the PR changes; a small app fix unless said. */
  risk?: string | null
  files?: string[] | null
}

function scenario(prs: Pr[], opts: { queueRows?: Array<{ fix_attempt_id: string; state: string }>; earlierPrs?: Record<string, number>; repairing?: string[]; expectation?: unknown; ownerMerges?: boolean } = {}) {
  const attempts = prs.map((p) => ({
    id: p.id,
    project_id: 'p1',
    report_id: p.report,
    agent: p.agent ?? 'mcp',
    branch: `b-${p.id}`,
    commit_sha: 'h1',
    pr_url: `https://github.com/acme/app/pull/${p.n}`,
    pr_number: p.n,
    repo_id: null,
    summary: null,
    created_at: '2026-10-20T00:00:00Z',
    expectation: opts.expectation ?? null,
  }))
  const siblings = prs.flatMap((p) => [
    { id: p.id, report_id: p.report, pr_url: `u${p.n}`, pr_state: 'open', merged_at: null, created_at: '2026-10-20T00:00:00Z' },
    ...Array.from({ length: opts.earlierPrs?.[p.report] ?? 0 }, (_, i) => ({ id: `old-${p.report}-${i}`, report_id: p.report, pr_url: `old${i}`, pr_state: 'closed', merged_at: null, created_at: '2026-10-01T00:00:00Z' })),
  ])
  const reviews = prs.map((p) => ({
    id: `rv-${p.id}`,
    fix_attempt_id: p.id,
    status: 'completed',
    verdict: p.verdict,
    head_sha: 'h1',
    fixes_report: p.fixesReport ?? true,
    risk: p.risk === undefined ? 'low' : p.risk,
    skip_reason: null,
    completed_at: DAY_AGO,
    comment_url: `https://github.com/acme/app/pull/${p.n}#issuecomment-1`,
    created_at: DAY_AGO,
  }))
  const { db, queries } = createFakeDb((q: FakeQuery) => {
    if (q.table === 'project_settings') return q.columns === 'owner_merges_only' ? { data: { owner_merges_only: opts.ownerMerges === true } } : { data: [{ project_id: 'p1' }] }
    if (q.table === 'fix_attempts' && q.op === 'select') {
      if (q.columns?.startsWith('id, project_id, report_id, agent')) return { data: attempts }
      if (q.columns?.startsWith('id, report_id, pr_url')) return { data: siblings }
      return { data: null, count: 0 }
    }
    if (q.table === 'fix_merge_queue' && q.op === 'select') return { data: opts.queueRows ?? [] }
    if (q.table === 'fix_reviews') return { data: reviews }
    if (q.table === 'fix_review_followups') return { data: (opts.repairing ?? []).map((id) => ({ fix_attempt_id: id })) }
    if (q.table === 'reports' && q.op === 'select') return { data: prs.map((p) => ({ id: p.report, status: 'fixing' })) }
    return { data: null }
  })
  const closed: Array<{ n: number; comment: string }> = []
  const deps: AutoDecideDeps = {
    now: () => NOW,
    token: async () => 'tok',
    pull: async (_t, _r, n) => ({ number: n, draft: false, state: 'open', merged: false, headSha: 'h1', htmlUrl: null, headRef: null, baseRef: 'main' }),
    checks: async () => ({ pending: 0, failed: [], ran: ['test'] }),
    closePr: async (_t, _r, n, comment) => {
      closed.push({ n, comment })
    },
    requeueReview: vi.fn(async () => 'requeued' as const),
    files: async (_t, _r, n) => {
      const p = prs.find((x) => x.n === n)
      return p?.files === null ? null : { files: (p?.files ?? ['src/app/page.tsx']).map((filename) => ({ filename })), complete: true }
    },
  }
  return { db, queries, deps, closed }
}

// 2026-12-07: a person's own pull request that Mushi adopted as a fix is theirs to merge or close.
describe("a person's own pull request", () => {
  it('is never queued, closed or redone; the decision says what Mushi thinks', async () => {
    for (const [verdict, thinks] of [['merge', /says merge/], ['hold', /would not merge it as it is/]] as const) {
      for (const earlier of [0, 5]) {
        const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict, agent: 'outside' }], { earlierPrs: { r1: earlier } })
        const out = await runAutoDecide(s.db, s.deps)
        expect(out.tally, `${verdict} ${earlier}`).toEqual({ wait: 1 })
        expect(out.decisions[0]!.reason).toMatch(/^A person opened this pull request, so it is theirs to merge or close./)
        expect(out.decisions[0]!.reason).toMatch(thinks)
        expect(s.closed).toEqual([])
        expect(findQueries(s.queries, 'fix_merge_queue', 'upsert')).toEqual([])
        expect(findQueries(s.queries, 'reports', 'update')).toEqual([])
      }
    }
  })
  it("is not closed when Mushi's own pull request is further along, and a new commit is still reviewed", async () => {
    const two = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'fix_first', agent: 'outside' }, { id: 'f2', report: 'r1', n: 12, verdict: 'merge' }])
    await runAutoDecide(two.db, two.deps)
    expect(two.closed.map((c) => c.n)).not.toContain(11)
    const moved = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge', agent: 'outside' }])
    const pull = moved.deps.pull
    moved.deps.pull = async (...a) => ({ ...(await pull(...a))!, headSha: 'h2' })
    expect((await runAutoDecide(moved.db, moved.deps)).tally).toEqual({ rereview: 1 })
  })
})

describe('runAutoDecide', () => {
  it('queues an approved PR without overwriting a row a person took out', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }])
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ queue: 1 })
    const up = findQueries(s.queries, 'fix_merge_queue', 'upsert')[0]
    expect(up.payload).toMatchObject({ fix_attempt_id: 'f1', state: 'queued', queued_by: null, repo: 'acme/app', pr_number: 11 })
    expect(up.options).toEqual({ onConflict: 'fix_attempt_id', ignoreDuplicates: true })
    expect(s.closed).toEqual([])
  })

  it('never queues an approved PR where only the owner merges', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }], { ownerMerges: true })
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ wait: 1 })
    expect(out.decisions[0]!.reason).toMatch(/^Only the owner merges in this app/)
    expect(findQueries(s.queries, 'fix_merge_queue', 'upsert')).toEqual([])
  })

  // 2026-12-03: it queued agents' drafts, and the queue marked them ready and merged them.
  it('does not queue an approved draft; once GitHub says it is ready, it does', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }])
    const ready = s.deps.pull
    s.deps.pull = async (...a) => ({ ...(await ready(...a))!, draft: true })
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ wait: 1 })
    expect(out.decisions[0].reason).toMatch(/draft/)
    expect(findQueries(s.queries, 'fix_merge_queue', 'upsert')).toEqual([])

    s.deps.pull = ready
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ queue: 1 })
  })

  // ADR 0102: "Decide for me" queues only what the quality gate lets ship.
  it('holds an approved PR the quality gate stops: neither queued nor closed, one event', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }])
    const seen: string[] = []
    s.deps.quality = async (_db, a, _t, _r, head) => {
      seen.push(`${a.id}@${head}`)
      return { gateOn: true, row: { verdict: 'hold', reasons: ['/ scored 8 before and 6 with this change.'], approvedAt: null } }
    }
    const out = await runAutoDecide(s.db, s.deps)
    expect(seen).toEqual(['f1@h1'])
    expect(out.tally).toEqual({ hold_quality: 1 })
    expect(out.decisions[0].reason).toContain('quality gate holds it: / scored 8 before and 6')
    expect(findQueries(s.queries, 'fix_merge_queue', 'upsert')).toEqual([])
    expect(s.closed).toEqual([])
    const ev = findQueries(s.queries, 'fix_events', 'insert')
    expect(ev).toHaveLength(1)
    expect(ev[0].payload).toMatchObject({ label: 'Held by the quality gate', dedupe_key: 'auto-decide:f1:hold_quality:h1' })
  })

  it('queues a needs-you PR once a person approved that head, and waits while the gate has no verdict', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }])
    s.deps.quality = async () => ({ gateOn: true, row: null })
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ wait: 1 })
    s.deps.quality = async () => ({ gateOn: true, row: { verdict: 'needs_you', reasons: ['composer-2.5 changed a screen'], approvedAt: '2026-10-30T11:00:00Z' } })
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ queue: 1 })
  })

  it('with the gate off for the app, decides as before', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }])
    s.deps.quality = async () => ({ gateOn: false, row: null })
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ queue: 1 })
  })

  it('leaves a PR the queue already knows (queued, merged or removed by a person)', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'merge' }], { queueRows: [{ fix_attempt_id: 'f1', state: 'removed' }] })
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.decisions).toEqual([])
    expect(findQueries(s.queries, 'fix_merge_queue', 'upsert')).toEqual([])
  })

  it('closes a held PR with the reason and hands its report back to the fix lanes', async () => {
    const s = scenario([{ id: 'f2', report: 'r2', n: 12, verdict: 'hold', fixesReport: false }])
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ close_redo: 1 })
    expect(s.closed[0].n).toBe(12)
    expect(s.closed[0].comment).toContain('does not fix the report')
    expect(s.closed[0].comment).toContain('#issuecomment-1')
    expect(findQueries(s.queries, 'fix_attempts', 'update').some((q) => (q.payload as { pr_state?: string }).pr_state === 'closed')).toBe(true)
    const back = findQueries(s.queries, 'reports', 'update')[0]
    expect(back.payload).toMatchObject({ status: 'classified' })
    expect(eqValue(back, 'status')).toBe('fixing')
  })

  it('never records a PR closed, or hands its report back, when GitHub refused to close it', async () => {
    const s = scenario([{ id: 'f2', report: 'r2', n: 12, verdict: 'hold', fixesReport: false }])
    s.deps.closePr = async () => false
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.decisions.at(-1)?.reason).toContain('GitHub did not close the pull request')
    expect(findQueries(s.queries, 'fix_attempts', 'update').some((q) => (q.payload as { pr_state?: string }).pr_state === 'closed')).toBe(false)
    expect(findQueries(s.queries, 'reports', 'update')).toEqual([])
    expect(findQueries(s.queries, 'fix_events', 'insert')).toEqual([])
  })

  it('parks the report on its third failed PR instead of trying again', async () => {
    const s = scenario([{ id: 'f3', report: 'r3', n: 13, verdict: 'hold' }], { earlierPrs: { r3: 2 } })
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ close_park: 1 })
    expect(findQueries(s.queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'triaged' })
  })

  it('a dry run decides every PR and writes nothing', async () => {
    const s = scenario([
      { id: 'f1', report: 'r1', n: 11, verdict: 'merge' },
      { id: 'f2', report: 'r2', n: 12, verdict: 'hold' },
    ])
    const out = await runAutoDecide(s.db, s.deps, { projectId: 'p1', dryRun: true })
    expect(out.decisions.map((d) => d.decision)).toEqual(['queue', 'close_redo'])
    expect(s.queries.filter((q) => q.op !== 'select')).toEqual([])
    expect(s.closed).toEqual([])
  })

  it('closes the weaker of two open PRs for one report as superseded, without a redo', async () => {
    const s = scenario([
      { id: 'keep', report: 'r9', n: 21, verdict: 'merge' },
      { id: 'drop', report: 'r9', n: 22, verdict: 'hold' },
    ])
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.decisions.find((d) => d.fixAttemptId === 'drop')?.decision).toBe('close_superseded')
    expect(out.decisions.find((d) => d.fixAttemptId === 'keep')?.decision).toBe('queue')
    expect(findQueries(s.queries, 'reports', 'update')).toEqual([])
  })
})

// Owner's choice, 2026-12-17: high-risk fixes always wait for the owner. Decide for me had closed one that held a
// committed secret's removal, off his reading list, six hours after its review.
describe('a fix that waits for a person is never closed', () => {
  const waits = async (pr: Partial<Pr>, opts: Parameters<typeof scenario>[1] = {}) => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'hold', ...pr }], opts)
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ wait: 1 })
    expect(s.closed).toEqual([])
    expect(findQueries(s.queries, 'reports', 'update')).toEqual([])
    expect(findQueries(s.queries, 'fix_events', 'insert')).toEqual([])
    return out.decisions[0]!.reason
  }

  it.each([
    ['server functions', ['supabase/functions/push/index.ts']],
    ['a migration', ['supabase/migrations/20261216120000_x.sql', 'src/app/page.tsx']],
    ['payments', ['src/app/checkout/stripe.ts']],
  ])('%s, though the review called it low risk', async (_name, files) => {
    expect(await waits({ files, risk: 'low' })).toMatch(/^This fix is high risk, so it waits for a person to read it\./)
  })

  it('also when its report spent its fix budget, or the review only asked for changes days ago', async () => {
    await waits({ files: ['src/lib/auth/session.ts'] }, { earlierPrs: { r1: 5 } })
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'fix_first', files: ['package.json'] }])
    s.deps.now = () => new Date('2026-11-05T12:00:00Z')
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ wait: 1 })
    expect(s.closed).toEqual([])
  })

  it('a review that said high risk, and a risk nobody could tell, wait too: unknown is never low', async () => {
    expect(await waits({ risk: 'high' })).toMatch(/high risk/)
    expect(await waits({ risk: null })).toMatch(/could not tell how risky/)
    expect(await waits({ files: null })).toMatch(/could not tell how risky/)
    // GitHub's list could not be read: the stored contract answers.
    expect(await waits({ files: null }, { expectation: { version: 1, risk: 'high' } })).toMatch(/high risk/)
  })

  it('a medium-risk hold keeps its old rule: closed after the grace, its report back in line', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'hold', risk: 'med' }])
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ close_redo: 1 })
  })

  it('still closes one whose report is done or that a better pull request replaced', async () => {
    const s = scenario([
      { id: 'keep', report: 'r9', n: 21, verdict: 'merge' },
      { id: 'drop', report: 'r9', n: 22, verdict: 'hold', files: ['package.json'] },
    ])
    expect((await runAutoDecide(s.db, s.deps)).decisions.find((d) => d.fixAttemptId === 'drop')?.decision).toBe('close_superseded')
  })
})

describe('a low-risk fix the review holds', () => {
  it('is not closed while an agent is making the changes', async () => {
    const s = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'hold' }], { repairing: ['f1'] })
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ wait: 1 })
    expect(out.decisions[0]!.reason).toMatch(/an agent is making the changes/)
  })

  it('is closed and its report goes back in line once the tries are over; after two fixes it stops', async () => {
    const back = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'hold' }])
    expect((await runAutoDecide(back.db, back.deps)).tally).toEqual({ close_redo: 1 })
    expect(findQueries(back.queries, 'reports', 'update')[0]!.payload).toMatchObject({ status: 'classified' })
    const second = scenario([{ id: 'f1', report: 'r1', n: 11, verdict: 'hold' }], { earlierPrs: { r1: 1 } })
    expect((await runAutoDecide(second.db, second.deps)).tally).toEqual({ close_park: 1 })
    expect(findQueries(second.queries, 'reports', 'update')[0]!.payload).toMatchObject({ status: 'triaged' })
  })
})

describe('runAutoDecide with red CI', () => {
  const onMaster = async (_t: string, _r: unknown, n: number) => ({ number: n, draft: false, state: 'open', merged: false, headSha: 'h1', htmlUrl: null, headRef: null, baseRef: 'master' })

  it('never closes an approved PR whose only failures also fail on the base branch', async () => {
    const s = scenario([{ id: 'f5', report: 'r5', n: 15, verdict: 'merge' }])
    s.deps.pull = onMaster
    s.deps.baseSha = async () => 'base'
    s.deps.checks = async (_t, _r, sha) => (sha === 'base' ? { pending: 0, failed: ['deno check'], ran: ['deno check'] } : { pending: 0, failed: ['deno check'], ran: ['deno check', 'test'] })
    s.deps.now = () => new Date('2026-11-02T12:00:00Z')
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ queue: 1 })
    expect(s.closed).toEqual([])
  })

  it('closes an approved PR whose own CI stayed red past the repair window', async () => {
    const s = scenario([{ id: 'f6', report: 'r6', n: 16, verdict: 'merge' }])
    s.deps.pull = onMaster
    s.deps.baseSha = async () => 'base'
    s.deps.checks = async (_t, _r, sha) => (sha === 'base' ? { pending: 0, failed: [], ran: ['deno check'] } : { pending: 0, failed: ['deno check'], ran: ['deno check'] })
    // The scenario's reviews are a day old, inside the 48 h repair window: wait first.
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ wait: 1 })
    s.deps.now = () => new Date('2026-11-02T12:00:00Z')
    expect((await runAutoDecide(s.db, s.deps)).tally).toEqual({ close_redo: 1 })
  })
})
