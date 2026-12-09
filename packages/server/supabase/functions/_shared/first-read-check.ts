/**
 * FILE: packages/server/supabase/functions/_shared/first-read-check.ts
 * PURPOSE: The forced check of a first read (P1-B.3, owner review 2026-12-09) is Mushi Mushi's
 *          quality cost, not the customer's. fast-filter sends Stage 2 a report whose confident
 *          first read says `mis`, `reg` or `dup` (firstReadNeedsCheck) with
 *          `reason: 'first_read_check'`; classify-report runs it outside the diagnosis quota and
 *          records its usage row as a shadow row, which every count already leaves out: the
 *          quota and spend cap (quota.ts via org-billing.ts countOrgUsage), Billing
 *          (billing-usage-counts.ts, api/routes/billing.ts), usage alerts and the Stripe meter
 *          (billing_usage_unsynced_summary). `reason` keeps the row apart from Phase-1 shadow rows.
 *
 * Pure: no Deno, database or zod imports.
 */

import { FIX_FIRST_CODES } from './experience-breakdown.ts'

/** The handoff reason fast-filter sends with a forced first-read check. */
export const FIRST_READ_CHECK_REASON = 'first_read_check'

/**
 * Whether this Stage 2 run is the forced check of a first read. The caller's flag alone is not
 * enough: the report's stored breakdown must still be Stage 1's first read of a Fix first code
 * (fast-filter writes it before the handoff). Anything else is a customer diagnosis, counted.
 */
export function isFirstReadCheckRun(
  body: { reason?: unknown } | null | undefined,
  report: { eb_primary?: unknown; experience?: unknown },
): boolean {
  if (body?.reason !== FIRST_READ_CHECK_REASON) return false
  if (!(FIX_FIRST_CODES as readonly unknown[]).includes(report.eb_primary)) return false
  const exp = report.experience && typeof report.experience === 'object' ? (report.experience as { source?: unknown }) : null
  return exp?.source === 'stage1'
}

/**
 * The `usage_events` metadata of a Stage 2 run. A first-read check is a shadow row (the string
 * 'true', as every reader compares `metadata->>shadow` or `meta.shadow` with 'true') that names
 * its reason, and is never overage.
 */
export function diagnosisUsageMetadata(base: Record<string, unknown>, firstReadCheck: boolean): Record<string, unknown> {
  if (!firstReadCheck) return base
  return { ...base, overage: false, shadow: 'true', reason: FIRST_READ_CHECK_REASON }
}
