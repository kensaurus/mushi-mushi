/**
 * FILE: diff-read-queue-retry.test.ts
 * PURPOSE: ADR 0132 never leaves a merge queue row stuck after a person read
 *          the diff:
 *            - a row the gate blocked is re-checked on a later run when its
 *              repo is idle (the queue's own blocked re-checks), and merges;
 *            - a read moves it back to `queued` at once (requeueAfterRead),
 *              so it takes its repo's turn even while another PR is in line,
 *              instead of waiting behind the few blocked re-checks a run makes;
 *            - only rows this gate blocked move; a conflict or a red CI stays;
 *            - a combined fix's other report frees its lead's row.
 */

import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

const { runMergeQueue } = await import('../../supabase/functions/merge-queue/worker.ts')
const { requeueAfterRead, REQUEUED_AFTER_READ } = await import('../../supabase/functions/_shared/diff-read-db.ts')
type Deps = Parameters<typeof runMergeQueue>[1]

const P = '1000000f-0000-4000-8000-0000000000ee'
const NOW = new Date('2026-12-08T10:00:00Z')
const UNREAD = 'Open the diff and read it before merging this change: it touches sign-in. A review on GitHub counts too.'

const queueRow = (over: Row): Row => ({
  train_id: null,
  project_id: P,
  repo: 'acme/app',
  detail: null,
  head_sha: null,
  queued_by: 'u1',
  conflict_agents: 0,
  cursor_agent_id: null,
  agent_started_at: null,
  agent_head_sha: null,
  local_claim_id: null,
  updated_at: null,
  claimed_until: null,
  ...over,
})
const attempt = (id: string, n: number, over: Row = {}): Row => ({
  id,
  project_id: P,
  report_id: `r-${id}`,
  agent: 'cursor_cloud',
  branch: `b${n}`,
  commit_sha: `h${n}`,
  pr_url: `https://github.com/acme/app/pull/${n}`,
  pr_number: n,
  repo_id: null,
  summary: id,
  combined_into: null,
  ...over,
})

function world(rows: Row[], attempts: Row[]): FakeDb {
  return makeFakeDb({ fix_merge_queue: rows, fix_attempts: attempts, fix_events: [], project_settings: [{ project_id: P, release_mode: 'single' }] })
}

async function tick(db: FakeDb): Promise<string[]> {
  const merged: string[] = []
  const deps: Deps = {
    now: () => NOW,
    token: async () => 'tok',
    pull: async (_t, _ref, n) => ({ state: 'open', merged: false, draft: false, mergeable: true, mergeableState: 'clean', headSha: `h${n}`, baseRef: 'main', headRef: `b${n}` }) as never,
    checks: async () => ({ pending: 0, failed: [] }),
    updateBranch: async () => ({ ok: true, conflict: false }),
    behindBy: async () => 0,
    ready: async () => ({ ok: true }),
    // The gate passes now: the person read the diff.
    merge: (async (_db: unknown, input: { number: number }) => {
      merged.push(`#${input.number}`)
      return { ok: true, result: { merged: true } }
    }) as never,
    finalize: (async () => {}) as never,
    cursorKey: async () => ({ ok: true, apiKey: 'k', model: 'm' }),
    createAgent: async () => ({ agentId: 'bc-1' }),
    agentDone: async () => ({ done: false, result: null }),
    safety: async () => ({ allowed: true, tripped: [] }),
    requeueReview: (async () => {}) as never,
  } as Deps
  await runMergeQueue(db as never, deps)
  return merged
}

const state = (db: FakeDb, id: string) => db.table('fix_merge_queue').find((r) => r.id === id)!

describe('a merge queue row the diff-read gate blocked', () => {
  it('is re-checked on a later run when its repo is idle, and merges once the gate passes', async () => {
    const db = world([queueRow({ id: 'q1', fix_attempt_id: 'a1', pr_number: 11, state: 'blocked', detail: UNREAD, queued_at: '2026-12-08T09:00:00Z' })], [attempt('a1', 11)])
    expect(await tick(db)).toEqual(['#11'])
    expect(state(db, 'q1').state).toBe('merged')
  })

  it('waits behind another PR in its repo until a read requeues it; then it takes the next turn', async () => {
    const db = world(
      [
        queueRow({ id: 'q1', fix_attempt_id: 'a1', pr_number: 11, state: 'blocked', detail: UNREAD, queued_at: '2026-12-08T09:00:00Z' }),
        queueRow({ id: 'q2', fix_attempt_id: 'a2', pr_number: 12, state: 'queued', queued_at: '2026-12-08T09:30:00Z' }),
        queueRow({ id: 'q3', fix_attempt_id: 'a3', pr_number: 13, state: 'queued', queued_at: '2026-12-08T09:40:00Z' }),
      ],
      [attempt('a1', 11), attempt('a2', 12), attempt('a3', 13)],
    )
    // The repo's one slot goes to the oldest queued PR; the blocked row is not re-checked meanwhile.
    expect(await tick(db)).toEqual(['#12'])
    expect(state(db, 'q1').state).toBe('blocked')

    expect(await requeueAfterRead(db as never, ['a1'], NOW)).toBe(1)
    expect(state(db, 'q1')).toMatchObject({ state: 'queued', detail: REQUEUED_AFTER_READ })

    // Older than #13, so it goes first.
    expect(await tick(db)).toEqual(['#11'])
    expect(state(db, 'q1').state).toBe('merged')
    expect(state(db, 'q3').state).toBe('queued')
  })

  it('only moves rows this gate blocked; a conflict or red CI stays blocked', async () => {
    const db = world(
      [
        queueRow({ id: 'q1', fix_attempt_id: 'a1', pr_number: 11, state: 'blocked', detail: 'Merge conflict needs you: x', queued_at: '2026-12-08T09:00:00Z' }),
        queueRow({ id: 'q2', fix_attempt_id: 'a1', pr_number: 11, state: 'blocked', detail: 'CI fails on its own commit ("ci").', queued_at: '2026-12-08T09:01:00Z' }),
      ],
      [attempt('a1', 11)],
    )
    expect(await requeueAfterRead(db as never, ['a1'], NOW)).toBe(0)
    expect(db.table('fix_merge_queue').every((r) => r.state === 'blocked')).toBe(true)
  })

  it("a combined fix's other report frees its lead's row; the unavailable refusal moves too", async () => {
    const db = world(
      [queueRow({ id: 'q1', fix_attempt_id: 'lead', pr_number: 11, state: 'blocked', detail: 'Mushi could not tell whether a person read this diff, so it does not merge it.', queued_at: '2026-12-08T09:00:00Z' })],
      [attempt('lead', 11), attempt('member', 11, { combined_into: 'lead', commit_sha: null })],
    )
    expect(await requeueAfterRead(db as never, ['member'], NOW)).toBe(1)
    expect(state(db, 'q1').state).toBe('queued')
  })
})
