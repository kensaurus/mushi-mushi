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
 * monthSoFar is the other number on that card: the UTC day and the length of
 * that UTC month, taken from one instant. The forecast adds the daily rate
 * for each full UTC day still left in that month (today is already logged).
 *
 * The budget also charges calls the price book has not priced yet, at a
 * conservative estimate (server _shared/llm-budget.ts). That estimate is
 * added to the forecast, and the stop line says the figure includes it.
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
 * Day of the UTC month and how many days that month has, from one instant.
 * Both fields are read in UTC so the "2 of 31 days" line and the month-end
 * forecast stay on the same calendar the spend cap uses (the 1st, UTC).
 */
export function monthSoFar(now: Date): { daysElapsed: number; daysInMonth: number } {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  return {
    daysElapsed: now.getUTCDate(),
    // Date.UTC, not `new Date(year, month + 1, 0)`. That constructor is
    // local midnight, so getUTCDate() is the previous day east of UTC
    // (December showed 30 days, November 29).
    daysInMonth: new Date(Date.UTC(year, month + 1, 0)).getUTCDate(),
  }
}

/** The words for the estimate, e.g. "an estimate for 3 calls not yet priced"; null when there is none. */
function unpricedEstimatePhrase(estimate: { usd: number; calls: number } | null | undefined): string | null {
  if (!estimate || !(estimate.usd > 0)) return null
  return `an estimate for ${estimate.calls} call${estimate.calls === 1 ? '' : 's'} not yet priced`
}

export function budgetForecast(input: {
  budgetUsd: number | null
  forecastUsd: number
  fmt: (usd: number) => string
  /** What the budget charges for calls not yet priced this month. */
  unpricedEstimate?: { usd: number; calls: number } | null
}): BudgetForecast {
  const { budgetUsd, fmt } = input
  if (budgetUsd == null || !(budgetUsd > 0)) return { tone: 'ok', alert: null }
  const phrase = unpricedEstimatePhrase(input.unpricedEstimate)
  const forecastUsd = input.forecastUsd + (phrase ? input.unpricedEstimate!.usd : 0)
  const counted = phrase ? `this month's spend, including ${phrase},` : "this month's spend"
  const stop = `When ${counted} reaches ${fmt(budgetUsd)}, Mushi Mushi stops AI calls until the 1st.`
  if (forecastUsd >= budgetUsd) {
    return { tone: 'over', alert: `At this pace the month ends near ${fmt(forecastUsd)}, over your ${fmt(budgetUsd)} budget. ${stop}` }
  }
  if (forecastUsd >= budgetUsd * WARN_SHARE) {
    return { tone: 'warn', alert: `At this pace the month ends near ${fmt(forecastUsd)}, close to your ${fmt(budgetUsd)} budget. ${stop}` }
  }
  return { tone: 'ok', alert: null }
}
