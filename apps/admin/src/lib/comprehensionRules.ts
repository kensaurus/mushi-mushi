/**
 * FILE: packages/server/supabase/functions/_shared/comprehension-rules.ts
 * PURPOSE: The ONE definition of "easy to understand" (docs/DESIGN-SYSTEM.md:
 *          say a thing once, ids in developer details, one status language).
 *          Two readers share it so they can never drift apart:
 *            - "Mushi check" on every pull request reads the added lines of a
 *              diff (pr-check-rules.ts, ADR 0116);
 *            - the console's comprehension guard reads a rendered page in its
 *              tests (apps/admin/src/lib/comprehension.ts).
 *          The console cannot import across its src root, so
 *          apps/admin/src/lib/comprehensionRules.ts is a byte-for-byte copy
 *          of this file, and apps/admin/src/lib/comprehensionRules.test.ts
 *          fails when the two differ. Edit this file, then copy it there.
 *
 * Pure: no imports, no Deno or DOM globals.
 */

/** A sentence a person reads twice is said twice: 6 words or more. */
export const SENTENCE_MIN_WORDS = 6

const WORD = /^[A-Za-z][A-Za-z'’-]*[A-Za-z]?[.,;:!?)"”]*$|^\(?[A-Za-z]+[.,;:!?)]*$|^…$|^\d+[.,;:%]?$/
const CLASSY = /^[a-z0-9]+(-[a-z0-9[\]./#%]+)+$|:/

/**
 * The comparable form of a sentence a person reads, or null when the text is
 * not one: under 6 words, mostly not words (a class list, a path), or no
 * lower-case letter. Case, closing punctuation and curly quotes do not count.
 */
export function sentenceKey(value: string): string | null {
  const v = value.replace(/\s+/g, ' ').trim()
  const words = v.split(' ')
  if (words.length < SENTENCE_MIN_WORDS) return null
  const wordy = words.filter((w) => WORD.test(w) && !CLASSY.test(w)).length
  if (wordy / words.length < 0.8) return null
  if (!/[a-z]/.test(v)) return null
  return v.toLowerCase().replace(/[.!?…:;,]+$/, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
}

/** Split running text into sentences: at . ! or ? followed by a space, and at line breaks. */
export function splitSentences(text: string): string[] {
  return text.split('\n').flatMap((line) => line.split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter(Boolean)
}

/** Technical identifiers a person should not have to read outside developer details or code. */
export const RAW_ID_PATTERNS: ReadonlyArray<{ id: string; what: string; re: RegExp }> = [
  { id: 'uuid', what: 'an id', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { id: 'sql-name', what: 'a database name', re: /\b(?:public|auth|storage|extensions|graphql_public|realtime|vault)\.[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*/ },
  { id: 'cli', what: 'a terminal command', re: /\b(?:npx|pnpm dlx|npm exec|bunx)\s+[@\w][\w@/.-]*/ },
  { id: 'hash', what: 'a commit hash', re: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,40}\b/ },
  { id: 'api-path', what: 'an API path', re: /(?:^|[\s(])\/v\d+\/[a-z][\w/:-]*/ },
  { id: 'snake-key', what: 'a snake_case key', re: /\b[a-z][a-z0-9]*(?:_[a-z0-9]+){1,}\b/ },
  { id: 'error-code', what: 'an error code', re: /\b[A-Z][A-Z0-9]{1,}(?:_[A-Z0-9]+){1,}\b/ },
]

/** Every raw identifier in a piece of visible text: what it is and the text that matched. */
export function rawIdentifiersIn(text: string): Array<{ id: string; what: string; match: string }> {
  const out: Array<{ id: string; what: string; match: string }> = []
  for (const p of RAW_ID_PATTERNS) {
    const m = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : `${p.re.flags}g`)
    for (const hit of text.matchAll(m)) out.push({ id: p.id, what: p.what, match: hit[0].trim() })
  }
  return out
}

/** The one set of words for the state of a check, a verdict or a stage (console status words). */
export const STATUS_WORDS: readonly string[] = ['OK', 'Needs you', 'Not checked', 'Running']
/** A connection keeps ConnectionStatus' five words. */
export const CONNECTION_WORDS: readonly string[] = ['Working', 'Needs attention', 'Expires in', 'Not connected', 'Not checked yet']

/**
 * Words for one status. Two words of one group in one file are two
 * vocabularies for the same thing ("Working" beside "Healthy").
 */
export const STATUS_SYNONYMS: ReadonlyArray<{ state: string; words: readonly string[] }> = [
  { state: 'working', words: ['Working', 'Healthy', 'Passing', 'Operational', 'All good', 'Up and running'] },
  { state: 'needs attention', words: ['Needs attention', 'Broken', 'Unhealthy', 'Failing', 'Needs action'] },
  { state: 'not checked yet', words: ['Not checked yet', 'Unknown', 'Unverified', 'Not verified', 'Unchecked'] },
]

/** Status words retired by the design system: a page never shows them as a status. */
export const RETIRED_STATUS_WORDS: readonly string[] = ['Healthy', 'Unhealthy', 'Partly checked', 'To fix', 'Blocks', 'Degraded', 'Validation needed', 'Active', 'Inactive']
