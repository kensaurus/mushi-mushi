/**
 * FILE: packages/server/supabase/functions/_shared/upkeep.ts
 * PURPOSE: The rules of an upkeep run (ADR 0161): one item from a tool's list, one small change that
 *          keeps the behaviour, one commit. The limits a change has to stay inside, which item comes
 *          next, how long a run collects, and what the agent is told.
 *
 *          The CLI checks a change on the person's machine and the server checks the pushed commit, so
 *          packages/cli/src/upkeep/shared/ holds this file and every file it reads, byte for byte
 *          (upkeep.test.ts compares them).
 *
 * TRUST: names, paths and patches come from a tool's output and from an agent. They are matched and
 * counted, never run. Only plain names and paths reach the text an agent reads (plainItem).
 *
 * Pure: no packages, no network, no files.
 */

import { isCheckConfigPath } from './check-config-paths.ts'
import { analyzeDiff, ASSERTION_RE, FORBIDDEN_MARKERS, globToRegExp, isSnapshotPath, isTestHarnessPath, isTestPath, norm, type PrFile } from './diff-analysis.ts'
import { changeRisk, pathRisk } from './quality-gate-risk.ts'
import type { PersonWord } from './upkeep-names.ts'

export type UpkeepKind = 'unused' | 'copied' | 'large_file' | 'backlog'

/** One thing a tool found. Places and names only, never code. */
export interface UpkeepItem {
  kind: UpkeepKind
  /** The unused names in the file, or the id of a backlog row; empty for copies, large files and a whole unused file. */
  names: string[]
  files: string[]
  /** Lines the tool counts for it: the most the job can win. */
  size: number
  /** The whole file is unused, so the job may delete it. */
  wholeFile?: boolean
  /** The file itself still uses the name: only its export is unused, so there is nothing to remove. */
  usedInFile?: boolean
  /** For copies: a hash of the copied text, made where the code is. For a backlog row without an id: its fingerprint. */
  hash?: string | null
  /** A name its file imports or exports has a word such as "payment": a person does this one (upkeep-names.ts). */
  forPerson?: PersonWord
  /** Where the tool saw it. Not part of the item's key: lines move. */
  line?: number | null
}

interface UpkeepLimits {
  /** Changed lines outside tests, added plus removed. */
  lines: number
  /** Lines that only moved, counted apart. 0: a moved line counts like any other. */
  moved: number
  testLines: number
  files: number
  /** Whether jobs of this kind are given out. */
  offered: boolean
}

/** Starting values; measured jobs decide them (ADR 0161, section 4). */
export const UPKEEP_LIMITS: Readonly<Record<UpkeepKind, UpkeepLimits>> = {
  unused: { lines: 100, moved: 0, testLines: 100, files: 8, offered: true },
  copied: { lines: 100, moved: 0, testLines: 100, files: 8, offered: true },
  large_file: { lines: 100, moved: 1000, testLines: 100, files: 8, offered: false },
  // Not until a list can tell the rows that are done from those that only look done.
  backlog: { lines: 8, moved: 0, testLines: 0, files: 1, offered: false },
}
export const UPKEEP_RUN = { jobsWithTrains: 15, jobs: 5, lines: 400, days: 7, restDays: 30 } as const

const DAY_MS = 24 * 60 * 60_000

// ─────────────────────────────────────────────────────────────────────────────
// The limits on one change
// ─────────────────────────────────────────────────────────────────────────────

export type UpkeepProblemCode =
  | 'no_change' | 'unseen' | 'too_many_lines' | 'too_many_test_lines' | 'too_many_files' | 'file_deleted'
  | 'tests_weakened' | 'check_silenced' | 'check_settings' | 'never_touch' | 'out_of_scope' | 'wrong_parent' | 'still_there'
  | 'not_shown'

export interface UpkeepProblem {
  code: UpkeepProblemCode
  file: string | null
  text: string
}

export interface UpkeepNumbers {
  /** Outside tests, added plus removed. */
  lines: number
  movedLines: number
  testLines: number
  files: number
  /** Assertions about the removed item that left with it, for the person the merge rules ask (ADR 0083). */
  removedAssertions: Array<{ file: string; count: number; names: string[] }>
}

/** Settings of finders and linters that check-config-paths.ts and the test-runner list do not know. */
const FINDER_CONFIG_RE =
  /^(?:\.jscpd(?:rc)?(?:\.[^/]+)?|\.unimportedrc(?:\.[^/]+)?|\.?ruff\.toml|\.flake8|\.pylintrc|mypy\.ini|\.mypy\.ini|\.golangci\.[^/]+|\.?clippy\.toml|\.rubocop[^/]*\.yml|\.?phpstan[^/]*\.neon(?:\.dist)?|\.swiftlint\.yml|detekt\.yml|\.coveragerc|codecov\.yml|\.?nycrc(?:\.[^/]+)?)$/i

/** Comments that make a finder, linter or type checker look away; a new one hides an item instead of solving it. */
const LOOK_AWAY: ReadonlyArray<{ re: RegExp; testOnly: boolean }> = [
  ...FORBIDDEN_MARKERS,
  ...[
    /@ts-nocheck/, /@(?:public|internal|lintignore|knipignore)\b/, /ts-prune-ignore/, /jscpd:ignore/, /\b(?:biome|deno-lint|oxlint|v8|c8)[- ](?:ignore|disable)/,
    /#\s*(?:noqa|type:\s*ignore|pylint:\s*disable|rubocop:\s*disable|ruff:)/i, /\/\/\s*nolint/, /@SuppressWarnings|@Suppress\b|#\[allow\(|NOSONAR|phpstan-ignore|swiftlint:disable/,
  ].map((re) => ({ re, testOnly: false })),
]

const COMMENT_LINE = /^\s*(?:\/\/|\/?\*|#(?!include\b|\[)|--|<!--)/
const PROSE_FILE = /\.(?:md|markdown|rst|txt)$/i
/** A line of a test that only says where code comes from, or closes a block. */
const IMPORT_LINE =
  /^\s*(?:import\b|from\b|export\b.*\bfrom\b|\}\s*from\b|(?:const|let|var)\b[^=]*=\s*(?:await\s+)?(?:require|import)\s*\(|(?:jest|vi)\.(?:mock|doMock|unmock)\s*\(|use\s|using\s|#include\b|require(?:_relative)?\s)|^\s*(?:type\s+)?[\w$]+(?:\s+as\s+[\w$]+)?,?\s*$/
/** The line a test starts with, across the common runners. */
const TEST_START = /^\s*(?:(?:it|test|specify)(?:\.\w+)*\s*[(`]|(?:it|specify|test)\s+['"]|(?:async\s+)?def\s+test|func\s+[Tt]est|@Test\b|#\[test\])/
/** The line a group of tests starts with. */
const GROUP_START = /^\s*(?:(?:describe|context|suite)(?:\.\w+)*\s*[(`]|(?:describe|context)\s+['"]|class\s+\w*Test)/
const CLOSING_LINE = /^[\s)\]};,]*$/

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
/** The name as a whole word; `$` and `_` belong to a name. */
const wordOf = (name: string) => new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`)
const namesItem = (item: UpkeepItem) => {
  const res = item.names.map(wordOf)
  return (line: string) => res.some((re) => re.test(line))
}

interface PatchLines {
  added: string[]
  removed: string[]
  /** Removed lines that stood together. */
  runs: string[][]
  /** Added lines that stand together. */
  addedRuns: string[][]
}

function patchLines(f: PrFile): PatchLines {
  const out: PatchLines = { added: [], removed: [], runs: [], addedRuns: [] }
  let run: string[] | null = null
  let addedRun: string[] | null = null
  for (const line of (f.patch ?? '').split('\n')) {
    if (line.startsWith('-')) {
      if (!run) out.runs.push((run = []))
      run.push(line.slice(1))
      out.removed.push(line.slice(1))
    } else if (line.startsWith('+')) {
      if (!addedRun) out.addedRuns.push((addedRun = []))
      addedRun.push(line.slice(1))
      out.added.push(line.slice(1))
    } else if (!line.startsWith('\\')) run = addedRun = null
  }
  return out
}

/** A block is at least this many lines with something on them; fewer can be the same by chance. */
const MOVED_BLOCK = 3
/** Above this many lines nothing is compared: such a change is over every limit anyway. */
const MOVED_MAX = 20_000

/**
 * Lines that stood together in one place and stand together in another, in the same order. Counted on
 * both sides, since a move is a removal and an addition. Only the indentation may differ.
 */
function countMoved(all: readonly PatchLines[]): number {
  const left = all.flatMap((p) => p.runs.map((r) => r.map((l) => l.trim())))
  const came = all.flatMap((p) => p.addedRuns.map((r) => r.map((l) => l.trim())))
  const size = (runs: string[][]) => runs.reduce((n, r) => n + r.length, 0)
  if (size(left) > MOVED_MAX || size(came) > MOVED_MAX) return 0
  const places = new Map<string, Array<[number, number]>>()
  left.forEach((r, i) => r.forEach((l, k) => !CLOSING_LINE.test(l) && places.set(l, [...(places.get(l) ?? []), [i, k]])))
  const used = left.map((r) => r.map(() => false))
  let lines = 0
  for (const to of came) {
    for (let at = 0; at < to.length; ) {
      let best = { from: 0, k: 0, n: 0 }
      for (const [from, k] of places.get(to[at]!) ?? []) {
        let n = 0
        while (at + n < to.length && left[from]![k + n] === to[at + n] && !used[from]![k + n]) n++
        if (n > best.n) best = { from, k, n }
      }
      const block = to.slice(at, at + best.n)
      if (block.filter((l) => !CLOSING_LINE.test(l)).length < MOVED_BLOCK) {
        at++
        continue
      }
      used[best.from]!.fill(true, best.k, best.k + best.n)
      lines += best.n * 2
      at += best.n
    }
  }
  return lines
}

const JS_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i
const PY_FILE = /\.pyi?$/i
const JS_IMPORT = /\bimport\s+(?:type\s+)?([^'";]+?)\s*from\s*['"]([^'"]+)['"]|\b(?:const|let|var)\s+([^=;]+?)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g
const PY_IMPORT = /^[ \t]*from\s+([\w.]+)\s+import\s+(?:\(([^)]*)\)|([^\n#]+))|^[ \t]*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm

/** Whether an import names the item's file, its folder, or an index file above it. */
function pointsAt(module: string, files: readonly string[]): boolean {
  const last = module.replace(/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i, '').split(/[/\\]/).pop()!
  const word = /^[\w.]+$/.test(module) && module.includes('.') && !/[/\\]/.test(module) ? module.split('.').pop()! : last
  if (word === '' || word === '.' || word === '..') return true
  return files.some((f) => {
    const parts = f.split('/')
    return parts.slice(0, -1).includes(word) || parts.at(-1)!.replace(/\.[^.]+$/, '') === word
  })
}

/** The line without its texts and its comment: what is left is code. */
const codeOf = (line: string) =>
  COMMENT_LINE.test(line) ? '' : line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`[^`$]*`/g, "''").replace(/\/\/.*$|(?:^|\s)#\s.*$/, '')

/**
 * Which of the item's names a line of a test uses. A word is not enough, since an item can be called
 * `get`: in JavaScript, TypeScript and Python the name has to be the one this test imports from the
 * item's file, under the name it has here, and not declared a second time. In other languages it has to
 * stand on its own or behind the name of its file, never behind another object.
 */
function usesOf(item: UpkeepItem, path: string, before: string | null): (line: string) => string[] {
  const js = JS_FILE.test(path)
  const uses: Array<{ name: string; re: RegExp }> = []
  const alone = (local: string) => new RegExp(`(?<![\\w$.])${escaped(local)}(?![\\w$]|\\s*:(?!:))`)
  if (before === null) return () => []
  if (!js && !PY_FILE.test(path)) {
    for (const name of item.names) {
      uses.push({ name, re: alone(name) })
      for (const f of item.files) uses.push({ name, re: new RegExp(`(?<![\\w$])${escaped(f.split('/').pop()!.replace(/\.[^.]+$/, ''))}(?:\\.|::)${escaped(name)}(?![\\w$])`) })
    }
  } else {
    const wanted = (name: string) => item.wholeFile === true || item.names.includes(name)
    const rest = before.replace(js ? JS_IMPORT : PY_IMPORT, '')
    const add = (name: string, local: string) => {
      const l = escaped(local)
      const again = new RegExp(`\\b(?:const|let|var|function|class|def)\\s+(?:[[{][^=]*?)?(?<![\\w$])${l}(?![\\w$])|\\([^()]*(?<![\\w$.])${l}(?![\\w$])[^()]*\\)\\s*=>|^\\s*${l}\\s*=[^=]`, 'm')
      if (wanted(name) && !again.test(rest)) uses.push({ name, re: alone(local) })
    }
    const whole = (local: string) => {
      if (item.wholeFile) uses.push({ name: local, re: alone(local) })
      for (const name of item.names) uses.push({ name, re: new RegExp(`(?<![\\w$.])${escaped(local)}\\.${escaped(name)}(?![\\w$])`) })
    }
    const list = (text: string, as: RegExp) => {
      for (const part of text.split(',')) {
        const [name, local] = part.trim().replace(/^type\s+/, '').split(as)
        if (name) add(name.trim(), (local ?? name).trim())
      }
    }
    for (const m of before.matchAll(js ? JS_IMPORT : PY_IMPORT)) {
      if (js) {
        if (!pointsAt((m[2] ?? m[4])!, item.files)) continue
        const clause = (m[1] ?? m[3])!
        const braces = /\{([^}]*)\}/.exec(clause)
        if (braces) list(braces[1]!, m[1] ? /\s+as\s+/ : /\s*:\s*/)
        const other = clause.replace(/\{[^}]*\}/, '').replace(/\*\s*as\s+/, '').replace(/,/g, ' ').trim()
        if (/^[\w$]+$/.test(other)) {
          whole(other)
          if (m[1] && !clause.includes('*')) add('default', other)
        }
      } else if (m[1]) {
        const names = (m[2] ?? m[3])!.replace(/#.*$/gm, '')
        if (pointsAt(m[1], item.files)) list(names, /\s+as\s+/)
        // `from app import shelf`: the module itself.
        for (const n of names.split(',')) if (pointsAt(`x.${n.trim().split(/\s+as\s+/)[0]}`, item.files)) whole(n.trim().split(/\s+as\s+/).pop()!)
      } else if (pointsAt(`x.${m[4]}`, item.files)) whole(m[5] ?? m[4]!)
    }
  }
  return (line) => {
    const code = codeOf(line)
    return uses.filter((u) => u.re.test(code)).map((u) => u.name)
  }
}

/**
 * What a job took out of one test file. Only an unused item may take anything but import lines, and
 * only what tested that item: an assertion that leaves uses it, or stands in a test that uses it and
 * leaves whole.
 */
function testLoss(item: UpkeepItem, f: PrFile, p: PatchLines, before: string | null): { ok: boolean; assertions: number; names: string[] } {
  const uses = item.kind === 'unused' ? usesOf(item, norm(f.filename), before) : () => []
  const about = (l: string) => uses(l).length > 0
  const names = new Set<string>()
  let assertions = 0
  let ok = true
  for (const run of p.runs) {
    const starts = run.flatMap((l, i) => (TEST_START.test(l) ? [i] : []))
    // Before the first start: lines of a test that stays, or that began above this run.
    const parts = [run.slice(0, starts[0] ?? run.length), ...starts.map((s, i) => run.slice(s, starts[i + 1]))]
    parts.forEach((part, i) => {
      const partIsAbout = part.some(about)
      for (const l of part) {
        if (ASSERTION_RE.test(l)) {
          if (i === 0 ? !about(l) : !partIsAbout) ok = false
          else {
            assertions++
            for (const n of (i === 0 ? [l] : part).flatMap(uses)) names.add(n)
          }
        } else if (!IMPORT_LINE.test(l) && !CLOSING_LINE.test(l) && !partIsAbout && !((COMMENT_LINE.test(l) || GROUP_START.test(l)) && run.some(about))) ok = false
      }
    })
  }
  // A test file without a single assertion about the item is somebody's helper.
  if (f.status === 'removed' && assertions === 0) ok = false
  return { ok, assertions, names: [...names] }
}

/**
 * The limits both sides check, from the changed files as GitHub or git lists them. The machine adds
 * checkUpkeepScope and hiddenInstead, which need the repository. `before` holds the test files as they
 * were at the start; what leaves a test that is not in it counts as weakened.
 */
export function checkUpkeepDiff(
  item: UpkeepItem,
  files: PrFile[],
  opts: { complete?: boolean; neverTouch?: readonly string[]; before?: ReadonlyMap<string, string> } = {},
): { problems: UpkeepProblem[]; numbers: UpkeepNumbers } {
  const limits = UPKEEP_LIMITS[item.kind]
  const problems: UpkeepProblem[] = []
  const add = (code: UpkeepProblemCode, file: string | null, text: string) => problems.push({ code, file, text })
  const numbers: UpkeepNumbers = { lines: 0, movedLines: 0, testLines: 0, files: files.length, removedAssertions: [] }
  if (files.length === 0) {
    add('no_change', null, 'It changes nothing.')
    return { problems, numbers }
  }
  if (opts.complete === false) add('unseen', null, 'Only part of the changed files could be read.')

  const analysis = analyzeDiff(files, { complete: opts.complete })
  const settings = new Set([...analysis.harnessTouched, ...(analysis.checkConfigTouched ?? [])])
  const own = new Set(item.files.map(norm))
  const code: PatchLines[] = []
  const lookAway = LOOK_AWAY.map(() => 0)
  let silencedIn: string | null = null

  for (const f of files) {
    const path = norm(f.filename)
    const before = f.previous_filename ?? f.previousFilename ?? null
    const paths = before ? [path, norm(before)] : [path]
    const p = patchLines(f)
    if (!f.patch) add('unseen', path, `The changes in ${path} could not be read.`)
    const isTest = paths.some(isTestPath)

    if (paths.some((x) => FINDER_CONFIG_RE.test(x.slice(x.lastIndexOf('/') + 1)) || isTestHarnessPath(x) || isCheckConfigPath(x))) settings.add(path)
    if (before) add('file_deleted', norm(before), `It renames ${norm(before)}. An upkeep job leaves files where they are.`)
    if (f.status === 'removed' && !isTest && !(item.wholeFile && own.has(path))) add('file_deleted', path, `It deletes ${path}, which is not the item of this job.`)

    if (paths.some(isSnapshotPath)) add('tests_weakened', path, `It changes the snapshot ${path}. Behaviour has to stay the same.`)
    else if (isTest) {
      numbers.testLines += p.added.length + p.removed.length
      const loss = testLoss(item, f, p, opts.before?.get(path) ?? null)
      if (!loss.ok) add('tests_weakened', path, `It takes something out of ${path} that is not about the item of this job.`)
      else if (loss.assertions > 0) numbers.removedAssertions.push({ file: path, count: loss.assertions, names: loss.names })
    } else {
      numbers.lines += p.added.length + p.removed.length
      code.push(p)
    }

    LOOK_AWAY.forEach((m, i) => {
      if (m.testOnly && !isTest) return
      const came = p.added.filter((l) => m.re.test(l)).length
      if (came > 0) silencedIn ??= path
      lookAway[i] = lookAway[i]! + came - p.removed.filter((l) => m.re.test(l)).length
    })
  }

  // Counted over the whole change: a comment that moved along with its line is not a new one.
  if (lookAway.some((n) => n > 0)) add('check_silenced', silencedIn, `It adds a comment in ${silencedIn} that makes a check look away.`)
  for (const f of settings) add('check_settings', f, `It changes ${f}, a setting of the checks that judge this job.`)

  const personal = (opts.neverTouch ?? []).filter((g) => g.trim()).map(globToRegExp)
  const said = new Set(settings)
  for (const f of files) {
    const path = norm(f.filename)
    const before = f.previous_filename ?? f.previousFilename ?? null
    if (personal.some((re) => re.test(path) || (before !== null && re.test(norm(before))))) {
      if (!said.has(path)) add('never_touch', path, `It changes ${path}, which is on your "never touch" list.`)
      said.add(path)
    }
  }
  const seen = files.filter((f) => !!f.patch).map((f) => ({ ...f, filename: norm(f.filename), patch: f.patch ?? null }))
  for (const h of changeRisk(seen, true).high) {
    if (said.has(h.file)) continue
    said.add(h.file)
    add('never_touch', h.file, `It changes ${h.file} (${h.what}). A person changes such files.`)
  }

  numbers.movedLines = countMoved(code)
  const counted = limits.moved > 0 ? numbers.lines - numbers.movedLines : numbers.lines
  if (counted > limits.lines) add('too_many_lines', null, `It changes ${counted} lines outside tests. The limit is ${limits.lines}.`)
  if (limits.moved > 0 && numbers.movedLines > limits.moved) add('too_many_lines', null, `It moves ${numbers.movedLines} lines. The limit is ${limits.moved}.`)
  if (numbers.testLines > limits.testLines) add('too_many_test_lines', null, `It changes ${numbers.testLines} lines in tests. The limit is ${limits.testLines}.`)
  if (files.length > limits.files) add('too_many_files', null, `It changes ${files.length} files. The limit is ${limits.files}.`)
  return { problems, numbers }
}

/** One sentence for the person who decides about removed assertions (ADR 0083), with ten names at most; null when none left. */
export function removedAssertionsText(n: Pick<UpkeepNumbers, 'removedAssertions'>): string | null {
  const count = n.removedAssertions.reduce((sum, r) => sum + r.count, 0)
  if (count === 0) return null
  const all = [...new Set(n.removedAssertions.flatMap((r) => r.names))].filter((x) => x.trim()).map((x) => `\`${x}\``)
  const names = all.length > 10 ? [...all.slice(0, 10), `${all.length - 10} more`] : all
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '`?`'
  return `${count === 1 ? '1 assertion removed; it tests' : `${count} assertions removed, all of them test`} ${list}, which this change deletes.`
}

/**
 * Files outside the job: not the item's, not importing it, not a test, not only a comment or a doc line
 * that names it, and not the place that takes in shared or moved code and only gains lines.
 */
export function checkUpkeepScope(item: UpkeepItem, files: PrFile[], importers: ReadonlySet<string>): UpkeepProblem[] {
  const own = new Set(item.files.map(norm))
  const about = namesItem(item)
  const out: UpkeepProblem[] = []
  for (const f of files) {
    const path = norm(f.filename)
    if (own.has(path) || importers.has(path) || isTestPath(path)) continue
    const p = patchLines(f)
    if (item.kind !== 'unused' && f.status !== 'removed' && p.removed.length === 0) continue
    const onlyWords = PROSE_FILE.test(path) || [...p.added, ...p.removed].every((l) => COMMENT_LINE.test(l) || !l.trim())
    if (onlyWords && p.removed.some(about)) continue
    out.push({ code: 'out_of_scope', file: path, text: `It changes ${path}, which has nothing to do with the item of this job.` })
  }
  return out
}

/**
 * Whether an unused name is still in its file after the change: only its `export` went, or the file
 * uses it itself. Comments and quoted text do not count.
 */
export function hiddenInstead(name: string, fileAfter: string): boolean {
  const re = wordOf(name)
  return fileAfter.split('\n').some((l) => {
    if (!re.test(l) || COMMENT_LINE.test(l)) return false
    return re.test(l.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, "''").replace(/\/\/.*$/, ''))
  })
}

/** One commit on top of the last accepted one. */
export function checkUpkeepCommit(c: { parents: readonly string[]; expected: string }): UpkeepProblem | null {
  if (c.parents.length === 1 && c.parents[0] === c.expected) return null
  return { code: 'wrong_parent', file: null, text: 'It is not one commit on top of the commit this job started from.' }
}

// ─────────────────────────────────────────────────────────────────────────────
// Which item is next
// ─────────────────────────────────────────────────────────────────────────────

/** What a name in code looks like in the languages the finders read. */
const PLAIN_NAME = /^[\p{L}\p{N}_$.#:-]{1,120}$/u
/** A path without spaces, quotes or control characters: a sentence cannot stand in it. */
const PLAIN_PATH = /^[\p{L}\p{N}_.@()[\]+~$,=/-]{1,300}$/u

function plainPath(path: string): boolean {
  return PLAIN_PATH.test(path) && !path.startsWith('/') && !path.startsWith('-') && !path.split('/').includes('..')
}

/** Whether an item may be given to an agent. Any other is only listed for the person. */
export function plainItem(item: UpkeepItem): boolean {
  if (item.files.length === 0 || !item.files.every(plainPath) || !item.names.every((n) => PLAIN_NAME.test(n))) return false
  return item.kind !== 'unused' || item.wholeFile === true || item.names.length > 0
}

/** The same item in the next run of the tool: kind, places, names and the hash of a copy; never the line. */
export function upkeepKey(item: UpkeepItem): string {
  return [item.kind, [...item.files].map(norm).sort().join(','), item.hash ?? [...item.names].sort().join(',')].join('|')
}

export type UpkeepSkip = 'kind_not_offered' | 'not_plain' | 'used_in_file' | 'left_alone' | 'tried_lately' | 'open_elsewhere' | 'in_tests' | 'for_a_person' | 'too_large'

export interface UpkeepChoice {
  /** Keys a person said to leave alone. */
  leftAlone: ReadonlySet<string>
  /** When a job last tried a key. */
  triedAt: ReadonlyMap<string, string>
  /** Files an open pull request changes. */
  openFiles: ReadonlySet<string>
  neverTouch?: readonly string[]
  now: Date
}

const KIND_ORDER: Record<UpkeepKind, number> = { unused: 0, copied: 1, backlog: 2, large_file: 3 }

function skipReason(item: UpkeepItem, c: UpkeepChoice): UpkeepSkip | null {
  if (!UPKEEP_LIMITS[item.kind].offered) return 'kind_not_offered'
  if (!plainItem(item)) return 'not_plain'
  if (item.usedInFile) return 'used_in_file'
  const key = upkeepKey(item)
  if (c.leftAlone.has(key)) return 'left_alone'
  const tried = c.triedAt.get(key)
  if (tried && c.now.getTime() - Date.parse(tried) < UPKEEP_RUN.restDays * DAY_MS) return 'tried_lately'
  const files = item.files.map(norm)
  if (files.some((f) => c.openFiles.has(f))) return 'open_elsewhere'
  if (files.some(isTestPath)) return 'in_tests'
  const personal = (c.neverTouch ?? []).filter((g) => g.trim()).map(globToRegExp)
  if (item.forPerson || files.some((f) => pathRisk(f).tier === 'high' || personal.some((re) => re.test(f)))) return 'for_a_person'
  if (item.size > UPKEEP_LIMITS[item.kind].lines) return 'too_large'
  return null
}

/** The next job by a fixed rule: unused code, then copies, the largest first. Every item passed over says why. */
export function nextUpkeepItem(items: readonly UpkeepItem[], c: UpkeepChoice): { item: UpkeepItem | null; skipped: Array<{ item: UpkeepItem; why: UpkeepSkip }> } {
  const skipped: Array<{ item: UpkeepItem; why: UpkeepSkip }> = []
  const open: UpkeepItem[] = []
  for (const item of items) {
    const why = skipReason(item, c)
    if (why) skipped.push({ item, why })
    else open.push(item)
  }
  open.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.size - a.size || (upkeepKey(a) < upkeepKey(b) ? -1 : 1))
  return { item: open[0] ?? null, skipped }
}

/** What a run does after a job: go on collecting, or end in its pull request. An app that sends its fixes in batches takes more into one. */
export function runCollects(r: { trains: boolean; jobs: number; lines: number; firstAcceptedAt: string | null; now: Date }): 'collect' | 'open_pull_request' {
  if (r.jobs === 0) return 'collect'
  const old = r.firstAcceptedAt !== null && r.now.getTime() - Date.parse(r.firstAcceptedAt) >= UPKEEP_RUN.days * DAY_MS
  const full = r.trains ? r.jobs >= UPKEEP_RUN.jobsWithTrains : r.jobs >= UPKEEP_RUN.jobs || r.lines >= UPKEEP_RUN.lines
  return full || old ? 'open_pull_request' : 'collect'
}

// ─────────────────────────────────────────────────────────────────────────────
// What the agent is told
// ─────────────────────────────────────────────────────────────────────────────

export const UPKEEP_CONTRACT = `## Rules for this job

- Keep the behaviour exactly as it is. Nobody using the app may notice this change.
- Change only what this item needs. Leave other problems you see alone and name them in your answer.
- Check who uses the code before you remove or join it: other files, tests, scripts, settings, and calls by name.
- Code that looks the same can differ in one detail. Join only what really does the same.
- Hide nothing. Dropping an \`export\` or adding a comment that makes a tool look away does not solve the item.
- Leave files about sign-in, permissions, payments, stored data, migrations, dependencies, CI and the settings of checks alone.
- Do not delete, skip or loosen a test. The one exception: when you remove unused code, remove the assertions that test exactly that code.
- Do not install, commit or push anything. A program checks your change and does that.
- When the tool is wrong, or the change would not be safe, change nothing and answer "nothing to do" with the reason. That is a good result.`

const quoted = (list: readonly string[]) => list.map((x) => `\`${x}\``).join(', ')

/** The whole text for one job: the item in fixed words, the limits and the contract. */
export function upkeepTask(item: UpkeepItem): string {
  if (!plainItem(item)) throw new Error('This item has a name or a path that is not plain; it is only listed.')
  const l = UPKEEP_LIMITS[item.kind]
  const what = {
    unused: item.wholeFile
      ? `A tool says nothing uses the file ${quoted(item.files)}. Check that, and delete it if it is true.`
      : `A tool says nothing uses ${quoted(item.names)} in ${quoted(item.files)}. Check that, and remove it if it is true.`,
    copied: `A tool found the same code in ${quoted(item.files)}. Give it one place and use it from there, if the copies really do the same.`,
    large_file: `The file ${quoted(item.files)} is very large. Move one piece that belongs together into a file of its own, without changing it.`,
    backlog: `The backlog ${quoted(item.files)} has an open row ${item.names.length ? quoted(item.names) : `on line ${item.line ?? 0}`}, and a file that it names has changed since. Look whether the work is already done. If it is, close that row the way the file closes others, and write the id of the commit that did the work beside it. Change no other line, and do not do the work itself: a row that is only partly done stays open, and the answer is "nothing to do".`,
  }[item.kind]
  const lines = l.moved > 0 ? `${l.lines} changed lines outside tests, and ${l.moved} lines that only move` : `${l.lines} changed lines outside tests, added and removed together`
  return `## One upkeep job\n\n${what}\n\nLimits a program checks: ${lines}; ${l.testLines} lines in tests; ${l.files} files.\n\n${UPKEEP_CONTRACT}\n`
}
