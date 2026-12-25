/**
 * FILE: apps/admin/src/components/billing/TeamUsageLine.tsx
 * PURPOSE: One line under the team's meters: the warning when diagnoses run out, and where this month
 *          is heading. The numbers themselves are the meters'; each app's own reports are AppUsageRows.
 */

import { Link } from 'react-router-dom'
import { formatLlmCost } from '../../lib/format'
import type { DiagnosisAllowance } from '../../lib/diagnosisAllowance'
import { buildUsageForecast, fmtBillingLimit, type PeriodCostInputs } from '../../lib/billingUsageForecast'

interface TeamUsageLineProps {
  /** Reports of all the team's apps this period. */
  reports: number
  limitReports: number | null
  pct: number | null
  periodStart: string | null
  periodEnd: string | null
  /** What happens to new diagnoses (lib/diagnosisAllowance.ts); null on a plan that counts reports. */
  allowance: DiagnosisAllowance | null
  /** The banner above says it already. */
  saidAbove?: boolean
  /** API-flagged, for a plan that counts reports. */
  overQuota: boolean
  /** USD per report once over included quota. `null` for plans without metered overage. */
  overageRate: number | null
  overageRateDiagnoses?: number | null
  basePriceUsd?: number
  spendCapUsd?: number | null
  /** Phase 2: diagnoses-metered plans — when non-null, diagnoses count, not reports. */
  diagnosesUsed?: number | null
  diagnosesLimit?: number | null
  /** Nobody is billed for this team: no price, no projection. */
  noCharge?: boolean
  /** No meters above (a team that is not open): say the count here. */
  showCount?: boolean
}

// The severity of the whole line.
type UsageTone = 'ok' | 'warn' | 'danger' | 'muted'

interface UsageHeadline {
  tone: UsageTone
  /** Short label for the right-aligned chip ("Within quota" / "Approaching quota" / "Over quota"). */
  chipLabel: string
  /** Long-form sentence under the bar. Plan-aware. `null` => suppress (no signal yet). */
  narrative: string | null
}

/** A retired plan that counts reports: refused past the limit, or billed. Diagnoses are lib/diagnosisAllowance.ts. */
function reportsHeadline(used: number, limit: number | null, pct: number | null, overQuota: boolean, overageRate: number | null): UsageHeadline {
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
      tone: 'danger',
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

export function TeamUsageLine({
  reports,
  limitReports,
  pct,
  periodStart,
  periodEnd,
  allowance,
  saidAbove = false,
  overQuota,
  overageRate,
  overageRateDiagnoses,
  basePriceUsd = 0,
  spendCapUsd,
  diagnosesUsed,
  diagnosesLimit,
  noCharge = false,
  showCount = false,
}: TeamUsageLineProps) {
  // Phase 2: prefer diagnoses metering when the plan has a diagnoses limit.
  const usingDiagnoses = diagnosesLimit != null
  const displayCount = usingDiagnoses ? (diagnosesUsed ?? 0) : reports
  const displayLimit = usingDiagnoses ? diagnosesLimit : limitReports

  const headline: UsageHeadline = allowance
    ? { tone: allowance.tone, chipLabel: allowance.title, narrative: `${allowance.title}. ${allowance.text}` }
    : reportsHeadline(displayCount, displayLimit, pct, overQuota, overageRate)

  const costInputs: PeriodCostInputs | null =
    usingDiagnoses && overageRateDiagnoses != null && overageRateDiagnoses > 0
      ? {
          baseUsd: basePriceUsd,
          included: diagnosesLimit ?? 0,
          overageRate: overageRateDiagnoses,
          spendCapUsd: spendCapUsd ?? null,
        }
      : null

  const forecast = noCharge ? null : buildUsageForecast(displayCount, displayLimit, periodStart, periodEnd, costInputs)
  // The meters draw the quota, so a calm narrative ("Plenty of headroom") would restate them; only a
  // warning stays.
  const narrative = !saidAbove && (headline.tone === 'warn' || headline.tone === 'danger' || allowance?.state === 'no-charge') ? headline.narrative : null
  const worstTone =
    (narrative && headline.tone === 'danger') || forecast?.tone === 'danger'
      ? 'danger'
      : (narrative && headline.tone === 'warn') || forecast?.tone === 'warn'
        ? 'warn'
        : 'muted'
  const forecastLine = [narrative, forecast?.label, forecast?.projectedCostLabel].filter(Boolean).join(' · ')

  return (
    <section
      className="space-y-1 text-xs text-fg-secondary"
      aria-label={`Quota usage: ${headline.chipLabel}${pct != null ? ` (${pct}%)` : ''}`}
      data-quota-tone={headline.tone}
    >
      {showCount && <p className="tabular-nums text-fg">{fmtBillingLimit(reports, limitReports, diagnosesUsed, diagnosesLimit, pct)}</p>}
      {/* One sans line that wraps: the forecast used to be a monospace chip
          in a grey box, cut to "at th…" at 390 (review 2026-11-18). */}
      {forecastLine && (
        <p
          className={`leading-snug text-pretty ${
            worstTone === 'danger' ? 'text-danger-foreground' : worstTone === 'warn' ? 'text-warn-foreground' : ''
          }`}
          data-testid="billing-usage-forecast"
        >
          {forecastLine}
        </p>
      )}
      {/* No "AI cost" or "Classifier tokens" here: that was Mushi Mushi's own cost of running the AI,
          not anything the team pays (review 2026-12-18). What the team's own AI key spent is on AI spend. */}
      <p>
        What your own AI key spent is on{' '}
        <Link to="/team?view=spend" className="text-fg underline underline-offset-2 hover:text-accent">
          AI spend
        </Link>
        .
      </p>
    </section>
  )
}
