/**
 * FILE: packages/server/supabase/functions/_shared/question-limit.ts
 * PURPOSE: The longest question a person may send to an AI from the console, the API or MCP:
 *          Ask Mushi, the data question and the similar-reports search. A longer one is refused
 *          before anything is read or counted. The longest real question up to 2026-12-24 had
 *          206 characters. The console checks the same number (apps/admin/src/lib/questionLimit.ts).
 */
export const QUESTION_MAX_CHARS = 20_000

/** The answer to a text over the limit, or null when it fits. */
export function questionTooLong(text: string, what: 'question' | 'search text' = 'question'): { code: 'QUESTION_TOO_LONG'; message: string } | null {
  if (text.length <= QUESTION_MAX_CHARS) return null
  return { code: 'QUESTION_TOO_LONG', message: `Your ${what} is longer than ${QUESTION_MAX_CHARS.toLocaleString('en-US')} characters. Shorten it and try again.` }
}
