/**
 * FILE: apps/admin/src/lib/questionLimit.ts
 * PURPOSE: Says that a question is too long before it is sent, so the text stays where it was
 *          typed. The server refuses the same length (_shared/question-limit.ts).
 */
export const QUESTION_MAX_CHARS = 20_000

/** What to tell the person, or null when the question fits. */
export function questionTooLong(text: string): string | null {
  if (text.length <= QUESTION_MAX_CHARS) return null
  return `Your question is longer than ${QUESTION_MAX_CHARS.toLocaleString('en-US')} characters. Shorten it and try again.`
}
