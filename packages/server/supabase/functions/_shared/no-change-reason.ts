/**
 * The owner's question is an explicit request, never a sentence from the notes
 * (report 818d37be). Pure: vitest imports it. `api` bundles it via bug-state.ts.
 */

const ASKS = /\?$|^(?:please |can you |could you )?(?:confirm|send|share|add|provide|attach|decide|choose|pick|tell|reproduce|check)\b/i

const NOTHING = /^(?:i (?:didn['’]t|did not) change (?:anything|any files)|i changed nothing|i made no changes)\b/i

function clip(s: string): string {
  return s.length > 140 ? `${s.slice(0, 139).trimEnd()}…` : s
}

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/).map((x) => x.trim()).filter(Boolean)
}

/** The owner's question, or null when the agent asked for nothing. */
export function ownerRequest(error: string | null | undefined): string | null {
  const text = (error ?? '')
    .replace(/^agent (?:says this needs a person|found nothing to change|says the code is in another repo|found nothing it can tie to code):\s*/i, '')
    .replace(/^[\s>*_#-]*mushi verdict[*_]*\s*[:：][\s*_`]*\w+[*_`]*[ \t]*[.:—–-]?\s*/i, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  const marked = /(?:^|[.!?]\s+)request\s*[:：]\s*/i.exec(text)
  if (marked) {
    const one = sentencesOf(text.slice(marked.index + marked[0].length).trim())[0]
    return one ? clip(one) : null
  }
  const asked = sentencesOf(text).find((s) => !NOTHING.test(s) && ASKS.test(s))
  return asked ? clip(asked) : null
}
