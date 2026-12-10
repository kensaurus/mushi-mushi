/**
 * FILE: packages/server/supabase/functions/_shared/ux-empty-account.ts
 * PURPOSE: Did a signed-in Screens check sign in with an account that has no apps?
 *
 *          The 2026-12-10 signed-in check of the console (run 20261210-063248-n62a) signed in with
 *          a test account made for it. That account had no apps, so every page was taken and judged
 *          in its "no app" state, and Screens showed those scores as the app's pages. Until a test
 *          account can see the app it checks (review r4 follow-up), the run says so instead
 *          (lead, on the owner's delegation).
 *
 *          The signal is what the pages themselves showed, read from their stored facts: the run
 *          signed in with a test account, and a page's header (the facts text's "Outside the page
 *          content: …" line, packages/ux scorecard.ts) shows "No apps yet", the console's app
 *          switcher with no app. One check signs in once, with one account, so one such header
 *          says it for the check. Other headers (the tester portal's, which has no app switcher)
 *          and "No apps yet" in a page's own body say nothing either way. Pure.
 */

const HEADER = 'Outside the page content:'
const NO_APPS = /\bNo apps yet\b/

export const EMPTY_ACCOUNT_LINE = "This check's test account has no apps yet, so each page was checked empty."

/** The header line of one page's facts text, or null when the page has no header. */
function headerLine(facts: unknown): string | null {
  const text = facts && typeof facts === 'object' ? (facts as { text?: unknown }).text : null
  if (typeof text !== 'string' || !text.startsWith(HEADER)) return null
  const end = text.indexOf('\n')
  return end < 0 ? text : text.slice(0, end)
}

/** True when the run signed in with a test account and a page's header showed that account had no apps. */
export function checkedWithEmptyAccount(run: { has_account?: unknown }, pageFacts: readonly unknown[]): boolean {
  if (run.has_account !== true) return false
  return pageFacts.some((facts) => NO_APPS.test(headerLine(facts) ?? ''))
}
