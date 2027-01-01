/**
 * FILE: apps/admin/src/lib/statusSentence.ts
 * PURPOSE: The bug's one status as one sentence (North Star R3/G2, the owner's spec 2026-12-14):
 *          "Diagnosed · fix PR #1442 closed, not merged". The live walk read Reopened (now Came back), the fix PR's
 *          state and Live/Confirmed as separate displays, and it was not clear which was true now.
 *          The state word stays the server's (`bug_state`, ADR 0075 §4, bugStateLabel); this adds
 *          what happened to the bug's fix PR, from the fix attempt the page already shows
 *          (pickPrimaryFixAttempt) and its fold note (foldView.ts, the same words as the fix trail).
 *          Nothing here decides a state.
 */

import { foldForAttempt, foldTrailText } from './foldView'
import { shippedInPr } from './shippedIn'

/** The fix attempt fields the clause reads (components/report-detail/types.ts ReportFixAttempt). */
interface ClauseAttempt {
  pr_number?: number | null
  pr_state?: string | null
  merged_at?: string | null
  merged_via_pr_number?: number | null
  merged_via_pr_url?: string | null
  created_at?: string | null
}

/**
 * What happened to the fix's PR, lower case so it follows the state word: "fix PR #1442 open",
 * "… merged", "… closed, not merged", "… closed, folded into #1418 (merged)". Null when the fix has
 * no PR. A PR folded into a batch never reads "closed, not merged" (F1/F8): the fold's own words.
 */
export function fixPrClause(attempt: ClauseAttempt | null | undefined, customMetadata: unknown): string | null {
  if (!attempt || attempt.pr_number == null) return null
  const own = `fix PR #${attempt.pr_number}`
  if (attempt.merged_at || attempt.pr_state === 'merged') return `${own} merged`
  if (attempt.pr_state === 'closed') {
    // The same words and rule as the Before/After card's fix trail (BeforeAfterCard.tsx).
    const fold = foldForAttempt(customMetadata, attempt)
    const via = shippedInPr(attempt)
    if (via) return `fix ${foldTrailText(attempt.pr_number, via.number, { shipped: true, fold })}`
    if (fold) return `fix ${foldTrailText(attempt.pr_number, fold.number, { shipped: false, fold })}`
    return `${own} closed, not merged`
  }
  if (attempt.pr_state === 'draft') return `${own} open as a draft`
  return `${own} open`
}

/**
 * The sentence: the state's words, then the fix PR's clause when it says something new. No clause
 * while a fix is being drafted (an older PR's state is not this bug's now), and none when the
 * state's words or the reopened history already name that PR.
 */
export function statusSentence(label: string, clause: string | null, opts: { drafting?: boolean; reopenedPr?: number | null } = {}): string {
  if (!clause || opts.drafting) return label
  const pr = /#(\d+)/.exec(clause)?.[1]
  if (pr && (label.includes(`#${pr}`) || String(opts.reopenedPr ?? '') === pr)) return label
  return `${label} · ${clause}`
}
