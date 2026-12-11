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
 *   Visits (row 12: 29 · 465 · 69; review r8 #13: 750 · 942 · 941 · 1.1k · 21 · 27):
 *     (server)      an app session: an end_user_sessions row that is not a bot, in a window
 *                   that starts at UTC midnight and includes today (_shared/app-sessions.ts).
 *                   "This week" is 7 such days on every page: Home's week table, Overview's
 *                   cards, Signals and Judge N2. User activity says its 30.
 *     pageViews7d   page views of the listed pages, last 7 days (Home's page list)
 *     journeyVisits the Journey optimizer's visits: the same app sessions, each drawn with
 *                   its first page (the session row holds it; the SDK sends a page view only
 *                   when the route changes). Before r8 the map saw only the 21 of 1,130 visits
 *                   that opened another page.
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
  journeyVisits: 'Visits',
} as const

/**
 * The Journey optimizer's Visits detail. Normally "last 30 days". When the map drew fewer visits
 * than there were (a capped read), it says how many of them; with no session rows (an older server)
 * the map has only the visits that opened another page, and it says that.
 */
export function journeyVisitsDetail(input: { drawn: number; all: number | null | undefined; days: number; sampled: boolean }): string {
  const window = `last ${input.days} days`
  if (input.all == null) return `that opened another page, ${window}`
  if (input.drawn < input.all) return `${input.drawn.toLocaleString('en-US')} of ${input.all.toLocaleString('en-US')} drawn, ${window}${input.sampled ? ' (the latest 10,000)' : ''}`
  return window
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "7 bugs fixed by a Mushi Mushi fix in the last 30 days." — the Fixes queue's Done count in words. */
export function mushiFixedLine(n: number): string {
  return `${plural(n, 'bug', 'bugs')} with a Mushi Mushi fix shipped in the last 30 days.`
}

/**
 * People (review r8 #14: Users & funnels "10 identified" beside User activity "0 identified").
 * Both now count a person the app named: with identify() or a signed user token. They still count
 * different groups, so each says which:
 *   User activity     people named in a visit (a session), out of the devices that visited
 *   Users & funnels   people with a tracked event, server events (sign-up, merged fix) too
 */
export const PEOPLE_HINTS = {
  activity: 'People your app named during a visit, with identify() or a signed user token. Users & funnels also counts people who only have server events, such as a sign-up.',
  funnels: 'Everyone with a tracked event in the window, server events such as a sign-up too. User activity counts only the people named during a visit.',
} as const

/** "8 signed in during a visit": people the app named in a session (User activity). */
export function signedInPeople(n: string): string {
  return `${n} signed in during a visit`
}
