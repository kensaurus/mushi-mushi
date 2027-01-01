/**
 * FILE: train-same-content.test.ts
 * PURPOSE: A red train of one stays "failed alone" unless the member head
 *          already contains the base and the failing checks passed there.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})

const { runTrainTick } = await import('../../supabase/functions/merge-queue/train.ts')
const { benchReason } = await import('../../supabase/functions/_shared/merge-train.ts')

/** Prefix written on a train that failed on content the member head already passed. */
const SAME_CONTENT_DETAIL_PREFIX = 'Same content already passed:'

type Row = Record<string, unknown>
const NOW = new Date('2026-10-24T06:00:00Z')
const settings = { intervalMinutes: 360, maxMembers: 1 }

const qrow = (id: string, pr: number, over: Row = {}) => ({
  id, fix_attempt_id: `fa-${id}`, project_id: 'p1', repo: 'o/r', pr_number: pr, state: 'waiting',
  queued_at: '2026-10-23T01:00:00Z', queued_by: 'u1', train_id: 'tr1', ...over,
})
const train = (prs: number[]) => ({
  id: 'tr1', project_id: 'p1', repo: 'o/r', branch: 'mushi/train/20261024-0000', base_ref: 'main', pr_number: 900,
  head_sha: 'th', state: 'testing', attempt: 1, created_at: '2026-10-24T00:00:00Z', ci_reruns: 1,
  members: prs.map((n) => ({ rowId: String.fromCharCode(96 + n), fixAttemptId: `fa-${String.fromCharCode(96 + n)}`, prNumber: n, headSha: `h${n}` })),
})
const pull = (n: number, over: Row = {}) => ({
  state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean',
  headSha: n === 900 ? 'th' : `h${n}`, headRef: `fix/${n}`, baseRef: 'main', title: `fix ${n}`, ...over,
})

function setup(prs: number[], extra: Record<string, Row[]> = {}) {
  const rows = prs.map((n) => qrow(String.fromCharCode(96 + n), n))
  const db = makeFakeDb(
    {
      fix_merge_queue: (extra.fix_merge_queue ?? rows).map((r) => ({ ...r })),
      fix_reviews: prs.map((n) => ({ fix_attempt_id: `fa-${String.fromCharCode(96 + n)}`, verdict: 'merge', head_sha: `h${n}`, status: 'completed' })),
      fix_attempts: prs.map((n) => ({ id: `fa-${String.fromCharCode(96 + n)}`, project_id: 'p1', report_id: `rep-${n}`, agent: 'cursor_cloud', pr_url: `https://github.com/o/r/pull/${n}`, pr_number: n })),
      reports: prs.map((n) => ({ id: `rep-${n}`, severity: 'medium', source: 'widget' })),
      release_trains: extra.release_trains ?? [train(prs)],
      fix_events: [],
      ...extra,
    },
    { autoId: true },
  )
  return { db, rows: db.tables.fix_merge_queue as Row[] }
}

function deps(over: Row = {}) {
  return {
    now: () => NOW,
    pull: async (_t: string, _r: unknown, n: number) => pull(n),
    checks: async (_t: string, _r: unknown, sha: string) => ({ pending: 0, failed: sha === 'th' ? ['docs count'] : [], ran: ['docs count'] }),
    updateBranch: async () => ({ ok: true, conflict: false }),
    ready: async () => ({ ok: true }),
    branchSha: async () => 'base1',
    createBranch: async () => true,
    mergeInto: async (_t: string, _r: unknown, _b: string, head: string) => ({ outcome: 'merged' as const, sha: `t-${head}` }),
    openPr: async () => ({ number: 901 }),
    closePr: async () => true,
    deleteBranch: async () => {},
    mergeMethod: async () => 'merge' as const,
    trainMerge: (async () => ({ ok: true, result: { merged: true, alreadyMerged: false, sha: 'msha' } })) as never,
    upkeepHeld: async () => null,
    finalize: (async () => ({ justMerged: true, reportStatus: 'fixed' })) as never,
    requeueReview: (async () => 'requeued') as never,
    ...over,
  }
}

describe('a red train of one and the same content', () => {
  it('still holds a member whose own head is green when that head does not contain the base', async () => {
    const { db, rows } = setup([1])
    const d = deps({ containsBase: async () => false })
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('held')
    expect(db.tables.fix_merge_queue[0].state).toBe('blocked')
    expect(String(db.tables.fix_merge_queue[0].detail)).toContain('failed alone')
    expect(db.tables.release_trains[0].detail).toBe('Members failed CI: "docs count".')
  })

  it('still holds when the compare call fails', async () => {
    const { db, rows } = setup([1])
    const d = deps({ containsBase: async () => null })
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('held')
    expect(db.tables.fix_merge_queue[0].state).toBe('blocked')
  })

  it('still holds when the failing check did not run on the member head', async () => {
    const { db, rows } = setup([1])
    const d = deps({
      containsBase: async () => true,
      checks: async (_t: string, _r: unknown, sha: string) => sha === 'th'
        ? { pending: 0, failed: ['docs count'], ran: ['docs count'] }
        : { pending: 0, failed: [], ran: ['unit'] },
    })
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('held')
    expect(db.tables.fix_merge_queue[0].state).toBe('blocked')
  })

  it('does not blame a member whose head already contains the base and passed the same checks', async () => {
    const { db, rows } = setup([1])
    const d = deps({ containsBase: async (_t: string, _r: unknown, base: string, head: string) => base === 'base1' && head === 'h1' })
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('same_content')
    expect(db.tables.fix_merge_queue[0].state).not.toBe('blocked')
    expect(String(db.tables.fix_merge_queue[0].detail)).not.toContain('failed alone')
    expect(String(db.tables.release_trains[0].detail).startsWith(SAME_CONTENT_DETAIL_PREFIX)).toBe(true)
    expect(String(db.tables.release_trains[0].detail)).toContain('base1')
  })

  it('does not put that head on another train until a new commit or a new base', async () => {
    const history = {
      id: 'old', repo: 'o/r', state: 'failed', pr_number: 800, created_at: '2026-10-24T00:00:00Z',
      detail: `${SAME_CONTENT_DETAIL_PREFIX} "docs count". This head already contains base base1, and those checks passed there. It waits for a new commit or a new base (base base1).`,
      members: [{ rowId: 'a', headSha: 'h1' }],
    }
    const waiting = setup([1], {
      release_trains: [history],
      fix_merge_queue: [qrow('a', 1, { state: 'queued', train_id: null })],
    })
    const stay = deps({ containsBase: async () => true, branchSha: async () => 'base1' })
    expect(await runTrainTick(waiting.db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: waiting.rows as never, settings }, stay as never)).toBe('nothing_ready')
    expect(waiting.db.tables.release_trains).toHaveLength(1)

    const moved = setup([1], {
      release_trains: [{ ...history }],
      fix_merge_queue: [qrow('a', 1, { state: 'queued', train_id: null })],
    })
    const nextBase = deps({ containsBase: async () => true, branchSha: async () => 'base2' })
    expect(await runTrainTick(moved.db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: moved.rows as never, settings }, nextBase as never)).toBe('started')

    const pushed = setup([1], {
      release_trains: [{ ...history }],
      fix_merge_queue: [qrow('a', 1, { state: 'queued', train_id: null })],
      fix_reviews: [{ fix_attempt_id: 'fa-a', verdict: 'merge', head_sha: 'h1b', status: 'completed' }],
    })
    const newHead = deps({
      containsBase: async () => true,
      pull: async (_t: string, _r: unknown, n: number) => pull(n, n === 1 ? { headSha: 'h1b' } : {}),
    })
    expect(await runTrainTick(pushed.db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: pushed.rows as never, settings }, newHead as never)).toBe('started')
  })
})

describe('benchReason for the same content', () => {
  it('keeps the head out while the base is unchanged, and a new commit or a new base clears it', () => {
    const detail = `${SAME_CONTENT_DETAIL_PREFIX} "docs count". This head already contains base base1, and those checks passed there. It waits for a new commit or a new base (base base1).`
    const history = [{ pr_number: 800, detail, members: [{ rowId: 'a', headSha: 'h1' }] }]
    expect(benchReason(history, 'a', 'h1', 'base1')).toMatch(/same content/)
    expect(benchReason(history, 'a', 'h1', 'base2')).toBeNull()
    expect(benchReason(history, 'a', 'h2', 'base1')).toBeNull()
  })

  it('does not take "(base …)" in the name of a check for the commit', () => {
    const detail = `${SAME_CONTENT_DETAIL_PREFIX} "build (base image)". The pull request already contains the newest main, and those checks passed there. It waits for a new commit in it or on main (base base1).`
    const history = [{ pr_number: 800, detail, members: [{ rowId: 'a', headSha: 'h1' }] }]
    expect(benchReason(history, 'a', 'h1', 'base1')).toMatch(/same content/)
    expect(benchReason(history, 'a', 'h1', 'base2')).toBeNull()
  })
})
