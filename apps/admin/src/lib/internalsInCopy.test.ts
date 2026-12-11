/**
 * Walk r8 #33: metric tooltips named the database ("Sums cost_usd on every llm_invocations row",
 * "Legacy llm_cost_usd rows", "GET /v1/super-admin/users metrics — counts auth.users",
 * "subscription_tier"). Every line a person reads says what is counted in plain words.
 */
import { describe, expect, it } from 'vitest'
import type { CostStats } from '../components/cost/types'
import * as cost from './costStatTooltips'
import * as users from './statTooltips/users'

/** A table, column, route or env name: snake_case words, `auth.users`, an HTTP verb + path. */
const INTERNAL = /\b[a-z]+_[a-z0-9_]+\b|\bauth\.users\b|\b(GET|POST|PUT|DELETE) \/v1\//

function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(texts)
  if (value && typeof value === 'object') return Object.values(value).flatMap(texts)
  return []
}

const STATS = {
  projectId: 'p', projectName: 'glot.it', totalSpendUsd: 64.69, spend24hUsd: 1, spend7dUsd: 2, spend30dUsd: 11.53,
  spendMonthUsd: 3, prior24hSpendUsd: 0.1, spendSpike24h: true, calls24h: 10, calls7d: 20, calls30d: 30, totalCalls: 4881,
  invocationCount: 4878, ledgerCount: 3, operationsCount: 4, modelsCount: 2, topOperation: 'classify-report:triage',
  topOperationUsd: 5, topModel: 'claude-haiku', topModelUsd: 4, lastCallAt: null, failedCalls24h: 0, platformKeyCalls24h: 5,
  byokCalls24h: 0, byokAnthropicConfigured: false, avgCostPerCall24h: 0.1, unpricedCalls30d: 0, unpricedCalls24h: 0,
  unpricedCallsOlder: 0, unpriced: [], budgetEstimateUsd: 0, budgetEstimateCalls: 0, topPriority: 'healthy', topPriorityLabel: null, topPriorityTo: null,
} as unknown as CostStats

describe('metric tooltips name no tables, columns or routes', () => {
  it('AI spend (Team › AI spend)', () => {
    const all = [
      cost.totalLoggedTooltip(STATS), cost.totalLoggedDetail(STATS), cost.spend24hTooltip(STATS), cost.spendMonthTooltip(STATS),
      cost.topDriverTooltip(STATS), cost.topDriverTooltip({ ...STATS, topOperation: null }), cost.operationsTooltip(STATS), cost.keySourceTooltip(STATS),
    ].flatMap(texts)
    for (const t of all) expect(t, t).not.toMatch(INTERNAL)
    expect(cost.totalLoggedDetail(STATS)).toBe('4,878 AI calls + 3 older records')
  })

  it('Users', () => {
    const m = { total_users: 29, paid_users: 0, mrr_usd: 0, signups_last_7d: 1, signups_last_30d: 3, churn_last_30d: 0 }
    const all = [users.totalSignupsTooltip(m), users.paidUsersTooltip(m), users.mrrTooltip(m), users.signups7dTooltip(m), users.signups30dTooltip(m), users.churn30dTooltip(m)].flatMap(texts)
    for (const t of all) expect(t, t).not.toMatch(INTERNAL)
  })
})
