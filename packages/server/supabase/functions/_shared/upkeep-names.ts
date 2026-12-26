/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-names.ts
 * PURPOSE: Which files upkeep leaves to a person because of the names they import and export
 *          (ADR 0161). The path rules (quality-gate-risk.ts) miss code about money or sign-in whose
 *          file is called something else; the names it takes in and gives out often say it.
 *
 *          Only names, never the body: a word in a text or a comment says little about the code.
 *          The machine reads the code and sends the one name and word it found; the server reads
 *          neither. packages/cli/src/upkeep/shared/ holds this file byte for byte.
 *
 * Pure: no packages, no network, no files.
 */

import { norm } from './diff-analysis.ts'
import { NAMED_BY_A_WORD, pathRisk } from './quality-gate-risk.ts'

/** Words for code that takes data away for good, on top of the areas of the path rules. */
export const UPKEEP_PERSON_WORDS: readonly string[] = ['delete', 'deletion', 'erase', 'erasure', 'purge', 'wipe']

/** In a path these mean sign-in or permissions. As names they are in half of all files: a study session, an ARIA role. */
const TOO_COMMON = new Set(['session', 'sessions', 'role', 'roles', 'permission', 'permissions', 'crypto'])

export interface PersonWord {
  /** The import or export it was found in. */
  name: string
  word: string
}

/** The parts of a name: `CARD_PAYMENT_DAYS`, `cardPayment` and `card-payment` all hold "payment". */
function partsOf(name: string): string[] {
  return name.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
}

/** The first name with a word that keeps upkeep away. `extra`: the project's own words. */
export function personWordIn(names: readonly string[], extra: readonly string[] = []): PersonWord | null {
  const own = new Set([...UPKEEP_PERSON_WORDS, ...extra.map((w) => w.toLowerCase())])
  for (const name of names) {
    const word = partsOf(name).find((w) => {
      if (own.has(w)) return true
      const risk = pathRisk(w)
      return !TOO_COMMON.has(w) && risk.what !== null && NAMED_BY_A_WORD.has(risk.what)
    })
    if (word) return { name, word }
  }
  return null
}

const JS_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i
const PY_FILE = /\.pyi?$/i
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/gu

interface Shown {
  exports: string[]
  /** Where the code comes from, as it is written there. */
  from: string[]
  imports: string[]
}

/** What a file gives out and takes in. JavaScript and TypeScript by their syntax, others by their import lines and definitions. */
function shownIn(path: string, text: string): Shown {
  const out: Shown = { exports: [], from: [], imports: [] }
  const words = (s: string) => (s.match(WORD) ?? []).filter((w) => w !== 'as' && w !== 'type')
  if (JS_FILE.test(path)) {
    const t = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1')
    for (const m of t.matchAll(/^[ \t]*(import|export)\s+(?:type\s+)?([^'"`;=()]*?)\s*\bfrom\s*['"]([^'"\n]+)['"]/gm)) {
      out.from.push(m[3]!)
      out[m[1] === 'export' ? 'exports' : 'imports'].push(...words(m[2]!))
    }
    for (const m of t.matchAll(/^[ \t]*import\s*['"]([^'"\n]+)['"]|\b(?:require|import)\(\s*['"]([^'"\n]+)['"]\s*\)/gm)) out.from.push((m[1] ?? m[2])!)
    for (const m of t.matchAll(/^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|function\*?|class|type|interface|enum)\s+([\p{L}_$][\p{L}\p{N}_$]*)/gmu)) out.exports.push(m[1]!)
    for (const m of t.matchAll(/^export\s*(?:type\s*)?\{([^}]*)\}(?!\s*from)/gm)) out.exports.push(...words(m[1]!))
    return out
  }
  const t = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|#(?!include\b)).*$/gm, '')
  if (PY_FILE.test(path)) {
    for (const m of t.matchAll(/^[ \t]*from\s+([\w.]+)\s+import\s+(?:\(([^)]*)\)|([^\n#]+))|^[ \t]*import\s+([\w.]+)/gm)) {
      out.from.push((m[1] ?? m[4])!)
      out.imports.push(...words(m[2] ?? m[3] ?? ''))
    }
  } else {
    for (const m of t.matchAll(/^[ \t]*(?:pub\s+)?(?:import|use|using|require(?:_relative|_once)?|include(?:_once)?|#include|mod)\b(.*)$/gm)) out.imports.push(...words(m[1]!))
    // A Go import block has a path on each line.
    for (const m of t.matchAll(/^[ \t]*(?:[\w.]+[ \t]+)?"([\w./-]+)"[ \t]*$/gm)) out.imports.push(m[1]!)
  }
  for (const m of t.matchAll(/\b(?:class|interface|struct|trait|enum|module|type|def|fn|function|func(?:\s+\([^)\n]*\))?)\s+([\p{L}_][\p{L}\p{N}_]*)/gu)) out.exports.push(m[1]!)
  return out
}

/** Why a file is for a person, or null: a word in the names it exports or imports. Its path is judged by the path rules. */
export function personWord(path: string, text: string, extra: readonly string[] = []): PersonWord | null {
  const s = shownIn(path, text)
  return personWordIn([...s.exports, ...s.imports, ...s.from], extra)
}

const stemOf = (path: string) => path.replace(/\.(?:d\.)?[^./]+$/, '').replace(/\/(?:index|__init__)$/, '')

/** A path without `.` and `..`; null when it leaves the repository. */
function resolved(path: string): string | null {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') {
      if (out.pop() === undefined) return null
    } else if (part && part !== '.') out.push(part)
  }
  return out.join('/')
}

/**
 * Whether a JavaScript, TypeScript or Python file imports one of these files. A path from elsewhere
 * (`@/lib/rows`) counts when the file's own path ends with it. Other languages: false, nobody can tell
 * from the text alone.
 */
export function importsOneOf(path: string, text: string, files: readonly string[]): boolean {
  const python = PY_FILE.test(path)
  if (!python && !JS_FILE.test(path)) return false
  const stems = files.map((f) => stemOf(norm(f)))
  const folder = norm(path).split('/').slice(0, -1).join('/')
  const s = shownIn(path, text)
  const from = python ? [...s.from, ...s.from.flatMap((m) => s.imports.map((n) => `${m}${m.endsWith('.') ? '' : '.'}${n}`))] : s.from
  return from.some((spec) => {
    const up = python ? /^\.*/.exec(spec)![0].length : 0
    const module = python ? `${up ? `./${'../'.repeat(up - 1)}` : ''}${spec.slice(up).replace(/\./g, '/')}` : spec.replace(/\?.*$/, '').replace(/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i, '')
    if (module.startsWith('.')) {
      const at = resolved(`${folder}/${module}`)
      return at !== null && stems.includes(at.replace(/\/index$/, ''))
    }
    const parts = module.replace(/\/index$/, '').split('/')
    // `@/lib/rows`, `~/lib/rows`, `#lib/rows`: the first part stands for a folder of the project.
    const tail = (/^[@~#]$/.test(parts[0]!) ? parts.slice(1) : parts).join('/').replace(/^#/, '')
    return (parts.length > 1 && stems.some((f) => f === tail || f.endsWith(`/${tail}`))) || (python && stems.includes(tail))
  })
}

export interface UsedBy {
  file: string
  word: string
}
export const UPKEEP_USED_BY = 3

/**
 * One line per place that uses a changed file and deals with money, sign-in or the like, for the person
 * who reads the pull request. It stops nothing. Both fields come from a machine, so only a plain path and
 * a single word are shown.
 */
export function usedByText(places: readonly UsedBy[]): string | null {
  const plain = places.filter((p) => p.file && p.word && /^[\p{L}\p{N}_.@()[\]+~$,=/-]{1,300}$/u.test(p.file) && /^[\p{L}\p{N}]{1,40}$/u.test(p.word))
  return plain.slice(0, UPKEEP_USED_BY).map((p) => `Used by: \`${p.file}\`, which has "${p.word}" in it. Please look at that place.`).join('\n') || null
}
