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
 *        line, a version) keeps enough new words to pass. A paraphrase
 *        (some shared words, no file) is not the decision; it stays in the notes.
 */

export interface ReportWords {
  summary?: string | null
}

/** A sentence that asks the owner for something: a question, or a request verb first. */
export const ASKS = /\?$|^(?:please |can you |could you )?(?:confirm|send|share|add|provide|attach|decide|choose|pick|tell|reproduce|check)\b/i

const STOP = new Set('the and for from with that this when not was were are its'.split(' '))
const words = (s: string) =>
  s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => (w.length > 2 || /\d/.test(w)) && !STOP.has(w)).map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w))

/**
 * True when the sentence is the summary again: 80% of its words, or at
 * least two of them, and it names no file. A request is never one, so
 * "Confirm the handler returns 500…" stays. A file stays, so the notes
 * can still name what was read. Pass false to count only an 80% echo,
 * so a paraphrase can stay in the stored notes.
 */
export function restatesReport(sentence: string, report?: ReportWords | null, loose = true): boolean {
  if (ASKS.test(sentence) || /\//.test(sentence) || /\.[a-z]{2,4}\b/i.test(sentence)) return false
  const said = words(sentence)
  const known = new Set(words(report?.summary ?? ''))
  if (said.length < 2 || known.size < 2) return false
  const hit = said.filter((w) => known.has(w)).length
  return hit / said.length >= 0.8 || (loose && hit >= 2)
}
