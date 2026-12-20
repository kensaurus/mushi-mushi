/**
 * North Star G6/G7 (the owner's spec 2026-12-14): the evidence rung of a claim and the falsifier
 * of a hypothesis, from stored data only.
 *   ○ not reproduced · ◐ reproduced (a stored E3) · ● a test failed before the fix and passed after
 *   (the check that found it passed again live, or an active bug guard, ADR 0129).
 * A person's word, Sentry going quiet or an acceptance check proves the fix works, not that a test
 * failed first: none of them fills ●. A falsifier is the stored test and prediction, never made up.
 */

import { describe, expect, it } from 'vitest'
import { EVIDENCE_RUNG, evidenceRung } from './evidenceRung'
import { NO_FALSIFIER_LINE, falsifierLine } from './experienceView'

const WORDS = { source: 'widget', description: 'the total is wrong' }

describe('evidenceRung', () => {
  it('is ○ until something reproduced it, whatever the signs', () => {
    expect(evidenceRung(WORDS).rung).toBe('unreproduced')
    // Words and a picture: two kinds agree it happened, still not reproduced.
    expect(evidenceRung({ ...WORDS, screenshot_url: 'https://x/s.png' }).rung).toBe('unreproduced')
  })

  it('is ◐ when the stored grade says it was reproduced (E3)', () => {
    expect(evidenceRung({ ...WORDS, experience: { grade: { level: 'E3', signs: ['symbol'] } } }).rung).toBe('reproduced')
  })

  it('is ● only for a test that failed before the fix and passed after it', () => {
    expect(evidenceRung({ ...WORDS, live_confirmation: { by: 'check' } }).rung).toBe('proven')
    expect(evidenceRung(WORDS, [{ state: 'active', testPath: 'e2e/total.spec.ts' }])).toEqual({
      rung: 'proven',
      hint: 'The test e2e/total.spec.ts failed before the fix and passed after it.',
    })
  })

  it('never fills ● from a confirmation that ran no failing test first, or from a doubtful guard', () => {
    for (const by of ['person', 'signal', 'acceptance']) {
      expect(evidenceRung({ ...WORDS, live_confirmation: { by } }).rung).toBe('unreproduced')
    }
    expect(evidenceRung(WORDS, [{ state: 'lax_suspect' }, { state: 'retired' }]).rung).toBe('unreproduced')
    expect(evidenceRung({ ...WORDS, experience: { grade: { level: 'E3' } } }, [{ state: 'lax_suspect' }]).rung).toBe('reproduced')
  })

  it('has one glyph per rung', () => {
    expect(Object.values(EVIDENCE_RUNG).map((r) => r.glyph)).toEqual(['○', '◐', '●'])
  })
})

describe('falsifierLine', () => {
  it('says what would prove the hypothesis wrong from its stored test and prediction', () => {
    expect(falsifierLine({ test: 'reload after saving', predicts: 'a reload shows the row' })).toBe('Wrong if “reload after saving” does not show “a reload shows the row”')
    expect(falsifierLine({ test: 'query both right after a save', predicts: null })).toBe('Would be proved wrong by: “query both right after a save”')
    expect(falsifierLine({ test: '  ', predicts: 'the primary has the row' })).toBe('Wrong if this is not seen: “the primary has the row”')
  })

  it('invents nothing when neither is stored', () => {
    expect(falsifierLine({ test: null, predicts: null })).toBeNull()
    expect(falsifierLine({})).toBeNull()
    expect(NO_FALSIFIER_LINE).toBe('No falsifier stated yet')
  })
})
