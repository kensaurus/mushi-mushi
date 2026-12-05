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
 *
 * What a person does not see is skipped: a closed <details> (its <summary>
 * still counts), `sr-only` text, aria-hidden nodes, <script> and <style>.
 *
 * Page tests call it on their rendered root:
 *   expect(comprehensionProblems(container)).toEqual([])
 */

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

/** Sentences of 6+ words that end in . ! or ? and appear more than once. */
export function repeatedSentences(text: string, allow: readonly RegExp[] = []): string[] {
  const seen = new Map<string, number>()
  for (const line of text.split('\n')) {
    // A sentence ends at . ! or ? before a space, a quote or the end of the line.
    for (const raw of line.split(/(?<=[.!?])\s+/)) {
      const s = raw.trim()
      if (!/[.!?]["”’)]?$/.test(s) || words(s) < 6) continue
      if (allow.some((re) => re.test(s))) continue
      seen.set(s, (seen.get(s) ?? 0) + 1)
    }
  }
  return [...seen].filter(([, n]) => n > 1).map(([s, n]) => `${n}x "${s}"`)
}

const RAW_ID_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  // public.table.policy, auth.users.id: a schema-qualified SQL name (the drift list's rows).
  { name: 'SQL name', re: /\b(?:public|auth|storage|extensions|graphql_public|realtime|vault)\.[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*/g },
  { name: 'UUID', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
  { name: 'CLI command', re: /\b(?:npx|pnpm dlx|npm exec|bunx)\s+[@\w][\w@/.-]*/g },
]

/** Raw identifiers and commands a person sees outside a closed <details>. */
export function rawIdentifiers(text: string): string[] {
  const found: string[] = []
  for (const { name, re } of RAW_ID_PATTERNS) {
    for (const m of text.matchAll(re)) found.push(`${name}: ${m[0]}`)
  }
  return found
}

/** Status words outside the shared set (lib/statusWords.ts). */
export function offVocabulary(root: Element): string[] {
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
  ]
}
