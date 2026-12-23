/**
 * FILE: apps/admin/src/lib/askMushiTerminalTheme.ts
 * PURPOSE: Theme-aware Shiki palettes + assistant text cleanup for the
 *          Ask Mushi terminal drawer (Monokai on light app, reversed on dark).
 */

import type { BundledTheme } from 'streamdown'

export function askMushiShikiThemes(resolved: 'light' | 'dark'): [BundledTheme, BundledTheme] {
  // Light app chrome → classic Monokai terminal. Dark app chrome → light parchment reverse.
  return resolved === 'light' ? ['monokai', 'monokai'] : ['one-light', 'one-light']
}

/** The start of a reply written as our reply object, with or without a code fence: {"kind":"answer"… */
const REPLY_OBJECT = /^\s*(?:```(?:json)?\s*)?\{\s*"kind"\s*:\s*"(answer|clarify)"/i
/** The same start without its spaces, to tell whether a first piece may still become one. */
const REPLY_OBJECT_STARTS = ['```json', '```', ''].flatMap((fence) => ['answer', 'clarify'].map((kind) => `${fence}{"kind":"${kind}"`))

/** The string value of `key`, also when the reply stops in the middle of it. */
function replyString(raw: string, key: string): string | null {
  const start = new RegExp(`"${key}"\\s*:\\s*"`).exec(raw)
  if (!start) return null
  const rest = raw.slice(start.index + start[0].length)
  // The closing quote is the first one that a comma and the next key, or the end of the object, follows.
  const body = /^(?:\\[\s\S]|[^\\"]|"(?!\s*(?:$|\}|,\s*(?:$|"))))*/.exec(rest)![0]
  // The middle form is an escape cut in half by the end of a piece: the next piece completes it.
  return body.replace(/\\(?:u([0-9a-f]{4})|u[0-9a-f]{0,3}$|([\s\S]))/gi, (_all, hex?: string, char?: string) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : char ? ({ n: '\n', t: '\t', r: '\r', b: '', f: '' }[char] ?? char) : '',
  )
}

/**
 * The text a person should read when a model answers with our reply object
 * ({"kind":"answer","text":…}) instead of text. Works on the pieces of a
 * streamed answer too: with `partial`, a start that may still become the
 * object shows as nothing until it is clear.
 */
export function formatAssistantMarkdown(content: string, { partial = false }: { partial?: boolean } = {}): string {
  const kind = REPLY_OBJECT.exec(content)?.[1].toLowerCase()
  if (!kind) {
    const head = content.replace(/\s+/g, '').toLowerCase()
    return partial && head && REPLY_OBJECT_STARTS.some((start) => start.startsWith(head)) ? '' : content
  }
  const text = replyString(content, kind === 'answer' ? 'text' : 'question')
  if (!text) return partial ? '' : content
  if (kind === 'answer') return text
  const list = /"options"\s*:\s*\[([\s\S]*)/.exec(content)?.[1] ?? ''
  const options = [...list.matchAll(/"((?:\\[\s\S]|[^\\"])*)"/g)].map((m) => `- ${replyString(`"o":"${m[1]}"`, 'o')}`)
  return options.length ? `${text}\n\n${options.join('\n')}` : text
}

const RESUME_THREAD_TITLE_RE = /^\(resume thread [0-9a-f-]{36}\)$/i

/** Human label for thread list rows (hides legacy composer-leak titles). */
export function formatThreadTitle(title: string | null | undefined): string {
  const t = (title ?? '').trim()
  if (!t) return 'Empty thread'
  if (RESUME_THREAD_TITLE_RE.test(t)) return 'Previous conversation'
  if (t.length > 72) return `${t.slice(0, 69)}…`
  return t
}
