/**
 * FILE: apps/admin/src/lib/paletteNlDetect.ts
 * PURPOSE: Whether a search reads as a question for Ask Mushi. It only decides what search offers: the AI is
 *          asked when the person picks the Ask row, never because of how a search is worded.
 */

/** A word that starts a question or a request. "connect slack" and "set up" are places, so they are not here. */
const QUESTION_STARTERS = ['how', 'what', 'where', 'why', 'when', 'who can', 'can i', 'should i', 'help me', 'show me', 'take me'] as const

const LONG_SEARCH_WORDS = 5

/** Asked as a question: bugs are not searched for its words. */
function isQuestion(query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return false
  if (q.includes('@page:') || q.startsWith('/howto') || q.startsWith('/goto')) return true
  return q.endsWith('?') || QUESTION_STARTERS.some((s) => q.startsWith(`${s} `))
}

/** Worth offering to Ask Mushi: a question, or a long sentence. */
export function isNavigateQuery(query: string): boolean {
  return isQuestion(query) || query.trim().split(/\s+/).filter(Boolean).length >= LONG_SEARCH_WORDS
}

/** Whether to look the words up in bugs and fixes. A long sentence is looked up too: it may be a bug's title. */
export function shouldRunPaletteLiveSearch(
  query: string,
  opts?: { composingMention?: boolean; composingSlash?: boolean },
): boolean {
  if (query.trim().length < 2) return false
  if (opts?.composingMention || opts?.composingSlash) return false
  return !isQuestion(query)
}
