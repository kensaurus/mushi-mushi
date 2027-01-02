/**
 * FILE: apps/admin/src/lib/numberNames.ts
 * PURPOSE: One name per number (live walk 2026-12-01: 17 numbers disagreed
 *          between pages). Where two counts are genuinely different things,
 *          they get different names that say their unit and window, and
 *          every page that shows one uses the name from here.
 *
 *   Bugs fixed (row 8 of the walk: 7 · 214 · 271 · 298 · 303 on one app; console walk r8,
 *   2026-12-11, #1: 74 · 139 · 149 · 139 deploys):
 *     mushiFix30d   bugs whose Mushi Mushi fix PR merged or went live in the last 30 days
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
  // ADR 0139: a shipped fix is not a confirmed one, so this never says "Fixed". Newcomers read "shipped" as "users have
  // it", beside a row that said "Merged" (2026-12-28).
  mushiFix30d: 'Merged or live by a Mushi Mushi fix, last 30 days',
  /** The same number, said after it on Fixes; whose fix it was stands behind its (i). */
  mushiFix30dWords: 'merged or live in 30 days',
  // ADR 0139: not "Fixed" (nothing confirmed it) and not "Live" (a fix marked by hand may not be deployed).
  withFix30d: 'Bugs with a fix, last 30 days',
  markedAllTime: 'Live, all time',
} as const

/**
 * Review r9 #1: the Queue's "74" stood beside Timeline and Judge's "136 with a fix" with nothing to
 * say how they relate. Live, 2026-12-11 (mushi-mushi, report_repair): 136 = 79 bugs whose fix shipped
 * + 57 the team marked fixed. The Queue counts the shipped-fix bugs that are still shipped or live
 * now (74; the 4 others were reopened or re-diagnosed since, 1 counts by its deploy day), so it is
 * a part of the 136, never the whole. The line under the Queue's heading says so.
 */
export const MUSHI_FIX_SCOPE = "Bugs whose Mushi Mushi fix merged or went live and still holds, confirmed or not. A merged one may not have reached your users yet. Timeline and Judge's \"Bugs with a fix\" also count bugs your team marked fixed. Home counts the confirmed ones, and the ones that came back, apart from the live ones."

/** Two pairs on Fixes that read as a contradiction to newcomers (BL-458): the line's "being fixed", and the age on Bugs. */
export const BEING_WRITTEN_SCOPE = 'The fixes an agent is writing now. "Being fixed" at the top of the page also counts the bugs whose fix waits for you. The days on a row count from its last try at a fix; on Bugs they count from the day it was reported.'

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
  return `${plural(n, 'bug', 'bugs')} with a Mushi Mushi fix merged or live in the last 30 days.`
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

/**
 * Review r9 #29: Anti-gaming "Total reports 402" beside Progress "84 of 401 bugs dismissed". The
 * anti-gaming tile counts every report row of the app (admin-ops.ts, a head count on reports); Bugs
 * and Progress leave out the console's own test and sample reports (SQL report_dismissal_breakdown:
 * custom_metadata.source admin_test_report, mushi-marketing-seed, mushi_sample). Live, 2026-12-11,
 * mushi-mushi: 402 rows, 401 bugs, the one apart a test report. The tile was also described as
 * "reports received from tracked devices", which it never counted. Its name and meaning now say what
 * it counts.
 */
export const REPORTS_RECEIVED = {
  label: 'Reports received, test reports included',
  meaning: "Every report this app has received, all time, your own test and sample reports included. Bugs and Progress leave those out, so their count can be a little lower.",
} as const
