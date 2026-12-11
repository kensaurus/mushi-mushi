/**
 * FILE: packages/server/supabase/functions/_shared/check-address.ts
 * PURPOSE: The address Mushi Mushi's own checks run against (Screens "Check my website", acceptance
 *          checks): Settings › General "Your app's web address" (project_settings.crawler_base_url),
 *          else the synthetic monitor's target. One definition for every check (r8 walk #22).
 *
 *          It is not Home's live address (pickLiveUrl in project-home.ts: the watched site first).
 *          The two differ only where a person saved another address here on purpose: on 2026-12-11
 *          mushi-mushi's was the console (mushi.kensaur.us) while its site watch checked
 *          kensaur.us/mushi-mushi. The console names this one "saved in Settings" wherever it is used.
 *          Kept apart from site-address.ts so a route that only needs this does not upload that.
 */

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** The saved address, or null when Settings has none. */
export function checkAddress(s: { crawler_base_url?: unknown; synthetic_monitor_target_url?: unknown } | null | undefined): string | null {
  return text(s?.crawler_base_url) ?? text(s?.synthetic_monitor_target_url)
}
