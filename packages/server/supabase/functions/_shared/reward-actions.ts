// ============================================================
// reward-actions.ts
//
// Actions only the server may award. POST /v1/sdk/activity runs on the
// public SDK key, so it refuses these: a host app's client sends its own
// activity (session minutes, screen views, host-defined actions such as
// `lesson_complete`), never the outcome of a report.
//
// Keep this in step with every server call of awardPointsForEndUser,
// awardPoints and awardReportPointsOnce (sec1216-reward-award-guards.test.ts reads those call sites).
// ============================================================

/** Exact action names the server awards (report ingest, triage, status changes, legacy reputation). */
const SERVER_AWARDED_ACTIONS: ReadonlySet<string> = new Set([
  // Legacy device-level reputation (fast-filter, report-status-notify, release-reporters).
  'submit',
  'screenshot',
  'element_select',
  'confirmed',
  'fixed',
  'dismissed',
  'first_on_component',
  // Report outcomes (rewards program P1 names and the dotted D1 names).
  'report_submit',
  'report_confirmed',
  'report_fixed',
  'report_dismissed',
  'report.submitted',
  'report.triaged',
])

/** Prefixes of server-awarded families: any report outcome, any quest completion. */
const SERVER_AWARDED_PREFIXES: readonly string[] = ['report.', 'report_', 'quest_completed:']

/** True when only the server may award this action. Case and surrounding spaces do not matter. */
export function isServerAwardedAction(action: string): boolean {
  const a = action.trim().toLowerCase()
  if (SERVER_AWARDED_ACTIONS.has(a)) return true
  return SERVER_AWARDED_PREFIXES.some((p) => a.startsWith(p))
}
