/**
 * FILE: packages/cli/src/upkeep/job.ts
 * PURPOSE: What an upkeep job reads from outside (ADR 0161), checked before anything uses it: the job,
 *          the project's own `.mushi/upkeep.json`, and the list a finder prints. Pure.
 *
 * The commands in `.mushi/upkeep.json` are lists of words, never one line for a shell. They come from
 * the repository at the commit the job starts from, never from the server or from the job.
 */

import { MushiCliError } from '../errors.js'
import { norm } from './shared/diff-analysis.ts'
import type { UpkeepItem, UpkeepKind } from './shared/upkeep.ts'

export const UPKEEP_CONFIG_PATH = '.mushi/upkeep.json'

export interface UpkeepJob {
  /** Names the job's branch and folder. */
  id: string
  /** The commit the job starts from. */
  start: string
  item: UpkeepItem
}

const READERS = ['knip', 'jscpd'] as const
type Reader = (typeof READERS)[number]

/** An item as a list gives it: which tool said it, and by which of its rules. */
export interface FoundItem extends UpkeepItem {
  tool: string
  rule: string
}

export interface UpkeepConfig {
  /** Left out: npm, pnpm and yarn projects install from their lock file. */
  install: string[] | null
  /** Prints `{"items": […]}`; run before and after the change. Left out: the tools the project has, see find.ts. */
  find: string[] | null
  /** Extra words for those tools, such as `--config`. */
  readers: Partial<Record<Reader, string[]>>
  typecheck: string[] | null
  /** Null only where no job is meant: a list needs no tests. */
  test: string[] | null
  /** A Markdown file with open rows, such as `docs/BACKLOG.md`. */
  backlog: string | null
  /** Files upkeep leaves alone, on top of the fixed list. */
  neverTouch: string[]
  /** Words such as "patient": a file that imports or exports a name with one is left to a person, on top of the fixed ones. */
  neverTouchWords: string[]
}

const JOB_ID = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const KINDS: readonly UpkeepKind[] = ['unused', 'copied', 'large_file', 'backlog']
const MAX_ITEMS = 50_000
const CONTROL = /[\u0000-\u001f\u007f]/

const bad = (message: string, hint?: string) => new MushiCliError('E_INVALID_INPUT', message, hint)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !CONTROL.test(v)
const isTexts = (v: unknown, max: number, each: number): v is string[] => Array.isArray(v) && v.length <= max && v.every((x) => isText(x, each))

function json(text: string, what: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw bad(`${what} is not valid JSON.`)
  }
}

function parseItem(v: unknown): UpkeepItem | null {
  if (!isObject(v) || !KINDS.includes(v['kind'] as UpkeepKind)) return null
  const names = v['names'] ?? []
  const size = v['size'] ?? 0
  if (!isTexts(names, 100, 200) || !isTexts(v['files'], 50, 500) || v['files'].length === 0) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
  if (v['hash'] !== undefined && v['hash'] !== null && !isText(v['hash'], 128)) return null
  const person = v['forPerson']
  if (person !== undefined && !(isObject(person) && isText(person['name'], 200) && isText(person['word'], 40))) return null
  return {
    kind: v['kind'] as UpkeepKind,
    names,
    files: v['files'].map(norm),
    size,
    ...(v['wholeFile'] === true ? { wholeFile: true } : {}),
    ...(v['usedInFile'] === true ? { usedInFile: true } : {}),
    ...(typeof v['hash'] === 'string' ? { hash: v['hash'] } : {}),
    ...(isObject(person) ? { forPerson: { name: person['name'] as string, word: person['word'] as string } } : {}),
    ...(typeof v['line'] === 'number' ? { line: v['line'] } : {}),
  }
}

export function parseJob(text: string): UpkeepJob {
  const v = json(text, 'The job file')
  if (!isObject(v)) throw bad('The job file has to be one JSON object.')
  if (typeof v['id'] !== 'string' || !JOB_ID.test(v['id'])) throw bad('The job needs an "id" of lowercase letters, digits and "-", at most 60 characters.')
  if (typeof v['start'] !== 'string' || !COMMIT.test(v['start'])) throw bad('The job needs a "start": the full commit it starts from.')
  const item = parseItem(v['item'])
  if (!item) throw bad('The job needs an "item" with a kind (unused, copied, large_file or backlog), names and files.')
  return { id: v['id'], start: v['start'], item }
}

export function parseConfig(text: string): UpkeepConfig {
  const v = json(text, UPKEEP_CONFIG_PATH)
  if (!isObject(v)) throw bad(`${UPKEEP_CONFIG_PATH} has to be one JSON object.`)
  const known = ['$schema', 'install', 'find', 'readers', 'typecheck', 'test', 'backlog', 'neverTouch', 'neverTouchWords']
  const other = Object.keys(v).find((k) => !known.includes(k))
  if (other) throw bad(`${UPKEEP_CONFIG_PATH} has a setting "${other}" that upkeep does not know. It knows ${known.slice(1).join(', ')}.`)
  const command = (key: string): string[] | null => {
    const c = v[key]
    if (c === undefined || c === null) return null
    if (!isTexts(c, 50, 1000) || c.length === 0) throw bad(`"${key}" in ${UPKEEP_CONFIG_PATH} has to be a list of words, for example ["npm", "run", "${key}"].`)
    return c
  }
  const readers = v['readers'] ?? {}
  if (!isObject(readers) || !Object.entries(readers).every(([k, w]) => (READERS as readonly string[]).includes(k) && isTexts(w, 50, 1000))) {
    throw bad(`"readers" in ${UPKEEP_CONFIG_PATH} has to give lists of words for ${READERS.join(' or ')}, for example {"knip": ["--production"]}.`)
  }
  const backlog = v['backlog'] ?? null
  if (backlog !== null && !isText(backlog, 300)) throw bad(`"backlog" in ${UPKEEP_CONFIG_PATH} has to be the path of a file, for example "docs/BACKLOG.md".`)
  const neverTouch = v['neverTouch'] ?? []
  if (!isTexts(neverTouch, 200, 300)) throw bad(`"neverTouch" in ${UPKEEP_CONFIG_PATH} has to be a list of paths such as "src/legacy/**".`)
  const words = v['neverTouchWords'] ?? []
  if (!isTexts(words, 200, 40) || !words.every((w) => /^[\p{L}\p{N}]{2,}$/u.test(w))) throw bad(`"neverTouchWords" in ${UPKEEP_CONFIG_PATH} has to be a list of single words such as "patient".`)
  return {
    install: command('install'),
    find: command('find'),
    readers,
    typecheck: command('typecheck'),
    test: command('test'),
    backlog: backlog === null ? null : norm(backlog),
    neverTouch,
    neverTouchWords: words.map((w) => w.toLowerCase()),
  }
}

/** The list a finder printed, or null when it is not one: "found nothing" and "did not look" are different answers. */
export function parseFound(stdout: string): FoundItem[] | null {
  let v: unknown
  try {
    v = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  if (!isObject(v) || !Array.isArray(v['items']) || v['items'].length > MAX_ITEMS) return null
  const items = v['items'].map((i: unknown) => {
    const item = parseItem(i)
    const said = (key: string) => (isObject(i) && isText(i[key], 60) ? i[key] : null)
    return item && { ...item, tool: said('tool') ?? 'own', rule: said('rule') ?? item.kind }
  })
  return items.every((i) => i !== null) ? items : null
}

const sharesFile = (a: UpkeepItem, b: UpkeepItem) => a.files.some((f) => b.files.includes(f))

/** What the finder still says about the item: null when it is off the list. */
export function stillFound(item: UpkeepItem, found: readonly UpkeepItem[]): UpkeepItem | null {
  return (
    found.find((f) => {
      if (f.kind !== item.kind) return false
      if (item.kind === 'large_file') return sharesFile(f, item)
      if (item.kind === 'copied') return item.hash && f.hash ? f.hash === item.hash : item.files.every((x) => f.files.includes(x))
      return sharesFile(f, item) && (item.wholeFile === true || f.wholeFile === true || f.names.some((n) => item.names.includes(n)))
    }) ?? null
  )
}

/**
 * What is new on the list and could be the item in another form: the same files still hold a copy that
 * was not listed before, whatever its hash. Unused names are compared with the code by the caller.
 */
export function copyInstead(item: UpkeepItem, before: readonly UpkeepItem[], after: readonly UpkeepItem[]): UpkeepItem | null {
  if (item.kind !== 'copied') return null
  return after.find((a) => a.kind === 'copied' && item.files.every((f) => a.files.includes(f)) && !before.some((b) => stillFound(b, [a]) !== null && b.hash === a.hash)) ?? null
}

/** Unused names and files that are on the second list only. */
export function newlyUnused(before: readonly UpkeepItem[], after: readonly UpkeepItem[]): Array<{ file: string; name: string | null }> {
  const old = before.filter((b) => b.kind === 'unused')
  return after
    .filter((a) => a.kind === 'unused')
    .flatMap((a) => a.files.flatMap((file) => (a.names.length ? a.names : [null]).map((name) => ({ file, name }))))
    .filter(({ file, name }) => !old.some((b) => b.files.includes(file) && (name === null ? b.wholeFile === true : b.names.includes(name))))
}

/** How much a list holds per kind: names for unused code, places for the rest. */
export function totals(found: readonly UpkeepItem[]): Record<UpkeepKind, number> {
  const out: Record<UpkeepKind, number> = { unused: 0, copied: 0, large_file: 0, backlog: 0 }
  for (const f of found) out[f.kind] += f.kind === 'unused' ? Math.max(1, f.names.length) : 1
  return out
}
