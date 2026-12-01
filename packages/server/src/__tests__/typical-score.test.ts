/**
 * FILE: packages/server/src/__tests__/typical-score.test.ts
 * PURPOSE: THE typical score (_shared/typical-score.ts). Live walk 2026-12-01
 *          (U4): Screens said "typical score 6/10" (median), the Timeline
 *          "Scorecard average 5.2/10" (mean) and Improvement runs "average
 *          score 55%" (mean, percent) about one app.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { typicalScore, typicalScoreOfFractions } from '../../supabase/functions/_shared/typical-score.ts'
import { typicalScore as screensTypicalScore } from '../../supabase/functions/_shared/ux-scorecard.ts'

describe('typicalScore', () => {
  it('is the median, the lower middle one for an even count, never a mean', () => {
    expect(typicalScore([2, 6, 7])).toBe(6)
    expect(typicalScore([4, 6, 7, 9])).toBe(6)
    // A mean would say 5.2 here; the typical screen scores 6.
    expect(typicalScore([1, 2, 6, 7, 10])).toBe(6)
    expect(typicalScore([])).toBeNull()
  })

  it('matches the Screens page rule on the same scores', () => {
    for (const s of [[5], [3, 8], [9, 1, 4, 6], [7, 7, 2, 10, 5, 6]]) expect(typicalScore(s)).toBe(screensTypicalScore(s))
  })

  it('reads stored fractions as whole points out of 10 (Improvement runs: 0.55 is 6/10, not 55%)', () => {
    expect(typicalScoreOfFractions([0.4, 0.55, 0.7])).toBe(6)
    expect(typicalScoreOfFractions([0.31, 0.92])).toBe(3)
    expect(typicalScoreOfFractions([])).toBeNull()
  })
})

describe('every page that sums scores reads it', () => {
  const read = (f: string) => readFileSync(resolve(__dirname, '../../supabase/functions/api/routes', f), 'utf8')
  it('Improvement runs and the Timeline', () => {
    expect(read('pdca.ts')).toMatch(/typicalScoreOfFractions\(/)
    expect(read('ux-timeline.ts')).toMatch(/mean_score: typicalScore\(/)
  })
})
