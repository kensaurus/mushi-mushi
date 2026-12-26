/**
 * FILE: apps/admin/src/lib/reportAllowance.ts
 * PURPOSE: A plan that limits reports, in words. None of ours does since 2026-10-28, but a self-hosted
 *          operator can set a limit in `pricing_plans`, and the server then refuses reports past it
 *          (`_shared/quota.ts` decideQuota). Billing and Home say it with these words.
 */
import type { BillingTeam } from './billingTeams'
import { formatLlmCost } from './format'

// The severity of the whole line.
type UsageTone = 'ok' | 'warn' | 'danger' | 'muted'

export interface UsageHeadline {
  tone: UsageTone
  /** Short label for the right-aligned chip ("Within quota" / "Approaching quota" / "Over quota"). */
  chipLabel: string
  /** Long-form sentence under the bar. Plan-aware. `null` => suppress (no signal yet). */
  narrative: string | null
}

/** A retired plan that counts reports: refused past the limit, or billed. Diagnoses are lib/diagnosisAllowance.ts. */
export function reportsHeadline(used: number, limit: number | null, pct: number | null, overQuota: boolean, overageRate: number | null): UsageHeadline {
  if (limit == null) return { tone: 'muted', chipLabel: 'Unlimited', narrative: null }
  const unit = (n: number) => (n === 1 ? 'report' : 'reports')
  if (overQuota || (pct != null && pct >= 100)) {
    const extra = Math.max(0, used - limit)
    if (overageRate == null || overageRate <= 0) {
      return {
        tone: 'danger',
        chipLabel: 'Over quota',
        narrative:
          extra > 0
            ? `${extra.toLocaleString()} ${unit(extra)} rejected this period. Upgrade to keep ingesting.`
            : 'New reports are being rejected. Upgrade to keep ingesting.',
      }
    }
    return {
      // Billed, not refused: reports still arrive.
      tone: 'warn',
      chipLabel: 'Over quota',
      narrative: `${extra.toLocaleString()} overage ${unit(extra)}, billed at $${overageRate.toFixed(4)} each: ${formatLlmCost(extra * overageRate)} this cycle.`,
    }
  }
  if (pct != null && pct >= 80) {
    const left = Math.max(0, limit - used)
    return { tone: 'warn', chipLabel: 'Approaching quota', narrative: `${left.toLocaleString()} ${unit(left)} left this period.` }
  }
  return { tone: 'ok', chipLabel: pct != null ? `${pct}% used` : 'Within quota', narrative: null }
}

/** The team's reports against that limit, every app of the team this person sees. Null: no limit. */
export function reportsOfTeam({ app, apps }: BillingTeam): UsageHeadline | null {
  const limit = app.limit_reports
  if (limit == null) return null
  const used = apps.reduce((n, a) => n + a.usage.reports, 0)
  // An annual subscription has nothing that could bill more.
  const rate = app.subscription?.billing_interval === 'annual' ? null : app.tier?.overage_unit_amount_decimal
  return reportsHeadline(used, limit, limit > 0 ? Math.floor((used / limit) * 100) : 100, false, rate ?? null)
}
