/**
 * The AI review's experience findings as status rows (ADR 0131, 0118): shared words, plain
 * labels, codes never shown.
 */
import { describe, expect, it } from 'vitest'
import { reviewExperienceRows } from './reviewExperience'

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
