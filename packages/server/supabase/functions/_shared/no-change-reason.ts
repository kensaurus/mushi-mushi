/**
 * FILE: packages/server/supabase/functions/_shared/no-change-reason.ts
 * PURPOSE: A fix agent that changes nothing must not hand the report back to
 *          the owner as the question. Its answer often only restated the
 *          symptom ("returns 500 when the handler throws"), and the bug page
 *          quoted that as "The coding agent needs your decision: …", which
 *          nobody can answer (report 818d37be).
 *
 * OVERVIEW:
 * - restatesReport: one sentence whose content words are the summary's own,
 *   unless it asks the owner for something (ASKS). bug-state.ts skips such
 *   sentences for the quote, prefers the agent's request after one, and says
 *   the agent found no cause when nothing else is left.
 *
 * USAGE: bug-state.ts (agentReasonHead, verdictLine).
 *
 * NOTES: Pure, no Deno globals: vitest imports it directly. Kept small: `api`
 *        bundles it through bug-state.ts and sits at its upload budget
 *        (scripts/deploy-edge-function.test.mjs). Word overlap only; a
 *        sentence that names anything the summary does not (a file, a log
 *        line, a version) keeps enough new words to pass. A paraphrase in
 *        other words is not caught: a looser rule (two shared words) also
 *        hid real reasons such as "The login button uses a disabled prop."
 */

export interface ReportWords {
  summary?: string | null
}

/** A sentence that asks the owner for something: a question, or a request verb first. */
export const ASKS = /\?$|^(?:please |can you |could you )?(?:confirm|send|share|add|provide|attach|decide|choose|pick|tell|reproduce|check)\b/i

const words = (s: string) =>
  s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 || /\d/.test(w)).map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w))

/** True when at least 80% of the sentence's words are in the report summary; a request is never one. */
export function restatesReport(sentence: string, report?: ReportWords | null): boolean {
  if (ASKS.test(sentence)) return false
  const said = words(sentence)
  const known = new Set(words(report?.summary ?? ''))
  return said.length > 1 && known.size > 1 && said.filter((w) => known.has(w)).length >= 0.8 * said.length
}
