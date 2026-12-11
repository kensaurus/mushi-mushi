/**
 * FILE: apps/admin/src/lib/numberNames.ts
 * PURPOSE: One name per number (live walk 2026-12-01: 17 numbers disagreed
 *          between pages). Where two counts are genuinely different things,
 *          they get different names that say their unit and window, and
 *          every page that shows one uses the name from here.
 *
 *   Bugs fixed (row 8 of the walk: 7 · 214 · 271 · 298 · 303 on one app; console walk r8,
 *   2026-12-11, #1: 74 · 139 · 149 · 139 deploys):
 *     mushiFix30d   bugs whose Mushi Mushi fix PR shipped in the last 30 days
 *                   (server fix-queue.ts `done`; Fixes queue): a part of withFix30d
 *     withFix30d    bugs with a fix in the last 30 days: a fix that reached the
 *                   default branch, or marked fixed by the team (server
 *                   report-repair.ts withFixInWindow; Timeline and Judge's
 *                   Promise health read the same rule, so they show one number)
 *     deploys       deploys in the last 30 days are not bugs: Releases says
 *                   "Deploys, last 30 days" and never shares a name with these
 *     markedAllTime bugs marked fixed, any time (Releases, Bugs › Fixed)
 *     inRelease     the bugs a release lists, or fixed since the release
 *                   before (one Timeline stop)
 *
 *   Visits (row 12: 29 · 465 · 69):
 *     pageViews7d   page views of the listed pages, last 7 days (Home's page list)
 *     (server)      "App sessions", last 7 days (Home's week table, project-home.ts buildWeek)
 *     visitsWithViews  visits that sent page views (Journey optimizer)
 */

export const FIXED_NAMES = {
  // ADR 0139: a shipped fix is not a confirmed one, so this never says "Fixed".
  mushiFix30d: 'Shipped by a Mushi Mushi fix, last 30 days',
  // ADR 0139: not "Fixed" (nothing confirmed it) and not "Live" (a fix marked by hand may not be deployed).
  withFix30d: 'Bugs with a fix, last 30 days',
  markedAllTime: 'Live, all time',
} as const

export const VISIT_NAMES = {
  pageViews7d: 'page views in the last 7 days',
  visitsWithViews: 'Visits with page views',
} as const

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "7 bugs fixed by a Mushi fix in the last 30 days." — the Fixes queue's Done count in words. */
export function mushiFixedLine(n: number): string {
  return `${plural(n, 'bug', 'bugs')} with a Mushi Mushi fix shipped in the last 30 days.`
}
