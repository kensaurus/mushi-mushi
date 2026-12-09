/**
 * Numbers for the landing pricing strip, read from PRICING_TIERS' display
 * strings ("$29 / mo", "1,000 / mo", "10") so the strip never carries a number
 * of its own. A string that does not parse gives null, and the strip then
 * shows the text without a bar.
 */
import type { PricingTierRow } from './public-copy'

/** @internal Exported for tests. "1,000 / mo" → 1000, "3" → 3, "Unlimited" → null. */
export function leadingNumber(value: string): number | null {
  const m = /^\$?([\d,]+(?:\.\d+)?)/.exec(value.trim())
  if (!m) return null
  const n = Number(m[1].replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/** "$29 / mo" → "$29", "$0" → "$0", "Free forever" → null. */
export function priceAmount(monthly: string): string | null {
  return /^(\$[\d,]+(?:\.\d+)?)/.exec(monthly.trim())?.[1] ?? null
}

export interface TierBars {
  id: string
  diagnoses: number | null
  apps: number | null
  /** 0–1 against the largest plan shown, or null when a value does not parse. */
  diagnosesShare: number | null
  appsShare: number | null
}

/** Bar lengths proportional to each plan's diagnoses and apps, against the largest plan shown. */
export function tierBars(tiers: readonly PricingTierRow[]): TierBars[] {
  const rows = tiers.map((t) => ({ id: t.id, diagnoses: leadingNumber(t.diagnoses), apps: leadingNumber(t.apps) }))
  const max = (key: 'diagnoses' | 'apps') => Math.max(0, ...rows.map((r) => r[key] ?? 0))
  const maxD = max('diagnoses')
  const maxA = max('apps')
  return rows.map((r) => ({
    ...r,
    diagnosesShare: r.diagnoses !== null && maxD > 0 ? r.diagnoses / maxD : null,
    appsShare: r.apps !== null && maxA > 0 ? r.apps / maxA : null,
  }))
}
