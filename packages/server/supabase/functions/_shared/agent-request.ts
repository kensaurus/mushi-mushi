/**
 * FILE: packages/server/supabase/functions/_shared/agent-request.ts
 * PURPOSE: What the coding agent asks a person for, kept apart from what it
 *          found out. Report 818d37be (2026-12): the console said "The coding
 *          agent needs your decision" above a line that only repeated the
 *          symptom, so there was nothing to decide.
 *
 *          The answer is stored on fix_attempts.error in one of three shapes:
 *            Needs from you: <the request>   it asks for something
 *            Needs from you: nothing         it says it asks for nothing
 *            (no such line)                  an older answer, or an agent that left the line out
 *          Only the last one is searched for a question. An agent that said
 *          "nothing" is taken at its word.
 *
 *          A declared request is trusted unless it only describes the symptom.
 *          Free text is trusted only when a sentence asks for something.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

const MARKER = /[*_`]*\bneeds from you\b[*_`]*\s*[:：][*_`]*[ \t]*/i
const NOTHING = /^["'`*_]*(?:nothing|none|null|n\/a)\b["'`*_]*(?:[.!,;:]|\s*$)/i
const NOTES = /\s+Notes:\s+/
/** A sentence ends before a capital, a digit or a quote, never inside a file name. */
const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9"'`*(\[])|(?<=[。！？])/
const REQUEST_MAX = 240

/** The sentence names a decision or a thing only a person can give, or is a question. */
const ASKS: readonly RegExp[] = [
  /[?？]["'`*_)\]]*$/,
  /(?:ください|ですか|ますか|でしょうか)[。.]?$/,
  /\b(?:your|owner['’]s|owner|product|design|pricing|business|legal|human) (?:decision|call|choice|approval|review|sign-?off)\b/i,
  /\b(?:only|just) (?:the |an? )?(?:owner|you|person|human)\b/i,
  /\bup to (?:you|the owner)\b/i,
  /\bI(?: would|['’]d)? need (?:to know|you|your|access|the|an?)\b/i,
  /\b(?:needs?|requires?|waits? (?:for|on))\b[^.?!]*\b(?:owner|you|your|approval|decision|sign-?off|credentials?)\b/i,
]
const OBJECT = '\\s+(?:the|an?|your|my|me|us|one|which|whether|what|who|how|if|access|this|that|these|those|between)\\b'
/** "Send the server log", never "Add to cart returns 500". */
const ASK_VERB = new RegExp(`^(?:please\\s+)?(?:send|provide|share|give|supply|attach|paste|upload|grant|confirm|choose|pick|decide|approve|tell|name)${OBJECT}`, 'i')
/** Steps a declared request may ask for; in free text they are fix advice to the next agent. */
const STEP_VERB = new RegExp(`^(?:please\\s+)?(?:add|set|enable|disable|create|rotate|run|check|review|open|install|link|connect|allow|merge|test)${OBJECT}`, 'i')

/** A main clause that says what goes wrong ("The endpoint returns 500 when …"), not a noun phrase ("the log from when it fails"). */
const SYMPTOM =
  /^(?:(?!\b(?:when|where|that|which|whose|from)\b)[^.?!])*?\b(?:returns|throws|fails|failed|crashe[sd]|breaks|hangs|disappears|overlaps|times out|timed out|does nothing|do nothing|(?:does|do|did|is|are|was|were)(?: not|n['’]t)|cannot|can['’]t|never|(?:is|are|stays|was|were) (?:blank|broken|empty|missing|slow|stuck|wrong|unreadable)|shows? (?:an? |the |no |only )?(?:blank|empty|error|wrong|old|nothing))\b/i

function sentences(text: string): string[] {
  return text.split(SENTENCE_END).map((s) => s.trim()).filter(Boolean)
}

function asks(sentence: string): boolean {
  // A list mark or emphasis before the verb is not part of the sentence.
  const s = sentence.replace(/^(?:[-*>#\s]+|\d+[.)]\s+)/, '')
  return ASK_VERB.test(s) || ASKS.some((re) => re.test(s))
}

const STOP = new Set('a an and are as at be by for from in is it its of on or so that the this to was when with'.split(' '))
function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w))
}

/** True when nearly every word of the request is already in the report's own words. */
function repeatsReport(request: string, reportText: string | null | undefined): boolean {
  const said = words(request)
  if (!reportText || said.length < 3) return false
  const known = new Set(words(reportText))
  return said.filter((w) => known.has(w)).length / said.length >= 0.8
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

interface AgentAnswer {
  /** `asked`: a "Needs from you" line with a request. `nothing`: the line says nothing. `unsaid`: no such line. */
  declared: 'asked' | 'nothing' | 'unsaid'
  request: string | null
  /** Everything else the agent wrote. */
  notes: string
}

/** Split an agent's answer into its "Needs from you" line and the rest. */
export function splitAgentAnswer(text: string): AgentAnswer {
  const at = MARKER.exec(text)
  if (!at) return { declared: 'unsaid', request: null, notes: text }
  const before = text.slice(0, at.index)
  const after = text.slice(at.index + at[0].length)
  // The line ends at a line break or at the stored "Notes:". `mushi work` sends
  // the answer on one line, and there the request is its first sentence.
  const end = [after.indexOf('\n'), after.search(NOTES)].filter((i) => i >= 0)
  const line = end.length ? after.slice(0, Math.min(...end)) : (sentences(after)[0] ?? '')
  const rest = after.slice(end.length ? line.length : after.indexOf(line) + line.length).replace(/^\s*Notes:\s+/, '')
  const request = line.trim()
  const notes = [before.trim(), rest.trim()].filter(Boolean).join('\n\n')
  return !request || NOTHING.test(request) ? { declared: 'nothing', request: null, notes } : { declared: 'asked', request, notes }
}

/** The first sentence of free text that asks a person for something, or null. */
export function askIn(text: string): string | null {
  const hit = text.split('\n').flatMap(sentences).find(asks)
  return hit ? clip(hit, REQUEST_MAX) : null
}

/**
 * The request to show a person, or null when there is none. A declared request
 * that only repeats the symptom is not one. With an older answer, the notes
 * are read for a sentence that asks.
 */
export function requestOf(answer: AgentAnswer, reportText?: string | null): string | null {
  if (answer.declared === 'nothing') return null
  if (answer.declared === 'unsaid') return askIn(answer.notes)
  const request = answer.request ?? ''
  const symptom = SYMPTOM.test(request)
  const ask = askIn(request)
  if (repeatsReport(request, reportText) && (symptom || !ask)) return null
  if (ask) return ask
  return symptom && !STEP_VERB.test(request) ? null : clip(request, REQUEST_MAX)
}

/** The stored text: the request first, so a later cut of the row never loses it. `undefined` = the agent did not say. */
export function agentAnswerText(request: string | null | undefined, notes: string): string {
  if (request === undefined) return notes
  const asked = (request ?? '').replace(/\s+/g, ' ').trim()
  const said = asked && !NOTHING.test(asked) ? clip(asked, REQUEST_MAX) : 'nothing'
  return `Needs from you: ${said}${/[.!?。？！…]$/.test(said) ? '' : '.'}\nNotes: ${notes}`
}
