/**
 * FILE: packages/server/supabase/functions/_shared/no-change-reason.ts
 * PURPOSE: A fix agent that changes nothing must not hand the report back to
 *          the owner as the question. Its answer often only restated the
 *          symptom ("returns 500 when the handler throws"), and the bug page
 *          quoted that as "The coding agent needs your decision: …", which
 *          nobody can answer (report 818d37be).
 *
 * OVERVIEW:
 * - restatesReport: one sentence whose content words are the summary's own.
 *   bug-state.ts skips such sentences for the quote and, when none is left,
 *   says the report has too little detail to tie to code.
 *
 * USAGE: bug-state.ts (verdictLine, failedState) and no-change-answer.ts.
 *
 * NOTES: Pure, no Deno globals: vitest imports it directly. Kept small: `api`
 *        bundles it through bug-state.ts and sits at its upload budget
 *        (scripts/deploy-edge-function.test.mjs). Word overlap only; a
 *        sentence that names anything the summary does not (a file, a log
 *        line, a version) keeps enough new words to pass.
 */

export interface ReportWords {
  summary?: string | null
}

const STOP = new Set('the and for from with that this when not was were are its report says'.split(' '))

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => (w.length > 2 || /\d/.test(w)) && !STOP.has(w))
    .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w))

/** True when at least 80% of the sentence's content words are in the report summary. */
export function restatesReport(sentence: string, report?: ReportWords | null): boolean {
  const said = words(sentence)
  const known = new Set(words(report?.summary ?? ''))
  return said.length > 1 && known.size > 1 && said.filter((w) => known.has(w)).length >= 0.8 * said.length
}
