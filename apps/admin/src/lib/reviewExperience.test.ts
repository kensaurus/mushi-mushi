/**
 * The AI review's experience findings as status rows (ADR 0131, 0118): shared words, plain
 * labels, codes never shown.
 */
import type { FixReviewExperience } from './fixReview'
import { describe, expect, it } from 'vitest'
import { removalAskedNote, reviewExperienceRows } from './reviewExperience'

describe('reviewExperienceRows', () => {
  it('no findings (an older review): no rows', () => {
    expect(reviewExperienceRows(null)).toEqual([])
    expect(reviewExperienceRows(undefined)).toEqual([])
  })

  it('all clear reads OK, except unknowns which read Not checked', () => {
    const rows = reviewExperienceRows({ restores_flow: 'yes', new_breakdowns: [], vertical_fit: 'yes', hypothesis_tested: 'unknown', hides_useful_seam: false })
    expect(rows.map((r) => [r.key, r.state])).toEqual([
      ['restores_flow', 'ok'],
      ['new_breakdowns', 'ok'],
      ['vertical_fit', 'ok'],
      ['hypothesis_tested', 'not_checked'],
      ['hides_useful_seam', 'ok'],
    ])
    expect(rows.find((r) => r.key === 'new_breakdowns')!.reason).toBe('None seen')
  })

  it('problems read Needs you, with the breakdowns as plain labels and unknown codes dropped', () => {
    const rows = reviewExperienceRows({ restores_flow: 'no', new_breakdowns: ['void', 'zzz'], vertical_fit: 'no', hypothesis_tested: 'no', hides_useful_seam: true })
    expect(rows.every((r) => r.state === 'needs_you')).toBe(true)
    expect(rows.find((r) => r.key === 'new_breakdowns')!.reason).toBe('Empty, no idea why')
    expect(reviewExperienceRows({ restores_flow: 'partly', new_breakdowns: [], vertical_fit: 'unknown', hypothesis_tested: 'yes', hides_useful_seam: false })[0]).toMatchObject({ state: 'needs_you', reason: 'Only partly' })
  })

  it('an unexpected word from an older or newer server reads Not checked', () => {
    const rows = reviewExperienceRows({ restores_flow: 'sometimes', new_breakdowns: [], vertical_fit: 'maybe', hypothesis_tested: 'yes', hides_useful_seam: false } as never)
    expect(rows[0]!.state).toBe('not_checked')
    expect(rows[2]!.state).toBe('not_checked')
  })
})

describe('is the cause shown, and was a removal asked for', () => {
  const base: FixReviewExperience = { restores_flow: 'yes', new_breakdowns: [], vertical_fit: 'yes', hypothesis_tested: 'yes', hides_useful_seam: false }
  const cause = (x: object) => reviewExperienceRows({ ...base, ...x }).find((r) => r.key === 'cause_shown')

  it('says the one check that would settle a cause that is only likely', () => {
    expect(cause({})).toBeUndefined()
    expect(cause({ cause_shown: 'yes' })).toMatchObject({ state: 'ok', reason: null })
    expect(cause({ cause_shown: 'no', cause_proof_step: 'Open /plans signed out.' })).toMatchObject({ state: 'needs_you', reason: 'To settle it: Open /plans signed out.' })
    const undone = (x: object) => reviewExperienceRows({ ...base, ...x }).find((r) => r.key === 'undone_part')
    expect(undone({})).toBeUndefined()
    expect(undone({ undone_part: null })).toMatchObject({ state: 'ok', reason: null })
    expect(undone({ undone_part: 'The map still disappears.' })).toMatchObject({ state: 'needs_you', reason: 'Left undone: The map still disappears.' })
    expect(cause({ cause_shown: 'unknown' })).toMatchObject({ state: 'not_checked', reason: null })
  })

  it('notes a removal only when every removal has its own answer', () => {
    const exp = { ...base, new_breakdowns: [], removals_asked: ['yes' as const, 'no' as const, 'unknown' as const] }
    expect([0, 1, 2].map((i) => removalAskedNote(exp, i, 3))).toEqual(['the report asked for this', 'the report did not ask for this', null])
    expect(removalAskedNote(exp, 0, 2)).toBeNull()
    expect(removalAskedNote(null, 0, 1)).toBeNull()
  })
})
