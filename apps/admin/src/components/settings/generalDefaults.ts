/**
 * FILE: apps/admin/src/components/settings/generalDefaults.ts
 * PURPOSE: What Settings → General counts as set when an app has saved nothing: read by the form
 *          (GeneralPanel) and by the page in words (GeneralReadout), so the two never disagree.
 */

export const GENERAL_DEFAULTS = {
  stage1_confidence_threshold: 0.85,
  dedup_threshold: 0.82,
  crawl_max_pages_per_day: 150,
  crawl_max_runs_per_day: 8,
  tdd_max_gens_per_day: 20,
}
