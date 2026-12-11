import { describe, expect, it } from 'vitest'
import { FIXED_NAMES, mushiFixedLine, signedInPeople, VISIT_NAMES, visitsWithViewsDetail } from './numberNames'

describe('one name per number (live walk 2026-12-01)', () => {
  it('bugs fixed: the three counts never share a name (7 · 214 · 298 on one app)', () => {
    const names = Object.values(FIXED_NAMES)
    expect(new Set(names).size).toBe(names.length)
    for (const n of names) expect(n).toMatch(/30 days|all time/)
    expect(mushiFixedLine(7)).toBe('7 bugs with a Mushi fix shipped in the last 30 days.')
    expect(mushiFixedLine(1)).toBe('1 bug with a Mushi fix shipped in the last 30 days.')
  })

  it('visits: page views, sessions and visits with page views are three names (29 · 465 · 69)', () => {
    const names = Object.values(VISIT_NAMES)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('review r8 #13 #14: visits and people', () => {
  it('Journeys counts the visits that opened another page, out of every visit', () => {
    expect(VISIT_NAMES.visitsWithViews).toBe('Visits that opened another page')
    expect(visitsWithViewsDetail({ all: 1130, days: 30, sampled: false })).toBe('of 1,130 visits, last 30 days')
    expect(visitsWithViewsDetail({ all: null, days: 7, sampled: true })).toBe('last 7 days (from the latest 10,000 page views)')
  })

  it('one word for a person the app named', () => {
    expect(signedInPeople('8')).toBe('8 signed in')
  })
})
