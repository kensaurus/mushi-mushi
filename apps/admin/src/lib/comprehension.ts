/**
 * FILE: apps/admin/src/lib/comprehension.ts
 * PURPOSE: A comprehension check for a rendered page (2026-12-05). Function
 *          tests prove a button works; nothing proved a page reads. The
 *          owner: "many uiux is not making any sense". The live walk found the
 *          same sentence twice in one card, a CLI command in a status line,
 *          100 raw `schema.table.policy` names inline and four status
 *          vocabularies on one card. This reads the page the way a person
 *          sees it and lists what breaks docs/DESIGN-SYSTEM.md's rules:
 *
 *   repeat      a sentence of 6+ words, ending in . ! or ?, shown twice
 *   raw-id      a schema-qualified SQL name, a UUID or a CLI command shown
 *               outside a closed <details>
 *   vocabulary  a status word (StatusWord, or a status pill inside a
 *               [data-status-region]) that is not OK / Needs you /
 *               Not checked / Running
 *   code        a unit or count written as a code a first-timer cannot read
 *               ("7d", "n3", "p95"; owner's console audit, 2026-12-16). Only
 *               units every reader knows may follow a number (CODE_UNITS_ALLOWED).
 *               scripts/check-prose-budget.mjs holds the same rule over source.
 *
 * What a person does not see is skipped: a closed <details> (its <summary>
 * still counts), `sr-only` text, aria-hidden nodes, <script> and <style>.
 *
 * Page tests call it on their rendered root:
 *   expect(comprehensionProblems(container)).toEqual([])
 */

import { RAW_ID_PATTERNS, SENTENCE_MIN_WORDS, sentenceKey, splitSentences } from './comprehensionRules'
import { STATUS_WORDS } from './statusWords'

/** Elements that start a new line of text when read. */
const BLOCK = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LEGEND', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TD', 'TH', 'TR', 'UL'])

function hidden(el: Element): boolean {
  if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'TEMPLATE') return true
  if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return true
  return el.classList.contains('sr-only')
}

/** The text a person sees, one block per line. A closed <details> shows only its <summary>. */
export function visibleText(root: Element): string {
  const out: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out.push(node.textContent ?? '')
      return
    }
    if (node.nodeType !== 1) return
    const el = node as Element
    if (hidden(el)) return
    // A status word or a label is its own cell: the words after it start a new phrase.
    const block = BLOCK.has(el.tagName) || el.hasAttribute('data-status-word') || el.hasAttribute('data-badge') || el.getAttribute('data-testid') === 'status-pill'
    if (block) out.push('\n')
    if (el.tagName === 'DETAILS' && !(el as HTMLDetailsElement).open) {
      const summary = Array.from(el.children).find((c) => c.tagName === 'SUMMARY')
      if (summary) walk(summary)
    } else {
      for (const child of Array.from(el.childNodes)) walk(child)
    }
    // Adjacent inline elements (a mark, then a word) read as separate words.
    out.push(block ? '\n' : ' ')
  }
  walk(root)
  return out.join('').replace(/[ \t ]+/g, ' ').replace(/ *\n[\n ]*/g, '\n').trim()
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length

/**
 * Sentences of 6+ words that end in . ! or ? and appear more than once. Splitting
 * and "the same sentence" are the shared rules (comprehensionRules.ts, also read by
 * Mushi check on every pull request): case and closing punctuation make no difference.
 */
export function repeatedSentences(text: string, allow: readonly RegExp[] = []): string[] {
  const seen = new Map<string, { first: string; n: number }>()
  for (const s of splitSentences(text)) {
    if (!/[.!?]["”’)]?$/.test(s) || words(s) < SENTENCE_MIN_WORDS) continue
    if (allow.some((re) => re.test(s))) continue
    const key = sentenceKey(s) ?? s
    const hit = seen.get(key)
    if (hit) hit.n += 1
    else seen.set(key, { first: s, n: 1 })
  }
  return [...seen.values()].filter(({ n }) => n > 1).map(({ first, n }) => `${n}x "${first}"`)
}

/**
 * The kinds of raw identifier a rendered page keeps in developer details, picked from
 * the shared list Mushi check reads in a diff. The live walk found these three on
 * pages; the diff check also reads hashes, API paths, snake_case keys and error codes.
 */
const PAGE_RAW_IDS: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'sql-name', name: 'SQL name' },
  { id: 'uuid', name: 'UUID' },
  { id: 'cli', name: 'CLI command' },
]

/** Raw identifiers and commands a person sees outside a closed <details>. */
function rawIdentifiers(text: string): string[] {
  const found: string[] = []
  for (const { id, name } of PAGE_RAW_IDS) {
    const pattern = RAW_ID_PATTERNS.find((p) => p.id === id)
    if (!pattern) throw new Error(`comprehensionRules.ts has no raw-id kind "${id}"`)
    const re = new RegExp(pattern.re.source, pattern.re.flags.includes('g') ? pattern.re.flags : `${pattern.re.flags}g`)
    for (const m of text.matchAll(re)) found.push(`${name}: ${m[0]}`)
  }
  return found
}

/** Status words outside the shared set (lib/statusWords.ts). */
function offVocabulary(root: Element): string[] {
  const bad: string[] = []
  const check = (el: Element) => {
    const t = (el.textContent ?? '').trim()
    if (t && !STATUS_WORDS.has(t)) bad.push(t)
  }
  root.querySelectorAll('[data-status-word]').forEach(check)
  root.querySelectorAll('[data-status-region]').forEach((region) => {
    region.querySelectorAll('[data-testid="status-pill"], [data-badge]').forEach((el) => {
      if (!el.closest('[data-status-word]')) check(el)
    })
  })
  return bad
}

/** Units a person reads without help (scripts/check-prose-budget.mjs CODE_UNITS_ALLOWED). */
export const CODE_UNITS_ALLOWED = ['ms', 'KB', 'MB', 'GB', 'px', '%'] as const

const CODES: ReadonlyArray<{ what: string; re: RegExp }> = [
  { what: 'a time unit as a code', re: /(?<![\w.\-/:[])\d+(?:\.\d+)?\s?(?:d|w|h|mo|y)(?![\w'’\-/:.[])/g },
  { what: 'an "n" count', re: /(?<![\w])n\s?\d[\d,]*(?![\w])/g },
  { what: 'a percentile code', re: /\bp(?:50|75|90|95|99)\b/g },
]

/** Codes a person sees: "7d", "n3", "p95". Spell them: "7 days", "3 reports", "95th percentile". */
export function codesIn(text: string): string[] {
  const found: string[] = []
  for (const { what, re } of CODES) for (const m of text.matchAll(re)) found.push(`${what}: "${m[0].trim()}"`)
  return found
}

export interface ComprehensionOptions {
  /** Sentences a page may repeat on purpose (one per list row, for example). */
  allowRepeats?: readonly RegExp[]
}

/** Every problem on the page, as readable lines; [] when the page reads. */
export function comprehensionProblems(root: Element, opts: ComprehensionOptions = {}): string[] {
  const text = visibleText(root)
  return [
    ...repeatedSentences(text, opts.allowRepeats).map((s) => `repeat: ${s}`),
    ...rawIdentifiers(text).map((s) => `raw-id: ${s}`),
    ...offVocabulary(root).map((s) => `vocabulary: "${s}"`),
    ...codesIn(text).map((s) => `code: ${s}`),
  ]
}
