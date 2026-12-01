import { afterEach, describe, expect, it, vi } from 'vitest'
import { needsYouChangeLine, readNeedsYouSeen, sinceOpenedLine, writeNeedsYouSeen } from './needsYouSeen'

describe('needsYouChangeLine', () => {
  it('says nothing when the last count is unknown or the same', () => {
    expect(needsYouChangeLine(null, 36)).toBeNull()
    expect(needsYouChangeLine(36, 36)).toBeNull()
  })

  it('says how many more or fewer bugs need you than last time (live walk: 35 → 23)', () => {
    expect(needsYouChangeLine(33, 36)).toBe('+3 since you last looked')
    expect(needsYouChangeLine(35, 23)).toBe('12 fewer since you last looked')
  })
})

describe('the last count this browser saw', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('round-trips per app and per person', () => {
    writeNeedsYouSeen('app-a', 23)
    expect(readNeedsYouSeen('app-a')).toBe(23)
    expect(readNeedsYouSeen('app-b')).toBeNull()
    writeNeedsYouSeen('app-a', 5, 'user-1')
    expect(readNeedsYouSeen('app-a', 'user-1')).toBe(5)
    expect(readNeedsYouSeen('app-a', 'user-2')).toBeNull()
  })

  it('reads junk as unknown', () => {
    localStorage.setItem('mushi:needs-you-seen:app-a', 'lots')
    expect(readNeedsYouSeen('app-a')).toBeNull()
  })

  it('never throws when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(readNeedsYouSeen('app-a')).toBeNull()
    expect(() => writeNeedsYouSeen('app-a', 3)).not.toThrow()
  })
})

// Re-check 2026-12-01 night (U1): Needs you went 13 → 14 → 15 in twenty minutes with no note.
describe('sinceOpenedLine', () => {
  it('says how the count moved while the page stayed open, and nothing before it moves', () => {
    expect(sinceOpenedLine(13, 13)).toBeNull()
    expect(sinceOpenedLine(null, 14)).toBeNull()
    expect(sinceOpenedLine(13, 14)).toBe('+1 since you opened this page')
    expect(sinceOpenedLine(15, 13)).toBe('2 fewer since you opened this page')
  })
})
