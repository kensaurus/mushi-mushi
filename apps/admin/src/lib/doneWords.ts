/**
 * FILE: apps/admin/src/lib/doneWords.ts
 * PURPOSE: The words for a bug whose fix is done (ADR 0139, amends 0133's "Fixed only at E4").
 *          The console never says "Fixed" about a report: below E4 a done bug is **Live** (the fix
 *          shipped; nobody has proved it works for people yet), at E4 it is **Confirmed** (a person
 *          said it works, a re-check or an acceptance check passed in production, or the signal
 *          stopped). Every status table, tab, chip and filter takes its word from here, and
 *          doneWords.test.ts fails if any console string says Fixed for a report below E4.
 *
 *          The bug's own chip (server bug-state.ts) is finer: Merged or Shipped while no deploy
 *          was seen, Live once one was, Confirmed at E4. A status tab counts `reports.status`,
 *          which cannot tell merged from deployed, so its "Live" means "closed as fixed, not
 *          confirmed" (ADR 0139 §3).
 */

/** The word for a done bug below E4 (also read by evidenceClaims.ts). */
export const LIVE_WORD = 'Live'
export const CONFIRMED_WORD = 'Confirmed'
/** A bug that is open again after its fix went live. */
export const CAME_BACK_WORD = 'Came back'

/** `reports.status` values that close a bug as fixed, and the word each shows. Only `verified` is E4. */
export const DONE_STATUS_WORDS: Readonly<Record<'fixed' | 'resolved' | 'completed' | 'verified', string>> = {
  fixed: LIVE_WORD,
  resolved: LIVE_WORD,
  completed: LIVE_WORD,
  verified: CONFIRMED_WORD,
}

/** What the status tabs say when hovered: the tab word cannot carry the whole rule. The open Live tab says it in sight, on one line of a phone. */
export const DONE_STATUS_HINT: Readonly<Record<'fixed' | 'verified', string>> = {
  fixed: 'Closed as fixed, not confirmed. Some are not live.',
  verified: 'Confirmed working: the reporter or a person said so, or a re-check or acceptance check passed in production.',
}

/**
 * Words that claim a bug is fixed. Said only at E4, and the console says Confirmed instead.
 * @internal Exported for doneWords.test.ts.
 */
export const FIXED_CLAIM = /\bfixed\b|修正済み|直りました/i
