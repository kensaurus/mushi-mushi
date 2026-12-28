import { describe, expect, it } from 'vitest'
import { FIXED_NAMES, journeyVisitsDetail, mushiFixedLine, signedInPeople, VISIT_NAMES } from './numberNames'

describe('one name per number (live walk 2026-12-01)', () => {
  it('bugs fixed: the three counts never share a name (7 · 214 · 298 on one app)', () => {
    const names = Object.values(FIXED_NAMES)
    expect(new Set(names).size).toBe(names.length)
    for (const n of names) expect(n).toMatch(/30 days|all time/)
    expect(mushiFixedLine(7)).toBe('7 bugs with a Mushi Mushi fix merged or live in the last 30 days.')
    expect(mushiFixedLine(1)).toBe('1 bug with a Mushi Mushi fix merged or live in the last 30 days.')
  })

  it('visits: page views, sessions and visits with page views are three names (29 · 465 · 69)', () => {
    const names = Object.values(VISIT_NAMES)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('review r8 #13 #14: visits and people', () => {
  it('Journeys counts every visit (with its first page), said with its window', () => {
    expect(VISIT_NAMES.journeyVisits).toBe('Visits')
    expect(journeyVisitsDetail({ drawn: 1130, all: 1130, days: 30, sampled: false })).toBe('last 30 days')
    expect(journeyVisitsDetail({ drawn: 10000, all: 12500, days: 30, sampled: true })).toBe('10,000 of 12,500 drawn, last 30 days (the latest 10,000)')
    // An older server sends no session rows: the map is then the visits that opened another page.
    expect(journeyVisitsDetail({ drawn: 21, all: null, days: 30, sampled: false })).toBe('that opened another page, last 30 days')
  })

  it('one word for a person the app named', () => {
    expect(signedInPeople('8')).toBe('8 signed in during a visit')
  })
})
