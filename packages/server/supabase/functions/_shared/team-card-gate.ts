/**
 * FILE: packages/server/supabase/functions/_shared/team-card-gate.ts
 * PURPOSE: Which new reports get a card in the team's Slack / Discord / Teams
 *          channel (ADR 0120).
 *
 * A 14-day audit (2026-11-21..12-05) found 312 report cards, 60% of them from
 * automated screen reviews: 94% of those were never opened in the console.
 * Sentry-sourced cards repeated what the Ops hub already posted for the same
 * Sentry issue. Findings from automated checks now wait in the console (and
 * its queues) unless the project turns `report.automated` on; reports from
 * people (the widget, the API, voice) still post.
 */

/** Report sources that are machine findings, not a person telling you something broke. */
export const AUTOMATED_REPORT_SOURCES: readonly string[] = ['ux_scorecard', 'code_audit', 'site_audit', 'sentry']

/**
 * True when a report of this source should NOT get a team card: it comes from
 * an automated check and the project has not opted in (`report.automated`).
 */
export function teamCardHeldForSource(source: string | null | undefined, prefs: Record<string, unknown> | null | undefined): boolean {
  if (!source || !AUTOMATED_REPORT_SOURCES.includes(source)) return false
  return (prefs ?? {})['report.automated'] !== true
}
