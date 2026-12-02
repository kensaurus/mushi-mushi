import { describe, expect, it } from 'vitest'
import { budgetForecast, monthSoFar } from './budgetForecast'

const fmt = (usd: number) => `$${usd.toFixed(2)}`

describe('budgetForecast', () => {
  it('says a forecast as a forecast, never as a percent of the budget (review §4.11: "$25 at 404%")', () => {
    const out = budgetForecast({ budgetUsd: 25, forecastUsd: 101, fmt })
    expect(out.tone).toBe('over')
    expect(out.alert).toContain('At this pace the month ends near $101.00, over your $25.00 budget.')
    expect(out.alert).not.toMatch(/%/)
    expect(out.alert).toContain("When this month's spend reaches $25.00, Mushi Mushi stops AI calls until the 1st.")
  })

  it('counts the estimate for calls not yet priced, and says the figure includes it', () => {
    const est = { usd: 5, calls: 3 }
    const out = budgetForecast({ budgetUsd: 50, forecastUsd: 36, fmt, unpricedEstimate: est })
    // 36 alone is quiet; 36 + 5 reaches the 80% warning.
    expect(out.tone).toBe('warn')
    expect(out.alert).toContain('the month ends near $41.00')
    expect(out.alert).toContain("When this month's spend, including an estimate for 3 calls not yet priced, reaches $50.00")
    expect(budgetForecast({ budgetUsd: 50, forecastUsd: 36, fmt, unpricedEstimate: { usd: 0, calls: 0 } })).toEqual({ tone: 'ok', alert: null })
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

describe('monthSoFar', () => {
  it('counts December as 31 days and November as 30 when the clock is east of UTC', () => {
    const previous = process.env.TZ
    process.env.TZ = 'Asia/Tokyo'
    try {
      // 2026-12-02 15:00 UTC is still December 2 in Tokyo. The offset is this
      // date's, so a runner whose "today" is in another offset cannot skip it.
      const december = new Date(Date.UTC(2026, 11, 2, 15))
      expect(december.getTimezoneOffset()).toBeLessThan(0)
      expect(monthSoFar(december)).toEqual({ daysElapsed: 2, daysInMonth: 31 })

      const november = new Date(Date.UTC(2026, 10, 21, 15))
      expect(november.getTimezoneOffset()).toBeLessThan(0)
      expect(monthSoFar(november)).toEqual({ daysElapsed: 21, daysInMonth: 30 })
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })
})
