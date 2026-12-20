/**
 * FILE: apps/admin/src/lib/vitalTargets.ts
 * PURPOSE: N2's "good" line for ordinary visits, held at the 75th percentile (web.dev, "How the Core
 *          Web Vitals metrics thresholds were defined", updated 2025-05-07: LCP 2.5 s, INP 200 ms,
 *          CLS 0.1). The words on Promises and the judgement read these same numbers, so the label
 *          can no longer say "Good is 2.5 s" while the row shows a neutral "Measured, no target"
 *          (console review 2026-12-18). The server holds the same bars: VISIT_VITAL_GOOD in
 *          packages/server/supabase/functions/_shared/promise-health.ts (a test keeps them equal).
 */

export const VISIT_VITAL_GOOD = {
  visit_lcp_p75: 2500,
  visit_inp_p75: 200,
  visit_cls_p75: 0.1,
} as const

type VisitVitalId = keyof typeof VISIT_VITAL_GOOD

/** "2.5 s", "0.2 s", "0.1": how the bar reads beside its number. */
export function vitalBarWords(id: VisitVitalId): string {
  const bar = VISIT_VITAL_GOOD[id]
  return id === 'visit_cls_p75' ? String(bar) : `${bar / 1000} s`
}
