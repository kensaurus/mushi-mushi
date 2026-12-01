import { describe, expect, it } from 'vitest'
import { reportHeadline, roundLongDecimals, trackerIdLast } from './format'

describe('roundLongDecimals', () => {
  // Owner's walkthrough, 2026-11-17: "The alarm recorded 15.341893476 GB".
  it('rounds raw values for reading, and leaves whole numbers, short decimals and versions alone', () => {
    expect(roundLongDecimals('The alarm recorded 15.341893476 GB, above the 15 GB threshold')).toBe('The alarm recorded 15.34 GB, above the 15 GB threshold')
    expect(roundLongDecimals('0.000123456 · 1234.56789 · 7444 ms · v1.2.3 · 3442.8 ms · 15.0')).toBe('0.000123 · 1234.6 · 7444 ms · v1.2.3 · 3442.8 ms · 15.0')
  })
})

// Live walk 2026-12-01 (N11): internal ids led the bug titles ("BL-014: e2e specs …").
describe('trackerIdLast', () => {
  it('moves a leading tracker id to the end, for display', () => {
    expect(trackerIdLast('BL-014: e2e specs time out on the slow runner')).toBe('e2e specs time out on the slow runner (BL-014)')
    expect(trackerIdLast('[ABC-12] Save button fires twice')).toBe('Save button fires twice (ABC-12)')
    expect(trackerIdLast('GH-7 — Login loops')).toBe('Login loops (GH-7)')
    expect(reportHeadline('BL-014: e2e specs time out')).toBe('e2e specs time out (BL-014)')
  })

  it('leaves a title with no separated id as it is', () => {
    expect(trackerIdLast('UTF-8 encoding breaks the export')).toBe('UTF-8 encoding breaks the export')
    expect(trackerIdLast('Save fails after BL-014 landed')).toBe('Save fails after BL-014 landed')
  })
})
