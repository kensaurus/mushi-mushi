/**
 * FILE: packages/server/src/__tests__/fix-queue.test.ts
 * PURPOSE: The Fixes queue's sections and its "needs you" count (ADR 0075,
 *          batch 2). Regression guard for "things that need you" reading
 *          52 / 76 / 4 / 39 on Home, Fixes and To-do: one helper decides
 *          which bugs need a person, from the bug's one server status.
 */
import { describe, expect, it } from 'vitest'

import { buildFixQueue, fixQueueSectionOf, type FixQueueRow } from '../../supabase/functions/_shared/fix-queue.ts'

function row(id: string, state: string, at: string, merged_at: string | null = null): FixQueueRow {
  return {
    report_id: id,
    title: `Bug ${id}`,
    bug_state: { state, label: state, line: '', action: { kind: 'none', label: '' }, fix_offered: true },
    attempt: { id: `a-${id}`, merged_at, created_at: at },
    at,
  }
}

const SINCE = '2026-11-01T00:00:00Z'

describe('fixQueueSectionOf', () => {
  it('puts a PR to review, a failed fix and a decision under Needs you', () => {
    expect(fixQueueSectionOf('ready_to_review')).toBe('needs_you')
    expect(fixQueueSectionOf('fix_failed')).toBe('needs_you')
    expect(fixQueueSectionOf('needs_you')).toBe('needs_you')
  })

  it('keeps machine guesses, new and closed bugs out of the queue', () => {
    expect(fixQueueSectionOf('diagnosed')).toBeNull()
    expect(fixQueueSectionOf('new')).toBeNull()
    expect(fixQueueSectionOf('closed')).toBeNull()
    expect(fixQueueSectionOf(undefined)).toBeNull()
    expect(fixQueueSectionOf('made_up')).toBeNull()
  })

  it('sorts drafting under Working and merged or live under Done', () => {
    expect(fixQueueSectionOf('drafting')).toBe('working')
    expect(fixQueueSectionOf('merged')).toBe('done')
    expect(fixQueueSectionOf('live')).toBe('done')
  })
})

describe('buildFixQueue', () => {
  it('counts each bug once and orders Needs you: review, failed, decision', () => {
    const q = buildFixQueue(
      [
        row('d', 'needs_you', '2026-11-29T00:00:00Z'),
        row('f', 'fix_failed', '2026-11-28T00:00:00Z'),
        row('r', 'ready_to_review', '2026-11-20T00:00:00Z'),
        row('r', 'ready_to_review', '2026-11-20T00:00:00Z'),
        row('g', 'diagnosed', '2026-11-29T00:00:00Z'),
      ],
      { doneSince: SINCE },
    )
    expect(q.needs_you.map((r) => r.report_id)).toEqual(['r', 'f', 'd'])
    expect(q.counts.needs_you).toBe(3)
  })

  // ADR 0122 (lead 2026-12-05): a fix the side-by-side look could not settle waits for a person, however
  // long: the side-by-side sweep stops after 48 h, the queue does not.
  it('keeps a fix waiting on a person in Needs you days later; only Done has a window', () => {
    const q = buildFixQueue([row('old', 'ready_to_review', '2026-11-02T00:00:00Z')], { doneSince: '2026-11-25T00:00:00Z' })
    expect(q.needs_you.map((r) => r.report_id)).toEqual(['old'])
  })

  it('keeps Done to fixes merged since the window start', () => {
    const q = buildFixQueue(
      [
        row('new', 'merged', '2026-11-10T00:00:00Z', '2026-11-12T00:00:00Z'),
        row('old', 'merged', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z'),
        row('live', 'live', '2026-11-15T00:00:00Z', '2026-11-16T00:00:00Z'),
      ],
      { doneSince: SINCE },
    )
    expect(q.done.map((r) => r.report_id)).toEqual(['live', 'new'])
    expect(q.counts.done).toBe(2)
  })

  it('caps each list but never its count', () => {
    const rows = Array.from({ length: 5 }, (_, i) => row(`w${i}`, 'drafting', `2026-11-2${i}T00:00:00Z`))
    const q = buildFixQueue(rows, { doneSince: SINCE, limit: 2 })
    expect(q.working).toHaveLength(2)
    expect(q.working[0]!.report_id).toBe('w4')
    expect(q.counts.working).toBe(5)
  })
})
