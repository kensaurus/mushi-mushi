/**
 * FILE: packages/server/supabase/functions/_shared/whole-sentences.ts
 * PURPOSE: Keep only whole sentences of a text a model wrote and a developer's agent will follow
 *          (a lesson's rule). Half an instruction can say the opposite of the whole one, and "…"
 *          does not tell an agent what is missing. Pure, no imports.
 *          For display text use clip-text.ts, which marks the cut with "…".
 */

/** A sentence end: its mark, closing quotes or brackets, then a space or the end. A line break ends one too. */
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx))[.!?]["'`)\]”’]*(?=\s|$)|[。！？][」』）]*|(?=\n)/gi

/**
 * `text` when it fits in `max` characters and was `finished`; otherwise its whole sentences that
 * fit. Empty when not one sentence is whole: the caller then keeps what it had, or asks again.
 */
export function wholeSentences(text: string, max = Infinity, finished = true): string {
  const clean = text.trim()
  if (finished && clean.length <= max) return clean
  let end = 0
  for (const m of clean.matchAll(SENTENCE_END)) {
    const at = m.index! + m[0].length
    if (at > max) break
    end = at
  }
  return clean.slice(0, end).trimEnd()
}
