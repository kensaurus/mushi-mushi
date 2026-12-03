/**
 * The running bar's label and the "running long" card must say the same usual time. "8 / 1 min"
 * sat under "8 min so far, usually 21 s" for the same Gitleaks job (scorecard 2026-12-03).
 */
import { describe, expect, it } from 'vitest'
import { runLabel } from './CiStatusBoard'

describe('runLabel', () => {
  it('keeps the compact form when both times are a minute or more', () => {
    expect(runLabel({ elapsedS: 18 * 60, usualS: 16 * 60 })).toBe('18 / 16 min')
  })

  it('says seconds for a usual time under a minute, never "1 min"', () => {
    expect(runLabel({ elapsedS: 8 * 60, usualS: 21 })).toBe('8 min / 21 s')
    expect(runLabel({ elapsedS: 40, usualS: 25 })).toBe('40 s / 25 s')
  })

  it('says only the elapsed time with no usual time yet, and "starting" before that', () => {
    expect(runLabel({ elapsedS: 120, usualS: null })).toBe('2 min')
    expect(runLabel({ elapsedS: null, usualS: 30 })).toBe('starting')
  })
})
