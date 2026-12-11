/**
 * ADR 0132 §7: the supervision strip's "hand fixes" share and the regression
 * rate of AI fixes against hand fixes. A hand fix is a shipped attempt with
 * agent `outside` (a person's own pull request); the rate's denominator is
 * what the regression watch followed, never every shipped fix.
 */

import { describe, expect, it } from 'vitest'
import { isHandFix, summarizeSupervision } from '../../supabase/functions/_shared/fix-supervision.ts'

const d = (id: string, decision = 'merged', kind = 'person') => ({ fix_attempt_id: id, decision, decided_by_kind: kind, decided_at: '2026-12-05T00:00:00Z' })

function authors(rows: Record<string, { agent: string | null; regressed?: boolean }>, watched: string[] | null) {
  return {
    attempts: new Map(Object.entries(rows).map(([id, r]) => [id, { agent: r.agent, regressed: r.regressed === true }])),
    watchedIds: watched ? new Set(watched) : null,
  }
}

describe('isHandFix', () => {
  it('is a person’s own pull request only', () => {
    expect(isHandFix('outside')).toBe(true)
    for (const agent of ['claude_code', 'cursor_cloud', 'mcp', 'github_cloud_agent', null, undefined]) expect(isHandFix(agent)).toBe(false)
  })
})

describe('summarizeSupervision byAuthor', () => {
  it('splits shipped fixes into hand and AI, and counts regressions over the watched ones only', () => {
    const s = summarizeSupervision(
      [d('h1'), d('h2', 'folded', 'fold_agent'), d('a1'), d('a2', 'merged', 'mushi_policy'), d('a3'), d('r1', 'rejected', 'external')],
      [],
      null,
      authors(
        {
          h1: { agent: 'outside', regressed: true },
          h2: { agent: 'outside' },
          a1: { agent: 'claude_code', regressed: true },
          a2: { agent: 'cursor_cloud' },
          a3: { agent: 'mcp', regressed: true },
          r1: { agent: 'claude_code', regressed: true },
        },
        // h2 merged on GitHub by a person: not watched. a3 regressed but is not watched: not in the rate.
        ['h1', 'a1', 'a2', 'r1'],
      ),
    )
    expect(s.byAuthor).toEqual({
      hand: { shipped: 2, watched: 1, regressed: 1 },
      ai: { shipped: 3, watched: 2, regressed: 1 },
    })
  })

  it('leaves out a shipped attempt the read did not return, and counts an attempt once', () => {
    const s = summarizeSupervision([d('a1'), d('a1'), d('gone')], [], null, authors({ a1: { agent: 'claude_code' } }, ['a1']))
    expect(s.byAuthor).toEqual({ hand: { shipped: 0, watched: 0, regressed: 0 }, ai: { shipped: 1, watched: 1, regressed: 0 } })
  })

  it('keeps the share but says unknown for the rate when the watch could not be read', () => {
    const s = summarizeSupervision([d('h1'), d('a1')], [], null, authors({ h1: { agent: 'outside' }, a1: { agent: 'claude_code', regressed: true } }, null))
    expect(s.byAuthor).toEqual({ hand: { shipped: 1, watched: null, regressed: null }, ai: { shipped: 1, watched: null, regressed: null } })
  })

  it('is null when the attempts could not be read', () => {
    expect(summarizeSupervision([d('a1')], [], null, null).byAuthor).toBeNull()
  })
})

// Console walk r8 (2026-12-11, #2): "Shipped unread 7/7 (30 d)" on the queue while Fixes › Shipped past a
// hold said 62 shipped past a hold. 71 of 78 shipped fixes went out in a batch PR with no decision row.
describe('summarizeSupervision with the shipped attempts', () => {
  const read = (id: string, at: string) => ({ fix_attempt_id: id, source: 'github_review_comment', actor_kind: 'person', dwell_bucket: null, state: null, at })
  it('counts every shipped attempt once; one with no merge or fold decision is unread unless read before it shipped', () => {
    const s = summarizeSupervision(
      [d('a1'), d('a1'), d('r1', 'rejected', 'external')],
      [read('b2', '2026-12-01T00:00:00Z'), read('b3', '2026-12-09T00:00:00Z')],
      new Set(['b1']),
      null,
      null,
      [{ id: 'a1', shipped_at: '2026-12-05T00:00:00Z' }, { id: 'b1', shipped_at: '2026-12-06T00:00:00Z' }, { id: 'b2', shipped_at: '2026-12-06T00:00:00Z' }, { id: 'b3', shipped_at: '2026-12-06T00:00:00Z' }],
    )
    expect(s.shipped).toBe(4)
    expect(s.noDecision).toBe(3)
    // a1: decided, nobody read it; b1: nobody read it; b3 was read after it shipped. b2 was read first.
    expect(s.shippedUnread).toBe(3)
    expect(s.regressed).toBe(1)
    // Who decided stays the decisions: the batch ships are their own count, not a kind.
    expect(s.byKind).toEqual({ person: 2, agent: 0, fold_agent: 0, mushi_policy: 0, external: 1 })
  })

  it('without the attempts, keeps the decisions-only count and no noDecision', () => {
    const s = summarizeSupervision([d('a1')], [], null)
    expect(s.shipped).toBe(1)
    expect('noDecision' in s).toBe(false)
  })
})
