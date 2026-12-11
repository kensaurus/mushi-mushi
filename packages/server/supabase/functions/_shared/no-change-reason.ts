/**
 * FILE: packages/server/supabase/functions/_shared/no-change-reason.ts
 * PURPOSE: A fix that changes nothing must not hand the owner the symptom
 *          back as the question. Pure: the worker stores the result, and the
 *          bug page screens a reason already stored.
 */

/** One sentence: no cause, and what the owner can send. */
export const NO_CAUSE_ASK = 'The agent found no cause in the code it read, and needs a reproduction, a log line, or a decision from you.'

const FILLER = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were', 'it', 'this', 'that', 'when', 'returns', 'return', 'from', 'by', 'at', 'as', 'be', 'if', 'not'])

/** A reason that names a file, a log, a reproduction or a decision is an answer, not a copy of the report. */
const USEFUL = /\b(reproduc|log|stack|decision|symbol|looked at|i read|i checked|i looked)\b|\.[a-z]{1,4}\b/i

function contentWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !FILLER.has(w))
}

/**
 * True when the answer's content words are the report's, and it does not ask
 * for anything or name a file the report did not already name.
 */
export function restatesReportSummary(answer: string, summary: string | null | undefined): boolean {
  const symptom = (summary ?? '').trim()
  const text = answer.replace(/\s+/g, ' ').trim()
  if (!symptom || !text) return false
  if (USEFUL.test(text) && !USEFUL.test(symptom)) return false
  const a = contentWords(text)
  const s = contentWords(symptom)
  if (!a.length || !s.length) return false
  const have = new Set(s)
  const hit = a.filter((w) => have.has(w)).length
  return hit / a.length >= 0.85 && a.length <= s.length + 3
}

/** The reason to store and show. A copy of the summary becomes one plain ask. */
export function reasonForNoChange(answer: string, summary: string | null | undefined): string {
  const clean = answer.replace(/\s+/g, ' ').trim()
  if (!clean || restatesReportSummary(clean, summary)) return NO_CAUSE_ASK
  return clean
}
