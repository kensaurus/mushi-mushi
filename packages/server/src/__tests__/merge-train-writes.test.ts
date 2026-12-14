/**
 * FILE: packages/server/src/__tests__/merge-train-writes.test.ts
 * PURPOSE: A release train's state change that does not land stops the tick (_shared/db-must.ts).
 *          Until 2026-12-14 the train ignored `{ error }` on every write: a red train whose
 *          `failed` write was lost still bisected its members (and could open a second active
 *          train for the repo) while the database said the first was testing.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const warns: Array<[string, Record<string, unknown> | undefined]> = []
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: (m: string, meta?: Record<string, unknown>) => warns.push([m, meta]), error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})

const { runTrainTick } = await import('../../supabase/functions/merge-queue/train.ts')
const { DbWriteError, landed, must } = await import('../../supabase/functions/_shared/db-must.ts')

type Row = Record<string, unknown>
const NOW = new Date('2026-10-24T06:00:00Z')
const settings = { intervalMinutes: 360, maxMembers: 15 }

const qrow = (id: string, pr: number) => ({
  id, fix_attempt_id: `fa-${id}`, project_id: 'p1', repo: 'o/r', pr_number: pr, state: 'waiting',
  queued_at: '2026-10-23T01:00:00Z', queued_by: 'u1', train_id: 'tr1',
})
const train = (prs: number[]) => ({
  id: 'tr1', project_id: 'p1', repo: 'o/r', branch: 'mushi/train/20261024-0000', base_ref: 'main', pr_number: 900,
  head_sha: 'th', state: 'testing', attempt: 1, created_at: '2026-10-24T00:00:00Z', ci_reruns: 1,
  members: prs.map((n) => ({ rowId: String.fromCharCode(96 + n), fixAttemptId: `fa-${String.fromCharCode(96 + n)}`, prNumber: n, headSha: `h${n}` })),
})
const pull = (n: number, over: Row = {}) => ({ state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: n === 900 ? 'th' : `h${n}`, headRef: `fix/${n}`, baseRef: 'main', title: `fix ${n}`, ...over })

function setup(prs: number[], failTrainUpdate: boolean) {
  const rows = prs.map((n) => qrow(String.fromCharCode(96 + n), n))
  const db = makeFakeDb(
    {
      fix_merge_queue: rows.map((r) => ({ ...r })),
      release_trains: [train(prs)],
      fix_attempts: rows.map((r) => ({ id: r.fix_attempt_id, project_id: 'p1', report_id: `rep-${r.id}`, pr_url: `https://github.com/o/r/pull/${r.pr_number}`, pr_number: r.pr_number })),
      fix_events: [],
    },
    { autoId: true, failWrite: (t, op) => (failTrainUpdate && t === 'release_trains' && op === 'update' ? 'connection reset' : null) },
  )
  return { db, rows }
}

function deps(over: Row = {}) {
  const calls: string[] = []
  return {
    calls,
    now: () => NOW,
    pull: async (_t: string, _r: unknown, n: number) => pull(n),
    checks: async () => ({ pending: 0, failed: [] as string[] }),
    updateBranch: async () => ({ ok: true, conflict: false }),
    ready: async () => ({ ok: true }),
    branchSha: async () => 'base1',
    createBranch: async (_t: string, _r: unknown, b: string) => (calls.push(`branch ${b}`), true),
    mergeInto: async (_t: string, _r: unknown, _b: string, head: string) => (calls.push(`merge ${head}`), { outcome: 'merged' as const, sha: `t-${head}` }),
    openPr: async () => (calls.push('open'), { number: 901 }),
    closePr: async (_t: string, _r: unknown, n: number) => { calls.push(`close ${n}`) },
    deleteBranch: async () => {},
    mergeMethod: async () => 'merge' as const,
    trainMerge: (async () => (calls.push('trainMerge'), { ok: true, result: { merged: true, alreadyMerged: false, sha: 'msha' } })) as never,
    finalize: (async () => (calls.push('finalize'), { justMerged: true, reportStatus: 'fixed' })) as never,
    requeueReview: (async () => 'requeued') as never,
    ...over,
  }
}

describe('release train writes', () => {
  it('a red train whose "failed" write is lost stops before it moves a member or opens another train', async () => {
    const { db, rows } = setup([1, 2, 3], true)
    const d = deps({ checks: async (_t: string, _r: unknown, sha: string) => ({ pending: 0, failed: sha === 'th' ? ['gate'] : [] }) })
    await expect(runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).rejects.toBeInstanceOf(DbWriteError)
    expect(db.tables.fix_merge_queue.map((r) => r.state)).toEqual(['waiting', 'waiting', 'waiting'])
    expect(db.tables.release_trains).toHaveLength(1)
    expect(d.calls.filter((c) => c.startsWith('merge ') || c === 'open')).toEqual([])
  })

  it('a lost "failed" write does not hold a member that failed alone', async () => {
    const { db, rows } = setup([1], true)
    const d = deps({ checks: async (_t: string, _r: unknown, sha: string) => ({ pending: 0, failed: sha === 'th' ? ['Lint & Build'] : [] }) })
    await expect(runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).rejects.toThrow(/release train tr1 -> failed: connection reset/)
    expect(db.tables.fix_merge_queue[0].state).toBe('waiting')
  })

  it('a merged train still finishes its members when the train row write is lost, and says so', async () => {
    warns.length = 0
    const { db, rows } = setup([1, 2], true)
    const d = deps()
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('merged')
    expect(d.calls).toEqual(['trainMerge', 'finalize', 'finalize'])
    expect(db.tables.fix_merge_queue.map((r) => r.state)).toEqual(['merged', 'merged'])
    expect(warns.some(([m, meta]) => m === 'release train -> merged: not written' && meta?.trainId === 'tr1')).toBe(true)
  })

  it('a lost status line is logged and the tick carries on', async () => {
    warns.length = 0
    const { db, rows } = setup([1], true)
    const d = deps({ checks: async () => ({ pending: 2, failed: [] }) })
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('testing')
    expect(warns.some(([m]) => m === 'release train note: not written')).toBe(true)
  })

  it('writes that land change nothing about the red path', async () => {
    const { db, rows } = setup([1], false)
    const d = deps({ checks: async (_t: string, _r: unknown, sha: string) => ({ pending: 0, failed: sha === 'th' ? ['Lint & Build'] : [] }) })
    expect(await runTrainTick(db as never, { repo: 'o/r', projectId: 'p1', token: 't', rows: rows as never, settings }, d as never)).toBe('held')
    expect(db.tables.release_trains[0].state).toBe('failed')
    expect(db.tables.fix_merge_queue[0].state).toBe('blocked')
  })
})

describe('db-must', () => {
  it('must returns a result that landed and throws a named DbWriteError otherwise', () => {
    const ok = { data: null, error: null }
    expect(must(ok, 'x')).toBe(ok)
    const thrown = (() => { try { must({ error: { message: 'boom', code: '57014' } }, 'release train t1 -> failed') } catch (e) { return e } })() as InstanceType<typeof DbWriteError>
    expect(thrown).toBeInstanceOf(DbWriteError)
    expect(thrown.message).toBe('release train t1 -> failed: boom')
    expect([thrown.what, thrown.code, thrown.name]).toEqual(['release train t1 -> failed', '57014', 'DbWriteError'])
  })

  it('landed logs a lost write with its context', () => {
    const seen: unknown[] = []
    const log = { warn: (m: string, meta?: Record<string, unknown>) => seen.push([m, meta]) }
    expect(landed({ error: null }, 'note', log)).toBe(true)
    expect(landed({ error: { message: 'down' } }, 'note', log, { trainId: 't1' })).toBe(false)
    expect(seen).toEqual([['note: not written', { trainId: 't1', code: null, err: 'down' }]])
  })
})
