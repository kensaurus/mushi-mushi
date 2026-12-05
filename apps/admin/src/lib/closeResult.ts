/**
 * FILE: apps/admin/src/lib/closeResult.ts
 * PURPOSE: What a close did, in the words the server chose (ADR 0104).
 *
 * Closing a report stops the fix still running on it, on the server. The
 * server's answer says so ("Stopped the fix that was running on app-lane;
 * the machine ends it within a minute.") and every close path shows it, so a
 * person never has to find the run on Fix progress > Workers by hand.
 */

export interface CloseAnswer {
  message?: string | null
  warning?: string | null
}

/** The result line for a toast: the toast's own sentence, then what the server stopped. */
export function closeResultLine(base: string, answer: CloseAnswer | null | undefined): string {
  return [base, answer?.message ?? null].filter(Boolean).join(' ')
}

/** The close dialog's line when a fix is running on the report now; null when none. */
export function runningFixLine(run: { lane: string | null } | null | undefined): string | null {
  if (!run) return null
  return `A fix is running on ${run.lane ? `the ${run.lane} worker` : 'a worker'} right now. Closing stops it.`
}

/** The close button's label: it says that closing stops the running fix. */
export function closeLabel(base: string, run: unknown): string {
  return run ? `${base} and stop the fix` : base
}
