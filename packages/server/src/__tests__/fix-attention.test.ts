/**
 * FILE: packages/server/src/__tests__/fix-attention.test.ts
 * PURPOSE: Review attention on fix PRs (ADR 0124, phase 0): dwell is stored as
 *          a bucket, never a raw time; bots (Mushi's own AI review included)
 *          are never a person's attention; an automated console is
 *          automation; a retry is the same row; a write failure never throws.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries } from './__stubs__/fake-query-recorder.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

import {
  consoleViewRow,
  dwellBucket,
  recordAttention,
  reviewActorKind,
  reviewCommentRow,
  reviewRow,
  reviewRowsFromList,
} from '../../supabase/functions/_shared/fix-attention.ts'

const A = { id: 'fa-1', project_id: 'proj-1', commit_sha: 'abc' }

describe('dwellBucket', () => {
  it('buckets a view length and rejects nonsense', () => {
    expect([0, 9_999, 10_000, 59_999, 60_000, 299_999, 300_000, 899_999, 900_000].map(dwellBucket)).toEqual([
      'lt10s', 'lt10s', 'lt1m', 'lt1m', 'lt5m', 'lt5m', 'lt15m', 'lt15m', 'ge15m',
    ])
    expect(dwellBucket(-1)).toBeNull()
    expect(dwellBucket(Number.NaN)).toBeNull()
    expect(dwellBucket('5000')).toBeNull()
  })
})

describe('reviewActorKind', () => {
  it("never counts a bot, Mushi's own AI review included, as a person", () => {
    expect(reviewActorKind({ login: 'mushi-mushi[bot]', type: 'Bot' }, 'mushi-mushi')).toBe('bot')
    expect(reviewActorKind({ login: 'coderabbitai[bot]' }, 'mushi-mushi')).toBe('bot')
    expect(reviewActorKind(null, 'mushi-mushi')).toBe('bot')
    expect(reviewActorKind({ login: 'someone', type: 'User' }, 'mushi-mushi')).toBe('person')
  })
})

describe('GitHub review rows', () => {
  it('stores kind, state, head and time, keyed by the review id, with no login', () => {
    const row = reviewRow(A, { id: 77, user: { login: 'someone', type: 'User' }, state: 'APPROVED', submitted_at: '2026-12-07T00:00:00Z', commit_id: 'h1' }, 'mushi-mushi')
    expect(row).toEqual({
      project_id: 'proj-1',
      fix_attempt_id: 'fa-1',
      source: 'github_review',
      actor_kind: 'person',
      state: 'approved',
      dwell_bucket: null,
      head_sha: 'h1',
      at: '2026-12-07T00:00:00Z',
      external_id: 'review:77',
    })
    expect(JSON.stringify(row)).not.toContain('someone')
  })
  it('skips a pending review (no submitted_at) and a review without an id', () => {
    expect(reviewRow(A, { id: 1, state: 'PENDING', submitted_at: null }, null)).toBeNull()
    expect(reviewRow(A, { submitted_at: '2026-12-07T00:00:00Z' }, null)).toBeNull()
  })
  it('reads a review list and a review comment', () => {
    expect(reviewRowsFromList(A, [{ id: 1, submitted_at: 't', user: { login: 'a' } }, { id: 2, submitted_at: null }, null], null)).toHaveLength(1)
    expect(reviewRowsFromList(A, { message: 'Not Found' }, null)).toEqual([])
    expect(reviewCommentRow(A, { id: 5, created_at: 't', user: { login: 'a' } }, null)).toMatchObject({ source: 'github_review_comment', external_id: 'comment:5', actor_kind: 'person' })
  })
})

describe('consoleViewRow', () => {
  const at = new Date('2026-12-07T00:00:00Z')
  it('is a person view, or automation under a driven browser', () => {
    expect(consoleViewRow(A, { viewId: 'abcdef12', dwellMs: 45_000, automated: false, at })).toMatchObject({ source: 'console_view', actor_kind: 'person', dwell_bucket: 'lt1m', external_id: 'view:abcdef12', head_sha: 'abc' })
    expect(consoleViewRow(A, { viewId: 'abcdef12', dwellMs: 45_000, automated: true, at })?.actor_kind).toBe('automation')
  })
  it('refuses a bad view id or length', () => {
    expect(consoleViewRow(A, { viewId: 'x', dwellMs: 1, automated: false, at })).toBeNull()
    expect(consoleViewRow(A, { viewId: 'abcdef12; drop', dwellMs: 1, automated: false, at })).toBeNull()
    expect(consoleViewRow(A, { viewId: 'abcdef12', dwellMs: -5, automated: false, at })).toBeNull()
  })
})

describe('recordAttention', () => {
  it('writes once per signal: a retry or a second delivery is the same row', async () => {
    const { db, queries } = createFakeDb(() => ({ data: null }))
    const row = reviewRow(A, { id: 1, submitted_at: 't', user: { login: 'a' } }, null)!
    await expect(recordAttention(db, [row])).resolves.toBe(true)
    const q = findQueries(queries, 'fix_attention_events', 'upsert')[0]!
    expect(q.payload).toEqual([row])
    expect(JSON.stringify(q)).toContain('fix_attempt_id,source,external_id')
  })
  it('never throws', async () => {
    const { db } = createFakeDb(() => ({ data: null, error: { message: 'relation does not exist' } }))
    const row = reviewRow(A, { id: 1, submitted_at: 't' }, null)!
    await expect(recordAttention(db, [row])).resolves.toBe(false)
    await expect(recordAttention({}, [row])).resolves.toBe(false)
    await expect(recordAttention({}, [])).resolves.toBe(true)
  })
})
