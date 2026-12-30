/**
 * FILE: apps/admin/src/lib/searchIndex.ts
 * PURPOSE: The pages the header search can open, derived from navRegistry so paths and keywords never drift
 *          from the sidebar, plus how search ranks. The tabs, settings and actions are in lib/searchPlaces.
 *
 * Ranking is deliberately simple and predictable: an exact name beats a prefix, which beats a word inside a
 * longer name, which beats a description mention. cmdk's fuzzy scorer matched scattered letters across the
 * whole path + label + keywords + description string, so a search for "api key" could surface unrelated pages
 * above Settings.
 *
 * Two allowances, neither of them scattered letters: small words, word order and a plural do not matter; and a
 * word of four letters or more that is nowhere in the names may have one letter wrong ("setings"), a word of
 * three only two letters swapped ("kye").
 *
 * scripts/build-console-knowledge.mjs runs this file under plain Node: no React, no env, no page imports.
 */

import { buildStaticRoutes, type StaticRouteFromRegistry } from './navRegistry'

export type StaticRoute = StaticRouteFromRegistry

/** @public Read by scripts/build-console-knowledge.mjs through jiti, which knip cannot follow. */
export const STATIC_ROUTES: StaticRoute[] = buildStaticRoutes()

interface SearchViewer {
  isSuperAdmin: boolean
  isOperator: boolean
  isSelfHosted?: boolean
  /** False for somebody who may only read this app. */
  canEditProject?: boolean
}

/** Who may open it. A page's tabs carry its page's gates. */
export interface SearchGate {
  superAdmin?: boolean
  operatorOnly?: boolean
  cloudOnly?: boolean
  /** The page hides it from somebody who may only read. */
  editOnly?: boolean
}

/**
 * What this viewer may open. Super-admin and operator pages 403 for everyone else, and the sidebar already
 * hides them, so search must too. Plan-gated pages stay listed: they show their own upgrade prompt.
 */
export function visibleTo<T extends SearchGate>(viewer: SearchViewer, items: readonly T[]): T[] {
  return items.filter(
    (r) =>
      (!r.superAdmin || viewer.isSuperAdmin) &&
      (!r.operatorOnly || viewer.isOperator) &&
      !(r.cloudOnly && viewer.isSelfHosted) &&
      !(r.editOnly && viewer.canEditProject === false),
  )
}

export interface SearchItem {
  label: string
  keywords: readonly string[]
  description: string
  /** A page when absent. */
  kind?: 'page' | 'tab' | 'setting' | 'action'
}

interface SearchHit<T> {
  item: T
  score: number
  /** The words that matched, spelled as they stand in the names: what to mark in the result. */
  words: string[]
}

/** Words that say nothing about where to go: "change the bug button" is "change bug button". */
const SMALL_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'my', 'our', 'your', 'to', 'of', 'for', 'is', 'are', 'was', 'do', 'does', 'did', 'i', 'can', 'this', 'that', 'it', 'and', 'or', 'please',
])

/** Left out when the whole question finds nothing: "how do I connect slack?" means "connect slack". */
const ASKING_WORDS: ReadonlySet<string> = new Set(['how', 'where', 'what', 'when', 'why', 'show', 'take', 'help', 'me', 'should', 'on', 'in'])

/** One word as typed, and without its plural: "stores" and "store" are one word. */
interface Word {
  raw: string
  one: string
}

function singular(word: string): string {
  if (word.length < 4 || !word.endsWith('s') || /(?:ss|us|is)$/.test(word)) return word
  if (word.endsWith('ies')) return word.replace(/ies$/, 'y')
  return /(?:x|ch|sh|ss)es$/.test(word) ? word.slice(0, -2) : word.slice(0, -1)
}

function wordsOf(text: string): Word[] {
  const all = text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []
  const said = all.filter((w) => !SMALL_WORDS.has(w))
  return (said.length > 0 ? said : all).map((raw) => ({ raw, one: singular(raw) }))
}

const same = (a: Word, b: Word) => a.one === b.one
/** `typed` is `word`, or its beginning. */
const begins = (word: Word, typed: Word) => word.raw.startsWith(typed.raw) || word.one.startsWith(typed.one)

/** The words of `typed` stand in `text` from `at`, in order; the last may be unfinished. */
function phraseAt(text: readonly Word[], typed: readonly Word[], at: number): boolean {
  return typed.every((t, i) => {
    const word = text[at + i]
    return word !== undefined && (i === typed.length - 1 ? begins(word, t) : same(word, t))
  })
}
const hasPhrase = (text: readonly Word[], typed: readonly Word[]) => text.some((_, at) => phraseAt(text, typed, at))
const isExactly = (text: readonly Word[], typed: readonly Word[]) => text.length === typed.length && typed.every((t, i) => same(text[i]!, t))
const hasWord = (text: readonly Word[], typed: Word) => text.some((w) => begins(w, typed))

interface Read {
  place: boolean
  tab: boolean
  label: Word[]
  keywords: Word[][]
  names: Word[]
  description: Word[]
}

/**
 * 0 = no match. A page's own name 100. The name of a setting or action, or a word written for one or for a tab, 94.
 * A word written for a page 92, and a tab's own name 90: tab names are often general ("Security", "History"), so the page of that name comes first. Then
 * the start of a name 88, a word in it 80, the start of a keyword 76, a word in one 70, every word in any order
 * 60, and the description 40 or 30. A tab is 2 below a page in each of those.
 */
function scoreOf(typed: readonly Word[], it: Read): number {
  const less = it.place ? 2 : 0
  if (!it.tab && isExactly(it.label, typed)) return it.place ? 94 : 100
  if (it.keywords.some((k) => isExactly(k, typed))) return it.place ? 94 : 92
  if (isExactly(it.label, typed)) return 90
  if (phraseAt(it.label, typed, 0)) return 88 - less
  if (hasPhrase(it.label, typed)) return 80 - less
  if (it.keywords.some((k) => phraseAt(k, typed, 0))) return 76 - less
  if (it.keywords.some((k) => hasPhrase(k, typed))) return 70 - less
  if (typed.every((t) => hasWord(it.names, t))) return 62 - less
  if (hasPhrase(it.description, typed)) return 40
  if (typed.every((t) => hasWord(it.description, t) || hasWord(it.names, t))) return 30
  return 0
}

/** One letter wrong, missing, extra, or two neighbours swapped. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i += 1
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i)
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1)
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
}

const MIN_TYPO_LETTERS = 3
/** A short word is close to many others, so three letters must be the same three. */
const meantBy = (name: Word, typed: Word) =>
  typed.raw.length > 3
    ? oneLetterApart(name.raw, typed.raw) || oneLetterApart(name.one, typed.one)
    : [...name.raw].sort().join('') === [...typed.raw].sort().join('') && oneLetterApart(name.raw, typed.raw)
const TYPO_COST = 6
/** A search with two misspelt words tries at most this many readings. */
const MAX_READINGS = 12

/** What each list says, read once: search runs on every key press. */
const readLists = new WeakMap<readonly SearchItem[], { reads: Read[]; names: Word[]; described: Word[] }>()
function readOf(items: readonly SearchItem[]) {
  const known = readLists.get(items)
  if (known) return known
  const reads = items.map((it): Read => {
    const label = wordsOf(it.label)
    const keywords = it.keywords.map(wordsOf)
    return { place: (it.kind ?? 'page') !== 'page', tab: it.kind === 'tab', label, keywords, names: [...label, ...keywords.flat()], description: wordsOf(it.description) }
  })
  const unique = (words: Word[]) => [...new Map(words.map((w) => [w.raw, w])).values()]
  const read = { reads, names: unique(reads.flatMap((r) => r.names)), described: unique(reads.flatMap((r) => r.description)) }
  readLists.set(items, read)
  return read
}

/** The ways to read the search: as typed, or with each unknown word put right. */
function readings(typed: Word[], names: readonly Word[], described: readonly Word[]): Array<{ words: Word[]; fixed: boolean }> {
  let out: Array<{ words: Word[]; fixed: boolean }> = [{ words: [], fixed: false }]
  for (const t of typed) {
    const unknown = t.raw.length >= MIN_TYPO_LETTERS && !hasWord(names, t) && !hasWord(described, t)
    const meant = unknown ? names.filter((n) => meantBy(n, t)) : []
    out = meant.length > 0
      ? out.flatMap((r) => meant.map((m) => ({ words: [...r.words, m], fixed: true }))).slice(0, MAX_READINGS)
      : out.map((r) => ({ words: [...r.words, t], fixed: r.fixed }))
  }
  return out
}

/** Everything that matches, best first; ties keep the order of `items`. Pass the same array each time. */
export function rankSearch<T extends SearchItem>(query: string, items: readonly T[]): SearchHit<T>[] {
  const typed = wordsOf(query)
  const found = rankWords(typed, items)
  const asked = typed.filter((w) => !ASKING_WORDS.has(w.raw))
  return found.length > 0 || asked.length === typed.length ? found : rankWords(asked, items)
}

function rankWords<T extends SearchItem>(typed: Word[], items: readonly T[]): SearchHit<T>[] {
  if (typed.length === 0) return []
  const { reads, names, described } = readOf(items)
  const ways = readings(typed, names, described)
  return items
    .map((item, index) => {
      let score = 0
      let words: string[] = []
      for (const way of ways) {
        const raw = scoreOf(way.words, reads[index]!)
        const cost = way.fixed && raw > 0 ? raw - TYPO_COST : raw
        if (cost > score) {
          score = cost
          words = way.words.map((w) => w.one)
        }
      }
      return { item, index, score, words }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item, score, words }) => ({ item, score, words }))
}

/** At or above this, a name matched. Below it, only the description did. */
export const NAME_MATCH = 54

/** For a search that found nothing: what most of its words name, each word ranked as if it was typed alone. */
export function closestItems<T extends SearchItem>(query: string, items: readonly T[], limit: number): T[] {
  const sums = new Map<T, { shared: number; score: number }>()
  for (const { raw } of wordsOf(query)) {
    if (raw.length <= 2) continue
    for (const hit of rankSearch(raw, items)) {
      if (hit.score < NAME_MATCH) break
      const sum = sums.get(hit.item) ?? { shared: 0, score: 0 }
      sums.set(hit.item, { shared: sum.shared + 1, score: sum.score + hit.score })
    }
  }
  return [...sums]
    .sort(([, a], [, b]) => b.shared - a.shared || b.score - a.score)
    .slice(0, limit)
    .map(([item]) => item)
}

/** `text` cut where a matched word starts and ends, in order, with nothing lost. */
export function markRanges(text: string, words: readonly string[]): Array<{ text: string; hit: boolean }> {
  const typed = [...new Set(words.filter(Boolean))].sort((a, b) => b.length - a.length)
  if (typed.length === 0) return [{ text, hit: false }]
  const out: Array<{ text: string; hit: boolean }> = []
  let rest = 0
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = m[0].toLowerCase()
    const hit = typed.find((w) => word.startsWith(w))
    if (!hit) continue
    if (m.index > rest) out.push({ text: text.slice(rest, m.index), hit: false })
    rest = m.index + hit.length
    out.push({ text: text.slice(m.index, rest), hit: true })
  }
  if (rest < text.length) out.push({ text: text.slice(rest), hit: false })
  return out
}
