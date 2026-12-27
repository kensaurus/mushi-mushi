import { describe, expect, it } from 'vitest'
import { lessonsNow, lessonsTabCount } from './lessonsTabCount'

describe('lessonsTabCount', () => {
  it('shows the rules in use on the rules tab, the same number as the header (review §4.11: 23 vs 2)', () => {
    expect(lessonsTabCount('lessons', { activeLessons: 23, readyToPromote: 0 })).toBe(23)
  })

  it('leaves out a lesson that waits for approval, as the header does', () => {
    expect(lessonsTabCount('lessons', { activeLessons: 4, waitingApproval: 1, readyToPromote: 0 })).toBe(3)
    expect(lessonsTabCount('lessons', { activeLessons: 1, waitingApproval: 1, readyToPromote: 0 })).toBeUndefined()
  })

  it('shows the patterns ready to promote on the patterns tab, and nothing for zero or other tabs', () => {
    expect(lessonsTabCount('clusters', { activeLessons: 23, readyToPromote: 4 })).toBe(4)
    expect(lessonsTabCount('clusters', { activeLessons: 23, readyToPromote: 0 })).toBeUndefined()
    expect(lessonsTabCount('query', { activeLessons: 23, readyToPromote: 4 })).toBeUndefined()
  })
})

describe('lessonsNow', () => {
  it('says the numbers the tabs show, never the groups of bugs seen once', () => {
    expect(lessonsNow({ activeLessons: 21, readyToPromote: 1 })).toBe('21 rules in use, 1 new one waits for you')
    expect(lessonsNow({ activeLessons: 4, waitingApproval: 1, readyToPromote: 2 })).toBe('3 rules in use, 3 new ones wait for you')
    expect(lessonsNow({ activeLessons: 1, readyToPromote: 0 })).toBe('1 rule in use, none waits for you')
  })
})
