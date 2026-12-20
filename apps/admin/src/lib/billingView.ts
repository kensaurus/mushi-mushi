/**
 * FILE: apps/admin/src/lib/billingView.ts
 * PURPOSE: Team → Billing, one source per number (round-2 review 2026-11-18).
 *
 *          The page drew numbers from two endpoints with two scopes and
 *          never said which:
 *          - /v1/admin/billing/stats counts the whole team this period
 *            (diagnoses, fixes merged), the top meters;
 *          - /v1/admin/billing `projects[].usage` and `usage_series` are one
 *            app's, so "Fixes merged 191" (team) sat next to "Fixes merged 0"
 *            (this app), and "24 / 3,000 diagnoses" (team) next to
 *            "0 reports · 0 active days" (this app).
 *          The team counts stay in the meters; the app card says "this app".
 *
 *          Seats: the billing tier object has no seat_limit (server), so the
 *          entitlement list read null as "Unlimited" next to "Seats 3 / 5".
 *          It now takes the members-stats limit the Seats meter uses.
 */

export interface SeatEntitlementInput {
  /** pricing_plans.feature_flags.teams */
  teams: boolean
  /** The seat limit the Seats meter shows (members stats, then the tier). */
  seatLimit: number | null
  /**
   * The limit came from a source that says null = no limit (members stats).
   * When false a null limit is unknown, never "Unlimited".
   */
  limitKnown: boolean
}

/** "Just you", "5", "Unlimited", or null when the limit is not known. */
export function seatEntitlementLabel({ teams, seatLimit, limitKnown }: SeatEntitlementInput): string | null {
  if (!teams) return 'Just you'
  if (seatLimit != null) return `${seatLimit}`
  return limitKnown ? 'Unlimited' : null
}

/** The next paid plan, read from the live plan rows (never a literal). */
export interface UpgradePlanHint {
  display_name: string
  monthly_price_usd: number
  included_diagnoses_per_month?: number | null
  retention_days: number
  feature_flags: Record<string, unknown>
}

/** "Get 1,000 diagnoses a month, 90 days of history and email support" from a plan row. Pure. */
export function upgradeHintText(p: UpgradePlanHint): string {
  const parts: string[] = []
  if (p.included_diagnoses_per_month != null) parts.push(`${p.included_diagnoses_per_month.toLocaleString()} diagnoses a month`)
  parts.push(`${p.retention_days} days of history`)
  // No "an audit log": every plan keeps one (ADR 0090), so it is not a reason to upgrade.
  if (p.feature_flags.email_support) parts.push('email support')
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
  return `Get ${list} on`
}
