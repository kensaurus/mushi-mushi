/**
 * FILE: packages/server/supabase/functions/_shared/no-change-reason.ts
 * PURPOSE: What a coding agent that changed nothing asks of the owner (report
 *          818d37be). Its answer often only restated the reported symptom, and
 *          the bug page showed that as the owner's question, with nothing to
 *          answer. The question is now what the agent asked for, never the
 *          first sentence of its notes.
 *
 *          - The LLM fix path says it in its own field (fix-schema.ts
 *            `request`), stored as "Request: …", or "Request: none." when it
 *            asked for nothing.
 *          - Older rows and cloud agents have prose only: a sentence counts
 *            when it asks for something or names a decision that is the owner's.
 *
 *          Pure: vitest imports it. `api` bundles it through bug-state.ts.
 */

/**
 * Inline markdown to plain text, keeping what the agent quoted: a code span's
 * text stays as written (`Bash(*)`, `ETAX_PAY_STEPS`), and only emphasis pairs
 * at word edges lose their marks, so snake_case and globs survive. The quote
 * read "ETAXPAYSTEPS / ETAXUNVERIFIE" (live 2026-12-05). Same rules as the
 * console's inlinePlain (apps/admin/src/lib/proposedFix.ts).
 */
export function inlinePlain(s: string): string {
  const spans: string[] = []
  const held = s.replace(/\u0000/g, ' ').replace(/`+([^`\n]+?)`+/g, (_m, c: string) => `\u0000${spans.push(c) - 1}\u0000`).replace(/`/g, '')
  const plain = held
    .replace(/(^|[^\w*])(\*\*|__)(?=[^\s*_])([^\n]*?[^\s*_])\2(?![\w*])/g, '$1$3')
    .replace(/(^|[^\w*])\*(?=[^\s*).,;:])([^*\n]*?[^\s*])\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1$2')
    // A bold mark the stored text cut open ("1. **script").
    .replace(/\*{2,}/g, '')
  return plain.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)] ?? '')
}

/** Openers that say only "I changed nothing". */
const NOTHING_CHANGED = /^(?:i (?:didn['’]t|did not) change (?:anything|any files)|i changed nothing|i made no changes)\b[^.]*\.?$/i

const VERBS = 'confirm|send|share|add|provide|attach|decide|choose|pick|tell|reproduce|check|approve|grant|say'
const POLITE = '(?:please |can you |could you )?'
/** In prose the verb needs an object: "Add to cart returns 500" and "Share button does nothing" are symptoms. */
const ASKS_IN_PROSE = new RegExp(`\\?$|^${POLITE}(?:${VERBS}) (?:the|a|an|which|whether|if|how|what|that|your|it|me|us|this|these|where|when|one|more|any|steps|access)\\b`, 'i')
/** In the request field the agent already said it is asking; a plain statement there is still not a question. */
const ASKS_IN_FIELD = new RegExp(`\\?$|^${POLITE}(?:${VERBS})\\b`, 'i')
/** A sentence that names a decision only the owner can make. */
const OWNERS_DECISION =
  /\b(?:(?:call|decision|choice) (?:for|is) (?:you|yours)|your (?:call|decision|choice|approval)|is yours|you (?:need|have) to|you must|only (?:you|the owner|an? (?:owner|admin|maintainer))|(?:product|pricing|policy|design|business|security|legal) (?:call|decision|choice)|needs? (?:a |your |the owner['’]s )?(?:decision|approval)|i need)\b/i

/** Splits at . ! ? before a space and a capital or digit, never inside a file name. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/).map((x) => x.trim()).filter(Boolean)
}

/** The stored reason as plain text, without its prefix and verdict line. */
export function plainReason(error: string | null | undefined): string {
  return inlinePlain(
    (error ?? '')
      .replace(/^agent (?:says this needs a person|found nothing to change|says the code is in another repo|found nothing it can tie to code):\s*/i, '')
      .replace(/^[\s>*_#-]*mushi verdict[*_]*\s*[:：][\s*_`]*\w+[*_`]*[ \t]*[.:—–-]?\s*/i, '')
      // Headings and quote marks only at a line start: "PR #1431" and "a > b" keep theirs.
      .replace(/(^|\n)\s*(?:#{1,6}|>)\s*/g, '$1'),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

/** `Request: <one sentence>` at the start of a stored reason, and what follows it. */
function markedRequest(text: string): { request: string; notes: string } | null {
  const marked = /^request\s*[:：]\s*/i.exec(text)
  if (!marked) return null
  const [request = '', ...notes] = sentencesOf(text.slice(marked[0].length))
  return { request, notes: notes.join(' ') }
}

/** The agent's notes without its question: what a check for evidence ("already live") may read. */
export function notesOf(error: string | null | undefined): string {
  const text = plainReason(error)
  return markedRequest(text)?.notes ?? text
}

/** The first sentence that says more than "I changed nothing", at most 140 characters. */
export function firstSaying(text: string): string | null {
  const pick = sentencesOf(text).find((x) => !NOTHING_CHANGED.test(x))
  return pick ? clip(pick) : null
}

function clip(s: string): string {
  return s.length > 140 ? `${s.slice(0, 139).trimEnd()}…` : s
}

/** The owner's question in the agent's words, or null when the agent asked for nothing. */
export function ownerRequest(error: string | null | undefined): string | null {
  const text = plainReason(error)
  if (!text) return null
  const marked = markedRequest(text)
  if (marked) return ASKS_IN_FIELD.test(marked.request) || OWNERS_DECISION.test(marked.request) ? clip(marked.request) : null
  const sentences = sentencesOf(text).filter((s) => !NOTHING_CHANGED.test(s))
  const asked = sentences.find((s) => ASKS_IN_PROSE.test(s)) ?? sentences.find((s) => OWNERS_DECISION.test(s))
  return asked ? clip(asked) : null
}

/**
 * The reason stored with a no-change answer: the question first, so a cut at
 * the column's length never loses it.
 */
export function reasonWithRequest(request: string | null | undefined, notes: string): string {
  const asked = (request ?? '').replace(/\s+/g, ' ').trim()
  return `Request: ${asked ? `${asked}${/[.!?]$/.test(asked) ? '' : '.'}` : 'none.'} ${notes.replace(/\s+/g, ' ').trim()}`.trim()
}
