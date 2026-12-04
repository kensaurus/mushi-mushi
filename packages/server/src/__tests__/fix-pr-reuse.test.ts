/**
 * One pull request per bug (ADR 0075 §6, _shared/fix-pr-reuse.ts): short
 * branch names, a retry reusing the report's open PR, older PRs superseded,
 * and the PR moving to the newer attempt in the right order.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import {
  persistFixAttemptWrite,
  pickReusableFixPr,
  pickShortFixBranchName,
  SHORT_FIX_BRANCH_RE,
  shortFixBranchName,
  supersedeComment,
  supersededFixPrs,
  transferFixPr,
  type FixPrTransferDb,
} from '../../supabase/functions/_shared/fix-pr-reuse.ts'

vi.mock('../../supabase/functions/_shared/github.ts', () => ({ markPullRequestReady: vi.fn() }))

type GithubPr = typeof import('../../supabase/functions/_shared/github-pr.ts')
let generateFixBranchName: GithubPr['generateFixBranchName']
let validateFixBranchName: GithubPr['validateFixBranchName']
let validateFixBranchTemplate: GithubPr['validateFixBranchTemplate']

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  ;({ generateFixBranchName, validateFixBranchName, validateFixBranchTemplate } = await import(
    '../../supabase/functions/_shared/github-pr.ts'
  ))
})

const REPORT = 'ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

describe('short branch names', () => {
  it('is mushi/fix- and the first 6 of the report id', () => {
    expect(shortFixBranchName(REPORT)).toBe('mushi/fix-ab12cd')
    expect(SHORT_FIX_BRANCH_RE.test('mushi/fix-ab12cd')).toBe(true)
  })

  it('grows only when another report already uses the name', () => {
    expect(pickShortFixBranchName(REPORT, new Set())).toBe('mushi/fix-ab12cd')
    expect(pickShortFixBranchName(REPORT, new Set(['mushi/fix-ab12cd']))).toBe('mushi/fix-ab12cd34')
    expect(pickShortFixBranchName(REPORT, new Set(['mushi/fix-ab12cd', 'mushi/fix-ab12cd34']))).toBe('mushi/fix-ab12cd345e6f')
  })

  it('is the default when no template is set, and passes the branch-name rule', () => {
    expect(generateFixBranchName(REPORT, null, 'bug')).toBe('mushi/fix-ab12cd')
    expect(() => validateFixBranchName('mushi/fix-ab12cd')).not.toThrow()
    expect(() => validateFixBranchTemplate('mushi/fix-{id6}')).not.toThrow()
  })

  it('still reads and builds the old long names', () => {
    expect(() => validateFixBranchName(`bugfix/MUSHI-${REPORT}-crash`)).not.toThrow()
    expect(generateFixBranchName(REPORT, 'bugfix/MUSHI-{reportId}-{category}', 'bug')).toBe(`bugfix/MUSHI-${REPORT}-bug`)
    expect(() => validateFixBranchName('mushi/fix-xyz')).toThrow()
    expect(() => validateFixBranchName('mushi/fix-ab1')).toThrow()
  })
})

const row = (over: Record<string, unknown>) => ({
  id: 'a1',
  pr_url: 'https://github.com/Owner/Repo/pull/12',
  pr_number: 12,
  pr_state: 'open',
  merged_at: null,
  status: 'completed',
  branch: `bugfix/MUSHI-${REPORT}-crash`,
  created_at: '2026-11-20T00:00:00Z',
  ...over,
})

describe('pickReusableFixPr', () => {
  const target = { owner: 'owner', repo: 'repo', excludeAttemptId: 'new' }

  it('reuses the open PR of the same report, old long branch name included', () => {
    expect(pickReusableFixPr([row({})], target)).toEqual({
      attemptId: 'a1',
      prUrl: 'https://github.com/Owner/Repo/pull/12',
      prNumber: 12,
      branch: `bugfix/MUSHI-${REPORT}-crash`,
    })
  })

  it('picks the newest open one', () => {
    const rows = [row({}), row({ id: 'a2', pr_url: 'https://github.com/owner/repo/pull/30', pr_number: 30, branch: 'mushi/fix-ab12cd', created_at: '2026-11-29T00:00:00Z' })]
    expect(pickReusableFixPr(rows, target)?.prNumber).toBe(30)
  })

  it('opens a new PR when the old one is merged, closed, in another repo, or has no branch', () => {
    for (const over of [
      { merged_at: '2026-11-21T00:00:00Z' },
      { pr_state: 'closed' },
      { pr_url: 'https://github.com/owner/other/pull/12' },
      { branch: null, branch_name: null },
      { pr_url: null },
      { id: 'new' },
    ]) {
      expect(pickReusableFixPr([row(over)], target), JSON.stringify(over)).toBeNull()
    }
  })

  it('counts a PR whose state is not read yet as open (a completed attempt with a PR)', () => {
    expect(pickReusableFixPr([row({ pr_state: null })], target)?.attemptId).toBe('a1')
  })
})

describe('supersededFixPrs', () => {
  it('closes the other open PRs of the report, never the one that stays', () => {
    const rows = [
      row({ id: 'old', pr_url: 'https://github.com/o/r/pull/3', pr_number: 3, created_at: '2026-11-01T00:00:00Z' }),
      row({ id: 'older', pr_url: 'https://github.com/o/r/pull/2', pr_number: 2, created_at: '2026-10-01T00:00:00Z' }),
      row({ id: 'merged', pr_url: 'https://github.com/o/r/pull/1', merged_at: '2026-10-02T00:00:00Z' }),
      row({ id: 'keep', pr_url: 'https://github.com/o/r/pull/9', pr_number: 9 }),
      row({ id: 'dup-of-keep', pr_url: 'https://github.com/o/r/pull/9/' }),
      // A cross-repo fix has one PR per repo: the other repo's PR stays open.
      row({ id: 'sibling-repo', pr_url: 'https://github.com/o/other/pull/4', pr_number: 4, created_at: '2026-09-01T00:00:00Z' }),
    ]
    const out = supersededFixPrs(rows, { attemptId: 'keep', prUrl: 'https://github.com/o/r/pull/9' })
    expect(out.map((r) => r.pr_number)).toEqual([2, 3])
  })

  it('links the new PR in the comment', () => {
    expect(supersedeComment({ url: 'https://github.com/o/r/pull/9', number: 9 })).toMatch(/^Replaced by #9 \(https:\/\/github\.com\/o\/r\/pull\/9\)/)
  })
})

describe('transferFixPr', () => {
  function fakeDb(failOn?: string) {
    const calls: Array<{ table: string; values: Record<string, unknown>; filters: string[] }> = []
    const db: FixPrTransferDb = {
      from(table) {
        return {
          update(values) {
            const call = { table, values, filters: [] as string[] }
            calls.push(call)
            const q = {
              eq(c: string, v: unknown) { call.filters.push(`${c}=${String(v)}`); return q },
              in(c: string, v: readonly unknown[]) { call.filters.push(`${c} in ${v.join(',')}`); return q },
              then(resolve: (r: { error: { message: string } | null }) => unknown) {
                const fail = failOn && Object.keys(values).includes(failOn)
                return Promise.resolve({ error: fail ? { message: 'boom' } : null }).then(resolve)
              },
            }
            return q as never
          },
        }
      },
    }
    return { db, calls }
  }

  it('frees the PR on the older attempt first, then records the newer one and drops its queue entry', async () => {
    const { db, calls } = fakeDb()
    const res = await transferFixPr(db, { fromAttemptId: 'old', toAttemptId: 'new', now: new Date('2026-11-30T00:00:00Z') })
    expect(res).toEqual({ ok: true })
    expect(calls[0]).toMatchObject({ table: 'fix_attempts', values: { pr_url: null }, filters: ['id=old'] })
    expect(calls[1]).toMatchObject({ table: 'fix_attempts', values: { superseded_by: 'new' }, filters: ['id=old'] })
    expect(calls[2]).toMatchObject({ table: 'fix_merge_queue', values: { state: 'removed' } })
    expect(calls[2]!.filters).toEqual(['fix_attempt_id=old', 'state in queued,waiting,resolving,blocked'])
  })

  it('stops when the PR could not be freed, so the retry never collides on the unique PR url', async () => {
    const { db, calls } = fakeDb('pr_url')
    const res = await transferFixPr(db, { fromAttemptId: 'old', toAttemptId: 'new', now: new Date() })
    expect(res).toEqual({ ok: false, error: 'boom' })
    expect(calls).toHaveLength(1)
  })
})

const PR = 'https://github.com/o/r/pull/12'
const prUnique = {
  partialUniques: {
    fix_attempts: { keys: ['pr_url'], where: (r: { pr_url?: unknown }) => r.pr_url != null },
  },
}

describe('persistFixAttemptWrite', () => {
  it('a newer attempt of the same bug takes the PR when the unique index refuses the write', async () => {
    const db = makeFakeDb(
      {
        fix_attempts: [
          { id: 'old', project_id: 'p1', report_id: REPORT, pr_url: PR, created_at: '2026-11-01T00:00:00Z', status: 'completed' },
          { id: 'new', project_id: 'p1', report_id: REPORT, pr_url: null, created_at: '2026-11-02T00:00:00Z', status: 'running' },
        ],
        fix_merge_queue: [{ fix_attempt_id: 'old', state: 'queued' }],
      },
      prUnique,
    )
    const res = await persistFixAttemptWrite(db, {
      attemptId: 'new',
      prUrl: PR,
      write: () => db.from('fix_attempts').update({ pr_url: PR, status: 'completed' }).eq('id', 'new'),
    })
    expect(res).toEqual({ error: null, taken: false })
    expect(db.table('fix_attempts').find((r) => r.id === 'old')).toMatchObject({ pr_url: null, superseded_by: 'new' })
    expect(db.table('fix_attempts').find((r) => r.id === 'new')).toMatchObject({ pr_url: PR, status: 'completed' })
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'removed' })
  })

  it('another bug keeps the PR, and the write is refused without a database error', async () => {
    const db = makeFakeDb(
      {
        fix_attempts: [
          { id: 'other', project_id: 'p1', report_id: 'other-bug', pr_url: PR, created_at: '2026-11-01T00:00:00Z' },
          { id: 'new', project_id: 'p1', report_id: REPORT, pr_url: null, created_at: '2026-11-02T00:00:00Z' },
        ],
      },
      prUnique,
    )
    const res = await persistFixAttemptWrite(db, {
      attemptId: 'new',
      prUrl: PR,
      write: () => db.from('fix_attempts').update({ pr_url: PR, status: 'completed' }).eq('id', 'new'),
    })
    expect(res).toEqual({ error: null, taken: true })
    expect(db.table('fix_attempts').find((r) => r.id === 'other')).toMatchObject({ pr_url: PR })
    expect(db.table('fix_attempts').find((r) => r.id === 'new')?.pr_url).toBeNull()
  })

  it('an older attempt does not take the PR back from a newer one', async () => {
    const db = makeFakeDb(
      {
        fix_attempts: [
          { id: 'newer', project_id: 'p1', report_id: REPORT, pr_url: PR, created_at: '2026-11-30T00:00:00Z' },
          { id: 'older', project_id: 'p1', report_id: REPORT, pr_url: null, created_at: '2026-11-01T00:00:00Z' },
        ],
      },
      prUnique,
    )
    const res = await persistFixAttemptWrite(db, {
      attemptId: 'older',
      prUrl: PR,
      write: () => db.from('fix_attempts').update({ pr_url: PR }).eq('id', 'older'),
    })
    expect(res).toEqual({ error: null, taken: true })
    expect(db.table('fix_attempts').find((r) => r.id === 'newer')).toMatchObject({ pr_url: PR })
    expect(db.table('fix_attempts').find((r) => r.id === 'older')?.pr_url).toBeNull()
  })

  it('a unique conflict that is not this pull request stays a database error', async () => {
    const db = makeFakeDb(
      { fix_attempts: [{ id: 'new', project_id: 'p1', report_id: REPORT, pr_url: null }] },
      { failWrite: () => ({ code: '23505', message: 'duplicate key value violates unique constraint "fix_attempts_pkey"' }) },
    )
    const res = await persistFixAttemptWrite(db, {
      attemptId: 'new',
      prUrl: PR,
      write: () => db.from('fix_attempts').update({ status: 'completed' }).eq('id', 'new'),
    })
    expect(res.taken).toBe(false)
    expect(res.error).toMatchObject({ code: '23505', message: expect.stringContaining('fix_attempts_pkey') })
  })
})
