/**
 * FILE: merge-queue-no-ci.test.ts
 * PURPOSE: ADR 0083: the merge queue never merges a PR that no CI tested.
 *          Before, a clean PR in a repo with no checks at all merged on the
 *          AI review alone. The row is blocked with a reason the console
 *          shows, unless the app turned on "Merge without CI".
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { processRow, type MergeQueueDeps, type QueueRow } from '../../supabase/functions/merge-queue/worker.ts'
import { NO_CI_DETAIL, reviewRefusal, splitRefusedMembers } from '../../supabase/functions/_shared/merge-queue.ts'

const P = '1000000f-0000-4000-8000-0000000000bb'
const FIX = '3000000f-0000-4000-8000-0000000000bb'

function setup(opts: { ran: string[]; mergeWithoutCi?: boolean }) {
  const db = makeFakeDb({
    fix_attempts: [{ id: FIX, project_id: P, report_id: 'r1', agent: 'mcp', branch: 'bugfix/x', commit_sha: 'sha1', pr_url: 'https://github.com/acme/app/pull/7', pr_number: 7, repo_id: null, summary: 'Cart total' }],
    fix_merge_queue: [{ id: 'q1', fix_attempt_id: FIX, project_id: P, repo: 'acme/app', pr_number: 7, state: 'queued', detail: null, head_sha: null, queued_by: null, conflict_agents: 0, cursor_agent_id: null }],
    fix_events: [],
  })
  const merge = vi.fn(async () => ({ ok: true, result: { merged: true, alreadyMerged: false, sha: 'm1' } }))
  const deps = {
    token: async () => 'gh-token',
    pull: async () => ({ state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: 'sha1', baseRef: 'main' }),
    checks: async () => ({ pending: 0, failed: [], ran: opts.ran }),
    mergeWithoutCi: opts.mergeWithoutCi === undefined ? undefined : async () => opts.mergeWithoutCi === true,
    updateBranch: async () => ({ ok: true, conflict: false }),
    behindBy: async () => 0,
    ready: async () => ({ ok: true }),
    merge,
    finalize: vi.fn(async () => ({})),
    cursorKey: async () => ({ ok: false, reason: 'none' }),
    createAgent: async () => ({ agentId: 'a' }),
    agentDone: async () => ({ done: false, result: null }),
    safety: async () => ({ allowed: true, tripped: [] }),
    noAgent: async () => false,
    requeueReview: vi.fn(async () => undefined),
  } as unknown as MergeQueueDeps
  const row = (db.table('fix_merge_queue')[0] as unknown) as QueueRow
  return { db, deps, merge, row }
}

describe('the merge queue and a head no CI tested (ADR 0083)', () => {
  it('blocks the row with the reason and never calls the merge', async () => {
    const { db, deps, merge, row } = setup({ ran: [] })
    expect(await processRow(db as never, row, deps)).toBe('blocked')
    expect(merge).not.toHaveBeenCalled()
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'blocked', detail: NO_CI_DETAIL })
  })

  it('blocks when the setting reader is absent or says no', async () => {
    const off = setup({ ran: [], mergeWithoutCi: false })
    expect(await processRow(off.db as never, off.row, off.deps)).toBe('blocked')
    expect(off.merge).not.toHaveBeenCalled()
  })

  it('merges when the app allows merging without CI', async () => {
    const { db, deps, merge, row } = setup({ ran: [], mergeWithoutCi: true })
    expect(await processRow(db as never, row, deps)).toBe('merged')
    expect(merge).toHaveBeenCalledTimes(1)
  })

  it('merges as before when a check ran', async () => {
    const { db, deps, merge, row } = setup({ ran: ['build'] })
    expect(await processRow(db as never, row, deps)).toBe('merged')
    expect(merge).toHaveBeenCalledTimes(1)
  })
})

// ADR 0083: a PR that weakens tests is held, in the queue and in a train.
describe('a merge refused for weakening tests', () => {
  it('holds the queue row with the reason', () => {
    expect(reviewRefusal('TESTS_WEAKENED', 'The PR deletes test file a.test.ts.', { verdict: 'merge', stale: true })).toEqual({
      state: 'blocked',
      detail: 'The PR deletes test file a.test.ts.',
      requeueReview: false,
    })
  })

  it('holds that train member and queues the others for the next train', () => {
    const members = [{ rowId: 'q1', prNumber: 7 }, { rowId: 'q2', prNumber: 8 }]
    expect(splitRefusedMembers(members, [{ prNumber: 7, reason: 'The PR deletes test file a.test.ts.', blocked: true }, { prNumber: 8, reason: 'stale review' }])).toEqual({
      requeue: ['q2'],
      blocked: [{ rowId: 'q1', detail: 'The PR deletes test file a.test.ts.' }],
    })
  })
})

describe('a conflict in a repo a person must clean first (ADR 0101)', () => {
  it.each([
    ['the reason', 'Remove it by hand first.', 'Remove it by hand first.'],
    ['findings that could not be read', null, 'could not read'],
  ])('%s: the pull request stays in line, no key read, no agent, no try used', async (_name, answer, says) => {
    const { db, deps, row } = setup({ ran: ['build'] })
    const cursorKey = vi.fn()
    const createAgent = vi.fn()
    const conflict = { state: 'open', merged: false, draft: false, mergeable: false, mergeableState: 'dirty', headSha: 'sha1', headRef: 'bugfix/x', baseRef: 'main' }
    const out = await processRow(db as never, row, { ...deps, pull: async () => conflict, noAgent: async () => answer, cursorKey, createAgent } as never)
    expect(out).toBe('conflict_needs_person')
    expect(cursorKey).not.toHaveBeenCalled()
    expect(createAgent).not.toHaveBeenCalled()
    const saved = db.table('fix_merge_queue')[0]!
    expect(saved).toMatchObject({ state: 'queued', conflict_agents: 0 })
    expect(saved.detail).toMatch(/^Merge conflict; waits for a conflict agent\. /)
    expect(saved.detail).toContain(says)
  })
})
