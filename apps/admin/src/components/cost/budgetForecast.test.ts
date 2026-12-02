import { describe, expect, it } from 'vitest'
import { budgetForecast, utcDayOfMonth, utcDaysInMonth } from './budgetForecast'

const fmt = (usd: number) => `$${usd.toFixed(2)}`

describe('budgetForecast', () => {
  it('says a forecast as a forecast, never as a percent of the budget (review §4.11: "$25 at 404%")', () => {
    const out = budgetForecast({ budgetUsd: 25, forecastUsd: 101, fmt })
    expect(out.tone).toBe('over')
    expect(out.alert).toContain('At this pace the month ends near $101.00, over your $25.00 budget.')
    expect(out.alert).not.toMatch(/%/)
    expect(out.alert).toContain('When actual spend this month reaches $25.00')
  })

  it('warns from 80% of the budget and is quiet below it', () => {
    expect(budgetForecast({ budgetUsd: 50, forecastUsd: 40, fmt }).tone).toBe('warn')
    expect(budgetForecast({ budgetUsd: 50, forecastUsd: 39.99, fmt })).toEqual({ tone: 'ok', alert: null })
  })

  it('says nothing without a budget', () => {
    expect(budgetForecast({ budgetUsd: null, forecastUsd: 500, fmt })).toEqual({ tone: 'ok', alert: null })
    expect(budgetForecast({ budgetUsd: 0, forecastUsd: 500, fmt })).toEqual({ tone: 'ok', alert: null })
  })
})

describe('utc month length', () => {
  // Report 2dfd5f07: December showed "2 of 30 days", November "21 of 29".
  // The card takes the UTC year and month, builds that calendar day in local
  // time, then reads getUTCDate(). East of UTC, local midnight on the last
  // day is still the previous UTC date.
  it('counts the real UTC length of December and November', () => {
    // 2026-12-02 09:44 UTC+8
    const december = new Date('2026-12-02T01:44:00.000Z')
    expect(utcDayOfMonth(december)).toBe(2)
    expect(utcDaysInMonth(december)).toBe(31)

    // 2026-11-21 12:00 UTC+8
    const november = new Date('2026-11-21T04:00:00.000Z')
    expect(utcDayOfMonth(november)).toBe(21)
    expect(utcDaysInMonth(november)).toBe(30)
  })

  it('stays on the UTC month when local midnight would be the previous UTC day', () => {
    const december = new Date('2026-12-02T01:44:00.000Z')
    const localMidnightUtcDay = new Date(
      december.getUTCFullYear(),
      december.getUTCMonth() + 1,
      0,
    ).getUTCDate()
    expect(utcDaysInMonth(december)).toBe(31)
    // getTimezoneOffset() is negative east of UTC, where the old formula is short.
    if (new Date().getTimezoneOffset() < 0) {
      expect(localMidnightUtcDay).toBe(30)
    }
  })

  it('counts February and the 30-day months', () => {
    expect(utcDaysInMonth(new Date('2024-02-15T12:00:00.000Z'))).toBe(29)
    expect(utcDaysInMonth(new Date('2025-02-15T12:00:00.000Z'))).toBe(28)
    expect(utcDaysInMonth(new Date('2026-04-15T12:00:00.000Z'))).toBe(30)
    expect(utcDaysInMonth(new Date('2026-01-31T23:30:00.000Z'))).toBe(31)
  })
})
