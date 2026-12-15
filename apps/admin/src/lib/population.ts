/**
 * FILE: apps/admin/src/lib/population.ts
 * PURPOSE: Whose rows a number counts, and what its window counts back from, in one place (owner's
 *          review r4, 2026-12-15, P0-3; T14, T15). The same number used to say "Your users" on one
 *          page, "Everyone" on another and "this app" on a third. Every page now says it through
 *          populationWords() and windowWords(), and nothing else turns a population into words.
 *
 *            your_users    reports your app's users sent, or the repairs of them
 *            everyone      every report: your users', your team's, agents' and Mushi Mushi's checks
 *            all_activity  not counted from reports (fixes, decisions, visits, checks): all of it
 *
 *          The server says it on each number (`population`, `windowFrom`,
 *          packages/server/supabase/functions/_shared/promise-health.ts); an older server's answer is
 *          read through metricPopulation (lib/promiseHealth.ts).
 */

import { REPORTER_GROUP } from './reporterLabel'

export type Population = 'your_users' | 'everyone' | 'all_activity'

/** What a number's window counts back from (server WindowFrom). */
export type WindowFrom = 'reported' | 'visited' | 'repaired' | 'told' | 'closed' | 'shipped' | 'decided' | 'graded' | 'checked' | 'fitted'

const WORDS: Readonly<Record<Population, string>> = {
  your_users: REPORTER_GROUP.end_user,
  everyone: 'Everyone',
  all_activity: 'All activity in this app',
}

/** "Your users", "Everyone", "All activity in this app" ("…in all apps" for the nightly fit). */
export function populationWords(p: Population, opts: { allApps?: boolean } = {}): string {
  if (p === 'all_activity' && opts.allApps) return 'All activity in all apps'
  return WORDS[p]
}

/** True for a number counted from reports, which can differ between Your users and Everyone. */
export function countsReports(p: Population): boolean {
  return p !== 'all_activity'
}

const FROM_WORDS: Readonly<Record<WindowFrom, string>> = {
  reported: 'reported',
  visited: 'visits',
  repaired: 'repaired',
  told: 'told',
  closed: 'closed',
  shipped: 'shipped',
  decided: 'decided',
  graded: 'graded',
  checked: 'checked',
  fitted: 'fitted',
}

/** "reported in the last 30 days", "closed in the last 30 days", "nightly". */
export function windowWords(days: number | null | undefined, from: WindowFrom | null | undefined): string {
  if (!days) return 'nightly'
  const what = from ? FROM_WORDS[from] : null
  if (!what) return `last ${days} days`
  return from === 'visited' ? `visits in the last ${days} days` : `${what} in the last ${days} days`
}
