import { describe, expect, it } from 'vitest'
import { budgetForecast } from './budgetForecast'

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
