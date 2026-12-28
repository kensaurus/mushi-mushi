import { describe, expect, it } from 'vitest'
import { wayHeldInWords, wayInWords } from './wayWords'

describe("the bug's way in words", () => {
  it('says the step, that it came back and what holds it', () => {
    expect(wayInWords('classified')).toBe('Status: Sorted, step 2 of 5')
    expect(wayHeldInWords({ hold: 'failed', back: true })).toBe('It came back after a fix. The fix failed.')
    expect(wayHeldInWords({})).toBeNull()
    expect(wayHeldInWords({ hold: 'person' })).toBe('It waits for a person.')
  })
})
