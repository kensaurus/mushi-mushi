/**
 * A drop from the relabelling must never read as an improvement (r5-core and the lead, 2026-12-17).
 */
import { describe, expect, it } from 'vitest'
import { relabelWords } from './promiseHealth'

const NOW = Date.parse('2026-12-20T12:00:00Z')

describe('relabelWords', () => {
  it('says what moved and that counts fell because of the correction, for 30 days', () => {
    const w = relabelWords({ at: '2026-12-18T03:00:00Z', moved: 58 }, NOW)!
    expect(w).toMatch(/^On .*18, 58 reports an agent filed moved from Your team to Agents\. Counts fell because of that correction\.$/)
    expect(relabelWords({ at: '2026-12-18T03:00:00Z', moved: 1 }, NOW)).toContain('1 report an agent filed moved')
    expect(relabelWords({ at: '2026-11-01T00:00:00Z', moved: 58 }, NOW)).toBeNull()
  })

  it('says nothing with nothing moved, no run, or an older server', () => {
    expect(relabelWords({ at: '2026-12-18T03:00:00Z', moved: 0 }, NOW)).toBeNull()
    expect(relabelWords(null, NOW)).toBeNull()
    expect(relabelWords(undefined, NOW)).toBeNull()
  })
})
