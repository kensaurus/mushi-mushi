/**
 * "Came back" has one meaning (owner's review r5, 2026-12-17): the same problem was seen again after
 * its fix went live. The regression watch counts anything that broke after a merge; on Fixes it was
 * called "Regressed" and on Promises "AI fixes that came back", so two pages disagreed with N4.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BROKE_AFTER_MERGE, CAME_BACK } from './facts'
import { heldUndoneWords } from './heldFixes'
import { metricLabel, metricShortLabel, unconfirmedWords } from './promiseHealth'

describe('came back', () => {
  it('is the word of N4\'s split, and its definition is in the number\'s tooltip', () => {
    expect(unconfirmedWords({ id: 'confirmed_after_ship', detail: { came_back: 6, not_seen: 0, no_chance: 0 } })).toBe(`6 ${CAME_BACK.words}`)
    expect(metricLabel('confirmed_after_ship')).toContain(CAME_BACK.scope)
  })

  it('is said on Changes to read only when the bug was seen again', () => {
    expect(heldUndoneWords({ cameBack: true, bugBack: true })).toBe('The bug came back after it shipped')
    expect(heldUndoneWords({ cameBack: true, bugBack: false })).toBe(BROKE_AFTER_MERGE.name)
    // An older server does not say which: never claim the bug returned.
    expect(heldUndoneWords({ cameBack: true })).toBe(BROKE_AFTER_MERGE.name)
    expect(heldUndoneWords({ cameBack: false })).toBeNull()
  })

  it('never names what the regression watch counts', () => {
    for (const words of [metricLabel('ai_vs_hand_regression'), metricShortLabel('ai_vs_hand_regression'), BROKE_AFTER_MERGE.name]) {
      expect(words).not.toMatch(/came back|regress|reopen/i)
    }
    const strip = readFileSync(join(__dirname, '../components/fixes/FixSupervisionStrip.tsx'), 'utf8')
    expect(strip).toContain('{BROKE_AFTER_MERGE.name}')
    expect(strip).not.toMatch(/>\s*Regressed/)
  })
})
