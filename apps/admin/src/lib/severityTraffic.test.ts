/**
 * One palette, one colour for each severity, and the same words everywhere (ADR 0169). What the colours
 * measure is in packages/server/src/__tests__/severity-contrast.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { SEVERITY_LOOK, severityLook } from './severityTraffic'

describe('the severity palette', () => {
  it('gives every severity its own fill, the same in a cell and in a drawing', () => {
    const looks = Object.values(SEVERITY_LOOK)
    expect(new Set(looks.map((s) => s.bg)).size).toBe(looks.length)
    for (const s of looks) expect(s.fill).toBe(s.bg.replace('bg-', 'fill-'))
  })

  it('reads anything else as not scored', () => {
    for (const other of [null, undefined, '', 'unscored', 'constructor', 'CRITICAL']) expect(severityLook(other).key).toBe('unrated')
    expect(severityLook('critical').label).toBe('Critical')
  })
})
