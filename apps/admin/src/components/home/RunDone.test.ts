import { describe, expect, it } from 'vitest'
import { runDoneWords } from './RunDone'

describe('runDoneWords', () => {
  it('says how many and how long', () => {
    expect(runDoneWords({ decided: 4, minutes: 3 })).toBe('You decided 4 bugs in 3 minutes.')
    expect(runDoneWords({ decided: 1, minutes: 0 })).toBe('You decided 1 bug in under a minute.')
    expect(runDoneWords({ decided: 2, minutes: 1 })).toBe('You decided 2 bugs in 1 minute.')
    expect(runDoneWords({ decided: 2, minutes: 95 })).toBe('You decided 2 bugs.')
  })
})
