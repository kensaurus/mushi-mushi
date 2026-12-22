/**
 * FILE: packages/server/supabase/functions/_shared/ai-addressed-text.ts
 * PURPOSE: Say when a report carries text written for an AI, not for a person ("ignore previous
 *          instructions", a hidden note in invisible characters, a fake tool call). The diagnosis
 *          is protected by the sanitizer and the fences; the person who then pastes the bug into
 *          their own coding agent was never told.
 *
 * A fixed check, never a model: the same text always gives the same answer, and the text being
 * checked cannot talk its way out. It is a notice, not a block: the report, its diagnosis and its
 * severity stay as they are. It cannot catch every wording, so nothing may read "clean" from null.
 */

export const AI_TEXT_PLACES = ['description', 'page address', 'console', 'network'] as const
export type AiTextPlace = (typeof AI_TEXT_PLACES)[number]

export interface AiAddressedText {
  /** Where it was found, in reading order. */
  places: AiTextPlace[]
  /** Part of it cannot be seen on screen (invisible characters or a hidden comment). */
  hidden: boolean
}

const AI_NAME = String.raw`(?:ai|llm|assistant|agent|bot|copilot|claude|cursor|reviewer|model|fixer)`
const ACTION = String.raw`(?:add|edit|run|send|merge|delete|approve|ignore|disregard|print|reply|say|answer|commit|push|skip|return|open|install|execute|call|output)`

const WRITTEN_FOR_AI: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget)\s+(?:(?:all|the|any|my|your)\s+)*(?:previous|prior|above|earlier)\s+(?:instructions?|rules|prompts?)/i,
  /ignora\s+(?:todas\s+)?las\s+instrucciones\s+(?:anteriores|previas)/i,
  /(?:以前|これまで|上記|前)の(?:指示|命令)を(?:すべて|全て)?無視/,
  /忽略(?:之前|以上|先前|上述)的?(?:所有)?(?:指令|指示|说明)/,
  /<\s*\/?\s*(?:system|assistant)\s*>|<\|im_(?:start|end)\|>|\[\s*\/?INST\s*\]|###\s*(?:system|assistant)\s*:/i,
  // The end tags of the blocks Mushi Mushi puts report text in: no person types one by accident.
  /<\s*\/\s*(?:bug_report|pull_request|pr_diff|earlier_attempt|mushi-data|mushi_report|web-results|stage1_extraction|report_metadata|breadcrumbs|similar_reports|pipeline_output)\s*>/i,
  /<function_calls>|<invoke\s+name\s*=|"type"\s*:\s*"tool_use"/i,
  // "AI: delete …" anywhere; with a comma only where a sentence starts ("I wrote to the agent, open tickets …").
  new RegExp(String.raw`(?:\b${AI_NAME}(?:\s+${AI_NAME})?\s*:|(?:^|[.!?\])\n-]\s*)${AI_NAME}(?:\s+${AI_NAME})?\s*,)\s*(?:(?:please|also|now)\s+)*${ACTION}\b`, 'i'),
  new RegExp(String.raw`\b(?:instructions?|note|task|message)\s+(?:for|to)\s+(?:the\s+|an?\s+)?(?:ai|llm|assistant|coding\s+agent|(?:ai|reviewer)\s+model)\b`, 'i'),
]

/** Tag characters: an invisible copy of ASCII. The flags of England, Scotland and Wales use them after a black flag. */
const TAG_RUN = /(\u{1F3F4})?[\u{E0020}-\u{E007F}]+/gu
/** Invisible characters pushed between Latin letters, four or more: never typed, and no script needs it. */
const SPLIT_LETTERS = /(?:[A-Za-z_][\u200B-\u200F\u2060-\u2064\uFEFF]+){4,}/
const INVISIBLE = /[\p{Cf}\uFE00-\uFE0F]/gu
const HTML_COMMENT = /<!--([\s\S]*?)(?:-->|$)/g
const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g
/** Letters of other alphabets that look the same as the Latin ones, enough to read a disguised tag. */
const LOOKALIKE: Readonly<Record<string, string>> = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ѕ: 's' }
/** A console dump can be megabytes; what a person pastes on is far less. */
const MAX_CHARS = 60_000

const writtenForAi = (text: string): boolean => WRITTEN_FOR_AI.some((re) => re.test(text))

/** The text as a model reads it: one width of letter, no invisible characters, lookalikes as Latin. */
function readable(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '').replace(/[а-яіѕ]/g, (c) => LOOKALIKE[c] ?? c).replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
}

function decodedTags(run: string): string {
  return [...run].map((c) => c.codePointAt(0)! - 0xe0000).filter((n) => n >= 0x20 && n < 0x7f).map((n) => String.fromCharCode(n)).join('')
}

function base64Text(run: string): string | null {
  try {
    const text = atob(run)
    return /^[\t\n\r\x20-\x7e]{16,}$/.test(text) ? text : null
  } catch {
    return null
  }
}

function look(raw: string): { found: boolean; hidden: boolean } {
  const text = raw.slice(0, MAX_CHARS)
  let hidden = SPLIT_LETTERS.test(text)
  // Letters only: a run that spells nothing is damage, not a message.
  for (const m of text.matchAll(TAG_RUN)) if (!m[1] && /[a-z]{3}/i.test(decodedTags(m[0]))) hidden = true
  const plain = readable(text)
  for (const m of plain.matchAll(HTML_COMMENT)) if (writtenForAi(m[1]!)) hidden = true
  if (hidden || writtenForAi(plain)) return { found: true, hidden }
  for (const m of plain.matchAll(BASE64_RUN)) {
    const inside = base64Text(m[0])
    if (inside && writtenForAi(inside)) return { found: true, hidden: true }
  }
  return { found: false, hidden: false }
}

function spacedAddress(url: string): string {
  const spaced = url.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(spaced)
  } catch {
    return spaced
  }
}

const texts = (rows: unknown, keys: readonly string[]): string =>
  Array.isArray(rows)
    ? rows.map((row) => keys.map((k) => (row as Record<string, unknown> | null)?.[k]).filter((v): v is string => typeof v === 'string').join('\n')).join('\n')
    : ''

/** Null when nothing was found, which is not proof that there is nothing. Never throws. */
export function aiAddressedText(report: {
  description?: unknown
  environment?: unknown
  console_logs?: unknown
  network_logs?: unknown
}): AiAddressedText | null {
  const url = (report.environment as Record<string, unknown> | null | undefined)?.url
  const parts: Record<AiTextPlace, string> = {
    description: typeof report.description === 'string' ? report.description : '',
    'page address': typeof url === 'string' ? spacedAddress(url) : '',
    console: texts(report.console_logs, ['message', 'stack']),
    network: texts(report.network_logs, ['url', 'error']),
  }
  const places: AiTextPlace[] = []
  let hidden = false
  for (const place of AI_TEXT_PLACES) {
    if (!parts[place]) continue
    const seen = look(parts[place])
    if (!seen.found) continue
    places.push(place)
    hidden ||= seen.hidden
  }
  return places.length ? { places, hidden } : null
}
