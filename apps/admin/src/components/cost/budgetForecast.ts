/**
 * FILE: apps/admin/src/components/cost/budgetForecast.ts
 * PURPOSE: The month-end forecast against the monthly AI budget, in words.
 *
 * One number per name (outside review §4.11, ADR 0075 batch 2): the card said
 * "$25 ... (404%)" while Personas said "$12.96 of $50" this month. The percent
 * was a forecast, but read as money spent. Spent-of-budget is the server's
 * number (_shared/llm-budget.ts, the one that stops AI calls); the forecast
 * is said as a forecast and never as a percent of the budget.
 *
 * The card also shows "N of M days" in UTC and multiplies both forecasts by M.
 * M is the UTC month length (`utcDaysInMonth`). Building that date in local
 * time and then reading `getUTCDate()` is one day short east of UTC
 * (December 30, November 29).
 */

type BudgetForecastTone = 'ok' | 'warn' | 'over'

interface BudgetForecast {
  tone: BudgetForecastTone
  /** Null when there is nothing to warn about. */
  alert: string | null
}

/** At 80% of the budget, the forecast starts to warn. */
const WARN_SHARE = 0.8

/**
 * Day of the month in UTC. The spend card labels this count "UTC", matching
 * the server budget window, which resets on the 1st UTC.
 */
export function utcDayOfMonth(now: Date): number {
  return now.getUTCDate()
}

/**
 * Number of days in the UTC month that contains `now` (28–31).
 *
 * `Date.UTC(year, month + 1, 0)` is midnight UTC on the last day of that
 * month. `new Date(year, month + 1, 0)` is local midnight instead, so
 * `getUTCDate()` on it is the previous day anywhere east of UTC.
 */
export function utcDaysInMonth(now: Date): number {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
}

export function budgetForecast(input: {
  budgetUsd: number | null
  forecastUsd: number
  fmt: (usd: number) => string
}): BudgetForecast {
  const { budgetUsd, forecastUsd, fmt } = input
  if (budgetUsd == null || !(budgetUsd > 0)) return { tone: 'ok', alert: null }
  const stop = `When actual spend this month reaches ${fmt(budgetUsd)}, Mushi Mushi stops AI calls until the 1st.`
  if (forecastUsd >= budgetUsd) {
    return { tone: 'over', alert: `At this pace the month ends near ${fmt(forecastUsd)}, over your ${fmt(budgetUsd)} budget. ${stop}` }
  }
  if (forecastUsd >= budgetUsd * WARN_SHARE) {
    return { tone: 'warn', alert: `At this pace the month ends near ${fmt(forecastUsd)}, close to your ${fmt(budgetUsd)} budget. ${stop}` }
  }
  return { tone: 'ok', alert: null }
}
