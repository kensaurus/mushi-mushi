/**
 * FILE: apps/admin/src/lib/proposedFix.ts
 * PURPOSE: "Proposed fix" in at most three plain sentences (ADR 0075 §4),
 *          written from what a fix attempt already stores: its PR title
 *          (`summary`), the files it changed, the lines it changed and the
 *          first sentence of the agent's explanation (`rationale`).
 *          Deterministic: no model call. The raw explanation stays behind
 *          "Show agent log".
 */

export interface ProposedFixSource {
  summary?: string | null
  rationale?: string | null
  files_changed?: string[] | null
  lines_changed?: number | null
}

/** "fix(button): prevent double submit" → "prevent double submit" */
function stripConventionalPrefix(title: string): string {
  return title.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '')
}

/** Command-line tools a sentence may start with, written as typed. */
const COMMANDS: ReadonlySet<string> = new Set([
  'npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'node', 'deno', 'git', 'gh', 'tsc', 'vitest', 'jest', 'eslint',
  'prettier', 'playwright', 'make', 'docker', 'curl', 'pip', 'python', 'python3', 'go', 'cargo', 'supabase', 'mushi', 'turbo', 'knip',
])

/**
 * The first word is code, a command, a path or an identifier: keep it as
 * written. "Npm run check:backlog passes" and "Npx vitest run" were
 * sentence-cased commands (live walk 2026-12-01).
 * @internal Exported for unit tests only.
 */
export function startsWithCode(text: string): boolean {
  const first = text.trim().split(/\s/, 1)[0] ?? ''
  if (!first) return false
  if (COMMANDS.has(first)) return true
  // A path, a file, a script name, a package or an identifier: `src/a.ts`, `check:backlog`, `@mushi/x`, `snake_case`.
  if (/[/.:_@]/.test(first.replace(/[.,;:!?]+$/, ''))) return true
  if (/\d/.test(first)) return true
  // camelCase keeps its first letter: `useEffect`, `iOS`.
  return /^[a-z]+[A-Z]/.test(first)
}

function sentence(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ')
  if (!t) return ''
  const capped = startsWithCode(t) ? t : t.charAt(0).toUpperCase() + t.slice(1)
  return /[.!?…]$/.test(capped) ? capped : `${capped}.`
}

/**
 * Markdown to plain text: no code fences, `**`, backticks, headings, quote
 * marks, link syntax or list markers. The Fixes queue showed "1. **script"
 * and "- `npm run …` passes. - `npx eslint`" raw (live walk 2026-12-01).
 * plainTitle.ts reads it for one-line PR titles.
 */
export function plainText(md: string): string {
  const blocks = md
    .replace(/```[\s\S]*?```/g, ' ')
    // A fence the stored text cut open runs to the end.
    .replace(/```[\s\S]*$/, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\n)\s*#{1,6}\s+/g, '$1')
    .replace(/(^|\n)\s*>\s?/g, '$1')
    // A list marker at a line start or after a sentence or colon ("passes. - npx …", "missing: 1. …").
    .replace(/(^|\n|[.!?:]\s)\s*(?:[-+•*]|\d{1,2}[.)])\s+/g, '$1')
  return inlinePlain(blocks).replace(/\s+/g, ' ').trim()
}

/**
 * Inline markdown to plain text, keeping what the agent quoted: a code span's
 * text stays as written (`Bash(*)`, `ETAX_PAY_STEPS`), and only emphasis
 * pairs at word edges lose their marks, so snake_case and globs survive.
 * Fixes read "through Bash()" and "ETAXPAYSTEPS" (live 2026-12-05).
 * bug-state.ts (server) keeps the same rules for the "Your decision" quote.
 */
function inlinePlain(s: string): string {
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

/** Indexes just past each sentence end ("x. ", "y!"), never a list number such as "1.". */
function sentenceEnds(text: string): number[] {
  const out: number[] = []
  const re = /[^\s\d][.!?](?=\s|$)/g
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m.index + 2)
  return out
}

/** Cut at the last sentence end at or before `max`, else the last word, with "…". Never mid-word. */
function clipAt(text: string, max: number): string {
  if (text.length <= max) return text
  const end = sentenceEnds(text).filter((i) => i <= max).at(-1)
  if (end) return text.slice(0, end)
  const space = text.lastIndexOf(' ', max - 1)
  return `${(space > 0 ? text.slice(0, space) : text.slice(0, max - 1)).replace(/[\s,;:–-]+$/, '')}…`
}

/** The fix writers keep this many characters of the summary; a text this long may stop mid-word. */
const STORED_SUMMARY_MAX = 500

/**
 * Text the writer stored cut short (the summary column keeps 500 characters,
 * so it can stop at "1. **`script"): back to its last full sentence, else
 * its last whole word. A short title with no full stop stays whole.
 */
function wholeText(text: string, storedLength: number): string {
  if (/[.!?]$/.test(text)) return text
  const end = sentenceEnds(text).at(-1)
  if (end && end >= text.length * 0.4) return text.slice(0, end)
  return storedLength >= STORED_SUMMARY_MAX - 20 ? clipAt(text, Math.max(1, text.length - 1)) : text
}

/** The summary's length before "Show more". */
const SUMMARY_SHORT_MAX = 240

function baseName(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 1] || path
}

function listFiles(files: string[]): string {
  const names = files.map(baseName)
  if (names.length === 1) return names[0]!
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`
}

/** The first sentence of the agent's explanation, as plain text, at most 200 characters, cut at a word. */
function firstSentence(text: string): string {
  const plain = plainText(text)
  if (!plain) return ''
  const end = sentenceEnds(plain).find((i) => i >= 20)
  return clipAt(end ? plain.slice(0, end) : plain, 200)
}

interface ProposedFixText {
  /** At most three plain sentences: the summary (cut at a sentence), the files, the agent's first reason. */
  sentences: string[]
  /** The same with the whole summary, when the short one was cut; null when nothing more. */
  more: string[] | null
}

export function proposedFixText(a: ProposedFixSource | null | undefined): ProposedFixText {
  if (!a) return { sentences: [], more: null }
  const full = a.summary?.trim() ? sentence(wholeText(plainText(stripConventionalPrefix(a.summary)), a.summary.length)) : ''
  const short = full ? sentence(clipAt(full, SUMMARY_SHORT_MAX)) : ''

  const rest: string[] = []
  const files = (a.files_changed ?? []).filter((f) => typeof f === 'string' && f.trim())
  const lines = typeof a.lines_changed === 'number' && a.lines_changed > 0 ? a.lines_changed : null
  if (files.length > 0) {
    const n = `${files.length} file${files.length === 1 ? '' : 's'}`
    rest.push(`Changes ${n} (${listFiles(files)})${lines ? `, ${lines} line${lines === 1 ? '' : 's'}` : ''}.`)
  }
  const why = a.rationale ? firstSentence(a.rationale) : ''
  if (why && (short ? 1 : 0) + rest.length < 3) rest.push(sentence(why))

  const sentences = [...(short ? [short] : []), ...rest].slice(0, 3)
  const more = full && full !== short ? [full, ...rest].slice(0, 3) : null
  return { sentences, more }
}

/**
 * The short form: what a row shows before "Show more".
 * @internal Exported for unit tests only (ProposedFix reads proposedFixText).
 */
export function proposedFixSentences(a: ProposedFixSource | null | undefined): string[] {
  return proposedFixText(a).sentences
}
