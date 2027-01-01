/**
 * North Star R3/G2 (the owner's spec 2026-12-14): one status per bug, written as one sentence,
 * "Diagnosed · fix PR #1442 closed, not merged". The state word is the server's; the clause is what
 * happened to the fix PR the page shows. A PR folded into a batch never reads "closed, not merged".
 */

import { describe, expect, it } from 'vitest'
import { fixPrClause, statusSentence } from './statusSentence'

describe('fixPrClause', () => {
  it('names the fix PR and what happened to it', () => {
    expect(fixPrClause({ pr_number: 1442, pr_state: 'open' }, null)).toBe('fix PR #1442 open')
    expect(fixPrClause({ pr_number: 1442, pr_state: 'draft' }, null)).toBe('fix PR #1442 open as a draft')
    expect(fixPrClause({ pr_number: 1442, pr_state: 'closed' }, null)).toBe('fix PR #1442 closed, not merged')
    expect(fixPrClause({ pr_number: 1442, pr_state: 'merged' }, null)).toBe('fix PR #1442 merged')
    expect(fixPrClause({ pr_number: 1442, pr_state: 'open', merged_at: '2026-12-10T00:00:00Z' }, null)).toBe('fix PR #1442 merged')
  })

  it('a folded or batch-shipped PR says so, with the fix trail words (F1, F8)', () => {
    const fold = { folded_into: { pr_number: 1418, from_pr_number: 1414 } }
    expect(fixPrClause({ pr_number: 1414, pr_state: 'closed' }, fold)).toBe('fix PR #1414 closed, folded into #1418 (not merged yet)')
    expect(fixPrClause({ pr_number: 1414, pr_state: 'closed', merged_via_pr_number: 1418 }, fold)).toBe('fix PR #1414 closed, folded into #1418 (merged)')
    // The fold note is about another fix's PR: this one closed on its own (review r3 P1-1).
    expect(fixPrClause({ pr_number: 1457, pr_state: 'closed' }, fold)).toBe('fix PR #1457 closed, not merged')
  })

  it('is null for a fix with no PR', () => {
    expect(fixPrClause({ pr_number: null, pr_state: null }, null)).toBeNull()
    expect(fixPrClause(undefined, null)).toBeNull()
  })
})

describe('statusSentence', () => {
  it('joins the state and the clause into one sentence', () => {
    expect(statusSentence('Diagnosed', 'fix PR #1442 closed, not merged')).toBe('Diagnosed · fix PR #1442 closed, not merged')
    expect(statusSentence('Live since 7 Dec', 'fix PR #1442 merged')).toBe('Live since 7 Dec · fix PR #1442 merged')
  })

  it('keeps the state alone when the clause adds nothing true about now', () => {
    expect(statusSentence('Fix failed', null)).toBe('Fix failed')
    // A new fix is being drafted: the older PR is not this bug's state.
    expect(statusSentence('Drafting', 'fix PR #12 closed, not merged', { drafting: true })).toBe('Drafting')
    // The reopened history already names the shipped PR.
    expect(statusSentence('Came back', 'fix PR #1418 merged', { reopenedPr: 1418 })).toBe('Came back')
    expect(statusSentence('Came back', 'fix PR #1500 open', { reopenedPr: 1418 })).toBe('Came back · fix PR #1500 open')
  })
})
