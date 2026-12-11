import { describe, expect, it } from 'vitest'
import { FIXED_NAMES, mushiFixedLine, VISIT_NAMES } from './numberNames'

describe('one name per number (live walk 2026-12-01)', () => {
  it('bugs fixed: the three counts never share a name (7 · 214 · 298 on one app)', () => {
    const names = Object.values(FIXED_NAMES)
    expect(new Set(names).size).toBe(names.length)
    for (const n of names) expect(n).toMatch(/30 days|all time/)
    expect(mushiFixedLine(7)).toBe('7 bugs with a Mushi Mushi fix shipped in the last 30 days.')
    expect(mushiFixedLine(1)).toBe('1 bug with a Mushi Mushi fix shipped in the last 30 days.')
  })

  it('visits: page views, sessions and visits with page views are three names (29 · 465 · 69)', () => {
    const names = Object.values(VISIT_NAMES)
    expect(new Set(names).size).toBe(names.length)
  })
})
