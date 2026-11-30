/**
 * FILE: apps/admin/src/lib/proposedFix.test.ts
 * PURPOSE: "Proposed fix" is at most three plain sentences from the stored
 *          attempt (ADR 0075 §4), never the raw agent log.
 */
import { describe, expect, it } from 'vitest'
import { proposedFixSentences } from './proposedFix'

describe('proposedFixSentences', () => {
  it('nothing stored, nothing said', () => {
    expect(proposedFixSentences(null)).toEqual([])
    expect(proposedFixSentences({ summary: '  ', files_changed: [], rationale: null })).toEqual([])
  })

  it('drops the conventional-commit prefix and ends with a full stop', () => {
    expect(proposedFixSentences({ summary: 'fix(auth)!: refresh the token before it expires' })).toEqual([
      'Refresh the token before it expires.',
    ])
  })

  it('names up to two files, then counts the rest', () => {
    const [, files] = proposedFixSentences({
      summary: 'Guard the empty cart',
      files_changed: ['a/one.ts', 'b/two.ts', 'c/three.ts', 'd/four.ts'],
      lines_changed: 1,
    })
    expect(files).toBe('Changes 4 files (one.ts, two.ts and 2 more), 1 line.')
  })

  it('says no line count when none is stored', () => {
    expect(proposedFixSentences({ files_changed: ['src/x.ts'] })).toEqual(['Changes 1 file (x.ts).'])
  })

  it('takes the first sentence of the rationale, without markdown, capped', () => {
    const out = proposedFixSentences({ rationale: '**Root cause:** the list re-sorted on every keystroke. Then more text.' })
    expect(out).toEqual(['Root cause: the list re-sorted on every keystroke.'])
    const long = proposedFixSentences({ rationale: 'x'.repeat(400) })[0]!
    expect(long.length).toBeLessThanOrEqual(201)
  })

  it('never more than three sentences', () => {
    expect(
      proposedFixSentences({ summary: 'Fix it', files_changed: ['a.ts'], lines_changed: 3, rationale: 'Because it broke. And more.' }),
    ).toHaveLength(3)
  })
})
