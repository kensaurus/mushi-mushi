/**
 * How sure it is that a bug happens, as steps and a word. The recount of signs is the bug page's (N4,
 * 2026-12-09): a stored "One sign" beside words and a picture still reads two kinds.
 */

import { describe, expect, it } from 'vitest'
import { sureOf } from './bugSure'

const row = (over: Record<string, unknown> = {}) => ({ description: 'the total is wrong', source: 'widget', ...over }) as Parameters<typeof sureOf>[0]
const graded = (level: string, signs: string[] = []) => ({ experience: { source: 'stage1', grade: { level, signs } } })
const steps = (over: Record<string, unknown>) => { const s = sureOf(row(over)); return s && [s.step, s.of, s.word] }

describe('sureOf', () => {
  it('draws nothing for a bug nobody graded', () => {
    expect(sureOf(row())).toBeNull()
    expect(sureOf(row({ experience: { source: 'stage1' } }))).toBeNull()
  })

  it('counts the signs of a whole report nobody graded, as the bug page does', () => {
    const whole = row({ console_logs: [{ level: 'error', message: 'TypeError' }] })
    expect(sureOf(whole)).toBeNull()
    expect(sureOf(whole, true)).toMatchObject({ step: 2, of: 4, word: 'Two kinds of evidence agree' })
  })

  // Newcomer test, 2026-12-28: "One sign" filled two of four.
  it('fills one step for one sign and none for a guess', () => {
    expect(steps({ ...graded('E0'), description: '' })).toEqual([0, 4, 'Guess'])
    expect(steps(graded('E1', ['symbol']))).toEqual([1, 4, 'One sign'])
    expect(steps({ ...graded('E1', ['symbol']), screenshot_path: 'shots/1.png' })).toEqual([2, 4, 'Two kinds of evidence agree'])
    expect(steps(graded('E3', ['symbol']))).toEqual([3, 4, 'Reproduced'])
  })

  it('has three of its own for a finding read in the code, and none filled where nobody rated it', () => {
    expect(steps({ known_by: 'inferred', evidence_level: 'suspected', ...graded('E2') })).toEqual([1, 3, 'Suspected, not proven yet'])
    expect(steps({ known_by: 'inferred', evidence_level: 'reproduced' })).toEqual([3, 3, 'Reproduced'])
    expect(steps({ known_by: 'inferred', evidence_level: null })).toEqual([0, 3, 'Not rated yet'])
  })

  it("reads a test report's words as a person's, from the row's metadata_source", () => {
    expect(steps({ source: 'site_watch', metadata_source: 'admin_test_report', ...graded('E1') })).toEqual([1, 4, 'One sign'])
  })

  it('says when two kinds disagree, and is less sure then', () => {
    const s = sureOf(row({ screenshot_path: 'a.png', experience: { grade: { level: 'E2', signs: ['symbol', 'icon'], contradiction: 'The picture shows it working.' } } }))
    expect([s?.step, s?.contradiction]).toEqual([1, 'The picture shows it working.'])
  })
})
